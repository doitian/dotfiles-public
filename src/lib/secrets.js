/**
 * Credentials via Bun Secrets API, or the `security` tool on macOS (env fallback, optional TTY prompt).
 */
import { secrets, $ } from "bun";
import { readHidden } from "./io.js";
import { createKeychainStore } from "./keychain.js";
import { posixQuote } from "./shell.js";

export const SERVICE_NAME = "me.iany.bin";
export const secretStore = process.platform === "darwin" ? createKeychainStore() : secrets;
const DISABLE_ENV_VAR_NAME = "NO_SECRET_ENV_VAR";

/**
 * Resolve a secret: try env vars first, then {@link secretStore}, then prompt (without echo) and store if TTY.
 * @param {string} secretName - Name used in the store (e.g. "openai-api-key").
 * @param {...string} envVarNames - Env var names to check in order (e.g. "OPENAI_API_KEY").
 * @returns {Promise<string>} The secret value.
 * @throws {Error} When value is not set and stdin is not a TTY.
 */
export async function getSecret(secretName, ...envVarNames) {
  return resolveSecret(secretName, envVarNames);
}

/** {@link getSecret} with injectable environment, store and prompt. */
export async function resolveSecret(
  secretName,
  envVarNames,
  { env = process.env, store = secretStore, isTTY = process.stdin.isTTY, ask = readHidden } = {},
) {
  const disable_flag = env[DISABLE_ENV_VAR_NAME];
  if (disable_flag == null || disable_flag === "") {
    for (const name of envVarNames) {
      const val = env[name];
      if (val != null && val !== "") return val;
    }
  }
  let value = await store.get({
    service: SERVICE_NAME,
    name: secretName,
  });
  if (value != null && value !== "") return value;
  if (isTTY) {
    value = await ask(`Enter value for ${secretName}: `);
    if (value == null || value === "") {
      throw new Error(`No value provided for ${secretName}`);
    }
    await store.set({
      service: SERVICE_NAME,
      name: secretName,
      value,
    });
    return value;
  }
  throw new Error(
    `Missing secret "${secretName}" (set one of: ${envVarNames.join(", ")}, or run interactively to store)`,
  );
}

export const DEFAULT_PUSHOVER_APP = "agent";

export function pushoverEnvNames(app) {
  const appUpperCase = app.toUpperCase().replaceAll("-", "_");
  return {
    userKey: "PUSHOVER_USER_KEY",
    appToken: `PUSHOVER_${appUpperCase}_TOKEN`,
  };
}

export async function getPushoverCredentials(app, options = {}) {
  const names = pushoverEnvNames(app);
  const userKey = await resolveSecret("pushover-user-key", [names.userKey], options);
  const appToken = await resolveSecret(
    `pushover-${app}-token`,
    [names.appToken, "PUSHOVER_APP_TOKEN"],
    options,
  );
  return { userKey, appToken };
}

/** True when the URL points at an OpenCode endpoint (opencode.ai or a subdomain). */
export function isOpenCodeEndpoint(baseURL) {
  if (!baseURL) return false;
  let host;
  try {
    host = new URL(baseURL).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "opencode.ai" || host.endsWith(".opencode.ai");
}

/**
 * OpenAI-compatible credentials for the configured endpoint. An OpenCode endpoint is
 * authenticated with the OpenCode API key, everything else with the OpenAI one.
 * @param {{ env?: object, store?: object, isTTY?: boolean, ask?: Function }} [options]
 *   Injectable dependencies, mainly for tests.
 */
export async function getOpenAICredentials({ env, store, isTTY, ask } = {}) {
  const options = { env, store, isTTY, ask };
  const baseURL = await resolveSecret("openai-base-url", ["OPENAI_BASE_URL"], options);
  const [secretName, ...envVarNames] = isOpenCodeEndpoint(baseURL)
    ? ["opencode-api-key", "OPENCODE_API_KEY"]
    : ["openai-api-key", "OPENAI_API_KEY"];
  const apiKey = await resolveSecret(secretName, envVarNames, options);
  const model = await resolveSecret("openai-model", ["OPENAI_DEFAULT_MODEL"], options);
  return { apiKey, baseURL, model };
}

export async function gopassPassword(name) {
  return await $`gopass show -o ${name}`.text()
}

export async function gopass(name) {
  let password = null;
  const fields = new Map();
  for await (const line of $`gopass show -f ${name}`.lines()) {
    if (!password) {
      password = line;
    } else {
      const idx = line.indexOf(": ");
      if (idx !== -1) {
        fields.set(line.slice(0, idx), line.slice(idx + 2));
      }
    }
  }
  return { password, fields };
}

/** Entry paths below a gopass prefix, e.g. ["key/grok-bot/herdr"]. Empty when the prefix does not exist. */
export async function gopassList(prefix) {
  try {
    const output = await $`gopass ls --flat ${prefix}`.text();
    return output.split("\n").map(line => line.trim()).filter(Boolean);
  } catch (error) {
    if (error?.exitCode === 10) return [];
    throw error;
  }
}

export async function gopassFields(name) {
  return (await gopass(name)).fields
}

const ENV_FIELD_NAME = /^[A-Z0-9_]+$/;
const SHELL_VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isExportableField(name) {
  return ENV_FIELD_NAME.test(name) && /[A-Z]/.test(name);
}

function powerShellQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * Render gopass fields as shell assignments for `eval`.
 * @param {{ password: string|null, fields: Map<string, string> }} entry
 * @param {"posix"|"powershell"} [shell] Target shell syntax.
 */
export function gopassToEnv({ password, fields }, shell = "posix") {
  const powerShell = shell === "powershell";
  const prefix = powerShell ? "$env:" : "";
  const quote = powerShell ? powerShellQuote : posixQuote;
  const lines = [];
  const exportAs = fields.get("export_as")?.trim();
  if (exportAs) {
    if (!SHELL_VARIABLE_NAME.test(exportAs)) {
      throw new Error(`Invalid export_as name: ${JSON.stringify(exportAs)}`);
    }
    lines.push(`${prefix}${exportAs}=${quote(password ?? "")}`);
  }
  for (const [key, value] of fields) {
    if (key === "export_as") continue;
    if (isExportableField(key)) {
      lines.push(`${prefix}${key}=${quote(value)}`);
    }
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

#!/usr/bin/env bun
/**
 * Send a message to one or more Grok Bots through the webhook inbox.
 * Credentials come from the environment or Bun secrets (seed them with `bun run ev-secrets`
 * from the gopass entries under key/grok-bot).
 */
import { parseArgs as parseArgsUtil } from "node:util";
import { readStdin } from "./lib/io.js";
import { setMiseEnv } from "./lib/mise.js";
import { resolveSecret } from "./lib/secrets.js";

/** gopass entry basename of the shared inbox that routes by recipient name. */
export const DEFAULT_BOT_KEY = "webhook-inbox";
export const CREDENTIALS_ENTRY = `key/grok-bot/${DEFAULT_BOT_KEY}`;
export const GROKBOT_ENTRY_PREFIX = "key/grok-bot";

const ENDPOINT_ENV_VARS = ["GROK_BOT_WEBHOOK_URL", "GROK_BOT_WEBHOOK_ENDPOINT"];
const TOKEN_ENV_VARS = ["GROK_BOT_WEBHOOK_TOKEN"];

export function envNamesForBot(botKey = DEFAULT_BOT_KEY) {
  const key = botKey.toLowerCase();
  if (key === DEFAULT_BOT_KEY) {
    return { endpoints: ENDPOINT_ENV_VARS, token: TOKEN_ENV_VARS[0] };
  }
  const suffix = key.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_");
  return {
    endpoints: [`GROK_BOT_${suffix}_WEBHOOK_URL`, `GROK_BOT_${suffix}_WEBHOOK_ENDPOINT`],
    token: `GROK_BOT_${suffix}_WEBHOOK_TOKEN`,
  };
}

/**
 * Bun secret names holding a bot's webhook. The default inbox keeps the unprefixed names;
 * every other bot is keyed by its gopass entry basename (e.g. herdr).
 */
export function secretNamesForBot(botKey = DEFAULT_BOT_KEY) {
  const key = botKey.toLowerCase();
  const prefix = key === DEFAULT_BOT_KEY ? "grokbot" : `grokbot-${key}`;
  return { endpoint: `${prefix}-webhook-url`, token: `${prefix}-webhook-token` };
}

/** Bot key for a gopass entry path: the entry file basename, e.g. key/grok-bot/herdr -> herdr. */
export function botKeyFromEntry(entry) {
  return entry.slice(entry.lastIndexOf("/") + 1).toLowerCase();
}

/** Bun secret holding the JSON list of bot keys seeded by ev-secrets, for pruning and clearing. */
export const BOT_INDEX_SECRET = "grokbot-bots";

export const ENDPOINT_SECRET = secretNamesForBot().endpoint;
export const TOKEN_SECRET = secretNamesForBot().token;

const USAGE = `Usage: grokbot-send [options] [message...]

Send a message through the Grok Bot webhook. With no message arguments, read it from stdin.

Options:
  -t, --to <bots>       Recipients, comma-separated or repeated. A recipient with its own
                        stored webhook is sent there directly; others go to the default inbox
  -f, --from <name>     Sender name (default: GROK_BOT_FROM, USER/USERNAME, or grokbot-send)
  --set-mise-env [bot]  Write the effective environment variables to mise.local.toml
                        (default bot: ${DEFAULT_BOT_KEY})
  -h, --help            Show this help

Environment:
  GROK_BOT_WEBHOOK_URL       Default inbox webhook URL (falls back to Bun secrets)
  GROK_BOT_WEBHOOK_ENDPOINT  Same as GROK_BOT_WEBHOOK_URL
  GROK_BOT_WEBHOOK_TOKEN     Default inbox bearer token (falls back to Bun secrets)
  GROK_BOT_<BOT>_WEBHOOK_URL    Direct webhook URL for <BOT>
  GROK_BOT_<BOT>_WEBHOOK_TOKEN  Direct webhook bearer token for <BOT>
  GROK_BOT_FROM              Default sender name

Bun secrets:
  ${ENDPOINT_SECRET}, ${TOKEN_SECRET}
      Default inbox, seeded from ${CREDENTIALS_ENTRY}
  ${secretNamesForBot("<bot>").endpoint}, ${secretNamesForBot("<bot>").token}
      Direct webhook for <bot>, seeded from key/grok-bot/<bot>
`;

function normalizeSetMiseEnv(argv) {
  const normalized = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--set-mise-env") {
      const next = argv[i + 1];
      if (next != null && !next.startsWith("-")) {
        normalized.push(`${arg}=${argv[++i]}`);
      } else {
        normalized.push(`${arg}=${DEFAULT_BOT_KEY}`);
      }
      continue;
    }
    normalized.push(arg);
  }
  return normalized;
}

export function parseArgs(argv) {
  const { values, positionals } = parseArgsUtil({
    args: normalizeSetMiseEnv(argv),
    allowPositionals: true,
    options: {
      from: { type: "string", short: "f" },
      help: { type: "boolean", short: "h" },
      "set-mise-env": { type: "string" },
      to: { type: "string", short: "t", multiple: true },
    },
  });
  if (values.help) return { help: true };

  const to = (values.to ?? [])
    .flatMap(value => value.split(","))
    .map(value => value.trim())
    .filter(Boolean);
  return {
    from: values.from,
    help: false,
    messageParts: positionals,
    setMiseEnv: values["set-mise-env"] ?? null,
    to,
  };
}

export async function getBotCredentials(botKey = DEFAULT_BOT_KEY, env = process.env, options = {}) {
  const key = botKey.toLowerCase();
  const { endpoint, token } = secretNamesForBot(key);
  const envNames = envNamesForBot(key);
  const resolveOptions = { env, ...options };
  const entry = key === DEFAULT_BOT_KEY ? CREDENTIALS_ENTRY : `${GROKBOT_ENTRY_PREFIX}/${key}`;
  const endpointValue = await resolveWebhookSecret(endpoint, envNames.endpoints, resolveOptions, entry);
  const tokenValue = await resolveWebhookSecret(token, [envNames.token], resolveOptions, entry);
  return { endpoint: endpointValue.trim(), token: tokenValue.trim() };
}

export async function getCredentials(env = process.env, options = {}) {
  return await getBotCredentials(DEFAULT_BOT_KEY, env, options);
}

/**
 * Credentials for a named bot, or null when it has no webhook of its own.
 * Never prompts, so an unknown recipient falls back to the default inbox.
 */
export async function findBotCredentials(botKey, options = {}) {
  const key = botKey.toLowerCase();
  const { endpoint, token } = secretNamesForBot(key);
  const envNames = envNamesForBot(key);
  const resolveOptions = { ...options, isTTY: false };
  const [endpointValue, tokenValue] = await Promise.all([
    readStoredSecret(endpoint, envNames.endpoints, resolveOptions),
    readStoredSecret(token, [envNames.token], resolveOptions),
  ]);
  return endpointValue && tokenValue ? { endpoint: endpointValue, token: tokenValue } : null;
}

/**
 * Split recipients into one send per destination webhook, preserving first-seen order.
 * Recipients with their own secrets are grouped by bot; the rest share the default inbox.
 */
export async function resolveRoutes(targets, options = {}) {
  const groups = new Map();
  const lookups = new Map();
  for (const target of targets) {
    const botKey = target.toLowerCase();
    let credentials = null;
    if (botKey !== DEFAULT_BOT_KEY) {
      if (!lookups.has(botKey)) lookups.set(botKey, await findBotCredentials(botKey, options));
      credentials = lookups.get(botKey);
    }
    const groupKey = credentials ? botKey : DEFAULT_BOT_KEY;
    let group = groups.get(groupKey);
    if (!group) groups.set(groupKey, group = { credentials, to: [] });
    group.to.push(target);
  }
  if (!groups.size) groups.set(DEFAULT_BOT_KEY, { credentials: null, to: [] });
  return [...groups.values()];
}

async function readStoredSecret(secretName, envVarNames, options) {
  try {
    return (await resolveSecret(secretName, envVarNames, options)).trim();
  } catch (error) {
    if (error?.message?.startsWith(`Missing secret "${secretName}"`)) return null;
    throw error;
  }
}

async function resolveWebhookSecret(secretName, envVarNames, options, entry) {
  try {
    return await resolveSecret(secretName, envVarNames, options);
  } catch (error) {
    if (!error?.message?.startsWith(`Missing secret "${secretName}"`)) throw error;
    throw new Error(
      `${error.message}\nRun \`bun run ev-secrets\` to seed it from gopass entry ${entry}`,
    );
  }
}

export async function send(payload, { endpoint, token }, fetchImpl = fetch) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const text = (await response.text()).trim();
    throw new Error(`Grok Bot webhook error: ${response.status}${text ? ` ${text}` : ""}`);
  }
}

export async function run(argv, {
  env = process.env,
  fetchImpl = fetch,
  output = process.stdout,
  readInput = readStdin,
  miseSet = setMiseEnv,
  secretOptions = {},
} = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    await output.write(USAGE);
    return;
  }
  if (args.setMiseEnv != null) {
    const botKey = args.setMiseEnv || DEFAULT_BOT_KEY;
    const credentials = await getBotCredentials(botKey, env, secretOptions);
    const names = envNamesForBot(botKey);
    await miseSet({
      [names.endpoints[0]]: credentials.endpoint,
      [names.token]: credentials.token,
    });
    return;
  }
  const message = (args.messageParts.length ? args.messageParts.join(" ") : await readInput()).trim();
  if (!message) throw new Error("Message is empty; pass it as arguments or pipe it on stdin");
  const from = (args.from ?? env.GROK_BOT_FROM ?? env.USER ?? env.USERNAME ?? "grokbot-send").trim();
  if (!from) throw new Error("Sender name cannot be empty");
  const routes = await resolveRoutes(args.to, { env, ...secretOptions });
  const delivered = [];
  const failures = [];
  for (const route of routes) {
    const target = route.to.length ? route.to.join(", ") : "default inbox";
    try {
      const credentials = route.credentials ?? await getCredentials(env, secretOptions);
      await send({ from, to: route.to, message }, credentials, fetchImpl);
      delivered.push(target);
    } catch (error) {
      failures.push(`${target}: ${error.message ?? error}`);
    }
  }
  if (!failures.length) return;
  const lines = failures;
  if (delivered.length) lines.unshift(`already sent to ${delivered.join(", ")}`);
  throw new Error(lines.join("\n"));
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  await run(argv, deps);
}

if (import.meta.main || Bun.isStandaloneExecutable) main().catch(error => {
  console.error(`grokbot-send: ${error.message ?? error}`);
  process.exitCode = 1;
});

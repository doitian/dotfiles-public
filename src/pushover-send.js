#!/usr/bin/env bun
/**
 * Send a Pushover notification. Credentials from env or Bun secrets (getSecret).
 * Port of default/bin/pushover-send.
 */
import {
  DEFAULT_PUSHOVER_APP,
  getPushoverCredentials,
  pushoverEnvNames,
} from "./lib/secrets.js";
import { setMiseEnv } from "./lib/mise.js";
import { send } from "./lib/pushover.js";

export const USAGE = `Usage: pushover-send [options] [message...]
       pushover-send -d key=value...
       pushover-send --set-mise-env [app]

Send a Pushover notification.

Options:
  -d <key=value>         Form field (repeatable), e.g. -d message=hello
  --set-mise-env [app]   Write the effective environment variables to mise.local.toml
                         (default app: ${DEFAULT_PUSHOVER_APP})
  -h, --help             Show this help
`;

/**
 * Parse curl-style -d "key=value" or -d key=value from args into a form object.
 */
function parseFormArgs(args) {
  const form = /** @type {Record<string, string>} */ ({});
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-d" && args[i + 1] != null) {
      const part = args[++i];
      const eq = part.indexOf("=");
      if (eq !== -1) {
        const k = part.slice(0, eq).trim();
        let v = part.slice(eq + 1).trim();
        if (
          (v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("'") && v.endsWith("'"))
        )
          v = v.slice(1, -1);
        form[k] = v;
      }
    }
  }
  return form;
}

export function parseArgs(argv) {
  const rest = [];
  let setMiseEnv = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "-d" && argv[i + 1] != null) {
      rest.push(arg, argv[++i]);
      continue;
    }
    if (arg === "--set-mise-env") {
      const next = argv[i + 1];
      const value = next != null && !next.startsWith("-") ? argv[++i] : "";
      setMiseEnv = value || DEFAULT_PUSHOVER_APP;
      continue;
    }
    if (arg.startsWith("--set-mise-env=")) {
      setMiseEnv = arg.slice("--set-mise-env=".length) || DEFAULT_PUSHOVER_APP;
      continue;
    }
    rest.push(arg);
  }
  if (setMiseEnv != null) return { help: false, setMiseEnv };
  const form =
    rest.length === 0 || rest[0]?.startsWith("-")
      ? parseFormArgs(rest)
      : { message: rest.join(" ") };
  return { help: false, setMiseEnv: null, form };
}

export async function run(argv, {
  env = process.env,
  output = process.stdout,
  sendImpl = send,
  miseSet = setMiseEnv,
  secretOptions = {},
} = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    await output.write(USAGE);
    return;
  }
  const resolveOptions = { env, ...secretOptions };
  if (args.setMiseEnv != null) {
    const { userKey, appToken } = await getPushoverCredentials(args.setMiseEnv, resolveOptions);
    const names = pushoverEnvNames(args.setMiseEnv);
    await miseSet({
      [names.userKey]: userKey,
      [names.appToken]: appToken,
    });
    return;
  }
  const creds = await getPushoverCredentials(DEFAULT_PUSHOVER_APP, resolveOptions);
  await sendImpl(args.form, creds);
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  await run(argv, deps);
}

if (import.meta.main || Bun.isStandaloneExecutable) main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

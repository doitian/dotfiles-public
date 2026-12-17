#!/usr/bin/env bun
/**
 * Run a command and send a Pushover notification with result and duration.
 * Port of default/bin/pushover-exec.
 */
import {
  DEFAULT_PUSHOVER_APP,
  getPushoverCredentials,
  pushoverEnvNames,
} from "./lib/secrets.js";
import { setMiseEnv } from "./lib/mise.js";
import { send } from "./lib/pushover.js";

export const USAGE = `Usage: pushover-exec [options] <command> [args...]

Run a command and send a Pushover notification with its result and duration.

Options:
  --set-mise-env [app]   Write the effective environment variables to mise.local.toml
                         (default app: ${DEFAULT_PUSHOVER_APP})
  -h, --help             Show this help
`;

async function runCommand(argv) {
  const proc = Bun.spawn(argv, {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return await proc.exited;
}

export function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds / 60) % 60);
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseArgs(argv) {
  const first = argv[0];
  if (first === "-h" || first === "--help") return { help: true };
  if (first === "--set-mise-env") {
    const next = argv[1];
    const value = next != null && !next.startsWith("-") ? next : "";
    return { help: false, setMiseEnv: value || DEFAULT_PUSHOVER_APP };
  }
  if (first?.startsWith("--set-mise-env=")) {
    return {
      help: false,
      setMiseEnv: first.slice("--set-mise-env=".length) || DEFAULT_PUSHOVER_APP,
    };
  }
  return { help: false, setMiseEnv: null, argv };
}

export async function run(argv, {
  env = process.env,
  output = process.stdout,
  runCommandImpl = runCommand,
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
  if (args.argv.length === 0) {
    throw new Error("Usage: pushover-exec <command> [args...]");
  }

  const stime = Date.now();
  const exitCode = await runCommandImpl(args.argv);
  const etime = Date.now();
  const dtSec = Math.floor((etime - stime) / 1000);
  const times = formatDuration(dtSec);
  const host = env.HOST || env.HOSTNAME || "";
  const hostSuffix = host ? ` on ${host}` : "";

  const creds = await getPushoverCredentials(DEFAULT_PUSHOVER_APP, resolveOptions);
  const title = `exec ${args.argv.join(" ")}`;
  if (exitCode === 0) {
    await sendImpl({ title, message: `Succeeded${hostSuffix} in ${times}` }, creds);
  } else {
    await sendImpl(
      { title, message: `Failed${hostSuffix} in ${times}`, priority: "1" },
      creds,
    );
  }
  return exitCode;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const exitCode = await run(argv, deps);
  if (exitCode != null) process.exitCode = exitCode;
}

if (import.meta.main || Bun.isStandaloneExecutable) main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

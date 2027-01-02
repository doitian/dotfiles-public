#!/usr/bin/env bun
import { $ } from "bun";
import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensureGpgTty } from "./lib/env.js";
import { exists } from "./lib/fs.js";

const USAGE = `Usage: awake [options]

Keep this machine awake and keep the YubiKey, gpg-agent and its SSH agent
unlocked while running. On startup and periodically it signs test data with the
YubiKey card key and git signing key, and performs an SSH agent sign/verify
with every gpg-agent SSH key. While running, gpg-agent's max cache TTLs are
temporarily extended (with a backup of gpg-agent.conf restored on exit) and
gpg-agent is restarted. The running gpg-agent is left alone on exit so unlocked
keys remain cached until the agent next restarts.

Options:
  -i, --interval SECONDS  Refresh interval (default: half the shortest gpg-agent TTL)
  -d, --duration SECONDS  Stop after this many seconds (default: run until Ctrl-C)
      --no-auth           Only prevent sleep, without unlocking gpg/YubiKey/SSH
  -h, --help              Show this help`;

const DEFAULT_INTERVAL_SECONDS = 300;
export const EXTENDED_CACHE_TTL_SECONDS = 315_360_000;

export function extendGpgAgentConfig(text, ttl = EXTENDED_CACHE_TTL_SECONDS) {
  const kept = text
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*(?:default-cache-ttl|default-cache-ttl-ssh|max-cache-ttl|max-cache-ttl-ssh)(?:\s|$)/.test(
          line,
        ),
    );
  while (kept.length > 0 && kept.at(-1).trim() === "") kept.pop();
  const prefix = kept.length > 0 ? `${kept.join("\n")}\n` : "";
  return `${prefix}default-cache-ttl ${ttl}\ndefault-cache-ttl-ssh ${ttl}\nmax-cache-ttl ${ttl}\nmax-cache-ttl-ssh ${ttl}\n`;
}

function gpgAgentConfigPaths(env = process.env) {
  const dir = env.GNUPGHOME ? resolve(env.GNUPGHOME) : join(homedir(), ".gnupg");
  const configPath = join(dir, "gpg-agent.conf");
  return { configPath, backupPath: `${configPath}.awake-backup` };
}

function prepareGpgAgentConfig() {
  const { configPath, backupPath } = gpgAgentConfigPaths();
  const hadBackup = existsSync(backupPath);
  let original = null;
  if (hadBackup) {
    original = readFileSync(backupPath, "utf8");
  } else if (existsSync(configPath)) {
    original = readFileSync(configPath, "utf8");
    const mode = statSync(configPath).mode & 0o777;
    writeFileSync(backupPath, original, { mode });
    chmodSync(backupPath, mode);
  }
  const current = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const updated = extendGpgAgentConfig(current);
  if (updated === current) {
    return { configPath, backupPath, original, hadConfig: original !== null, changed: hadBackup };
  }
  const mode = existsSync(configPath) ? statSync(configPath).mode & 0o777 : 0o600;
  writeFileSync(configPath, updated, { mode });
  chmodSync(configPath, mode);
  return {
    configPath,
    backupPath,
    original,
    hadConfig: original !== null || hadBackup,
    changed: true,
  };
}

function acquireGpgAgentConfigLock() {
  const { configPath } = gpgAgentConfigPaths();
  const lockPath = `${configPath}.awake-lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      return lockPath;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let pid = NaN;
      try {
        pid = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
      } catch { }
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (killError) {
          alive = killError.code === "EPERM";
        }
      }
      if (alive) throw new Error(`another awake is already running (pid ${pid})`);
      try {
        unlinkSync(lockPath);
      } catch { }
    }
  }
  throw new Error("could not acquire the awake config lock");
}

function releaseGpgAgentConfigLockSync(lockPath) {
  if (!lockPath) return;
  try {
    unlinkSync(lockPath);
  } catch { }
}

function restoreGpgAgentConfigSync(state) {
  if (!state || !state.changed) return;
  try {
    if (state.hadConfig) {
      const mode = existsSync(state.configPath) ? statSync(state.configPath).mode & 0o777 : 0o600;
      writeFileSync(state.configPath, state.original ?? "", { mode });
      chmodSync(state.configPath, mode);
    } else if (existsSync(state.configPath)) {
      unlinkSync(state.configPath);
    }
    if (existsSync(state.backupPath)) unlinkSync(state.backupPath);
  } catch (error) {
    console.error(`awake: could not restore ${state.configPath}: ${error.message ?? error}`);
  }
}

export function parseArgs(argv) {
  const options = {
    interval: null,
    duration: null,
    noAuth: false,
    help: false,
  };
  const requireNumber = (flag, value, { allowZero = false } = {}) => {
    if (value === undefined) throw new Error(`${flag} requires a value`);
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
      throw new Error(`${flag} must be a ${allowZero ? "non-negative" : "positive"} number`);
    }
    return parsed;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "--no-auth") {
      options.noAuth = true;
    } else if (arg === "-i" || arg === "--interval") {
      options.interval = requireNumber(arg, argv[++i]);
    } else if (arg.startsWith("--interval=")) {
      options.interval = requireNumber("--interval", arg.slice("--interval=".length));
    } else if (arg === "-d" || arg === "-t" || arg === "--duration" || arg === "--timeout") {
      options.duration = requireNumber(arg, argv[++i], { allowZero: true });
    } else if (arg.startsWith("--duration=")) {
      options.duration = requireNumber("--duration", arg.slice("--duration=".length), {
        allowZero: true,
      });
    } else if (arg.startsWith("--timeout=")) {
      options.duration = requireNumber("--timeout", arg.slice("--timeout=".length), {
        allowZero: true,
      });
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

export function inhibitorCommand(platform) {
  if (platform === "darwin") {
    return { command: "caffeinate", args: ["-d", "-i", "-m", "-s"] };
  }
  if (platform === "linux") {
    return {
      command: "systemd-inhibit",
      args: [
        "--what=idle:sleep",
        "--who=awake",
        "--why=Keep YubiKey, gpg-agent and its SSH agent unlocked",
        "--mode=block",
        "sleep",
        "infinity",
      ],
    };
  }
  throw new Error(`unsupported platform: ${platform}`);
}

export function parseCardStatus(text) {
  const result = { signature: "", encryption: "", authentication: "" };
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("fpr:")) continue;
    const fields = line.split(":");
    result.signature = fields[1] ?? "";
    result.encryption = fields[2] ?? "";
    result.authentication = fields[3] ?? "";
    return result;
  }

  const fingerprint = (label) => {
    const match = text.match(new RegExp(`^${label}\\s*\\.*:\\s*([0-9A-Fa-f ]+)`, "m"));
    return match ? match[1].replaceAll(" ", "") : "";
  };
  result.signature = fingerprint("Signature key");
  result.encryption = fingerprint("Encryption key");
  result.authentication = fingerprint("Authentication key");
  return result;
}

export function parseCardSerial(text) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("Reader:")) continue;
    const fields = line.split(":");
    for (let i = 0; i < fields.length - 1; i++) {
      if (fields[i] === "AID" && fields[i + 1]) return fields[i + 1];
    }
  }
  const match = text.match(/^Application ID\s+\.+:\s*([0-9A-Fa-f]+)/m);
  return match ? match[1] : "";
}

export function parseGpgAgentCacheTtl(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const fields = line.split(":");
    const name = fields[0];
    if (
      name !== "default-cache-ttl" &&
      name !== "default-cache-ttl-ssh" &&
      name !== "max-cache-ttl" &&
      name !== "max-cache-ttl-ssh"
    ) {
      continue;
    }
    const currentText = (fields[9] ?? "").trim();
    const defaultText = (fields[7] ?? "").trim();
    const current = currentText === "" ? NaN : Number(currentText);
    const fallback = defaultText === "" ? NaN : Number(defaultText);
    const value = Number.isFinite(current) && current > 0
      ? current
      : Number.isFinite(fallback) && fallback > 0
        ? fallback
        : null;
    values[name] = value;
  }
  return {
    gpgTtl: values["default-cache-ttl"] ?? null,
    sshTtl: values["default-cache-ttl-ssh"] ?? null,
    gpgMaxTtl: values["max-cache-ttl"] ?? null,
    sshMaxTtl: values["max-cache-ttl-ssh"] ?? null,
  };
}

export function keepaliveSeconds({ gpgTtl = null, sshTtl = null, override = null } = {}) {
  if (override != null) return override;
  const ttls = [gpgTtl, sshTtl].filter((ttl) => Number.isFinite(ttl) && ttl > 0);
  if (ttls.length === 0) return DEFAULT_INTERVAL_SECONDS;
  return Math.min(DEFAULT_INTERVAL_SECONDS, Math.max(5, Math.floor(Math.min(...ttls) / 2)));
}

export function signArgs(key) {
  return ["--yes", "--pinentry-mode", "ask", "--local-user", key, "--detach-sign", "--output", "/dev/null"];
}

export function parseSshKeys(output) {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const REFRESH_TIMEOUT_MS = 60_000;

function childEnv(extra = {}) {
  return { ...process.env, ...extra };
}

function requireTool(name) {
  const path = Bun.which(name);
  if (!path) throw new Error(`${name} not found on PATH`);
  return path;
}

function shortKey(key) {
  const compact = String(key).replace(/\s+/g, "").toUpperCase();
  return compact.length > 16 ? compact.slice(-16) : compact;
}

function sameKey(a, b) {
  if (!a || !b) return false;
  const left = String(a).replace(/^0x/i, "").toUpperCase();
  const right = String(b).replace(/^0x/i, "").toUpperCase();
  return left.endsWith(right) || right.endsWith(left);
}

function unescapeGpgconfPath(path) {
  return path.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

async function startInhibitor(platform) {
  const { command, args } = inhibitorCommand(platform);
  const bin = Bun.which(command);
  if (!bin) throw new Error(`${command} not found on PATH`);

  const child = Bun.spawn([bin, ...args], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "inherit",
    detached: true,
  });
  const state = { child, stopped: false };
  const earlyExit = await Promise.race([
    child.exited.then((code) => ({ code })),
    Bun.sleep(150).then(() => null),
  ]);
  if (earlyExit) {
    state.stopped = true;
    throw new Error(
      `${command} exited immediately${earlyExit.code != null ? ` (code ${earlyExit.code})` : ""}`,
    );
  }
  return state;
}

function killInhibitorGroup(state, signal) {
  try {
    process.kill(-state.child.pid, signal);
  } catch { }
  try {
    state.child.kill(signal);
  } catch { }
}

function stopInhibitorSync(state) {
  if (!state || state.stopped) return;
  state.stopped = true;
  killInhibitorGroup(state, "SIGTERM");
}

async function stopInhibitor(state) {
  if (!state || state.stopped) return;
  state.stopped = true;
  killInhibitorGroup(state, "SIGTERM");
  await Promise.race([state.child.exited, Bun.sleep(500)]);
  killInhibitorGroup(state, "SIGKILL");
}

function installSignalHandlers(cleanup) {
  const handlers = [];
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ]) {
    const handler = () => {
      cleanup();
      process.exit(code);
    };
    process.once(signal, handler);
    handlers.push([signal, handler]);
  }
  return handlers;
}

function removeSignalHandlers(handlers) {
  for (const [signal, handler] of handlers) process.off(signal, handler);
}

async function ensureGpgAgent(env) {
  const gpgconf = requireTool("gpgconf");
  await $`${gpgconf} --launch gpg-agent`.env(env).quiet().nothrow();
  if (Bun.which("gpg-connect-agent")) {
    await $`gpg-connect-agent UPDATESTARTUPTTY /bye`.env(env).quiet().nothrow();
  }
  return gpgconf;
}

async function gpgAgentPid(env, gpgConnect = requireTool("gpg-connect-agent")) {
  const getPid = "GETINFO pid";
  const result = await $`${gpgConnect} --no-autostart ${getPid} /bye`
    .env(env)
    .quiet()
    .nothrow();
  const match = result.text().match(/^D\s+(\d+)/m);
  return match ? match[1] : null;
}

async function restartGpgAgent(env) {
  const gpgconf = requireTool("gpgconf");
  const gpgConnect = requireTool("gpg-connect-agent");
  await $`${gpgconf} --kill gpg-agent`.env(env).quiet().nothrow();
  await $`${gpgConnect} --no-autostart KILLAGENT /bye`.env(env).quiet().nothrow();
  if (process.platform === "linux" && Bun.which("systemctl")) {
    const pattern = "gpg-agent*.socket";
    const listed = await $`systemctl --user list-unit-files ${pattern} --no-legend`
      .env(env)
      .quiet()
      .nothrow();
    const units =
      listed.exitCode === 0
        ? listed
          .text()
          .split(/\r?\n/)
          .map((line) => line.trim().split(/\s+/)[0])
          .filter(Boolean)
        : [];
    if (units.length > 0) {
      await $`systemctl --user stop ${[...units, "gpg-agent.service"]}`
        .env(env)
        .quiet()
        .nothrow();
      await $`systemctl --user reset-failed gpg-agent.service`.env(env).quiet().nothrow();
      for (const unit of units) {
        const enabled = await $`systemctl --user is-enabled --quiet ${unit}`
          .env(env)
          .quiet()
          .nothrow();
        if (enabled.exitCode === 0) {
          await $`systemctl --user start ${unit}`.env(env).quiet().nothrow();
        }
      }
    }
  }
  let stopped = false;
  for (let i = 0; i < 30; i++) {
    if (!(await gpgAgentPid(env, gpgConnect))) {
      stopped = true;
      break;
    }
    await Bun.sleep(100);
  }
  if (!stopped) throw new Error("could not stop gpg-agent before restarting it");
  await $`${gpgconf} --launch gpg-agent`.env(env).quiet().nothrow();
  await $`${gpgConnect} /bye`.env(env).quiet().nothrow();
  for (let i = 0; i < 30; i++) {
    if (await gpgAgentPid(env, gpgConnect)) return;
    await Bun.sleep(100);
  }
  throw new Error("could not restart gpg-agent after extending its cache TTL");
}

async function readCardStatus(env) {
  const gpg = requireTool("gpg");
  const gpgconf = requireTool("gpgconf");
  let result = await $`${gpg} --card-status --with-colons`.env(env).quiet().nothrow();
  if (result.exitCode !== 0 && process.platform === "darwin" && Bun.which("usbreset-yubikey")) {
    // macOS sometimes loses the YubiKey CCID slot until the USB device re-enumerates.
    await $`usbreset-yubikey`.env(env).quiet().nothrow();
    await $`${gpgconf} --kill scdaemon`.env(env).quiet().nothrow();
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(100);
      result = await $`${gpg} --card-status --with-colons`.env(env).quiet().nothrow();
      if (result.exitCode === 0) break;
    }
  }
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new Error(`YubiKey not detected (gpg --card-status failed)${stderr ? `: ${stderr}` : ""}`);
  }
  const output = result.text();
  const card = parseCardStatus(output);
  if (!card.signature) throw new Error("YubiKey OpenPGP signature key is not configured");
  const serial = parseCardSerial(output);
  if (!serial) throw new Error("YubiKey OpenPGP serial number not found");
  return { gpg, card, serial };
}

async function checkCardPin(gpgConnect, serial, env, { timeoutMs = null } = {}) {
  const result = await runCommand([gpgConnect, `SCD CHECKPIN ${serial}`, "/bye"], {
    env,
    timeoutMs,
  });
  if (result.timedOut) {
    throw new Error(
      `YubiKey PIN prompt timed out after ${Math.round(timeoutMs / 1000)}s; PIN was not entered`,
    );
  }
  const output = `${result.stdout}${result.stderr}`.trim();
  if (result.exitCode !== 0 || /\bERR\b/.test(output)) {
    throw new Error(`YubiKey PIN check failed${output ? `: ${output}` : ""}`);
  }
}

async function getGitConfig(env, key) {
  if (!Bun.which("git")) return "";
  const result = await $`git config --get ${key}`.env(env).quiet().nothrow();
  return result.exitCode === 0 ? result.text().trim() : "";
}

async function resolveGitSignProgram(env) {
  const configured = await getGitConfig(env, "gpg.program");
  const name = configured || "gpg";
  return Bun.which(name) || name;
}

async function runCommand(argv, { env, stdin, timeoutMs = null } = {}) {
  const proc = Bun.spawn(argv, {
    env,
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  let timer = null;
  let killTimer = null;
  if (timeoutMs != null) {
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGTERM");
      killTimer = setTimeout(() => proc.kill("SIGKILL"), 1000);
    }, timeoutMs);
  }
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  clearTimeout(timer);
  clearTimeout(killTimer);
  return { exitCode, stdout, stderr, timedOut };
}

async function signWith(program, key, env, { timeoutMs = null } = {}) {
  const result = await runCommand([program, ...signArgs(key)], {
    env,
    stdin: Buffer.from("awake\n"),
    timeoutMs,
  });
  if (result.timedOut) {
    throw new Error(
      `gpg signing timed out for ${key} after ${Math.round(timeoutMs / 1000)}s; PIN/passphrase or touch prompt was not answered`,
    );
  }
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    throw new Error(`gpg signing failed for ${key}${stderr ? `: ${stderr}` : ""}`);
  }
}

async function resolveSshSocket(env, gpgconf) {
  const listed = await $`${gpgconf} --list-dirs agent-ssh-socket`.env(env).quiet().nothrow();
  const socket = listed.exitCode === 0 ? unescapeGpgconfPath(listed.text().trim()) : "";
  if (!socket) throw new Error("gpgconf did not report an agent-ssh-socket");
  for (let i = 0; i < 30; i++) {
    if (await exists(socket)) return socket;
    if (i === 0 || i === 10) {
      await $`${gpgconf} --launch gpg-agent`.env(env).quiet().nothrow();
    }
    await Bun.sleep(100);
  }
  throw new Error(`gpg-agent SSH socket not found at ${socket} (enable-ssh-support required)`);
}

async function publishSshSocket(socket) {
  process.env.SSH_AUTH_SOCK = socket;
  const env = childEnv({ SSH_AUTH_SOCK: socket });
  if (process.platform === "linux") {
    if (Bun.which("systemctl")) {
      await $`systemctl --user import-environment SSH_AUTH_SOCK`.env(env).quiet().nothrow();
    }
    if (Bun.which("dbus-update-activation-environment")) {
      await $`dbus-update-activation-environment --systemd SSH_AUTH_SOCK`.env(env).quiet().nothrow();
    }
  } else if (process.platform === "darwin" && Bun.which("launchctl")) {
    await $`launchctl setenv SSH_AUTH_SOCK ${socket}`.env(env).quiet().nothrow();
  }
}

async function listSshKeys(sshAdd, env) {
  const result = await $`${sshAdd} -L`.env(env).quiet().nothrow();
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new Error(`gpg-agent SSH keys unavailable${stderr ? `: ${stderr}` : ""}`);
  }
  const keys = parseSshKeys(result.text());
  if (keys.length === 0) throw new Error("gpg-agent has no SSH keys loaded");
  return keys;
}

async function testSshKeys(sshAdd, keys, env, { timeoutMs = null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "awake-ssh-"));
  try {
    for (let i = 0; i < keys.length; i++) {
      const file = join(dir, `key-${i}.pub`);
      await Bun.write(file, `${keys[i]}\n`);
      const result = await runCommand([sshAdd, "-T", file], { env, timeoutMs });
      if (result.timedOut) {
        throw new Error(
          `SSH key test timed out after ${Math.round(timeoutMs / 1000)}s; PIN/touch prompt was not answered`,
        );
      }
      if (result.exitCode !== 0) {
        const stderr = result.stderr.trim();
        throw new Error(`SSH key test failed${stderr ? `: ${stderr}` : ""}`);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function unlockAll({ log = () => { }, timeoutMs = null } = {}) {
  ensureGpgTty();
  const env = childEnv();
  const gpgconf = await ensureGpgAgent(env);
  const gpgConnect = requireTool("gpg-connect-agent");
  const { gpg, card, serial } = await readCardStatus(env);

  log("awake: unlocking YubiKey and gpg keys");
  await checkCardPin(gpgConnect, serial, env, { timeoutMs });
  await signWith(gpg, card.signature, env, { timeoutMs });

  const gitKey = await getGitConfig(env, "user.signingkey");
  if (gitKey && !sameKey(gitKey, card.signature)) {
    await signWith(await resolveGitSignProgram(env), gitKey, env, { timeoutMs });
  }

  const socket = await resolveSshSocket(env, gpgconf);
  await publishSshSocket(socket);
  const sshEnv = childEnv({ SSH_AUTH_SOCK: socket });
  const sshAdd = requireTool("ssh-add");
  const sshKeys = await listSshKeys(sshAdd, sshEnv);
  log("awake: unlocking gpg-agent SSH keys");
  await testSshKeys(sshAdd, sshKeys, sshEnv, { timeoutMs });

  return { card, gitKey, socket, sshKeys };
}

async function readGpgAgentTtl() {
  const gpgconf = requireTool("gpgconf");
  const result = await $`${gpgconf} --list-options gpg-agent`.env(childEnv()).quiet().nothrow();
  if (result.exitCode !== 0) return {};
  return parseGpgAgentCacheTtl(result.text());
}

async function resolveIntervalSeconds(options, ttl) {
  if (options.interval != null) {
    const shortest = [ttl.gpgTtl, ttl.sshTtl].filter((value) => Number.isFinite(value) && value > 0);
    if (shortest.length && options.interval >= Math.min(...shortest)) {
      console.error(
        `awake: warning: --interval ${options.interval}s is not shorter than the gpg-agent cache TTL ${Math.min(...shortest)}s; keys may expire between refreshes`,
      );
    }
    return options.interval;
  }
  return keepaliveSeconds(ttl);
}

function formatSeconds(seconds) {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

async function keepAliveLoop({ intervalMs, durationSec, refresh }) {
  const end = durationSec == null ? Infinity : Date.now() + durationSec * 1000;
  while (true) {
    const remaining = end - Date.now();
    if (remaining <= 0) return;
    await Bun.sleep(Math.min(intervalMs, remaining));
    if (Date.now() >= end) return;
    try {
      await refresh();
    } catch (error) {
      console.error(`awake: unlock refresh failed: ${error.message ?? error}`);
    }
  }
}

export async function run(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const initialSshSock = process.env.SSH_AUTH_SOCK;
  const inhibitor = await startInhibitor(process.platform);
  let gpgConfig = null;
  let gpgLock = null;
  const cleanupSync = () => {
    stopInhibitorSync(inhibitor);
    restoreGpgAgentConfigSync(gpgConfig);
    releaseGpgAgentConfigLockSync(gpgLock);
  };
  const handlers = installSignalHandlers(cleanupSync);
  try {
    if (options.noAuth) {
      console.log("awake: preventing sleep (Ctrl-C to stop)");
      if (options.duration == null) await new Promise(() => { });
      else await Bun.sleep(Math.max(0, options.duration * 1000));
      return 0;
    }

    ensureGpgTty();
    gpgLock = acquireGpgAgentConfigLock();
    gpgConfig = prepareGpgAgentConfig();
    console.log("awake: temporarily extending gpg-agent TTL and restarting gpg-agent");
    await restartGpgAgent(childEnv());

    const info = await unlockAll({ log: (message) => console.log(message) });
    const ttl = await readGpgAgentTtl();
    const intervalSeconds = await resolveIntervalSeconds(options, ttl);
    if (initialSshSock && initialSshSock !== info.socket) {
      console.error(
        `awake: note: SSH_AUTH_SOCK was ${initialSshSock}; start a new shell or use ${info.socket} so git+ssh uses gpg-agent`,
      );
    }
    const keySummary = [`YubiKey ${shortKey(info.card.signature)}`];
    if (info.gitKey) keySummary.push(`git signing ${shortKey(info.gitKey)}`);
    keySummary.push(`SSH ${info.sshKeys.length} key${info.sshKeys.length === 1 ? "" : "s"}`);
    console.log(
      `awake: sleep prevented; unlocked ${keySummary.join(", ")}; refreshing every ${formatSeconds(intervalSeconds)} (Ctrl-C to stop)`,
    );

    await keepAliveLoop({
      intervalMs: intervalSeconds * 1000,
      durationSec: options.duration,
      refresh: () => unlockAll({ timeoutMs: REFRESH_TIMEOUT_MS }),
    });
    return 0;
  } finally {
    removeSignalHandlers(handlers);
    try {
      await stopInhibitor(inhibitor);
    } finally {
      try {
        restoreGpgAgentConfigSync(gpgConfig);
      } finally {
        releaseGpgAgentConfigLockSync(gpgLock);
      }
    }
  }
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  run()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`awake: ${error.message ?? error}`);
      process.exitCode = 1;
    });
}

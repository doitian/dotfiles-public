import { describe, expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  EXTENDED_CACHE_TTL_SECONDS,
  extendGpgAgentConfig,
  inhibitorCommand,
  keepaliveSeconds,
  parseArgs,
  parseCardStatus,
  parseGpgAgentCacheTtl,
  parseSshKeys,
  signArgs,
} from "../src/awake.js";

const script = resolve(import.meta.dir, "../src/awake.js");
const CARD_FPR = "0D7E3C932608C8B102F323DE5B9FE3F5E7668FED";

test("parseArgs accepts defaults and explicit values", () => {
  expect(parseArgs([])).toEqual({ interval: null, duration: null, noAuth: false, help: false });
  expect(
    parseArgs(["--interval=12", "--duration", "0", "--no-auth", "--help"]),
  ).toEqual({ interval: 12, duration: 0, noAuth: true, help: true });
  expect(parseArgs(["-i", "5", "-t", "30"])).toEqual({
    interval: 5,
    duration: 30,
    noAuth: false,
    help: false,
  });
});

test("parseArgs rejects unknown flags and invalid numbers", () => {
  expect(() => parseArgs(["--wat"])).toThrow("unknown argument");
  expect(() => parseArgs(["--interval", "0"])).toThrow("positive");
  expect(() => parseArgs(["--duration", "-1"])).toThrow("non-negative");
  expect(() => parseArgs(["--interval"])).toThrow("requires a value");
});

test("inhibitorCommand uses caffeinate on macOS and systemd-inhibit on Linux", () => {
  expect(inhibitorCommand("darwin")).toEqual({
    command: "caffeinate",
    args: ["-d", "-i", "-m", "-s"],
  });
  const linux = inhibitorCommand("linux");
  expect(linux.command).toBe("systemd-inhibit");
  expect(linux.args.slice(0, 5)).toEqual([
    "--what=idle:sleep",
    "--who=awake",
    "--why=Keep YubiKey, gpg-agent and its SSH agent unlocked",
    "--mode=block",
    "sleep",
  ]);
  expect(linux.args.at(-1)).toBe("infinity");
  expect(() => inhibitorCommand("win32")).toThrow("unsupported platform");
});

test("parseCardStatus reads fingerprints from colon output and text output", () => {
  const colon = `Reader:Yubico:openpgp-card:\nfpr:${CARD_FPR}:ENC:AUTH:\n`;
  expect(parseCardStatus(colon)).toEqual({
    signature: CARD_FPR,
    encryption: "ENC",
    authentication: "AUTH",
  });
  const text = `Signature key ....: 0D7E 3C93 2608 C8B1 02F3  23DE 5B9F E3F5 E766 8FED\nEncryption key....: A080 D02A\nAuthentication key: 0E45 B7A6\n`;
  expect(parseCardStatus(text)).toEqual({
    signature: CARD_FPR,
    encryption: "A080D02A",
    authentication: "0E45B7A6",
  });
});

test("parseGpgAgentCacheTtl prefers configured values and falls back to defaults", () => {
  const output = [
    "default-cache-ttl:24:0:expire cached PINs after N seconds:3:3:N:600::900",
    "default-cache-ttl-ssh:24:1:expire SSH keys after N seconds:3:3:N:1800::",
    "max-cache-ttl:24:2:x:3:3:N:7200::7200",
    "max-cache-ttl-ssh:24:2:x:3:3:N:7200::",
    "unrelated:24:0:x:3:3:N:10::10",
  ].join("\n");
  expect(parseGpgAgentCacheTtl(output)).toEqual({
    gpgTtl: 900,
    sshTtl: 1800,
    gpgMaxTtl: 7200,
    sshMaxTtl: 7200,
  });
});

test("keepaliveSeconds refreshes at half the shortest positive TTL", () => {
  expect(keepaliveSeconds({ gpgTtl: 600, sshTtl: 1800 })).toBe(300);
  expect(keepaliveSeconds({ gpgTtl: 20, sshTtl: 1800 })).toBe(10);
  expect(keepaliveSeconds({ gpgTtl: 2, sshTtl: 4 })).toBe(5);
  expect(keepaliveSeconds({ gpgTtl: null, sshTtl: null })).toBe(300);
  expect(keepaliveSeconds({ gpgTtl: 315_360_000, sshTtl: 315_360_000 })).toBe(300);
  expect(keepaliveSeconds({ gpgTtl: 600, sshTtl: 1800, override: 45 })).toBe(45);
});

test("signArgs asks for pinentry and discards the signature", () => {
  expect(signArgs("KEY")).toEqual([
    "--yes",
    "--pinentry-mode",
    "ask",
    "--local-user",
    "KEY",
    "--detach-sign",
    "--output",
    "/dev/null",
  ]);
});

test("parseSshKeys keeps non-empty public key lines", () => {
  expect(parseSshKeys("ssh-ed25519 AAAA cardno:1\n\n  ssh-rsa BBBB \n")).toEqual([
    "ssh-ed25519 AAAA cardno:1",
    "ssh-rsa BBBB",
  ]);
});

test("extendGpgAgentConfig replaces max TTLs and preserves other settings", () => {
  const original = [
    "default-cache-ttl 600",
    "max-cache-ttl 7200",
    "enable-ssh-support",
    "max-cache-ttl-ssh 100",
    "pinentry-program /bin/pinentry",
    "max-cache-ttl 999",
    "",
  ].join("\n");
  expect(extendGpgAgentConfig(original, 12345)).toBe(
    [
      "enable-ssh-support",
      "pinentry-program /bin/pinentry",
      "default-cache-ttl 12345",
      "default-cache-ttl-ssh 12345",
      "max-cache-ttl 12345",
      "max-cache-ttl-ssh 12345",
      "",
    ].join("\n"),
  );
  expect(extendGpgAgentConfig("", 9)).toBe(
    "default-cache-ttl 9\ndefault-cache-ttl-ssh 9\nmax-cache-ttl 9\nmax-cache-ttl-ssh 9\n",
  );
});

describe.skipIf(process.platform === "win32")("awake CLI", () => {
  let home, bin, log, socket, env, gpgConfig, gpgBackup, originalGpgConfig;

  async function stub(name, body) {
    const file = join(bin, name);
    await writeFile(file, `#!/bin/sh\n${body}\n`);
    await chmod(file, 0o755);
  }

  async function run(...args) {
    const child = Bun.spawn([process.execPath, script, ...args], {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  }

  async function setup() {
    home = await realpath(await mkdtemp(join(tmpdir(), "awake-test-")));
    bin = join(home, "bin");
    log = join(home, "calls.log");
    socket = join(home, ".gnupg", "S.gpg-agent.ssh");
    gpgConfig = join(home, ".gnupg", "gpg-agent.conf");
    gpgBackup = `${gpgConfig}.awake-backup`;
    originalGpgConfig = [
      "default-cache-ttl 600",
      "max-cache-ttl 7200",
      "enable-ssh-support",
      "max-cache-ttl-ssh 7200",
      "pinentry-program /bin/pinentry",
      "",
    ].join("\n");
    await mkdir(bin, { recursive: true });
    await mkdir(join(home, ".gnupg"), { recursive: true });
    await writeFile(socket, "");
    await writeFile(gpgConfig, originalGpgConfig, { mode: 0o600 });
    env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
      AWAKE_TEST_LOG: log,
      SSH_AUTH_SOCK: socket,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    };

    const inhibitor = process.platform === "darwin" ? "caffeinate" : "systemd-inhibit";
    await stub(
      inhibitor,
      `echo "inhibitor $*" >> "$AWAKE_TEST_LOG"
trap 'echo "terminated" >> "$AWAKE_TEST_LOG"; exit 0' TERM INT
while :; do sleep 1; done`,
    );
    await stub(
      "gpg",
      `echo "gpg $*" >> "$AWAKE_TEST_LOG"
case "$1" in
  --card-status)
    if [ -n "\${AWAKE_TEST_CARD_FAIL:-}" ]; then
      echo "card error" >&2
      exit 1
    fi
    echo "fpr:${CARD_FPR}:ENC:AUTH:"
    exit 0
    ;;
esac
cat >/dev/null
exit 0`,
    );
    await stub(
      "gpgconf",
      `echo "gpgconf $*" >> "$AWAKE_TEST_LOG"
case "$1" in
  --list-dirs) echo "$HOME/.gnupg/S.gpg-agent.ssh" ;;
  --list-options)
    echo "default-cache-ttl:24:0:x:3:3:N:600::600"
    echo "default-cache-ttl-ssh:24:1:x:3:3:N:1800::"
    echo "max-cache-ttl:24:2:x:3:3:N:7200::7200"
    echo "max-cache-ttl-ssh:24:2:x:3:3:N:7200::"
    ;;
  --kill)
    if [ "$2" = "gpg-agent" ]; then
      [ -f "$HOME/.gnupg/gpg-agent.conf.awake-backup" ] && echo "backup exists" >> "$AWAKE_TEST_LOG"
      if [ -f "$HOME/.gnupg/gpg-agent.conf" ]; then
        while IFS= read -r line; do echo "conf $line" >> "$AWAKE_TEST_LOG"; done < "$HOME/.gnupg/gpg-agent.conf"
      fi
    fi
    ;;
  --launch)
    rm -f "$HOME/agent.dead"
    touch "$HOME/agent.alive"
    ;;
esac
exit 0`,
    );
    await stub(
      "gpg-connect-agent",
      `echo "gpg-connect-agent $*" >> "$AWAKE_TEST_LOG"
if [ "$2" = "GETINFO pid" ]; then
  if [ -f "$HOME/agent.dead" ] && [ ! -f "$HOME/agent.alive" ]; then
    echo "gpg-connect-agent: no gpg-agent running in this session" >&2
    exit 0
  fi
  echo "D 123"
  echo "OK"
  exit 0
fi
if [ "$2" = "KILLAGENT" ]; then
  touch "$HOME/agent.dead"
  exit 0
fi
exit 0`,
    );
    await stub(
      "ssh-add",
      `echo "ssh-add $*" >> "$AWAKE_TEST_LOG"
if [ "$1" = "-L" ]; then
  if [ -n "\${AWAKE_TEST_NO_SSH_KEY:-}" ]; then
    exit 1
  fi
  echo "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITEST cardno:1"
  exit 0
fi
if [ "$1" = "-T" ]; then
  test -s "$2" || exit 1
  exit 0
fi
exit 1`,
    );
    await stub(
      "git",
      `case "$1 $2 $3" in
  "config --get user.signingkey") echo TESTGITKEY ;;
  "config --get gpg.program") echo gpg ;;
  *) exit 1 ;;
esac`,
    );
    await stub("systemctl", `echo "systemctl $*" >> "$AWAKE_TEST_LOG"`);
    await stub("launchctl", `echo "launchctl $*" >> "$AWAKE_TEST_LOG"`);
    await stub(
      "dbus-update-activation-environment",
      `echo "dbus-update-activation-environment $*" >> "$AWAKE_TEST_LOG"`,
    );
  }

  async function cleanup() {
    if (home) await rm(home, { recursive: true, force: true });
  }

  test("starts the inhibitor, unlocks YubiKey/gpg/SSH, and refreshes", async () => {
    await setup();
    try {
      const result = await run("--duration", "0.8", "--interval", "0.2");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("YubiKey");
      expect(result.stdout).toContain("SSH 1 key");

      const calls = (await readFile(log, "utf8")).trim().split("\n");
      const inhibitor = process.platform === "darwin" ? "caffeinate" : "systemd-inhibit";
      expect(calls[0]).toStartWith("inhibitor ");
      expect(calls[0]).toContain(
        process.platform === "darwin" ? "-d -i -m -s" : "--what=idle:sleep",
      );
      expect(calls).toContain("backup exists");
      const kills = calls
        .map((line, index) => (line === "gpgconf --kill gpg-agent" ? index : -1))
        .filter((index) => index >= 0);
      expect(kills.length).toBeGreaterThanOrEqual(2);
      const startupKill = kills[0];
      const restoreKill = kills.at(-1);
      const startupConf = calls.slice(startupKill, restoreKill);
      const restoredConf = calls.slice(restoreKill);
      expect(startupConf).toContain(`conf default-cache-ttl ${EXTENDED_CACHE_TTL_SECONDS}`);
      expect(startupConf).toContain(`conf default-cache-ttl-ssh ${EXTENDED_CACHE_TTL_SECONDS}`);
      expect(startupConf).toContain(`conf max-cache-ttl ${EXTENDED_CACHE_TTL_SECONDS}`);
      expect(startupConf).toContain(`conf max-cache-ttl-ssh ${EXTENDED_CACHE_TTL_SECONDS}`);
      expect(startupConf).toContain("conf pinentry-program /bin/pinentry");
      expect(startupConf).not.toContain("conf max-cache-ttl 7200");
      expect(restoredConf).toContain("conf default-cache-ttl 600");
      expect(restoredConf).toContain("conf max-cache-ttl 7200");
      expect(restoredConf).toContain("conf max-cache-ttl-ssh 7200");
      expect(restoredConf).not.toContain(`conf max-cache-ttl ${EXTENDED_CACHE_TTL_SECONDS}`);
      expect(calls).toContain(`gpg --card-status --with-colons`);
      expect(calls.filter((line) => line === `gpg --yes --pinentry-mode ask --local-user ${CARD_FPR} --detach-sign --output /dev/null`).length).toBeGreaterThanOrEqual(2);
      expect(calls).toContain(
        "gpg --yes --pinentry-mode ask --local-user TESTGITKEY --detach-sign --output /dev/null",
      );
      expect(calls).toContain("ssh-add -L");
      expect(calls.filter((line) => line.startsWith("ssh-add -T ")).length).toBeGreaterThanOrEqual(2);
      if (process.platform === "linux") {
        expect(calls).toContain("systemctl --user import-environment SSH_AUTH_SOCK");
      } else {
        expect(calls).toContain(`launchctl setenv SSH_AUTH_SOCK ${socket}`);
      }
      expect(await readFile(gpgConfig, "utf8")).toBe(originalGpgConfig);
      expect(await Bun.file(gpgBackup).exists()).toBe(false);
      expect(await Bun.file(`${gpgConfig}.awake-lock`).exists()).toBe(false);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("restores config and stops gpg-agent on SIGTERM", async () => {
    await setup();
    try {
      const child = Bun.spawn([process.execPath, script, "--duration", "30", "--interval", "1"], {
        env,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      let ready = false;
      for (let i = 0; i < 100; i++) {
        if (await Bun.file(log).exists()) {
          const text = await readFile(log, "utf8");
          if (text.includes("ssh-add -T ")) {
            ready = true;
            break;
          }
        }
        await Bun.sleep(50);
      }
      expect(ready).toBe(true);
      child.kill("SIGTERM");
      expect(await child.exited).toBe(143);
      const calls = (await readFile(log, "utf8")).trim().split("\n");
      const kills = calls
        .map((line, index) => (line === "gpgconf --kill gpg-agent" ? index : -1))
        .filter((index) => index >= 0);
      expect(kills.length).toBeGreaterThanOrEqual(2);
      const restoredConf = calls.slice(kills.at(-1));
      expect(restoredConf).toContain("conf default-cache-ttl 600");
      expect(restoredConf).toContain("conf max-cache-ttl 7200");
      expect(restoredConf).not.toContain(`conf max-cache-ttl ${EXTENDED_CACHE_TTL_SECONDS}`);
      expect(await readFile(gpgConfig, "utf8")).toBe(originalGpgConfig);
      expect(await Bun.file(gpgBackup).exists()).toBe(false);
      expect(await Bun.file(`${gpgConfig}.awake-lock`).exists()).toBe(false);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("derives the refresh interval from gpg-agent cache TTLs", async () => {
    await setup();
    try {
      const result = await run("--duration", "0");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("refreshing every 5m");
      const calls = (await readFile(log, "utf8"));
      expect(calls).toContain("gpgconf --list-options gpg-agent");
    } finally {
      await cleanup();
    }
  }, 30000);

  test("--no-auth only prevents sleep", async () => {
    await setup();
    try {
      const result = await run("--no-auth", "--duration", "0.2");
      expect(result.code).toBe(0);
      const calls = (await readFile(log, "utf8")).trim().split("\n");
      expect(calls[0]).toStartWith("inhibitor ");
      expect(calls.filter((line) => !line.startsWith("inhibitor ") && line !== "terminated")).toEqual([]);
      expect(await readFile(gpgConfig, "utf8")).toBe(originalGpgConfig);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("fails when the YubiKey is unavailable and releases the inhibitor", async () => {
    await setup();
    env.AWAKE_TEST_CARD_FAIL = "1";
    try {
      const result = await run("--duration", "1");
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("YubiKey not detected");
      const calls = await readFile(log, "utf8");
      expect(calls).toContain("inhibitor ");
      expect(await readFile(gpgConfig, "utf8")).toBe(originalGpgConfig);
      expect(await Bun.file(gpgBackup).exists()).toBe(false);
      expect(await Bun.file(`${gpgConfig}.awake-lock`).exists()).toBe(false);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("restores a symlinked gpg-agent.conf through the symlink", async () => {
    await setup();
    try {
      const realConfig = join(home, "dotfiles-gpg-agent.conf");
      await writeFile(realConfig, originalGpgConfig, { mode: 0o600 });
      await rm(gpgConfig);
      await symlink(realConfig, gpgConfig);
      const result = await run("--duration", "0");
      expect(result.code).toBe(0);
      expect((await lstat(gpgConfig)).isSymbolicLink()).toBe(true);
      expect(await readFile(realConfig, "utf8")).toBe(originalGpgConfig);
      expect(await Bun.file(gpgBackup).exists()).toBe(false);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("removes gpg-agent.conf when it did not exist before", async () => {
    await setup();
    try {
      await rm(gpgConfig);
      const result = await run("--duration", "0");
      expect(result.code).toBe(0);
      expect(await Bun.file(gpgConfig).exists()).toBe(false);
      expect(await Bun.file(gpgBackup).exists()).toBe(false);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("refuses to run when another awake process holds the lock", async () => {
    await setup();
    try {
      await writeFile(`${gpgConfig}.awake-lock`, `${process.pid}\n`);
      const result = await run("--duration", "1");
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("another awake is already running");
      expect(await readFile(gpgConfig, "utf8")).toBe(originalGpgConfig);
    } finally {
      await cleanup();
    }
  }, 30000);

  test("fails when gpg-agent has no SSH keys", async () => {
    await setup();
    env.AWAKE_TEST_NO_SSH_KEY = "1";
    try {
      const result = await run("--duration", "1");
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("SSH keys unavailable");
    } finally {
      await cleanup();
    }
  }, 30000);
});

import { afterEach, expect, test } from "bun:test";
import { chmod, mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createUsageReader, formatTable, linuxInstances, macListenPorts, macPluginPids, readInstances } from "../src/aiusage.js";
import { removeDir } from "./helpers/remove-dir.js";

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const snapshot = [{
  settings: { provider: "codex", label: "Work", limit: "five_hour" },
  usage: { remaining_percent: 10 },
  fetchedAt: 100,
}];
const fresh = {
  providers: {
    codex: {
      accounts: [{
        email: "work@example.com", active: true, limits: { five_hour: { remaining_percent: 85 } },
      }]
    }
  }, fetchedAt: 200
};

async function bridge(handler) {
  const requests = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      expect(request.headers.get("X-Ulanzi-Bridge")).toBe("1");
      return handler(request, path);
    },
  });
  cleanups.push(() => server.stop(true));
  const dir = await mkdtemp(join(tmpdir(), "aiusage-windows-"));
  cleanups.push(() => removeDir(dir));
  const cache = join(dir, "aiusage", "port.json");
  await mkdir(join(dir, "aiusage"));
  await Bun.write(cache, `${server.port}\n`);
  return { server, requests, dir, cache };
}

test("Windows refresh uses fresh provider data until configured snapshots catch up", async () => {
  let instances = snapshot;
  const { cache, requests } = await bridge((request, path) => Response.json(
    path === "/usage/refresh" ? fresh : { instances },
  ));
  const read = await createUsageReader(cache, () => { throw new Error("Unexpected discovery"); });
  expect(await read()).toEqual(snapshot);
  const updated = await read(true);
  expect(updated[0].settings).toEqual(snapshot[0].settings);
  expect(updated[0].usage.remaining_percent).toBe(85);
  expect((await read())[0].usage.remaining_percent).toBe(85);
  instances = [{ ...snapshot[0], fetchedAt: 300, usage: { remaining_percent: 70 } }];
  expect(await read()).toEqual(instances);
  expect(requests).toEqual([
    "GET /usage/fetch", "GET /usage/fetch", "POST /usage/refresh", "GET /usage/fetch", "GET /usage/fetch",
  ]);
});

test("Windows refresh preserves account filters, limits, labels, and balance selection", async () => {
  const rows = [
    { provider: "codex", account: " OTHER@EXAMPLE.COM ", limit: "seven_day", label: "Personal" },
    { provider: "moonshot", limit: "balance" },
    { provider: "claude", limit: "five_hour" },
    { provider: "codex", account: "missing@example.com", limit: "five_hour" },
    { provider: "xai", limit: "weekly" },
  ].map((settings) => ({ settings, fetchedAt: null, usage: { remaining_percent: 99 } }));
  const data = {
    fetchedAt: 200, providers: {
      codex: {
        accounts: [...fresh.providers.codex.accounts,
        { email: "other@example.com", limits: { seven_day: { used_percent: 25 } } }]
      },
      moonshot: { accounts: [{ limits: { balance: { remaining_amount: 12.5, currency: "CNY" } } }] },
      claude: { error: "auth_missing", accounts: [{ active: true, limits: { five_hour: { remaining_percent: 90 } } }] },
      xai: { limits: { weekly: { remaining_percent: 150 } } },
    }
  };
  const { cache } = await bridge((request, path) => Response.json(path === "/usage/refresh" ? data : { instances: rows }));
  const read = await createUsageReader(cache);
  const result = await read(true);
  expect(result.map((row) => row.settings)).toEqual(rows.map((row) => row.settings));
  expect(result.map((row) => row.usage)).toEqual([
    { remaining_percent: 75, resets_at: undefined }, { remaining_amount: 12.5, currency: "CNY" },
    {}, {}, { remaining_percent: 100, resets_at: undefined },
  ]);
});

test("Windows refresh errors preserve a validated port and normal polling recovers", async () => {
  let response = () => new Response("unavailable", { status: 503 });
  const { cache, server } = await bridge((request, path) => path === "/usage/refresh"
    ? response() : Response.json({ instances: snapshot }));
  const read = await createUsageReader(cache, () => { throw new Error("Unexpected discovery"); });
  await expect(read(true)).rejects.toThrow("refresh returned HTTP 503");
  expect(await Bun.file(cache).json()).toBe(server.port);
  expect(await read()).toEqual(snapshot);
  for (const data of [{ instances: [] }, { providers: [], fetchedAt: 200 }, { providers: {} }]) {
    response = () => Response.json(data);
    await expect(read(true)).rejects.toThrow("invalid provider data");
  }
  response = () => Response.json(fresh);
  expect((await read(true))[0].usage.remaining_percent).toBe(85);
});

test("Windows invalidates stale ports and validates discovered listeners before refreshing", async () => {
  const invalid = await bridge(() => Response.json({ unrelated: true }));
  const valid = await bridge((request, path) => Response.json(path === "/usage/refresh" ? fresh : { instances: snapshot }));
  let discoveries = 0;
  const read = await createUsageReader(invalid.cache, async () => {
    discoveries++;
    expect(await Bun.file(invalid.cache).exists()).toBe(false);
    return [invalid.server.port, valid.server.port];
  });
  expect((await read(true))[0].usage.remaining_percent).toBe(85);
  expect(discoveries).toBe(1);
  expect(await Bun.file(invalid.cache).json()).toBe(valid.server.port);
  expect(invalid.requests).toEqual(["GET /usage/fetch", "GET /usage/fetch"]);
  expect(valid.requests).toEqual(["GET /usage/fetch", "POST /usage/refresh"]);
});

test("Windows rejects invalid cached port values and bridge redirects", async () => {
  const { cache, server } = await bridge(() => new Response(null, {
    status: 302, headers: { Location: "http://127.0.0.1:1/usage/fetch" },
  }));
  await expect(readInstances(server.port)).rejects.toThrow();
  for (const value of [0, -1, 65536, "1234", {}, 1.5]) {
    await Bun.write(cache, JSON.stringify(value));
    let discovered = false;
    const read = await createUsageReader(cache, async () => { discovered = true; return []; });
    await expect(read()).rejects.toThrow("Could not read Ulanzi usage");
    expect(discovered).toBe(true);
  }
});

async function waitFor(predicate) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for dashboard");
    await Bun.sleep(10);
  }
}

async function cli(dir, args, interactive = false, executable = null) {
  const preload = join(dir, "tty.js");
  await Bun.write(preload, 'Object.defineProperty(process.stdout, "isTTY", { value: true });\nObject.defineProperty(process.stdin, "isTTY", { value: true });\nprocess.stdin.setRawMode = () => {};\n');
  const child = Bun.spawn(executable ? [executable, ...args] : [
    process.execPath, ...(interactive ? ["--preload", preload] : []), "src/aiusage.js", ...args,
  ], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, LOCALAPPDATA: dir, XDG_STATE_HOME: dir, NO_COLOR: "1", FORCE_COLOR: "0" }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  cleanups.push(async () => { child.kill(); await child.exited; });
  let output = "";
  const drained = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) output += decoder.decode(chunk, { stream: true });
    output += decoder.decode();
  })();
  return { child, output: () => output, drained, stderr: new Response(child.stderr).text() };
}

test.skipIf(process.platform !== "win32")("Windows CLI refreshes at launch with --once and redirected stdout", async () => {
  const { dir, requests } = await bridge((request, path) => Response.json(path === "/usage/refresh" ? fresh : { instances: snapshot }));
  for (const args of [["--once"], [], ["--once", "--refresh"], ["--refresh"], ["--once", "--color"], ["--color", "--refresh"]]) {
    requests.length = 0;
    const run = await cli(dir, args);
    expect(await run.child.exited).toBe(0);
    await run.drained;
    expect(await run.stderr).toBe("");
    expect(run.output()).toContain(args.includes("--refresh") ? "85%" : "10%");
    expect(run.output() !== Bun.stripANSI(run.output())).toBe(args.includes("--color"));
    expect(requests).toEqual(args.includes("--refresh")
      ? ["GET /usage/fetch", "POST /usage/refresh"] : ["GET /usage/fetch"]);
  }
});

test("macOS discovery parses ps and lsof output", () => {
  const ps = [
    "  501 /Applications/Ulanzi Studio.app/Contents/MacOS/NodeJS/node /Users/someone/Library/Application Support/Ulanzi/UlanziDeck/Plugins/com.ulanzi.windowMover.ulanziPlugin/plugin/app.js 127.0.0.1 3906 zh-CN 3.4.16",
    "58650 /Applications/Ulanzi Studio.app/Contents/MacOS/NodeJS/node /Users/someone/Library/Application Support/Ulanzi/UlanziDeck/Plugins/me.iany.js.ulanziPlugin/plugin/main.js 127.0.0.1 3906 zh-CN 3.4.16",
    "  777 bun src/aiusage.js --once",
  ].join("\n");
  expect(macPluginPids(ps)).toEqual([58650]);
  expect(macPluginPids("")).toEqual([]);
  const lsof = ["p58650", "f31", "n127.0.0.1:60206", "f32", "n*:60206", "p58651", "f9", "n[::1]:60133", "n127.0.0.1:0", "n127.0.0.1:70000"].join("\n");
  expect(macListenPorts(lsof)).toEqual([60133, 60206]);
  expect(macListenPorts("")).toEqual([]);
});

test.skipIf(process.platform !== "darwin")("macOS CLI refreshes at launch with --once and redirected stdout", async () => {
  const { dir, requests } = await bridge((request, path) => Response.json(path === "/usage/refresh" ? fresh : { instances: snapshot }));
  for (const args of [["--once"], ["--once", "--refresh"]]) {
    requests.length = 0;
    const run = await cli(dir, args);
    expect(await run.child.exited).toBe(0);
    await run.drained;
    expect(await run.stderr).toBe("");
    expect(run.output()).toContain(args.includes("--refresh") ? "85%" : "10%");
    expect(requests).toEqual(args.includes("--refresh")
      ? ["GET /usage/fetch", "POST /usage/refresh"] : ["GET /usage/fetch"]);
  }
});

test.skipIf(process.platform !== "win32")("Minified Windows executable runs main and refreshes usage", async () => {
  let failed = false;
  const { dir, requests } = await bridge((request, path) => path === "/usage/refresh" && failed
    ? new Response("unavailable", { status: 503 })
    : Response.json(path === "/usage/refresh" ? fresh : { instances: snapshot }));
  const executable = join(dir, "aiusage.exe");
  const build = await Bun.build({
    entrypoints: [fileURLToPath(new URL("../src/aiusage.js", import.meta.url))],
    minify: true, compile: { outfile: executable },
  });
  expect(build.success).toBe(true);
  const help = await cli(dir, ["--help"], false, executable);
  expect(await help.child.exited).toBe(0);
  await help.drained;
  expect(help.output()).toContain("Usage: aiusage");
  const run = await cli(dir, ["--once", "--refresh"], false, executable);
  expect(await run.child.exited).toBe(0);
  await run.drained;
  expect(run.output()).toContain("85%");
  expect(await run.stderr).toBe("");
  expect(requests).toEqual(["GET /usage/fetch", "POST /usage/refresh"]);
  failed = true;
  const failure = await cli(dir, ["--refresh"], false, executable);
  expect(await failure.child.exited).toBe(1);
  await failure.drained;
  expect(failure.output()).toBe("");
  expect(await failure.stderr).toContain("Ulanzi refresh returned HTTP 503");
}, 15000);

test.skipIf(process.platform !== "win32")("Windows TUI queues r during reads, shows refresh failures, and resumes polling", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let reads = 0;
  let posts = 0;
  const { dir } = await bridge(async (request, path) => {
    if (path === "/usage/refresh") {
      posts++;
      return posts === 1 ? new Response("failed", { status: 503 }) : Response.json(fresh);
    }
    if (++reads === 1) await pending;
    return Response.json({ instances: snapshot });
  });
  const run = await cli(dir, [], true);
  await waitFor(() => reads === 1);
  run.child.stdin.write("r");
  await run.child.stdin.flush();
  release();
  await waitFor(() => run.output().includes("refresh returned HTTP 503"));
  expect(posts).toBe(1);
  await waitFor(() => reads >= 3);
  expect(posts).toBe(1);
  run.child.stdin.write("r");
  await run.child.stdin.flush();
  await waitFor(() => run.output().includes("85%"));
  expect(posts).toBe(2);
  run.child.stdin.write("q");
  await run.child.stdin.flush();
  expect(await run.child.exited).toBe(0);
  await run.drained;
  expect(run.output()).toEndWith("\x1b[?25h\x1b[?1049l");
}, 15000);

for (const key of ["q", "\x03"]) {
  test.skipIf(process.platform !== "win32")(`Windows TUI exits during provider refresh with ${JSON.stringify(key)}`, async () => {
    let refreshing = false;
    const { dir } = await bridge((request, path) => {
      if (path === "/usage/refresh") {
        refreshing = true;
        return new Promise(() => { });
      }
      return Response.json({ instances: snapshot });
    });
    const run = await cli(dir, ["--refresh"], true);
    await waitFor(() => refreshing);
    run.child.stdin.write(key);
    await run.child.stdin.flush();
    await waitFor(() => run.child.exitCode !== null);
    expect(await run.child.exited).toBe(0);
    await run.drained;
    expect(run.output()).toEndWith("\x1b[?25h\x1b[?1049l");
  }, 10000);
}

test("Linux usage renders accounts, balances, missing values, and sorted limits", () => {
  const data = {
    providers: {
      "opencode-go": {
        accounts: [{
          limits: {
            monthly: { remaining_percent: 50 },
            weekly: { remaining_percent: 20 },
            rolling: { remaining_percent: 100 },
          }
        }]
      },
      moonshot: { accounts: [{ limits: { balance: { remaining_amount: 82.54592, currency: "CNY" } } }] },
      claude: {
        accounts: [
          {
            email: "one@example.com", limits: {
              seven_day: { remaining_percent: 78, resets_at: "2026-09-24T08:00:00Z" },
              five_hour: { remaining_percent: 91, resets_at: "2026-09-18T16:00:00Z" },
            }
          },
          { email: "two@example.com", error: "unavailable", limits: { five_hour: { remaining_percent: 90 } } },
        ]
      },
      codex: { error: "unavailable" },
      xai: { accounts: [{ limits: { weekly: null } }] },
    }
  };
  const rows = Bun.stripANSI(formatTable(linuxInstances(data), Date.parse("2026-09-18T15:00:00Z")))
    .split("\n").map((line) => line.split(/ {2,}/));
  expect(rows).toEqual([
    ["Provider", "Limit", "Remaining", "Resets in", "Pace"],
    ["Claude [account 1]", "5h", "91%", "1h", "4.6×"],
    ["Claude [account 1]", "7d", "78%", "5d", "1.0×"],
    ["Claude [account 2]", "-", "-", "-", "-"],
    ["Codex", "-", "-", "-", "-"],
    ["Moonshot", "balance", "82.55 CNY", "-", "-"],
    ["OpenCode Go", "rolling", "100%", "-", "-"],
    ["OpenCode Go", "7d", "20%", "-", "-"],
    ["OpenCode Go", "monthly", "50%", "-", "-"],
    ["xAI", "7d", "-", "-", "-"],
  ]);
});

test("account identifiers are redacted consistently without changing source settings", () => {
  const instances = [
    { settings: { provider: "Claude", account: "one@example.com", limit: "five_hour" } },
    { settings: { provider: "Claude", account: "two@example.com", limit: "seven_day" } },
    { settings: { provider: "Codex", account: " ONE@EXAMPLE.COM ", limit: "five_hour" } },
    { settings: { provider: "Moonshot", account: "private-account", limit: "balance" } },
  ];
  const original = structuredClone(instances);
  for (const color of [false, true]) {
    const output = Bun.stripANSI(formatTable(instances, 0, { color }));
    expect(output).toContain("Claude [account 1]");
    expect(output).toContain("Claude [account 2]");
    expect(output).toContain("Codex [account 1]");
    expect(output).toContain("Moonshot [account 3]");
    expect(output).not.toContain("@");
    expect(output).not.toContain("private-account");
  }
  expect(instances).toEqual(original);
});

test("forced colors cover usage thresholds and balances without changing table alignment", () => {
  const cases = [
    [{ remaining_percent: 20 }, "20%", "red"],
    [{ remaining_percent: 50 }, "50%", "orange"],
    [{ remaining_percent: 85 }, "85%", "green"],
    [{ remaining_amount: 0, currency: "CNY" }, "0.00 CNY", "red"],
    [{ remaining_amount: 12.5, currency: "CNY" }, "12.50 CNY", "green"],
  ];
  const instances = cases.map(([usage]) => ({ settings: { provider: "Test" }, usage }));
  const output = formatTable(instances, 0, { color: true });
  for (const [, text, color] of cases) {
    expect(output).toContain(`${Bun.color(color, "ansi-16m")}${text}\x1b[0m`);
  }
  expect(Bun.stripANSI(output)).toBe(Bun.stripANSI(formatTable(instances, 0)));
});

test("pace divides remaining usage by remaining time and colors what needs attention", () => {
  const now = Date.parse("2026-09-18T15:00:00Z");
  const painted = (color, text) => `${Bun.color(color, "ansi-16m")}${text}\x1b[0m`;
  for (const [limit, hours] of [["five_hour", 5], ["rolling", 5], ["seven_day", 168], ["seven_day_fable", 168], ["weekly", 168], ["monthly", 720]]) {
    const short = hours === 5;
    for (const [percent, timeFraction, expected, color] of [
      [70, 0.5, "1.4×"],
      [75, 0.5, short ? "1.5×" : "1.5× ↑", short ? undefined : "blue"],
      [40, 0.5, "0.8× ↓", "red"],
      [49, 0.5, "1.0×"],
      [100, 1, "1.0×"],
      [150, 2, "1.0×"],
      [100, 0.05, short ? ">9×" : ">9× ↑", short ? undefined : "blue"],
      [0, 0.5, "0.0× ↓", "red"],
    ]) {
      const instances = [{
        settings: { provider: "Test", limit }, usage: {
          remaining_percent: percent, resets_at: new Date(now + hours * 3600000 * timeFraction).toISOString(),
        }
      }];
      const output = formatTable(instances, now, { color: true });
      const cells = Bun.stripANSI(output).split("\n").map((line) => line.split(/ {2,}/));
      expect(cells[0][4]).toBe("Pace");
      expect(cells[1][4]).toBe(expected);
      const row = output.split("\n")[1];
      if (color) expect(row).toContain(painted(color, expected.padStart(color ? 6 : 4)));
      else expect(row).toStartWith(Bun.color("gray", "ansi-16m"));
    }
  }
});

test("pace sorts rows behind and well ahead first and dims rows on pace", () => {
  const now = Date.parse("2026-09-18T15:00:00Z");
  const day = (days) => new Date(now + days * 86400000).toISOString();
  const instances = [
    ["A", "seven_day", { remaining_percent: 50, resets_at: day(3.5) }],
    ["B", "seven_day", { remaining_percent: 90, resets_at: day(3.5) }],
    ["C", "monthly", { remaining_percent: 20, resets_at: day(15) }],
    ["D", "seven_day", { remaining_percent: 100, resets_at: day(2) }],
    ["E", "monthly", { remaining_percent: 40, resets_at: day(15) }],
    ["F", "balance", { remaining_amount: 5, currency: "CNY" }],
    ["G", "seven_day", { remaining_percent: 50, resets_at: day(3.5), reset_credits: 1, reset_expiries: [day(5)] }],
  ].map(([provider, limit, usage]) => ({ settings: { provider, limit }, usage }));
  const output = formatTable(instances, now, { color: true });
  const lines = output.split("\n");
  expect(Bun.stripANSI(output).split("\n").map((line) => line.split(/ {2,}/)[0])).toEqual(["Provider", "C", "E", "D", "B", "A", "F", "G"]);
  const painted = (color, text) => `${Bun.color(color, "ansi-16m")}${text}\x1b[0m`;
  expect(lines[1]).toContain(painted("red", "0.4× ↓"));
  expect(lines[3]).toContain(painted("blue", "3.5× ↑"));
  expect(lines[5]).toStartWith(Bun.color("gray", "ansi-16m"));
  expect(lines[5].match(/\x1b\[/g)).toHaveLength(2);
  expect(lines[6]).toContain(painted("green", "5.00 CNY"));
  expect(lines[7]).toContain(painted("yellow", "5d"));
});

test("pace is blank without a comparable window", () => {
  const now = Date.parse("2026-09-18T15:00:00Z");
  for (const [limit, usage] of [
    ["five_hour", { remaining_percent: 50 }],
    ["five_hour", { remaining_percent: 50, resets_at: "invalid" }],
    ["five_hour", { remaining_percent: 50, resets_at: "2026-09-18T15:00:00Z" }],
    ["five_hour", { remaining_percent: 50, resets_at: "2026-09-18T14:00:00Z" }],
    ["monthly", { remaining_percent: 50 }],
    ["unknown", { remaining_percent: 50, resets_at: "2026-09-18T16:00:00Z" }],
    ["balance", { remaining_amount: 12, currency: "CNY" }],
    ["five_hour", {}],
    ["five_hour", { remaining_percent: NaN }],
    ["five_hour", { remaining_percent: Infinity }],
  ]) {
    const cells = Bun.stripANSI(formatTable([{ settings: { limit }, usage }], now)).split("\n")[1].split(/ {2,}/);
    expect(cells[4]).toBe("-");
  }
  expect(formatTable([], now)).toBe("No AI usage buttons found.");
});

test("Linux usage rejects invalid payloads and accepts an empty provider map", () => {
  for (const data of [null, {}, { providers: [] }, { providers: "invalid" }]) {
    expect(() => linuxInstances(data)).toThrow("no providers object");
  }
  expect(linuxInstances({ providers: {} })).toEqual([]);
});

test.skipIf(process.platform !== "linux")("Linux CLI uses JSON without touching the Windows cache and reports command failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aiusage-test-"));
  try {
    await mkdir(join(dir, "aiusage"));
    const cache = join(dir, "aiusage", "port.json");
    await Bun.write(cache, "12345\n");
    const executable = join(dir, "ulanzi-niri");
    await Bun.write(executable, '#!/bin/sh\n[ "$*" = "$USAGE_ARGS" ] || exit 99\nprintf "%s\\n" "$USAGE_OUTPUT"\nprintf "%s" "$USAGE_ERROR" >&2\nexit "$USAGE_EXIT"\n');
    await chmod(executable, 0o755);
    async function run(output, error = "", exit = 0, args = ["--once"]) {
      const child = Bun.spawn([process.execPath, "src/aiusage.js", ...args], {
        cwd: new URL("../", import.meta.url).pathname,
        env: { ...process.env, PATH: dir, LOCALAPPDATA: dir, NO_COLOR: "1", FORCE_COLOR: "0", USAGE_OUTPUT: output, USAGE_ERROR: error, USAGE_EXIT: String(exit), USAGE_ARGS: args.includes("--refresh") ? "ai-usage --refresh --json" : "ai-usage --json" },
        stdout: "pipe", stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      expect(await Bun.file(cache).text()).toBe("12345\n");
      return { exitCode, stdout, stderr };
    }
    for (const args of [["--once"], [], ["--once", "--refresh"], ["--refresh"], ["--once", "--color"], ["--color", "--refresh"]]) {
      const result = await run('{"providers":{"codex":{"accounts":[{"limits":{"seven_day":{"remaining_percent":39}}}]}}}', "", 0, args);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Codex");
      expect(result.stdout).toContain("39%");
      expect(result.stdout !== Bun.stripANSI(result.stdout)).toBe(args.includes("--color"));
      expect(result.stdout).toContain("Pace");
      expect(result.stderr).toBe("");
    }
    const failed = await run("null", "driver not running", 1);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain("driver not running");
    expect(failed.stdout).toBe("");
    const invalid = await run("not json");
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain("invalid JSON");
    const missing = await run("{}");
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("no providers object");
  } finally {
    await removeDir(dir);
  }
});

test("banked resets show count and earliest expiry on 7d rows only", () => {
  const now = Date.parse("2026-10-03T00:00:00Z");
  const day = (days) => new Date(now + days * 86400000).toISOString();
  const data = {
    providers: {
      claude: {
        accounts: [{
          email: "one@example.com", reset_credits: 2, reset_expiries: [day(12), day(5)], limits: {
            five_hour: { remaining_percent: 91 }, seven_day: { remaining_percent: 78 },
          }
        }]
      },
      codex: { accounts: [{ reset_credits: 3, reset_expiries: [day(2)], limits: { seven_day: { remaining_percent: 40 } } }] },
      xai: { accounts: [{ reset_credits: 1, limits: { weekly: { remaining_percent: 50 } } }] },
      "opencode-go": { accounts: [{ reset_credits: 1, limits: { seven_day: { remaining_percent: 60 } } }] },
    }
  };
  const output = formatTable(linuxInstances(data), now, { color: true });
  expect(output).toContain(`${Bun.color("yellow", "ansi-16m")}5d\x1b[0m`);
  expect(output).toContain(`${Bun.color("red", "ansi-16m")}2d\x1b[0m`);
  const rows = Bun.stripANSI(output).split("\n").map((line) => line.split(/ {2,}/));
  expect(rows).toEqual([
    ["Provider", "Limit", "Remaining", "Resets in", "Pace", "Banked"],
    ["Claude [account 1]", "5h", "91%", "-", "-", "-"],
    ["Claude [account 1]", "7d", "78%", "-", "-", "2 (5d)"],
    ["Codex", "7d", "40%", "-", "-", "3 (2d)"],
    ["OpenCode Go", "7d", "60%", "-", "-", "1"],
    ["xAI", "7d", "50%", "-", "-", "-"],
  ]);
  expect(Bun.stripANSI(formatTable(linuxInstances({ providers: { claude: { accounts: [{ reset_credits: 3, reset_expiries: [day(9)], limits: { seven_day: { remaining_percent: 1 } } }] } } }), now)))
    .toEndWith("1%  -          -     3 (9d)");
  expect(formatTable([{ settings: { limit: "seven_day" }, usage: { remaining_percent: 50, reset_credits: 0 } }], now)).not.toContain("Banked");
});

test("Windows refresh carries banked resets from the provider account", async () => {
  const instances = [{ settings: { provider: "codex", limit: "seven_day" }, usage: { remaining_percent: 10 }, fetchedAt: 100 }];
  const data = {
    fetchedAt: 200, providers: {
      codex: { accounts: [{ active: true, reset_credits: 1, reset_expiries: ["2026-10-22T16:00:00.000Z"], limits: { seven_day: { remaining_percent: 85 } } }] },
    }
  };
  const { cache } = await bridge((request, path) => Response.json(path === "/usage/refresh" ? data : { instances }));
  const read = await createUsageReader(cache);
  expect((await read(true))[0].usage).toEqual({
    remaining_percent: 85, resets_at: undefined, reset_credits: 1, reset_expiries: ["2026-10-22T16:00:00.000Z"],
  });
});

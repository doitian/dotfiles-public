import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

let root;
let fakeHome;
let stateRoot;
let fixtureDir;
let launcher;
let registryPath;
let rowsPath;
const windows = process.platform === "win32";

const hcFixture = [
  'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
  "",
  "const args = process.argv.slice(2);",
  "const env = process.env;",
  'appendFileSync(env.HCS_LOG, JSON.stringify({ bin: "hc", args, terminal_id: env.HC_TERMINAL_ID ?? null }) + "\\n");',
  "",
  "function option(name) {",
  "  const index = args.indexOf(name);",
  "  return index === -1 ? undefined : args[index + 1];",
  "}",
  "",
  "function fail(status, message) {",
  '  process.stderr.write(JSON.stringify({ error: { kind: "failed", message } }));',
  "  process.exit(status);",
  "}",
  "",
  "function nextId() {",
  "  let value = 0;",
  '  try { value = Number(readFileSync(env.HCS_COUNTER, "utf8")); } catch {}',
  '  writeFileSync(env.HCS_COUNTER, String(value + 1));',
  '  return `t${value + 1}`;',
  "}",
  "",
  "function readRegistry() {",
  '  try { return JSON.parse(readFileSync(env.HCS_REGISTRY, "utf8")); } catch { return []; }',
  "}",
  "",
  "function readSequence() {",
  '  if (!env.HCS_LS_SEQ) return null;',
  '  try { return JSON.parse(readFileSync(env.HCS_LS_SEQ, "utf8")); } catch { return null; }',
  "}",
  "",
  "function nextSequenceIndex() {",
  '  const counter = env.HCS_LS_SEQ_COUNTER;',
  "  if (!counter) return 0;",
  "  let value = 0;",
  '  try { value = Number(readFileSync(counter, "utf8")); } catch {}',
  '  writeFileSync(counter, String(value + 1));',
  "  return value;",
  "}",
  "",
  'if (args[0] === "machine" && args[1] === "ls") {',
  '  process.stdout.write(env.HCS_MACHINES || \'{"machines":[]}\');',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "ls") {',
  '  const labelIndex = args.indexOf("--label");',
  '  const filter = labelIndex === -1 ? null : args[labelIndex + 1].split("=");',
  "  const sequence = readSequence();",
  "  const step = sequence",
  '    ? sequence[Math.min(nextSequenceIndex(), sequence.length - 1)]',
  "    : null;",
  '  if (step && step.error) fail(1, step.error);',
  '  const extras = step ?? (env.HCS_LS ? JSON.parse(env.HCS_LS).terminals : []);',
  "  const terminals = [...readRegistry(), ...extras];",
  "  const shown = filter",
  '    ? terminals.filter((terminal) => terminal.labels && terminal.labels[filter[0]] === filter.slice(1).join("="))',
  "    : terminals;",
  '  process.stdout.write(JSON.stringify({ terminals: shown }));',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "exec") {',
  '  const host = option("--on");',
  '  const homes = JSON.parse(env.HCS_HOMES || "{}");',
  '  if (homes[host] === undefined) fail(1, "no home for " + host);',
  '  process.stdout.write(homes[host] + "\\n");',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "run") {',
  '  const host = option("--on") ?? "local";',
  '  const failing = (env.HCS_FAIL_RUN || "").split(",").filter(Boolean);',
  '  if (failing.includes(host)) fail(1, "cannot start on " + host);',
  "  const id = nextId();",
  '  const address = host === "local" ? id : `${host}/${id}`;',
  "  const labels = {};",
  "  for (let index = 0; index < args.length; index += 1) {",
  '    if (args[index] !== "--label") continue;',
  '    const [key, ...rest] = args[index + 1].split("=");',
  '    labels[key] = rest.join("=");',
  "    index += 1;",
  "  }",
  "  const registry = readRegistry();",
  '  registry.push({ address, state: "live", cwd: option("--cwd") || "/tmp", labels });',
  "  writeFileSync(env.HCS_REGISTRY, JSON.stringify(registry));",
  "  process.stdout.write(JSON.stringify({ address }));",
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "get") {',
  '  const failing = (env.HCS_FAIL_GET || "").split(",").filter(Boolean);',
  '  if (failing.includes(args[1])) fail(1, "cannot get " + args[1]);',
  '  const gets = JSON.parse(env.HCS_GETS || "{}");',
  "  const value = gets[args[1]];",
  "  if (value) {",
  "    process.stdout.write(JSON.stringify(value));",
  "    process.exit(0);",
  "  }",
  "  let rows = null;",
  '  try {',
  '    const state = JSON.parse(readFileSync(env.HCS_ROWS, "utf8"));',
  '    const pane = (state.panes || []).find((entry) => entry.terminal === args[1]);',
  '    if (pane) rows = pane.rows;',
  "  } catch { }",
  '  if (rows === null) fail(3, "no terminal " + args[1]);',
  "  process.stdout.write(JSON.stringify({ rows, cols: 80 }));",
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "send") {',
  '  const failing = (env.HCS_FAIL_SEND || "").split(",").filter(Boolean);',
  "  if (failing.includes(args[1])) fail(9, \"blocked\");",
  '  const slow = (env.HCS_SEND_SLOW || "").split(",").filter(Boolean).includes(args[1]);',
  '  const sleep = Number((slow ? env.HCS_SEND_SLOW_MS : env.HCS_SEND_SLEEP_MS) || 0);',
  "  if (sleep > 0) {",
  "    const mark = (phase) => {",
  '      if (!env.HCS_SEND_TIMES) return;',
  '      appendFileSync(env.HCS_SEND_TIMES, JSON.stringify({ target: args[1], text: args[3], phase, at: Date.now() }) + "\\n");',
  "    };",
  '    mark("start");',
  "    Bun.sleepSync(sleep);",
  '    mark("end");',
  "  }",
  '  process.stdout.write("{}");',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "kill" || args[0] === "rm") {',
  '  const failing = JSON.parse(env.HCS_FAIL_TERMINALS || "{}");',
  '  if (failing[args[1]]) fail(1, "cannot " + args[0] + " " + args[1]);',
  '  process.stdout.write("{}");',
  "  process.exit(0);",
  "}",
  "",
  'fail(1, "unexpected hc call " + args.join(" "));',
  "",
].join("\n");

const herdrFixture = [
  'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
  "",
  "const args = process.argv.slice(2);",
  "const env = process.env;",
  'appendFileSync(env.HCS_LOG, JSON.stringify({ bin: "herdr-app", args }) + "\\n");',
  "",
  "function option(name) {",
  "  const index = args.indexOf(name);",
  "  return index === -1 ? undefined : args[index + 1];",
  "}",
  "",
  "function readRows() {",
  '  try { return JSON.parse(readFileSync(env.HCS_ROWS, "utf8")); } catch { return { panes: [], next: 0 }; }',
  "}",
  "",
  "function writeRows(state) {",
  '  writeFileSync(env.HCS_ROWS, JSON.stringify(state));',
  "}",
  "",
  'if (args[0] === "status") {',
  '  process.stdout.write(env.HCS_STATUS || \'{"tab":"tab1","focused_pane":"paneA"}\');',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "ls") {',
  '  process.stdout.write(env.HCS_HERDR_LS || \'{"spaces":[{"id":"sp1","active":true,"tabs":[{"id":"tab1","active":true,"terminals":[{"terminal":"t4w","pane":"paneA"}]}]}]}\');',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "do" && args[1] === "pane.split") {',
  "  let value = 0;",
  '  try { value = Number(readFileSync(env.HCS_HERDR_COUNTER, "utf8")); } catch {}',
  "  value += 1;",
  '  writeFileSync(env.HCS_HERDR_COUNTER, String(value));',
  '  const failing = (env.HCS_FAIL_SPLIT || "").split(",").filter(Boolean);',
  "  if (failing.includes(String(value))) {",
  '    process.stdout.write(JSON.stringify({ error: "split failed" }));',
  "    process.exit(1);",
  "  }",
  "  const state = readRows();",
  '  const direction = option("--direction");',
  '  const targetPane = option("--pane");',
  "  let index = state.panes.findIndex((entry) => entry.pane === targetPane);",
  "  if (index === -1) {",
  '    state.panes.push({ pane: targetPane, terminal: "anchor", rows: Number(env.HCS_ANCHOR_ROWS || 32) });',
  "    index = state.panes.length - 1;",
  "  }",
  "  state.next += 1;",
  '  const pane = `pane${state.next}`;',
  '  const terminal = `tp${state.next}`;',
  "  const target = state.panes[index];",
  '  const rows = direction === "down" ? Math.floor(target.rows / 2) : target.rows;',
  '  if (direction === "down") target.rows -= rows;',
  "  state.panes.splice(index + 1, 0, { pane, terminal, rows });",
  "  writeRows(state);",
  "  process.stdout.write(JSON.stringify({ pane, terminal }));",
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "do" && args[1] === "pane.resize") {',
  "  const state = readRows();",
  '  const index = state.panes.findIndex((entry) => entry.pane === option("--pane"));',
  '  let delta = Math.round(Number(option("--px") || 40) / Number(env.HCS_PX_PER_ROW || 20));',
  "  if (delta < 1) delta = 1;",
  "  if (index !== -1) {",
  "    const current = state.panes[index];",
  '    if (option("--direction") === "up") {',
  "      if (index > 0) {",
  "        const above = state.panes[index - 1];",
  "        delta = Math.min(delta, above.rows - 1);",
  "        if (delta > 0) { above.rows -= delta; current.rows += delta; }",
  "      } else if (index + 1 < state.panes.length) {",
  "        delta = Math.min(delta, current.rows - 1);",
  "        if (delta > 0) { current.rows -= delta; state.panes[index + 1].rows += delta; }",
  "      }",
  "    } else if (index + 1 < state.panes.length) {",
  "      const next = state.panes[index + 1];",
  "      delta = Math.min(delta, next.rows - 1);",
  "      if (delta > 0) { current.rows += delta; next.rows -= delta; }",
  "    }",
  "    writeRows(state);",
  "  }",
  '  process.stdout.write(\'{"ok":true}\');',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "do" && args[1] === "pane.rename") {',
  '  const failing = (env.HCS_FAIL_PANE_RENAME || "").split(",").filter(Boolean);',
  '  if (failing.includes(option("--pane"))) {',
  '    process.stdout.write(JSON.stringify({ error: "rename failed" }));',
  "    process.exit(1);",
  "  }",
  '  process.stdout.write(\'{"ok":true}\');',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "do" && args[1] === "pane.focus") {',
  '  process.stdout.write(\'{"ok":true}\');',
  "  process.exit(0);",
  "}",
  "",
  'if (args[0] === "do" && args[1] === "pane.close") {',
  '  const paneIndex = args.indexOf("--pane");',
  '  const pane = paneIndex === -1 ? undefined : args[paneIndex + 1];',
  '  const failing = (env.HCS_FAIL_PANE_CLOSE || "").split(",").filter(Boolean);',
  "  if (failing.includes(pane)) {",
  '    process.stdout.write(JSON.stringify({ error: "close failed" }));',
  "    process.exit(1);",
  "  }",
  '  process.stdout.write(\'{"ok":true}\');',
  "  process.exit(0);",
  "}",
  "",
  'process.stderr.write("unexpected herdr-app call");',
  "process.exit(1);",
  "",
].join("\n");

function machine(name, state = "connected") {
  return { name, state, why: state === "connected" ? undefined : "down" };
}

function lives(...addresses) {
  return JSON.stringify({
    terminals: addresses.map((address) => ({
      address,
      state: "live",
      cwd: "/tmp",
      labels: { "hcs": "t4w" },
    })),
  });
}

function herdrLayout(terminals) {
  return JSON.stringify({
    spaces: [
      {
        id: "sp1",
        active: true,
        tabs: [{ id: "tab1", active: true, terminals }],
      },
    ],
  });
}

function optionOf(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function splitsOf(result) {
  return result.calls
    .filter((call) => call.bin === "herdr-app" && call.args[1] === "pane.split")
    .map((call) => call.args);
}

function renamesOf(result) {
  return result.calls
    .filter((call) => call.bin === "herdr-app" && call.args[1] === "pane.rename")
    .map((call) => call.args);
}

function runsOf(result) {
  return result.calls
    .filter((call) => call.bin === "hc" && call.args[0] === "run")
    .map((call) => call.args);
}

function sendsOf(result) {
  return result.calls
    .filter((call) => call.bin === "hc" && call.args[0] === "send")
    .map((call) => call.args);
}

/**
 * Sends grouped per sent text, in the order the lines went out. Repeated text
 * lands in the same group. Shells within a line are sent to in parallel, so
 * their order is not fixed.
 */
function sendsByLine(result) {
  const lines = new Map();
  for (const args of sendsOf(result)) {
    const text = args[args.length - 1];
    if (!lines.has(text)) lines.set(text, []);
    lines.get(text).push(args);
  }
  for (const group of lines.values()) group.sort((a, b) => (a[1] < b[1] ? -1 : 1));
  return [...lines.values()];
}

/** Sends the fixture recorded, with their start/end marks. */
async function sendMarks(timesPath) {
  return (await readFile(timesPath, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Peak number of sends that overlapped in the fixture's start/end marks. */
async function peakSendsOverlap(timesPath) {
  const marks = (await sendMarks(timesPath))
    .map((mark) => [mark.at, mark.phase === "start" ? 1 : -1])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let running = 0;
  let peak = 0;
  for (const [, delta] of marks) {
    running += delta;
    peak = Math.max(peak, running);
  }
  return peak;
}

function statePath() {
  return join(stateRoot, "hcs", "t4w.json");
}

async function readState() {
  return JSON.parse(await readFile(statePath(), "utf8"));
}

async function seedState(value) {
  await mkdir(join(stateRoot, "hcs"), { recursive: true });
  await writeFile(statePath(), JSON.stringify({ group: "t4w", children: [], panes: [], ...value }));
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "hcs-test-"));
  fakeHome = join(root, "home");
  stateRoot = join(root, "state");
  fixtureDir = join(root, "bin");
  registryPath = join(root, "registry.json");
  rowsPath = join(root, "rows.json");
  await mkdir(fakeHome, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  await mkdir(fixtureDir, { recursive: true });

  for (const [source, name] of [
    [hcFixture, "hc"],
    [herdrFixture, "herdr-app"],
  ]) {
    const entry = join(root, `${name}.js`);
    await writeFile(entry, source);
    const outfile = join(fixtureDir, windows ? `${name}.exe` : name);
    const result = await Bun.build({ entrypoints: [entry], compile: { outfile } });
    if (!result.success) throw new AggregateError(result.logs);
  }

  launcher = join(root, "dist", windows ? "hcs.exe" : "hcs");
  const result = await Bun.build({
    entrypoints: [resolve("src/hcs.js")],
    compile: { outfile: launcher },
  });
  if (!result.success) throw new AggregateError(result.logs);
}, 60000);

beforeEach(async () => {
  await rm(stateRoot, { recursive: true, force: true });
  await mkdir(stateRoot, { recursive: true });
  await rm(registryPath, { force: true });
  await rm(rowsPath, { force: true });
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function run(args, options = {}) {
  const log = join(root, `${crypto.randomUUID()}.jsonl`);
  const spawnEnv = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    XDG_STATE_HOME: stateRoot,
    LOCALAPPDATA: stateRoot,
    HC_TERMINAL_ID: "t4w",
    HCS_LOG: log,
    HCS_REGISTRY: registryPath,
    HCS_ROWS: rowsPath,
    HCS_ANCHOR_ROWS: "32",
    HCS_PX_PER_ROW: "20",
    HCS_COUNTER: join(root, `${crypto.randomUUID()}.counter`),
    HCS_HERDR_COUNTER: join(root, `${crypto.randomUUID()}.counter`),
    HCS_LS_SEQ_COUNTER: join(root, `${crypto.randomUUID()}.counter`),
    ...options.env,
  };
  const pathKey = Object.keys(spawnEnv).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  spawnEnv[pathKey] = `${fixtureDir}${delimiter}${spawnEnv[pathKey] ?? ""}`;
  const child = Bun.spawn([launcher, ...args], {
    cwd: options.cwd ?? fakeHome,
    env: spawnEnv,
    stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const calls = existsSync(log)
    ? (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    : [];
  return { code, stdout, stderr, calls };
}

test("--skill prints the agent skill", async () => {
  const result = await run(["--skill"]);

  expect(result.code).toBe(0);
  expect(result.stdout.startsWith("---\nname: hcs\n")).toBe(true);
  expect(result.stdout).toContain("hcs send");
  expect(result.calls).toHaveLength(0);
});

test("new starts a shell here and on connected machines, translating home folders", async () => {
  const project = join(fakeHome, "codebase", "test");
  await mkdir(project, { recursive: true });
  const result = await run(["new"], {
    cwd: project,
    env: {
      HCS_MACHINES: JSON.stringify({
        machines: [machine("d7l"), machine("wsl", "unreachable")],
      }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  const runs = runsOf(result);
  expect(runs).toHaveLength(2);
  expect(runs[0]).not.toContain("--no-notify");
  expect(runs[0]).not.toContain("--on");
  expect(optionOf(runs[0], "--cwd")).toBe(project);
  expect(optionOf(runs[0], "--label")).toBe("hcs=t4w");
  expect(optionOf(runs[1], "--on")).toBe("d7l");
  expect(optionOf(runs[1], "--cwd")).toBe("/home/ian/codebase/test");
  expect((await readState()).children.map((child) => child.address)).toEqual(["t1", "d7l/t2"]);
});

test("a translated folder keeps its name case", async () => {
  const project = join(fakeHome, "Documents", "Work");
  await mkdir(project, { recursive: true });
  const result = await run(["new", "--on", "d7l"], {
    cwd: project,
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(optionOf(runsOf(result)[0], "--cwd")).toBe("/home/ian/Documents/Work");
});

test("--on selects machines and --pwd sets folders per machine", async () => {
  const result = await run(
    ["new", "--on", "local,d7l", "--pwd", "/srv/all", "--pwd", "d7l=/opt/app"],
    {
      env: {
        HCS_MACHINES: JSON.stringify({
          machines: [machine("d7l"), machine("d9l")],
        }),
        HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
      },
    },
  );

  expect(result.code).toBe(0);
  const runs = runsOf(result);
  expect(runs).toHaveLength(2);
  expect(optionOf(runs[0], "--cwd")).toBe("/srv/all");
  expect(optionOf(runs[1], "--cwd")).toBe("/opt/app");
});

test("new --no-notify tells hc to leave out its notes", async () => {
  const result = await run(["new", "--no-notify"]);

  expect(result.code).toBe(0);
  expect(runsOf(result)[0]).toContain("--no-notify");
});

test("--on leaves out a machine named with !", async () => {
  const result = await run(["new", "--on", "!local"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l"), machine("wsl", "unreachable")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(runsOf(result).map((call) => optionOf(call, "--on") ?? "local")).toEqual(["d7l"]);
});

test("--on leaves out machines from an explicit list too", async () => {
  const result = await run(["new", "--on", "local,d7l,!d7l"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(runsOf(result).map((call) => optionOf(call, "--on") ?? "local")).toEqual(["local"]);
});

test("--on can leave out a machine that is not connected", async () => {
  const result = await run(["new", "--on", "local,!d9l"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l"), machine("d9l", "unreachable")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(runsOf(result).map((call) => optionOf(call, "--on") ?? "local")).toEqual(["local"]);
});

test("--on refuses an unknown machine after !", async () => {
  const result = await run(["new", "--on", "!typo"], {
    env: { HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }) },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain('unknown machine "typo"');
  expect(runsOf(result)).toHaveLength(0);
});

test("--on with every machine left out is an error", async () => {
  const result = await run(["new", "--on", "!local"], {
    env: { HCS_MACHINES: JSON.stringify({ machines: [] }) },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("no machines selected");
  expect(runsOf(result)).toHaveLength(0);
});

test("a relative --pwd given for one machine starts at its home", async () => {
  const result = await run(["new", "--on", "d7l", "--pwd", "d7l=sub"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(optionOf(runsOf(result)[0], "--cwd")).toBe("/home/ian/sub");
});

test("new --open shows the new shells in panes", async () => {
  const result = await run(["new", "--open"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(splitsOf(result)).toEqual([
    ["do", "pane.split", "--direction", "right", "--pane", "paneA", "--argv", '["hc","attach","t1"]'],
    ["do", "pane.split", "--direction", "down", "--pane", "pane1", "--argv", '["hc","attach","d7l/t2"]'],
  ]);
});

test("open names each pane [hcs] plus its machine", async () => {
  const result = await run(["new", "--open"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
    },
  });

  expect(result.code).toBe(0);
  expect(renamesOf(result)).toEqual([
    ["do", "pane.rename", "--pane", "pane1", "--name", "[hcs] local"],
    ["do", "pane.rename", "--pane", "pane2", "--name", "[hcs] d7l"],
  ]);
});

test("a pane that cannot be named leaves the shell open", async () => {
  const result = await run(["new", "--open"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
      HCS_FAIL_PANE_RENAME: "pane1",
    },
  });

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("cannot name pane1");
  expect((await readState()).panes.map((pane) => pane.child)).toEqual(["t1", "d7l/t2"]);
});

test("a machine named in --on that is not connected is an error", async () => {
  const result = await run(["new", "--on", "local,wsl"], {
    env: { HCS_MACHINES: JSON.stringify({ machines: [machine("wsl", "unreachable")] }) },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("unreachable");
  expect(runsOf(result)).toHaveLength(0);
});

test("new keeps the shells it started when one machine fails", async () => {
  const result = await run(["new"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
      HCS_FAIL_RUN: "d7l",
    },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("d7l");
  expect((await readState()).children.map((child) => child.address)).toEqual(["t1"]);
});

test("send types the joined arguments into every shell", async () => {
  const result = await run(["send", "echo", "hello", "world"], {
    env: { HCS_LS: lives("t1", "d7l/t2") },
  });

  expect(result.code).toBe(0);
  expect(sendsByLine(result)).toEqual([
    [
      ["send", "d7l/t2", "--", "echo hello world"],
      ["send", "t1", "--", "echo hello world"],
    ],
  ]);
});

test("send reaches a line's shells in parallel", async () => {
  const timesPath = join(root, `${crypto.randomUUID()}.times.jsonl`);
  const result = await run(["send", "echo hi"], {
    env: {
      HCS_LS: lives("t1", "t2", "t3", "t4"),
      HCS_SEND_SLOTS: "4",
      HCS_SEND_SLEEP_MS: "400",
      HCS_SEND_TIMES: timesPath,
    },
  });

  expect(result.code).toBe(0);
  expect(sendsOf(result)).toHaveLength(4);
  expect(await peakSendsOverlap(timesPath)).toBeGreaterThan(1);
});

test("send caps how many shells a line goes to at once", async () => {
  const timesPath = join(root, `${crypto.randomUUID()}.times.jsonl`);
  const result = await run(["send", "echo hi"], {
    env: {
      HCS_LS: lives("t1", "t2", "t3", "t4"),
      HCS_SEND_SLOTS: "2",
      HCS_SEND_SLEEP_MS: "400",
      HCS_SEND_TIMES: timesPath,
    },
  });

  expect(result.code).toBe(0);
  expect(sendsOf(result)).toHaveLength(4);
  const peak = await peakSendsOverlap(timesPath);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(2);
});

test("send ignores unusable HCS_SEND_SLOTS values and still sends every shell", async () => {
  for (const value of ["0", "-1", "1.5", "abc", ""]) {
    const result = await run(["send", "echo hi"], {
      env: { HCS_LS: lives("t1", "d7l/t2"), HCS_SEND_SLOTS: value },
    });
    expect({ value, code: result.code, sends: sendsOf(result).length }).toEqual({
      value,
      code: 0,
      sends: 2,
    });
  }
});

test("send reports each shell in group order even when sends finish out of order", async () => {
  const result = await run(["send", "echo hi"], {
    env: {
      HCS_LS: lives("t1", "d7l/t2", "t3"),
      HCS_SEND_SLOTS: "3",
      HCS_SEND_SLOW: "t1",
      HCS_SEND_SLOW_MS: "400",
      HCS_FAIL_SEND: "d7l/t2",
    },
  });

  expect(result.code).toBe(1);
  expect(result.stdout.trim().split("\n")).toEqual(["sent to t1", "sent to t3"]);
  expect(result.stderr).toContain("hcs: d7l/t2: hc send failed");
  expect(result.stderr).toContain("1 send(s) failed");
});

test("send --no-notes unsets HC_TERMINAL_ID so the text arrives raw", async () => {
  const env = { HCS_LS: lives("t1", "d7l/t2") };

  const tagged = await run(["send", "echo hi"], { env });
  expect(tagged.code).toBe(0);
  expect(sendsOf(tagged)).toHaveLength(2);
  expect(
    tagged.calls.filter((call) => call.args[0] === "send").map((call) => call.terminal_id),
  ).toEqual(["t4w", "t4w"]);

  const raw = await run(["send", "--no-notes", "echo hi"], { env });
  expect(raw.code).toBe(0);
  expect(sendsByLine(raw)).toEqual([
    [
      ["send", "d7l/t2", "--", "echo hi"],
      ["send", "t1", "--", "echo hi"],
    ],
  ]);
  expect(
    raw.calls.filter((call) => call.args[0] === "send").map((call) => call.terminal_id),
  ).toEqual([null, null]);
});

test("--no-notify and --no-notes are refused with the wrong command", async () => {
  const notNew = await run(["send", "--no-notify", "echo hi"], { env: { HCS_LS: lives("t1") } });
  expect(notNew.code).toBe(1);
  expect(notNew.stderr).toContain("--no-notify is only for new");
  expect(notNew.calls).toHaveLength(0);

  const notSend = await run(["new", "--no-notes"]);
  expect(notSend.code).toBe(1);
  expect(notSend.stderr).toContain("--no-notes is only for send");
  expect(notSend.calls).toHaveLength(0);
});

test("send reads the command from stdin and keeps going after a failed send", async () => {
  const result = await run(["send"], {
    stdin: "echo one\necho two\n",
    env: {
      HCS_LS: lives("t1", "d7l/t2"),
      HCS_FAIL_SEND: "d7l/t2",
    },
  });

  expect(result.code).toBe(1);
  const sends = sendsOf(result);
  expect(sends.map((args) => args[3])).toEqual(["echo one", "echo one", "echo two", "echo two"]);
  expect(sends.filter((args) => args[1] === "t1").map((args) => args[3])).toEqual([
    "echo one",
    "echo two",
  ]);
  expect(result.stderr).toContain("2 send(s) failed");
});

test("send without a command sends each stdin line as it arrives", async () => {
  const result = await run(["send"], {
    stdin: "echo one\necho two\n",
    env: { HCS_LS: lives("t1", "d7l/t2") },
  });

  expect(result.code).toBe(0);
  expect(sendsByLine(result)).toEqual([
    [
      ["send", "d7l/t2", "--", "echo one"],
      ["send", "t1", "--", "echo one"],
    ],
    [
      ["send", "d7l/t2", "--", "echo two"],
      ["send", "t1", "--", "echo two"],
    ],
  ]);
  // A line must finish on every shell before the next line starts.
  expect(sendsOf(result).map((args) => args[3])).toEqual([
    "echo one",
    "echo one",
    "echo two",
    "echo two",
  ]);
});

test("send finishes a line on every shell before starting the next", async () => {
  const timesPath = join(root, `${crypto.randomUUID()}.times.jsonl`);
  const result = await run(["send"], {
    stdin: "echo one\necho two\n",
    env: {
      HCS_LS: lives("t1", "d7l/t2"),
      HCS_SEND_SLEEP_MS: "300",
      HCS_SEND_TIMES: timesPath,
    },
  });

  expect(result.code).toBe(0);
  const marks = await sendMarks(timesPath);
  const earliestStart = (text) =>
    Math.min(...marks.filter((m) => m.text === text && m.phase === "start").map((m) => m.at));
  const latestEnd = (text) =>
    Math.max(...marks.filter((m) => m.text === text && m.phase === "end").map((m) => m.at));
  expect(earliestStart("echo two")).toBeGreaterThanOrEqual(latestEnd("echo one"));
});

test("send ignores stdin lines that start with <hc as notes to a parent", async () => {
  const result = await run(["send"], {
    stdin: "<hc from t7 note>\necho one\n<hc another>\n",
    env: { HCS_LS: lives("t1", "d7l/t2") },
  });

  expect(result.code).toBe(0);
  expect(sendsByLine(result)).toEqual([
    [
      ["send", "d7l/t2", "--", "echo one"],
      ["send", "t1", "--", "echo one"],
    ],
  ]);
});

test("send looks up the group's shells again before each stdin line", async () => {
  const sequence = [
    JSON.parse(lives("t1", "d7l/t2")).terminals,
    JSON.parse(lives("t1", "d7l/t2")).terminals,
    JSON.parse(lives("t1")).terminals,
    JSON.parse(lives("t1", "d7l/t3")).terminals,
  ];
  const seqPath = join(root, `${crypto.randomUUID()}.ls.json`);
  await writeFile(seqPath, JSON.stringify(sequence));

  const result = await run(["send"], {
    stdin: "echo one\necho two\necho three\n",
    env: { HCS_LS_SEQ: seqPath },
  });

  expect(result.code).toBe(0);
  expect(sendsByLine(result)).toEqual([
    [
      ["send", "d7l/t2", "--", "echo one"],
      ["send", "t1", "--", "echo one"],
    ],
    [["send", "t1", "--", "echo two"]],
    [
      ["send", "d7l/t3", "--", "echo three"],
      ["send", "t1", "--", "echo three"],
    ],
  ]);
  expect(sendsOf(result).map((args) => args[3])).toEqual([
    "echo one",
    "echo one",
    "echo two",
    "echo three",
    "echo three",
  ]);
});

test("send reports lines that had no shells left in the group", async () => {
  const seqPath = join(root, `${crypto.randomUUID()}.ls.json`);
  await writeFile(
    seqPath,
    JSON.stringify([JSON.parse(lives("t1")).terminals, [], []]),
  );

  const result = await run(["send"], {
    stdin: "echo one\necho two\n",
    env: { HCS_LS_SEQ: seqPath },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain('line 1 skipped: no shells in group "t4w"');
  expect(result.stderr).toContain("2 line(s) had no shells");
  expect(result.calls.filter((call) => call.args[0] === "send")).toHaveLength(0);
});

test("send reports a line whose shell lookup failed", async () => {
  const seqPath = join(root, `${crypto.randomUUID()}.ls.json`);
  await writeFile(
    seqPath,
    JSON.stringify([
      JSON.parse(lives("t1")).terminals,
      { error: "core is down" },
      JSON.parse(lives("t1")).terminals,
    ]),
  );

  const result = await run(["send"], {
    stdin: "echo one\necho two\n",
    env: { HCS_LS_SEQ: seqPath },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain(
    'line 1 skipped: hc ls failed: {"error":{"kind":"failed","message":"core is down"}}',
  );
  expect(result.stderr).toContain("1 line(s) could not look up the group");
  expect(sendsByLine(result)).toEqual([[["send", "t1", "--", "echo two"]]]);
});

test("ls lists the group's shells with machine and folder", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  const setup = await run(["new", "--pwd", "local=/work", "--pwd", "d7l=/srv"], { env });
  expect(setup.code).toBe(0);

  const result = await run(["ls"], { env });
  expect(result.code).toBe(0);
  expect(result.stdout).toBe("t1      local  /work\nd7l/t2  d7l    /srv\n");
});

test("ls prints nothing for an empty group", async () => {
  const result = await run(["ls", "--group", "empty"], { env: {} });

  expect(result.code).toBe(0);
  expect(result.stdout).toBe("");
});

test("open splits right then down and skips shells that are already attached", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  expect((await run(["new"], { env })).code).toBe(0);

  const first = await run(["open"], { env: { ...env, HCS_LS: lives("t1", "d7l/t2") } });
  expect(first.code).toBe(0);
  expect(splitsOf(first)).toEqual([
    ["do", "pane.split", "--direction", "right", "--pane", "paneA", "--argv", '["hc","attach","t1"]'],
    ["do", "pane.split", "--direction", "down", "--pane", "pane1", "--argv", '["hc","attach","d7l/t2"]'],
  ]);

  const second = await run(["open"], {
    env: {
      ...env,
      HCS_LS: lives("t1", "d7l/t2"),
      HCS_HERDR_LS: herdrLayout([
        { terminal: "t4w", pane: "paneA" },
        { terminal: "tp1", pane: "pane1" },
        { terminal: "tp2", pane: "pane2" },
      ]),
      HCS_GETS: JSON.stringify({
        t4w: { argv: ["pwsh"] },
        tp1: { argv: ["hc", "attach", "t1"] },
        tp2: { argv: ["hc", "attach", "d7l/t2"] },
      }),
    },
  });
  expect(second.code).toBe(0);
  expect(splitsOf(second)).toHaveLength(0);
  expect(second.stdout).toContain("already open t1");
  expect(second.stdout).toContain("already open d7l/t2");
});

test("open from a remote pane attaches only shells on that machine", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  expect((await run(["new"], { env })).code).toBe(0);

  const result = await run(["open", "--group", "t4w"], {
    env: {
      ...env,
      HC_TERMINAL_ID: "d7l/t3",
      HCS_HERDR_LS: herdrLayout([{ terminal: "d7l/t3", pane: "d7l/paneA" }]),
      HCS_GETS: JSON.stringify({ "d7l/t3": { argv: ["zsh"] } }),
    },
  });

  expect(result.code).toBe(0);
  expect(splitsOf(result)).toEqual([
    ["do", "pane.split", "--direction", "right", "--pane", "d7l/paneA", "--argv", '["hc","attach","t2"]'],
  ]);
  expect(result.stderr).toContain("cannot attach t1");
});

test("close closes attach panes first, then ends every shell", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  expect((await run(["new"], { env })).code).toBe(0);

  const result = await run(["close"], {
    env: {
      ...env,
      HCS_LS: lives("t1", "d7l/t2"),
      HCS_HERDR_LS: herdrLayout([
        { terminal: "t4w", pane: "paneA" },
        { terminal: "tp1", pane: "pane1" },
        { terminal: "tp2", pane: "pane2" },
      ]),
      HCS_GETS: JSON.stringify({
        t4w: { argv: ["pwsh"] },
        tp1: { argv: ["hc", "attach", "t1"] },
        tp2: { argv: ["hc", "attach", "d7l/t2"] },
      }),
    },
  });

  expect(result.code).toBe(0);
  const steps = result.calls
    .map((call) => {
      if (call.bin === "herdr-app" && call.args[1] === "pane.close") return "pane.close";
      if (call.bin === "hc" && (call.args[0] === "kill" || call.args[0] === "rm")) {
        return `${call.args[0]} ${call.args[1]}`;
      }
      return null;
    })
    .filter(Boolean);
  expect(steps).toEqual(["pane.close", "pane.close", "kill t1", "rm t1", "kill d7l/t2", "rm d7l/t2"]);
  expect(existsSync(statePath())).toBe(false);
});

test("open keeps a failed split from cutting the anchor pane", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  expect((await run(["new"], { env })).code).toBe(0);

  const result = await run(["open"], { env: { ...env, HCS_FAIL_SPLIT: "1" } });

  expect(result.code).toBe(1);
  const splits = splitsOf(result);
  expect(splits).toHaveLength(2);
  expect(splits[1]).toEqual([
    "do",
    "pane.split",
    "--direction",
    "right",
    "--pane",
    "paneA",
    "--argv",
    '["hc","attach","d7l/t2"]',
  ]);
});

test("open stacks new panes below an existing attached shell", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  expect((await run(["new"], { env })).code).toBe(0);

  const result = await run(["open"], {
    env: {
      ...env,
      HCS_HERDR_LS: herdrLayout([
        { terminal: "t4w", pane: "paneA" },
        { terminal: "tp9", pane: "pane9" },
      ]),
      HCS_GETS: JSON.stringify({
        t4w: { argv: ["pwsh"] },
        tp9: { argv: ["hc", "attach", "t1"], rows: 20 },
      }),
    },
  });

  expect(result.code).toBe(0);
  expect(splitsOf(result)).toEqual([
    ["do", "pane.split", "--direction", "down", "--pane", "pane9", "--argv", '["hc","attach","d7l/t2"]'],
  ]);
  expect(result.stdout).toContain("already open t1");
});

test("open equalizes the stack and refocuses this terminal", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l"), machine("d9l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian", d9l: "/Users/ian" }),
  };
  expect((await run(["new", "--on", "local,d7l,d9l"], { env })).code).toBe(0);

  const result = await run(["open"], { env });
  expect(result.code).toBe(0);

  const rows = JSON.parse(await readFile(rowsPath, "utf8"))
    .panes.filter((pane) => pane.terminal.startsWith("tp"))
    .map((pane) => pane.rows);
  expect(rows).toHaveLength(3);
  expect(Math.max(...rows) - Math.min(...rows)).toBeLessThanOrEqual(1);

  const herdrCalls = result.calls.filter((call) => call.bin === "herdr-app");
  expect(herdrCalls.at(-1).args).toEqual(["do", "pane.focus", "--pane", "paneA"]);
  expect(herdrCalls.some((call) => call.args[1] === "pane.resize")).toBe(true);
});

test("close retries a recorded pane after its shell was removed", async () => {
  await seedState({
    children: [{ machine: "d7l", address: "d7l/t2", pwd: "/tmp" }],
    panes: [{ pane: "pane1", terminal: "tp1", child: "d7l/t2" }],
  });
  const env = {
    HCS_HERDR_LS: herdrLayout([
      { terminal: "t4w", pane: "paneA" },
      { terminal: "tp1", pane: "pane1" },
    ]),
    HCS_GETS: JSON.stringify({
      t4w: { argv: ["pwsh"] },
      tp1: { argv: ["hc", "attach", "d7l/t2"] },
      "d7l/t2": { state: "live", labels: { "hcs": "t4w" }, argv: ["zsh"] },
    }),
  };

  const first = await run(["close"], {
    env: { ...env, HCS_FAIL_PANE_CLOSE: "pane1" },
  });
  expect(first.code).toBe(1);
  expect(
    first.calls.filter((call) => call.args[1] === "pane.close").map((call) => call.args),
  ).toEqual([["do", "pane.close", "--pane", "pane1"]]);
  const afterFirst = await readState();
  expect(afterFirst.children).toEqual([]);
  expect(afterFirst.panes.map((pane) => pane.pane)).toEqual(["pane1"]);

  const second = await run(["close"], { env });
  expect(second.code).toBe(0);
  expect(
    second.calls.filter((call) => call.args[1] === "pane.close").map((call) => call.args),
  ).toEqual([["do", "pane.close", "--pane", "pane1"]]);
  expect(existsSync(statePath())).toBe(false);
});

test("open works without a saved state file", async () => {
  const result = await run(["open"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
      HCS_LS: lives("t1", "d7l/t2"),
    },
  });

  expect(result.code).toBe(0);
  expect(splitsOf(result)).toEqual([
    ["do", "pane.split", "--direction", "right", "--pane", "paneA", "--argv", '["hc","attach","t1"]'],
    ["do", "pane.split", "--direction", "down", "--pane", "pane1", "--argv", '["hc","attach","d7l/t2"]'],
  ]);
  expect((await readState()).panes.map((pane) => pane.child)).toEqual(["t1", "d7l/t2"]);
});

test("close forgets a recorded shell whose labels changed", async () => {
  await seedState({ children: [{ machine: "d7l", address: "d7l/t2", pwd: "/tmp" }] });

  const result = await run(["close"], {
    env: { HCS_GETS: JSON.stringify({ "d7l/t2": { state: "live", labels: {} } }) },
  });

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("not this group's shell");
  expect(result.calls.filter((call) => call.args[0] === "kill")).toHaveLength(0);
  expect(existsSync(statePath())).toBe(false);
});

test("close keeps a recorded shell it cannot check", async () => {
  await seedState({ children: [{ machine: "d7l", address: "d7l/t2", pwd: "/tmp" }] });

  const result = await run(["close"], { env: { HCS_FAIL_GET: "d7l/t2" } });

  expect(result.code).toBe(1);
  expect((await readState()).children.map((child) => child.address)).toEqual(["d7l/t2"]);
});

test("close forgets a recorded shell that no longer exists", async () => {
  await seedState({ children: [{ machine: "d7l", address: "d7l/t9", pwd: "/tmp" }] });

  const result = await run(["close"], { env: {} });

  expect(result.code).toBe(0);
  expect(result.calls.filter((call) => call.args[0] === "kill")).toHaveLength(0);
  expect(existsSync(statePath())).toBe(false);
});

test("close leaves a repurposed recorded pane alone", async () => {
  await seedState({ panes: [{ pane: "pane1", terminal: "tp-old", child: "d7l/t2" }] });

  const result = await run(["close"], {
    env: {
      HCS_HERDR_LS: herdrLayout([
        { terminal: "t4w", pane: "paneA" },
        { terminal: "tp1", pane: "pane1" },
      ]),
      HCS_GETS: JSON.stringify({
        t4w: { argv: ["pwsh"] },
        tp1: { argv: ["hc", "attach", "d7l/t2"] },
      }),
    },
  });

  expect(result.code).toBe(0);
  expect(result.calls.filter((call) => call.args[1] === "pane.close")).toHaveLength(0);
  expect(existsSync(statePath())).toBe(false);
});

test("new --open reports failed machines and panes together", async () => {
  const result = await run(["new", "--open"], {
    env: {
      HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
      HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
      HCS_FAIL_RUN: "d7l",
      HCS_FAIL_SPLIT: "1",
    },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("1 of 2 machine(s) failed");
  expect(result.stderr).toContain("some shells could not be shown");
});

test("close keeps shells it could not remove", async () => {
  const env = {
    HCS_MACHINES: JSON.stringify({ machines: [machine("d7l")] }),
    HCS_HOMES: JSON.stringify({ d7l: "/home/ian" }),
  };
  expect((await run(["new"], { env })).code).toBe(0);

  const result = await run(["close"], {
    env: {
      ...env,
      HCS_LS: lives("t1", "d7l/t2"),
      HCS_FAIL_TERMINALS: JSON.stringify({ "d7l/t2": true }),
    },
  });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("d7l/t2");
  expect((await readState()).children.map((child) => child.address)).toEqual(["d7l/t2"]);
});
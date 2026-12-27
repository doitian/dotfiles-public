import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMiseSandbox, globalConfig } from "./helpers/mise.js";

const tasks = Bun.TOML.parse(await Bun.file(globalConfig).text()).tasks;
const repoBuild = Bun.TOML.parse(await Bun.file(fileURLToPath(new URL("../mise.toml", import.meta.url))).text()).tasks.build;
const windows = process.platform === "win32";
const macos = process.platform === "darwin";
let sandbox;

setDefaultTimeout(20000);

beforeEach(async () => {
  sandbox = await createMiseSandbox();
});

afterEach(async () => {
  await sandbox?.cleanup();
});

async function run(...args) {
  const result = await sandbox.run(args);
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return result.stdout + result.stderr;
}

async function readConfig(name = "mise.toml") {
  return Bun.TOML.parse(await Bun.file(join(sandbox.project, name)).text());
}

test("mise loads every global task and validates its syntax and dependencies", async () => {
  const result = await sandbox.run(["tasks", "ls", "--hidden", "--json"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const loaded = JSON.parse(result.stdout);
  expect(loaded.map((task) => task.name).sort()).toEqual(Object.keys(tasks).sort());
  expect(loaded.every((task) => task.global)).toBe(true);
  await run("tasks", "validate");
});

test("mise validation fails for malformed TOML", async () => {
  await writeFile(join(sandbox.config, "config.toml"), "[tasks.broken\n");
  expect((await sandbox.run(["tasks", "validate"])).exitCode).not.toBe(0);
});

test("mise validation fails for missing task dependencies", async () => {
  await writeFile(join(sandbox.config, "config.toml"), '[tasks.broken]\ndepends = ["missing"]\n');
  expect((await sandbox.run(["tasks", "validate"])).exitCode).not.toBe(0);
});

test.each(["g:up:uv", "g:up:bun", "g:up:plugins", "g:up:repos", "g:add:uv:all", "g:add:bun:all", "g:add:gh:all"])(
  "%s resolves its command without executing it",
  async (name) => {
    const info = await sandbox.run(["tasks", "info", name, "--json"]);
    expect(info.exitCode, info.stderr).toBe(0);
    const runText = [JSON.parse(info.stdout).run].flat().join("\n");
    for (const command of [tasks[name].run].flat()) {
      expect(runText).toContain(command);
    }
    await run("run", "--dry-run", name);
  },
);

test("installer sprite selects the platform's command and shell", async () => {
  const result = await sandbox.run(["tasks", "info", "--json", "g:add:sprite"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const task = JSON.parse(result.stdout);
  expect(task.shell).toBe(windows
    ? "pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -Command"
    : "bash -c -o errexit");
  const output = await run("run", "--dry-run", "g:add:sprite");
  expect(output).toContain(windows ? "Invoke-WebRequest" : "curl");
  expect(task.run.join("\n")).toContain(windows ? "finally { Remove-Item -LiteralPath" : "| bash");
  expect(task.run.join("\n")).not.toContain(windows ? "| bash" : "Invoke-WebRequest");
});

test("installer agy skips aliases everywhere and shell profile edits outside Windows", async () => {
  const result = await sandbox.run(["tasks", "info", "--json", "g:add:agy"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const task = JSON.parse(result.stdout);
  expect(task.shell).toBe(windows
    ? "pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -Command"
    : "bash -c -o errexit -o pipefail");
  const output = await run("run", "--dry-run", "g:add:agy");
  expect(output).toContain(windows ? "Invoke-WebRequest" : 'installer="$(mktemp)"');
  const script = task.run.join("\n");
  expect(script).toContain(windows
    ? "Invoke-WebRequest 'https://antigravity.google/cli/install.ps1'"
    : "curl -fsSL https://antigravity.google/cli/install.sh");
  expect(script).toContain(windows ? "--skip-aliases" : "--skip-path --skip-aliases");
  if (windows) expect(script).not.toContain("--skip-path");
  expect(script).toContain(windows
    ? "finally { Remove-Item -LiteralPath"
    : 'bash "$installer"');
  expect(script).not.toContain(windows ? 'bash "$installer"' : "Invoke-WebRequest");
});

test.skipIf(windows)("installer agy downloads, patches, runs, and cleans up install.sh", async () => {
  const recordPath = join(sandbox.project, "agy-install-args.txt");
  const fakeAgy = join(sandbox.root, "bin", "fake-agy");
  await writeFile(fakeAgy, `#!/bin/sh\nprintf '%s\n' "$@" > ${JSON.stringify(recordPath)}\n`, { mode: 0o755 });
  const fakeCurl = join(sandbox.root, "bin", "curl");
  await writeFile(fakeCurl, `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi
done
cat <<'EOF' > "$out"
#!/bin/bash
BINARY_PATH=${JSON.stringify(fakeAgy)}
"$BINARY_PATH" install || true
EOF
`, { mode: 0o755 });
  await run("run", "g:add:agy");
  const args = (await Bun.file(recordPath).text()).trim().split("\n");
  expect(args).toEqual(["install", "--skip-path", "--skip-aliases"]);
});

test.skipIf(windows)("installer agy aborts if install.sh no longer matches expected handoff", async () => {
  const fakeCurl = join(sandbox.root, "bin", "curl");
  await writeFile(fakeCurl, `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi
done
printf '#!/bin/bash\necho unexpected\n' > "$out"
`, { mode: 0o755 });
  const result = await sandbox.run(["run", "g:add:agy"]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("Expected agy install invocation not found in install.sh");
});

test("installer composio selects the documented platform installer", async () => {
  const result = await sandbox.run(["tasks", "info", "--json", "g:add:composio"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const task = JSON.parse(result.stdout);
  expect(task.shell).toBe(windows
    ? "pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -Command"
    : "bash -c -o errexit -o pipefail");
  const script = task.run.join("\n");
  expect(script).toContain(windows
    ? "https://raw.githubusercontent.com/ComposioHQ/composio/next/install.ps1"
    : "https://composio.dev/install | sh -s -- --no-plugins");
  expect(script).not.toContain(windows ? "curl" : "Invoke-WebRequest");
  await run("run", "--dry-run", "g:add:composio");
});

test("g:up alias pulls the local checkouts, chooses the platform updater, and then cleans up", async () => {
  const output = await run("run", "--dry-run", "g:up");
  const repos = "g-up-repos";
  const update = windows ? "g-up-all-windows" : macos ? "g-up-all-macos" : "g-up-all-linux";
  const clean = windows ? "scoop cleanup -a -k" : macos ? "brew cleanup" : "true";
  expect(output).toContain(update);
  expect(output).toContain(clean);
  expect(output.indexOf(repos)).toBeLessThan(output.indexOf(update));
  expect(output.indexOf(update)).toBeLessThan(output.indexOf(clean));
});

test("long-running package tasks emit OSC progress", () => {
  for (const name of [
    "g:up:uv",
    "g:up:bun",
    "g:add:uv:all",
    "g:add:bun:all",
    "g:add:gh:all",
    "g:add:pi:all",
    "g:claude:ce:enable",
    "g:opencode:ce:enable",
    "g:pi:ce:enable",
    "p:claude:ce:enable",
    "p:opencode:ce:enable",
    "p:pi:ce:enable",
  ]) {
    for (const command of [tasks[name].run].flat()) {
      expect(command, name).toMatch(/^osc-progress( \d+\/\d+)? /);
    }
  }
  for (const name of ["g:add:bun:all", "g:add:pi:all", "g:claude:ce:enable", "p:claude:ce:enable"]) {
    const commands = [tasks[name].run].flat();
    commands.forEach((command, index) => {
      expect(command, name).toMatch(new RegExp(`^osc-progress ${index + 1}/${commands.length} `));
    });
  }
  expect(tasks["g:clean:all"].run_windows).toMatch(/^osc-progress /);
});

test("g:up:all is raw so package managers can read the terminal", async () => {
  const result = await sandbox.run(["tasks", "info", "g:up", "--json"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).raw).toBe(true);
});

test("preset:ide resolves all editor presets", async () => {
  const output = await run("run", "--dry-run", "preset:ide");
  for (const command of ["preset-neovim", "preset-vscode", "preset-claude"]) {
    expect(output).toContain(command);
  }
});

test("opencode plugin installation is global", async () => {
  await sandbox.linkScript("osc-progress", "");
  await sandbox.recordCommand("opencode");
  const plugin = "compound-engineering@git+https://github.com/EveryInc/compound-engineering-plugin.git";
  await run("run", "g:opencode:ce:enable");
  expect(await Bun.file(join(sandbox.project, "opencode-args.json")).json())
    .toEqual(["plugin", plugin, "-g", "-f"]);
});

test("pi plugin installation is global", async () => {
  await sandbox.linkScript("osc-progress", "");
  await sandbox.recordCommand("pi");
  await run("run", "g:pi:ce:enable");
  expect(await Bun.file(join(sandbox.project, "pi-args.json")).json())
    .toEqual(["install", "git:github.com/EveryInc/compound-engineering-plugin"]);
});

test("pi plugin removal is global", async () => {
  await sandbox.recordCommand("pi");
  await run("run", "g:pi:ce:disable");
  expect(await Bun.file(join(sandbox.project, "pi-args.json")).json())
    .toEqual(["remove", "git:github.com/EveryInc/compound-engineering-plugin"]);
});

test("opencode plugin installation is project-scoped", async () => {
  await sandbox.linkScript("osc-progress", "");
  await sandbox.recordCommand("opencode");
  const plugin = "compound-engineering@git+https://github.com/EveryInc/compound-engineering-plugin.git";
  await run("run", "p:opencode:ce:enable");
  expect(await Bun.file(join(sandbox.project, "opencode-args.json")).json())
    .toEqual(["plugin", plugin, "-f"]);
});

test("pi plugin installation is project-scoped", async () => {
  await sandbox.linkScript("osc-progress", "");
  await sandbox.recordCommand("pi");
  await run("run", "p:pi:ce:enable");
  expect(await Bun.file(join(sandbox.project, "pi-args.json")).json())
    .toEqual(["install", "-l", "git:github.com/EveryInc/compound-engineering-plugin"]);
});

test("pi plugin removal is project-scoped", async () => {
  await sandbox.recordCommand("pi");
  await run("run", "p:pi:ce:disable");
  expect(await Bun.file(join(sandbox.project, "pi-args.json")).json())
    .toEqual(["remove", "-l", "git:github.com/EveryInc/compound-engineering-plugin"]);
});

test.each(["claude-code", "omp", "agy"])("g:mcp forwards valid arguments for %s", async (agent) => {
  expect(await run("run", "--dry-run", "g:mcp", "status", agent, "test-server"))
    .toContain(`g-mcp status ${agent} test-server`);
});

test.each(["claude-code", "omp", "agy"])("p:mcp forwards valid arguments with project scope for %s", async (agent) => {
  expect(await run("run", "--dry-run", "p:mcp", "status", agent, "test-server"))
    .toContain(`g-mcp --project status ${agent} test-server`);
});

test.each([
  ["invalid", "claude-code", "test-server"],
  ["status"],
])("g:mcp rejects invalid or missing arguments %j", async (...args) => {
  const result = await sandbox.run(["run", "--dry-run", "g:mcp", ...args]);
  expect(result.exitCode).not.toBe(0);
});

test("preset:python creates venv settings while preserving existing configuration", async () => {
  await writeFile(join(sandbox.project, "mise.toml"), '[env]\nKEEP = "original"\n');
  await run("run", "preset:python");
  const config = await readConfig();
  expect(config.env.KEEP).toBe("original");
  expect(config.env._.python.venv).toEqual({ path: ".venv", create: true });
});

test("preset:node preserves the config_root template and is repeatable", async () => {
  await run("run", "preset:node");
  await run("run", "preset:node");
  expect((await readConfig()).env._.path).toEqual(["{{config_root}}/node_modules/.bin"]);
});

test("preset:pre-commit creates a typos task and aggregate dependency", async () => {
  await run("run", "preset:pre-commit");
  const config = await readConfig();
  expect(config.tasks["pre-commit:typos"].run).toBe("typos");
  expect(config.tasks["pre-commit"].depends).toEqual(["pre-commit:*"]);
});

test.each([
  ["Makefile", "make"],
  ["Cargo.toml", "cargo build"],
  ["go.mod", "go build"],
  ["pyproject.toml", "python -m build"],
  ["CMakeLists.txt", "cmake --build build"],
  ["stack.yaml", "stack build"],
  ["package.json", "npm run build"],
])("preset:default detects %s", async (file, command) => {
  await sandbox.linkScript("preset-default");
  await writeFile(join(sandbox.project, file), file === "package.json" ? "{}" : "");
  await run("run", "preset:default");
  expect((await readConfig()).tasks.default.run).toBe(command);
});

test("preset:default fails when no build system is recognized", async () => {
  await sandbox.linkScript("preset-default");
  const result = await sandbox.run(["run", "preset:default"]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("No recognizable build system found");
});

test("build reruns when dist is empty instead of skipping on auto-outputs", async () => {
  await mkdir(join(sandbox.project, "src"), { recursive: true });
  await Promise.all([
    writeFile(join(sandbox.project, "package.json"), "{}"),
    writeFile(join(sandbox.project, "bun.lock"), ""),
    writeFile(join(sandbox.project, "build.js"), ""),
    writeFile(join(sandbox.project, "src/hello.js"), ""),
    writeFile(join(sandbox.project, "write-dist.js"), 'await Bun.write("dist/out", "built");\n'),
  ]);
  const outputs = repoBuild.outputs ? `outputs = ${JSON.stringify(repoBuild.outputs)}\n` : "";
  await writeFile(
    join(sandbox.project, "mise.toml"),
    `[tasks.build]
run = "bun write-dist.js"
sources = ${JSON.stringify(repoBuild.sources)}
${outputs}`,
  );
  await run("run", "build");
  await rm(join(sandbox.project, "dist"), { recursive: true, force: true });
  const output = await run("run", "build");
  expect(output).not.toContain("sources up-to-date, skipping");
  expect(await Bun.file(join(sandbox.project, "dist/out")).text()).toBe("built");
});

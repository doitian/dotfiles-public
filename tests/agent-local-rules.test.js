import { $ } from "bun";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve("src/agent-local-rules.js");
const SOURCE = "CLAUDE.local.md";
const TARGETS = [".agents/GEMINI.md", ".omp/RULES.md", ".pi/APPEND_SYSTEM.md"];

let root;
let editor;
let nvim;

beforeAll(async () => {
  // Windows runners have an 8.3 short name in the temp path; use the resolved one.
  root = await realpath(await mkdtemp(join(tmpdir(), "agent-local-rules-test-")));
  const editorSource = join(root, "editor.js");
  await writeFile(
    editorSource,
    `const file = process.argv.at(-1);
await Bun.write(process.env.RULES_TEST_LOG, JSON.stringify(process.argv.slice(2)));
const action = process.env.RULES_TEST_ACTION;
if (action === "save") {
  await Bun.write(file, process.env.RULES_TEST_CONTENT);
  process.exit(0);
}
if (action === "noop") process.exit(0);
process.exit(1);
`,
  );
  editor = join(root, process.platform === "win32" ? "fake-editor.exe" : "fake-editor");
  const result = await Bun.build({ entrypoints: [editorSource], compile: { outfile: editor } });
  if (!result.success) throw new AggregateError(result.logs);
  nvim = join(root, process.platform === "win32" ? "nvim.exe" : "nvim");
  await Bun.write(nvim, await Bun.file(editor).arrayBuffer());
  if (process.platform !== "win32") await $`chmod +x ${nvim}`;
}, 30000);

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

let project;

beforeEach(async () => {
  project = await mkdtemp(join(root, "project-"));
});

async function run(options = {}) {
  const env = {
    ...process.env,
    HOME: project,
    USERPROFILE: project,
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    RULES_TEST_LOG: join(root, "editor.log"),
    RULES_TEST_ACTION: options.action ?? "noop",
    RULES_TEST_CONTENT: options.content ?? "",
  };
  if (options.editor === null) delete env.EDITOR;
  else env.EDITOR = options.editor ?? editor;
  if (options.path) env.PATH = `${options.path}${process.platform === "win32" ? ";" : ":"}${env.PATH}`;
  const result = await $`${process.execPath} ${script}`.cwd(options.cwd ?? project).env(env).quiet().nothrow();
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test("copies CLAUDE.local.md to each agent's local rule file after saving", async () => {
  const content = "# Local rules\n\nBe concise.\n";
  const result = await run({ action: "save", content });
  expect(result.code).toBe(0);
  expect(await readFile(join(project, SOURCE), "utf8")).toBe(content);
  for (const target of TARGETS) {
    expect(await readFile(join(project, target), "utf8")).toBe(content);
  }
  const args = JSON.parse(await readFile(join(root, "editor.log"), "utf8"));
  expect(args.at(-1)).toBe(join(project, SOURCE));
});

test("does not copy when the editor exits with an error", async () => {
  await writeFile(join(project, SOURCE), "original\n");
  await mkdir(join(project, ".agents"), { recursive: true });
  await writeFile(join(project, ".agents/GEMINI.md"), "existing\n");
  const result = await run({ action: "abort" });
  expect(result.code).toBe(1);
  expect(await readFile(join(project, ".agents/GEMINI.md"), "utf8")).toBe("existing\n");
  await expect(readFile(join(project, ".omp/RULES.md"), "utf8")).rejects.toThrow();
});

test("does not copy when the editor quits without saving", async () => {
  await writeFile(join(project, SOURCE), "original\n");
  const result = await run({ action: "noop" });
  expect(result.code).toBe(0);
  for (const target of TARGETS) {
    await expect(readFile(join(project, target), "utf8")).rejects.toThrow();
  }
});

test("falls back to nvim when EDITOR is unset", async () => {
  const result = await run({
    action: "save",
    content: "from nvim\n",
    editor: null,
    path: root,
  });
  expect(result.code).toBe(0);
  for (const target of TARGETS) {
    expect(await readFile(join(project, target), "utf8")).toBe("from nvim\n");
  }
});

test("edits the project root when run from a subdirectory", async () => {
  await $`git init -q`.cwd(project).quiet();
  const nested = join(project, "nested", "dir");
  await mkdir(nested, { recursive: true });
  const result = await run({ action: "save", content: "root rules\n", cwd: nested });
  expect(result.code).toBe(0);
  expect(await readFile(join(project, SOURCE), "utf8")).toBe("root rules\n");
  for (const target of TARGETS) {
    expect(await readFile(join(project, target), "utf8")).toBe("root rules\n");
  }
});

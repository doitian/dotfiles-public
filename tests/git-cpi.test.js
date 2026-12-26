import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPiArgs, buildPrompt, cleanCommitMessage, parseArgs } from "../src/git-cpi.js";

const script = fileURLToPath(new URL("../src/git-cpi.js", import.meta.url));

let dir;
let env;

async function git(cwd, ...args) {
  const proc = Bun.spawn(["git", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(stderr || `git ${args.join(" ")} failed`);
  return stdout;
}

async function runCpi(cwd, ...args) {
  const proc = Bun.spawn([process.execPath, script, ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "git-cpi-test-"));
  const gitconfig = join(dir, "gitconfig");
  await writeFile(gitconfig, "");
  env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("parseArgs splits git-cpi, pi, and git commit options", () => {
  expect(parseArgs(["--edit", "--model", "sonnet", "--", "-n", "--amend"])).toEqual({
    edit: true,
    dryRun: false,
    help: false,
    piArgs: ["--model", "sonnet"],
    gitArgs: ["-n", "--amend"],
  });
});

test("cleanCommitMessage strips outer markdown fences", () => {
  expect(cleanCommitMessage("```\nfix foo\n\nExplain why.\n```\n")).toBe("fix foo\n\nExplain why.");
  expect(cleanCommitMessage("add bar\n")).toBe("add bar");
});

test("buildPrompt truncates oversized diffs while preserving stat", () => {
  const prompt = buildPrompt({
    branch: "feat/fast",
    log: "abc1234 initial commit",
    stat: "a.txt | 10 ++++++++++",
    diff: "x".repeat(50),
    maxDiffChars: 20,
  });
  expect(prompt).toContain("Branch: feat/fast");
  expect(prompt).toContain("Recent commits:\nabc1234 initial commit");
  expect(prompt).toContain("Staged stat:\na.txt | 10 ++++++++++");
  expect(prompt).toContain("... (diff truncated; see stat above)");
});

test("buildPiArgs puts user piArgs after defaults so overrides win", () => {
  const args = buildPiArgs(["--thinking", "low", "--model", "sonnet"]);
  expect(args.slice(0, 4)).toEqual(["--thinking", "off", "--no-tools", "--no-extensions"]);
  expect(args.slice(-5)).toEqual(["--thinking", "low", "--model", "sonnet", "-p"]);
});

test("exits fast when nothing is staged", async () => {
  const repo = join(dir, "repo");
  await git(dir, "init", "-q", "-b", "main", repo);
  await git(repo, "commit", "-q", "--allow-empty", "-m", "initial commit");

  const res = await runCpi(repo);
  expect(res.code).toBe(1);
  expect(res.stderr).toContain("nothing staged");
});

test("commits staged changes using single-shot pi output", async () => {
  const repo = join(dir, "repo");
  await git(dir, "init", "-q", "-b", "feat/cpi", repo);
  await git(repo, "commit", "-q", "--allow-empty", "-m", "initial commit");
  await writeFile(join(repo, "hello.txt"), "hello world\n".repeat(5000));
  await git(repo, "add", "hello.txt");

  const argsLog = join(dir, "pi-args.json");
  const fakePiSource = join(dir, "fake-pi.js");
  await writeFile(
    fakePiSource,
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify({ args: process.argv.slice(2), stdin: await Bun.stdin.text() }));
console.log("\`\`\`\\nadd hello greeting\\n\\nProvide a greeting fixture for testing.\\n\`\`\`");
`,
  );
  // A .cmd shim would mangle the multi-line system prompt argument on Windows.
  const fakePi = join(dir, process.platform === "win32" ? "fake-pi.exe" : "fake-pi");
  const build = await Bun.build({ entrypoints: [fakePiSource], compile: { outfile: fakePi } });
  if (!build.success) throw new AggregateError(build.logs);
  env.GIT_CPI_PI_BIN = fakePi;

  const dry = await runCpi(repo, "--dry-run", "--model", "fast");
  expect(dry.code).toBe(0);
  expect(dry.stdout.trim()).toBe("add hello greeting\n\nProvide a greeting fixture for testing.");

  const res = await runCpi(repo, "--model", "fast");
  expect(res.code).toBe(0);

  const { args: recordedArgs, stdin } = JSON.parse(await Bun.file(argsLog).text());
  expect(recordedArgs).toContain("--no-tools");
  expect(recordedArgs).toContain("--no-extensions");
  expect(recordedArgs).toContain("--no-mcp");
  expect(recordedArgs).toContain("--model");
  expect(recordedArgs).toContain("fast");
  expect(recordedArgs.at(-1)).toBe("-p");
  expect(stdin.length).toBeGreaterThan(40_000);
  expect(stdin).toContain("Branch: feat/cpi");
  expect(stdin).toContain("hello world");

  const logMsg = (await git(repo, "log", "-1", "--pretty=%B")).trim();
  expect(logMsg).toBe("add hello greeting\n\nProvide a greeting fixture for testing.");
}, 30000);

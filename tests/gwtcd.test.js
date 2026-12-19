import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { $ } from "bun";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const cli = resolve(import.meta.dir, "../src/mise-tasks/gwtcd.js");
const gitWta = resolve(import.meta.dir, "../src/git-wta.js");

describe.skipIf(process.platform === "win32")("gwtcd", () => {
  let home, repo, root, env;

  async function stub(name, body) {
    const file = join(home, name);
    await Bun.write(file, `#!/bin/sh\n${body}\n`);
    await chmod(file, 0o755);
  }

  async function run(cwd, ...args) {
    const result = await $`${process.execPath} ${cli} ${args}`.cwd(cwd).env(env).quiet().nothrow();
    return { code: result.exitCode, stdout: result.text(), stderr: result.stderr.toString() };
  }

  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "gwtcd test-")));
    repo = join(home, "codebase", "sp-b");
    root = join(home, "codebase", "worktrees", "sp-b");
    env = { ...process.env, HOME: home, PATH: home + delimiter + process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" };
    await mkdir(join(home, "codebase", "sp-a"), { recursive: true });
    await $`git init -q -b main ${repo}`.env(env);
    await $`git -C ${repo} -c user.name=test -c user.email=test@example.org commit --allow-empty -qm init`.env(env);
    await stub("fzf", `printf '%s\\n' "$@" > "$HOME/args"
cat > "$HOME/rows"
printf '%s' "$PICK"
exit "\${CODE:-0}"`);
    await stub("petname", `echo "$1" >> "$HOME/calls"; echo "$NAME"`);
    await stub("git-wta", `echo progress; exec bun "${gitWta}" "$@"`);
    env.PICK = "ctrl-r\n";
    env.NAME = "good-dog";
  });

  afterEach(async () => rm(home, { recursive: true, force: true }));

  test("outside Git lists the first valid sp-* repo and auto-selects an explicit query", async () => {
    await $`git init -q ${join(home, "codebase", "sp-c")}`.env(env);
    env.PICK = `\r\n${repo}\r\n`;
    expect(await run(home, "two", "words")).toEqual({ code: 0, stdout: `${repo}\n`, stderr: "" });
    expect(await Bun.file(join(home, "rows")).text()).toContain(`${repo}\t`);
    expect(await Bun.file(join(home, "args")).text()).toContain("-0\n-1\n-q\ntwo words\n");
  });

  test("Ctrl-R works with no matches and creation progress stays off stdout", async () => {
    env.CODE = "1";
    expect(await run(repo)).toMatchObject({ code: 0, stdout: `${root}/good-dog\n`, stderr: expect.stringContaining("progress") });
    expect(await Bun.file(join(home, "rows")).text()).toBe("");
    expect(await Bun.file(join(home, "args")).text()).not.toContain("-1\n");
    expect(await $`git -C ${root}/good-dog branch --show-current`.text()).toBe("good-dog\n");
  });

  test("outside creation retries a branch conflict, then tries YYMM once", async () => {
    await $`git -C ${repo} branch good-dog`;
    const result = await run(home);
    expect(result.code).toBe(0);
    expect(result.stdout.slice(root.length)).toMatch(/^\/good-dog-\d{4}\n$/);
    expect(await Bun.file(join(home, "calls")).text()).toBe("-2\n-2\n-2\n");
    expect(await run(home)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("already exists") });
  });

  test("a linked checkout uses the main worktree's destination and skips occupied paths", async () => {
    const linked = join(home, "linked tree");
    await $`git -C ${repo} worktree add -q -b linked ${linked}`.env(env);
    await mkdir(join(root, "good-dog"), { recursive: true });
    await stub("petname", `if test -e "$HOME/tried"; then echo next-pet; else touch "$HOME/tried"; echo good-dog; fi`);
    expect(await run(linked)).toMatchObject({ code: 0, stdout: `${root}/next-pet\n` });
    expect(await Bun.file(join(home, "rows")).text()).not.toContain(linked);
  });

  test("cancellation, no match, and errors never print a destination", async () => {
    env.PICK = "";
    for (const code of [130, 1]) {
      env.CODE = String(code);
      expect(await run(repo, "missing")).toEqual({ code, stdout: "", stderr: "" });
    }
    env.PICK = "ctrl-r\n";
    env.NAME = "-";
    expect(await run(repo)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("two-word") });
    env.NAME = "good-dog";
    await stub("git-wta", "echo failed; exit 77");
    expect(await run(repo)).toEqual({ code: 77, stdout: "", stderr: "failed\n" });
    await rm(repo, { recursive: true });
    expect(await run(home)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("no Git repository") });
  });
});

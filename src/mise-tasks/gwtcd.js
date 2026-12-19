#!/usr/bin/env bun
// Shell wrappers capture stdout and change directory only on success.
import { $ } from "bun";
import { lstatSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { exists } from "../lib/fs.js";
import { fzf } from "../lib/fzf.js";
import { listWorktrees, worktreesRootPath } from "../lib/git-worktrees.js";

async function checkout(cwd) {
  const result = await $`git rev-parse --show-toplevel`.cwd(cwd).quiet().nothrow();
  if (result.exitCode === 0) return resolve(result.text().trimEnd());
}

async function fallbackRepo() {
  const codebase = join(homedir(), "codebase");
  if (await exists(codebase)) {
    for (const name of (await readdir(codebase)).sort()) {
      if (!name.startsWith("sp-")) continue;
      const dir = join(codebase, name);
      if (!(await exists(join(dir, ".git")))) continue;
      const repo = await checkout(dir);
      if (repo) return repo;
    }
  }
  throw new Error("no Git repository found at ~/codebase/sp-*");
}

function yearMonth() {
  const now = new Date();
  return String(now.getFullYear()).slice(-2) + String(now.getMonth() + 1).padStart(2, "0");
}

async function createWorktree(repo, worktrees) {
  const root = worktreesRootPath(worktrees[0].path);
  let name;
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (attempt <= 3) {
      name = (await $`petname -2`.text()).trim();
      if (!/^[a-z0-9]+-[a-z0-9]+$/i.test(name)) throw new Error("petname did not produce a two-word name");
    } else {
      name += `-${yearMonth()}`;
    }

    const dest = join(root, name);
    if (worktrees.some(w => w.path === dest) || lstatSync(dest, { throwIfNoEntry: false })) continue;
    const branch = await $`git show-ref --verify --quiet ${`refs/heads/${name}`}`.cwd(repo).nothrow();
    if (branch.exitCode === 0) continue;
    if (branch.exitCode !== 1) process.exit(branch.exitCode);

    const result = await $`git-wta -b ${name} ${dest} 1>&2`.cwd(repo).nothrow();
    if (result.exitCode !== 0) process.exit(result.exitCode);
    return dest;
  }
  throw new Error(`worktree or branch already exists: ${name}`);
}

async function main(query) {
  const current = await checkout(process.cwd());
  const repo = current ?? await fallbackRepo();
  const worktrees = await listWorktrees(repo);
  const rows = worktrees.filter(w => w.path !== current).map(({ path, head, branch }) =>
    `${path}\t${head} ${branch ? `[${branch}]` : "(detached HEAD)"}`);
  const args = [
    ...(query ? ["-0", "-1"] : []), "-q", query,
    "--delimiter=\\t", "--accept-nth=1", "--expect=ctrl-r",
    "--header=ctrl-r: create random worktree",
  ];
  const { code, stdout } = await fzf(args, rows.join("\n"));
  const [key, selected] = stdout.split(/\r?\n/);
  // fzf reports no match (1) even when Ctrl-R was pressed on an empty list.
  if (key === "ctrl-r" && (code === 0 || code === 1)) return createWorktree(repo, worktrees);
  if (code !== 0 || !selected) process.exit(code || 1);
  return selected;
}

try {
  console.log(await main(process.argv.slice(2).join(" ")));
} catch (error) {
  console.error(`gwtcd: ${error.stderr?.toString().trim() || error.message}`);
  process.exit(error.exitCode || 1);
}

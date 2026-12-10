#!/usr/bin/env bun
/**
 * Create a new git worktree, copy included files, and optionally run setup
 * commands from .agents/worktrees.json or .cursor/worktrees.json.
 *
 * Usage: git-wta [git-worktree-add-options...] [--tmux] <path> [<commit-ish>]
 *        git-wta --setup [<dest> | <source> <dest>]
 *        git-wta --setup-all
 *        git-wta --run [--] <command> [args...]
 *
 * A <path> given as a bare name is rewritten to
 * ~/codebase/worktrees/{REPO}/{NAME}, where {REPO} is the root worktree
 * directory name. Pass ./NAME or any path containing a separator to use it as
 * given. Pass --tmux to open a new tmux window in the created worktree after
 * setup finishes. Pass --quiet to suppress progress and subprocess output
 * (errors are still reported).
 *
 * After `git worktree add`, any untracked files in the root worktree matching
 * the patterns in .worktreeinclude (using .gitignore syntax) are copied into
 * the new worktree at the same relative paths. Then setup commands are executed
 * inside the new worktree with ROOT_WORKTREE_PATH set to the root worktree
 * path. Pass --setup to perform only the copy and setup steps for an existing
 * destination; source defaults to the root worktree and dest defaults to
 * ~/codebase/worktrees/{REPO}/{YYYY-MM-DD} for the current day. Pass
 * --setup-all to run setup in every worktree except the root worktree. Pass
 * --run to run a command in every worktree (including the root and current);
 * all remaining arguments are passed to the command, with any `--` separator
 * removed.
 */
import { cp, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { $ } from "bun";
import { exists } from "./lib/fs.js";

const usage = `Usage: git-wta [git-worktree-add-options...] [--tmux] [--quiet] <path> [<commit-ish>]
       git-wta --setup [<dest> | <source> <dest>]
       git-wta --setup-all
       git-wta --run [--] <command> [args...]`;

// Set from --quiet; suppresses progress logs and subprocess output.
let quiet = false;

function log(...args) {
  if (!quiet) console.log(...args);
}

async function getWorktreePaths() {
  // `git worktree list --porcelain` lists worktrees; the first one is the root.
  const paths = [];
  for await (const line of $`git worktree list --porcelain`.lines()) {
    if (line.startsWith("worktree ")) {
      paths.push(line.replace("worktree ", ""));
    }
  }
  if (paths.length === 0) {
    throw new Error("Could not determine root worktree path");
  }
  return paths;
}

async function getRootWorktreePath() {
  return (await getWorktreePaths())[0];
}

// Local date as YYYY-MM-DD.
function currentWorkDay() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function worktreesRootPath(rootWorktreePath) {
  return join(homedir(), "codebase", "worktrees", basename(rootWorktreePath));
}

function defaultDestPath(rootWorktreePath) {
  return join(worktreesRootPath(rootWorktreePath), currentWorkDay());
}

/**
 * Copy untracked files from the root worktree into the new worktree, selecting
 * them with .worktreeinclude (.gitignore syntax).
 *
 * Matching is delegated to git itself: `git ls-files -o -i --exclude-from=<file>`
 * lists untracked files matching the given patterns, recursing into matched
 * directories. Tracked files are skipped because they are already checked out
 * into the new worktree.
 */
async function copyIncludedFiles(rootWorktreePath, worktreePath) {
  const includeFile = ".worktreeinclude";
  if (!(await exists(resolve(rootWorktreePath, includeFile)))) {
    return;
  }

  // `-C rootWorktreePath` makes both the --exclude-from path and the output
  // paths resolve relative to the root worktree.
  const output =
    await $`git -C ${rootWorktreePath} ls-files -o -i --exclude-from=${includeFile}`.text();
  const relPaths = output.split("\n").filter((line) => line.length > 0);
  if (relPaths.length === 0) {
    return;
  }

  log(`Copying ${relPaths.length} included file(s)…`);
  for (const rel of relPaths) {
    const dest = join(worktreePath, rel);
    await mkdir(dirname(dest), { recursive: true });
    await cp(join(rootWorktreePath, rel), dest);
  }
}

async function getWorktreeConfig(rootWorktreePath) {
  for (const directory of [".agents", ".cursor"]) {
    const path = resolve(rootWorktreePath, directory, "worktrees.json");
    if (await exists(path)) {
      return Bun.file(path).json();
    }
  }
}

async function runSetupCommands(rootWorktreePath, worktreePath) {
  const config = await getWorktreeConfig(rootWorktreePath);
  if (!config) {
    return;
  }

  const platformKey =
    process.platform === "win32"
      ? "setup-worktree-windows"
      : "setup-worktree-unix";
  const setupKey = config[platformKey] != null ? platformKey : "setup-worktree";
  const commands = config[setupKey];
  if (!Array.isArray(commands) || commands.length === 0) {
    return;
  }

  log(`Running ${setupKey} commands…`);
  const env = { ...process.env, ROOT_WORKTREE_PATH: rootWorktreePath };

  for (const cmd of commands) {
    log(`$ ${cmd}`);
    const run = $`${{ raw: cmd }}`.cwd(worktreePath).env(env);
    const result = await (quiet ? run.quiet() : run).nothrow();
    if (result.exitCode !== 0) {
      if (quiet) process.stderr.write(result.stderr);
      console.error(`Command failed with exit code ${result.exitCode}: ${cmd}`);
      process.exit(result.exitCode);
    }
  }
}

async function setupWorktree(rootWorktreePath, worktreePath) {
  await copyIncludedFiles(rootWorktreePath, worktreePath);
  await runSetupCommands(rootWorktreePath, worktreePath);
}

async function openTmuxWindow(worktreePath) {
  const result = await $`tmux new-window -c ${worktreePath}`.nothrow();
  if (result.exitCode !== 0) {
    console.error("Could not open a tmux window; is tmux running?");
  }
}

async function runInAllWorktrees(command) {
  let failed = false;
  for (const worktreePath of await getWorktreePaths()) {
    log(`\n==> ${worktreePath}`);
    const run = $`${command}`.cwd(worktreePath);
    const result = await (quiet ? run.quiet() : run).nothrow();
    if (result.exitCode !== 0) {
      failed = true;
    }
  }
  if (failed) {
    process.exit(1);
  }
}

// Index of the <path> positional in argv, skipping options and their values.
function findPathArgIndex(args) {
  const valueOptions = new Set(["-b", "-B", "--reason"]);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") {
      return i + 1 < args.length ? i + 1 : -1;
    }
    if (args[i].startsWith("-")) {
      if (valueOptions.has(args[i])) {
        i++;
      }
      continue;
    }
    return i;
  }
  return -1;
}

async function main() {
  const rawArgs = process.argv.slice(2);

  // --run takes over the rest of the command line, so it is handled before
  // option parsing; otherwise command flags would be consumed by parseArgs.
  const runIndex = rawArgs.indexOf("--run");
  if (runIndex !== -1) {
    const command = rawArgs.slice(runIndex + 1).filter((arg) => arg !== "--");
    if (command.length === 0) {
      console.error(usage);
      process.exit(1);
    }
    await runInAllWorktrees(command);
    return;
  }

  const { values, positionals } = parseArgs({
    args: rawArgs,
    allowPositionals: true,
    options: {
      f: { type: "boolean", short: "f" },
      force: { type: "boolean" },
      detach: { type: "boolean" },
      checkout: { type: "boolean" },
      lock: { type: "boolean" },
      reason: { type: "string" },
      orphan: { type: "boolean" },
      b: { type: "string", short: "b" },
      B: { type: "string", short: "B" },
      setup: { type: "boolean" },
      "setup-all": { type: "boolean" },
      tmux: { type: "boolean" },
      quiet: { type: "boolean", short: "q" },
    },
    strict: false,
  });

  quiet = values.quiet;

  if (values["setup-all"]) {
    if (positionals.length !== 0) {
      console.error(usage);
      process.exit(1);
    }

    const [rootWorktreePath, ...worktreePaths] = await getWorktreePaths();
    for (const worktreePath of worktreePaths) {
      console.log(`Setting up ${worktreePath}…`);
      await setupWorktree(rootWorktreePath, worktreePath);
    }
    return;
  }

  if (values.setup) {
    if (positionals.length > 2) {
      console.error(usage);
      process.exit(1);
    }

    const rootWorktreePath = await getRootWorktreePath();
    const [source, dest] =
      positionals.length === 2
        ? positionals.map((path) => resolve(path))
        : [
            rootWorktreePath,
            positionals[0]
              ? resolve(positionals[0])
              : defaultDestPath(rootWorktreePath),
          ];
    if (!(await exists(dest))) {
      console.error(`Destination does not exist: ${dest}`);
      process.exit(1);
    }
    await setupWorktree(source, dest);
    return;
  }

  if (positionals.length === 0) {
    console.error(usage);
    process.exit(1);
  }

  const ownFlags = new Set(["--tmux", "--quiet", "-q"]);
  const args = rawArgs.filter((arg) => !ownFlags.has(arg));
  const rootWorktreePath = await getRootWorktreePath();

  // A bare name gets placed under ~/codebase/worktrees/{REPO}; any path
  // containing a separator is passed through untouched.
  const pathIndex = findPathArgIndex(args);
  if (pathIndex !== -1 && !/[/\\]/.test(args[pathIndex])) {
    args[pathIndex] = join(worktreesRootPath(rootWorktreePath), args[pathIndex]);
  }

  const add = $`git worktree add ${args}`;
  const result = await (quiet ? add.quiet() : add).nothrow();
  if (result.exitCode !== 0) {
    if (quiet) process.stderr.write(result.stderr);
    process.exit(result.exitCode);
  }

  const worktreePath = resolve(args[pathIndex]);
  await setupWorktree(rootWorktreePath, worktreePath);

  if (values.tmux) {
    await openTmuxWindow(worktreePath);
  }
}

main();

#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runSteps } from "../lib/progress";
import { spawnInOrExit } from "../lib/shell";

function step(cwd, args, estimateMs) {
  return { cwd, args, estimateMs };
}

export function repoSyncPlan(home = homedir(), exists = existsSync) {
  const dotfiles = join(home, ".dotfiles", "repos", "public");
  const plugins = join(home, "codebase", "herdr-plugins");
  const steps = [];
  if (exists(dotfiles)) {
    steps.push(step(dotfiles, ["git", "pull", "--ff-only"], 20_000));
    steps.push(step(dotfiles, ["mise", "run"], 120_000));
  }
  if (exists(plugins)) {
    steps.push(step(plugins, ["git", "pull", "--ff-only"], 10_000));
    steps.push(step(plugins, ["bun", "install.mjs"], 30_000));
  }
  return steps;
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  await runSteps(repoSyncPlan().map(({ cwd, args, estimateMs }) => ({
    estimateMs,
    run: () => spawnInOrExit(cwd, ...args),
  })));
}

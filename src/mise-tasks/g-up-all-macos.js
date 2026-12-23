#!/usr/bin/env bun
import { $ } from "bun";
import { runSteps } from "../lib/progress";
import { spawnOrExit } from "../lib/shell";

function step(args, estimateMs, run = spawnOrExit) {
  return { args, estimateMs, run: () => run(...args) };
}

async function upgradeCasks(...args) {
  const outdated = (await $`${args}`.text()).trim();
  if (!outdated || !process.stdin.isTTY) return;

  console.log(`Outdated Homebrew casks:\n${outdated}`);
  const answer = prompt("Upgrade these casks? [y/N]")?.trim();
  if (/^y(?:es)?$/i.test(answer)) {
    await spawnOrExit("brew", "upgrade", "--cask", "-y", ...outdated.split("\n"));
  }
}

export function updatePlan(which = (cmd) => Bun.which(cmd)) {
  const steps = [];
  if (which("brew")) {
    steps.push(step(["brew", "update"], 20_000));
    steps.push(step(["brew", "upgrade", "--formula", "-y"], 90_000));
    steps.push(step(["brew", "outdated", "--cask", "--quiet"], 90_000, upgradeCasks));
  }
  if (which("mas")) steps.push(step(["mas", "upgrade"], 120_000));
  if (which("uv")) steps.push(step(["mise", "run", "g:up:uv"], 30_000));
  if (which("bun")) steps.push(step(["mise", "run", "g:up:bun"], 20_000));
  if (which("cargo") && which("cargo-binstall")) {
    if (!which("cargo-install-update")) {
      steps.push(step(["cargo", "binstall", "-y", "cargo-update"], 60_000));
    }
    steps.push(step(["cargo", "install-update", "-a"], 60_000));
  }
  if (which("pi") || which("opencode") || which("claude")) {
    steps.push(step(["mise", "run", "g:up:plugins"], 45_000));
  }
  if (which("agy")) steps.push(step(["agy", "update"], 20_000));
  return steps;
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  await runSteps(updatePlan());
}
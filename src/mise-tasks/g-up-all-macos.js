#!/usr/bin/env bun
import { runSteps } from "../lib/progress";
import { spawnOrExit } from "../lib/shell";

function step(args, estimateMs) {
  return { args, estimateMs };
}

export function updatePlan(which = (cmd) => Bun.which(cmd)) {
  const steps = [];
  if (which("brew")) {
    steps.push(step(["brew", "update"], 20_000));
    steps.push(step(["brew", "upgrade", "-y"], 90_000));
  }
  if (which("mas")) steps.push(step(["mas", "upgrade"], 120_000));
  if (which("uv")) steps.push(step(["mise", "run", "g:up:uv"], 30_000));
  if (which("bun")) steps.push(step(["mise", "run", "g:up:bun"], 20_000));
  if (which("pi") || which("opencode") || which("claude")) {
    steps.push(step(["mise", "run", "g:up:plugins"], 45_000));
  }
  return steps;
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  await runSteps(updatePlan().map(({ args, estimateMs }) => ({ estimateMs, run: () => spawnOrExit(...args) })));
}
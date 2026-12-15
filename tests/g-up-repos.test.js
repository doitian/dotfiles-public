import { expect, test } from "bun:test";
import { join } from "node:path";
import { repoSyncPlan } from "../src/mise-tasks/g-up-repos.js";

const home = "/home/me";
const dotfiles = join(home, ".dotfiles", "repos", "public");
const plugins = join(home, "codebase", "herdr-plugins");

test("pulls the dotfiles checkout, rebuilds it, then reinstalls herdr-plugins", () => {
  const plan = repoSyncPlan(home, () => true);
  expect(plan.map(({ cwd, args }) => [cwd, args])).toEqual([
    [dotfiles, ["git", "pull", "--ff-only"]],
    [dotfiles, ["mise", "run"]],
    [plugins, ["git", "pull", "--ff-only"]],
    [plugins, ["bun", "install.mjs"]],
  ]);
  expect(plan.every(({ estimateMs }) => estimateMs > 0)).toBe(true);
});

test("skips a checkout that is not there", () => {
  expect(repoSyncPlan(home, () => false)).toEqual([]);
  expect(repoSyncPlan(home, (path) => path === plugins).map(({ cwd, args }) => [cwd, args]))
    .toEqual([
      [plugins, ["git", "pull", "--ff-only"]],
      [plugins, ["bun", "install.mjs"]],
    ]);
  expect(repoSyncPlan(home, (path) => path === dotfiles).map(({ cwd, args }) => [cwd, args]))
    .toEqual([
      [dotfiles, ["git", "pull", "--ff-only"]],
      [dotfiles, ["mise", "run"]],
    ]);
});

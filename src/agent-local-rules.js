#!/usr/bin/env bun
/**
 * Edit project-local agent rules in CLAUDE.local.md and copy them to the
 * other agents' local rule files when saved.
 */
import { $ } from "bun";
import { cp, mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { exists } from "./lib/fs.js";

const SOURCE = "CLAUDE.local.md";
const TARGETS = [".agents/GEMINI.md", ".omp/RULES.md", ".pi/APPEND_SYSTEM.md"];

async function projectRoot() {
  const result = await $`git rev-parse --show-toplevel`.quiet().nothrow();
  if (result.exitCode === 0) {
    const root = result.stdout.toString().trim();
    if (root) return resolve(root);
  }
  return process.cwd();
}

async function snapshot(path) {
  if (!(await exists(path))) return null;
  const [text, info] = await Promise.all([Bun.file(path).text(), stat(path, { bigint: true })]);
  return { text, mtimeNs: info.mtimeNs, size: info.size };
}

async function edit(root) {
  const source = join(root, SOURCE);
  const before = await snapshot(source);
  const editor = process.env.EDITOR || "nvim";
  const child = Bun.spawn([editor, source], {
    stdio: ["inherit", "inherit", "inherit"],
    env: process.env,
  });
  const code = await child.exited;
  if (code !== 0) return code;

  const after = await snapshot(source);
  if (!after) return 0;
  const saved =
    !before ||
    after.text !== before.text ||
    after.mtimeNs !== before.mtimeNs ||
    after.size !== before.size;
  if (!saved) return 0;

  for (const target of TARGETS) {
    const path = join(root, target);
    await mkdir(dirname(path), { recursive: true });
    await cp(source, path);
    console.log(path);
  }
  return 0;
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  edit(await projectRoot()).then(
    (code) => {
      if (code !== 0) process.exitCode = code;
    },
    (error) => {
      console.error(error?.message ?? error);
      process.exitCode = 1;
    },
  );
}

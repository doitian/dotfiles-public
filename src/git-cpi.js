#!/usr/bin/env bun
/**
 * Generate a commit message for staged changes in a single pi call and commit.
 *
 * Usage: git cpi [--edit] [--dry-run] [pi-options...] [-- git-commit-options...]
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const MAX_DIFF_CHARS = 40_000;

const USAGE = `Usage: git cpi [--edit] [--dry-run] [pi-options...] [-- git-commit-options...]

Options:
  --edit      Open editor to review/edit the generated commit message
  --dry-run   Print the generated commit message without committing
  -h, --help  Show this help

All other options before -- are forwarded to pi (e.g. --model, --thinking).
Arguments after -- are forwarded to git commit (e.g. -- -n).`;

export const SYSTEM_PROMPT = `You write git commit messages from a staged diff.
Output ONLY the raw commit message text: no markdown code fences, no preamble, no explanation.

Message format:
<subject>

<body>

<further paragraphs>

Rules:
- Subject: lowercase, no trailing period, within 72 characters. Name the nature of the change precisely: "add" for a wholly new feature, "update" for an enhancement to an existing one, "fix" for a bug fix. Match the prevailing style in the recent commits.
- Body: 1-2 sentences on the why, not the what. Normal punctuation and capitalization.
- Further paragraphs: only if needed. Bullets are fine.
- Wrap body and further paragraphs at 72 characters.
- Attribution: only when the user explicitly asks for AI attribution, add:
  Assisted-by: AGENT_NAME:MODEL_VERSION [TOOL1] [TOOL2]`;

export function parseArgs(argv) {
  let edit = false;
  let dryRun = false;
  let help = false;
  const piArgs = [];
  const gitArgs = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      gitArgs.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--edit") {
      edit = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      piArgs.push(arg);
    }
  }

  return { edit, dryRun, help, piArgs, gitArgs };
}

export function cleanCommitMessage(raw) {
  let text = raw.trim();
  const fenced = text.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
  if (fenced) text = fenced[1].trim();
  return text;
}

export function buildPrompt({ branch, log, stat, diff, maxDiffChars = MAX_DIFF_CHARS }) {
  const truncated = diff.length > maxDiffChars;
  const clippedDiff = truncated
    ? `${diff.slice(0, maxDiffChars)}\n... (diff truncated; see stat above)`
    : diff;

  const sections = [];
  if (branch) sections.push(`Branch: ${branch}`);
  if (log) sections.push(`Recent commits:\n${log}`);
  if (stat) sections.push(`Staged stat:\n${stat}`);
  sections.push(`Staged diff:\n${clippedDiff}`);
  return sections.join("\n\n");
}

export function buildPiArgs(piArgs) {
  return [
    "--thinking",
    "off",
    "--no-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-session",
    "--no-approve",
    "--offline",
    "--system-prompt",
    SYSTEM_PROMPT,
    ...piArgs,
    "-p",
  ];
}

async function gatherContext() {
  const [branchRes, logRes, statRes, diffRes] = await Promise.all([
    $`git branch --show-current`.quiet().nothrow(),
    $`git log --oneline -n 5 --no-merges`.quiet().nothrow(),
    $`git diff --cached --stat`.quiet().nothrow(),
    $`git diff --cached -W`.quiet().nothrow(),
  ]);

  return {
    branch: branchRes.exitCode === 0 ? branchRes.stdout.toString().trim() : "",
    log: logRes.exitCode === 0 ? logRes.stdout.toString().trim() : "",
    stat: statRes.exitCode === 0 ? statRes.stdout.toString().trim() : "",
    diff: diffRes.exitCode === 0 ? diffRes.stdout.toString() : "",
  };
}

async function main(argv = process.argv.slice(2)) {
  const { edit, dryRun, help, piArgs, gitArgs } = parseArgs(argv);
  if (help) {
    console.log(USAGE);
    return 0;
  }

  const check = await $`git diff --cached --quiet`.quiet().nothrow();
  if (check.exitCode === 0) {
    console.error("git-cpi: nothing staged to commit");
    return 1;
  }
  if (check.exitCode !== 1) {
    const err = check.stderr.toString().trim();
    if (err) console.error(err);
    return check.exitCode || 1;
  }

  const piBin = process.env.GIT_CPI_PI_BIN || "pi";
  const context = await gatherContext();
  const prompt = buildPrompt(context);
  const fullPiArgs = buildPiArgs(piArgs);

  // The prompt can exceed the OS limit on command-line length.
  const piRes = await $`${piBin} ${fullPiArgs} < ${Buffer.from(prompt)}`.quiet().nothrow();
  if (piRes.exitCode !== 0) {
    const err = piRes.stderr.toString().trim() || piRes.stdout.toString().trim();
    if (err) console.error(err);
    return piRes.exitCode || 1;
  }

  const message = cleanCommitMessage(piRes.stdout.toString());
  if (!message) {
    console.error("git-cpi: pi returned an empty commit message");
    return 1;
  }

  if (dryRun) {
    console.log(message);
    return 0;
  }

  const tmpDir = await mkdtemp(join(tmpdir(), "git-cpi-"));
  const msgFile = join(tmpDir, "COMMIT_EDITMSG");
  try {
    await writeFile(msgFile, `${message}\n`, "utf8");
    const commitArgs = [...(edit ? ["-e"] : []), "-F", msgFile, ...gitArgs];
    const commitRes = await $`git commit ${commitArgs}`.nothrow();
    return commitRes.exitCode;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  process.exit(await main());
}

#!/usr/bin/env bun
/**
 * Snippet picker (Mod+Ctrl+Shift+;): choose a snippet with rofi, fill its tabstops,
 * and copy the result. Ctrl+Enter at any step also pastes it into the focused window.
 */
import { $ } from "bun";
import { writeClipboard } from "../lib/io.js";
import { pasteFocused } from "../lib/niri.js";
import {
  fillTabstops,
  loadSnippets,
  loadVariables,
  parseBody,
  renderNodes,
  snippetDirs,
} from "../lib/snippets.js";

const PASTE_DELAY_MS = 300;
// rofi exits with 10 + (N - 1) for kb-custom-N, and kb-custom-2 is Ctrl+Enter below.
const EXIT_PASTE = 11;

let paste = false;

function escapeMarkup(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Show rows in rofi and return the selected index (-1 for none) and the typed text.
 * Ends the script when the user cancels.
 */
async function rofi(prompt, message, rows, args) {
  const proc = Bun.spawn(
    [
      "rofi", "-dmenu", "-i",
      "-p", prompt,
      "-mesg", escapeMarkup(message),
      "-format", "i\tf",
      // Ctrl+Enter accepts typed text by default; move that to Alt+Enter.
      "-kb-accept-custom", "Alt+Return",
      "-kb-custom-2", "Control+Return",
      ...args,
    ],
    {
      stdin: new Blob([rows.map((row) => row.replaceAll("\n", " ")).join("\n")]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code === 1 && !stdout) process.exit(0);
  if (code !== 0 && code !== EXIT_PASTE) throw new Error(`rofi failed: ${stderr.trim()}`);
  if (code === EXIT_PASTE) paste = true;

  const [, index, typed] = /^(-?\d+)\t([^]*?)\n?$/.exec(stdout) ?? [];
  if (index === undefined) throw new Error(`unexpected rofi output: ${stdout}`);
  return { index: Number(index), typed };
}

async function pickSnippet() {
  const snippets = await loadSnippets(snippetDirs());
  const rows = snippets.map(({ name, prefixes }) => [name, ...prefixes].join("  ·  "));
  const { index } = await rofi("Snippet", "Enter: copy · Ctrl+Enter: paste", rows, ["-no-custom"]);
  return snippets[index];
}

async function askTabstop({ number, default: value, choices = [] }, text) {
  const hint = choices.length
    ? "Enter: use choice · Alt+Enter: use typed text · Ctrl+Enter: use choice and paste"
    : "Enter: copy · Ctrl+Enter: paste";
  const args = choices.length ? [] : ["-l", "0", "-filter", value];
  const { index, typed } = await rofi(`$${number}`, `${text}\n\n${hint}`, choices, args);
  return choices[index] ?? typed;
}

async function main() {
  const snippet = await pickSnippet();
  if (!snippet) return;
  const nodes = parseBody(snippet.body);
  const options = { values: new Map(), variables: await loadVariables(nodes) };
  await fillTabstops(nodes, options, askTabstop);
  await writeClipboard(renderNodes(nodes, options));
  if (!paste) return;

  // Let niri hand focus back to the target window before the keys go out.
  await Bun.sleep(PASTE_DELAY_MS);
  const pasted = await pasteFocused();
  if (pasted.exitCode !== 0) throw new Error(`ydotool failed: ${pasted.stderr.toString().trim()}`);
}

main().catch(async (err) => {
  const message = err.message ?? String(err);
  console.error(`niri-snippets: ${message}`);
  if (Bun.which("notify-send")) await $`notify-send niri-snippets ${message}`.quiet().nothrow();
  process.exit(1);
});

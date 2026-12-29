#!/usr/bin/env bun
/**
 * List, print and fuzzy-search the global and markdown snippets shared with Neovim.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { home } from "./lib/env.js";
import { fzf } from "./lib/fzf.js";
import { readClipboard } from "./lib/io.js";
import { posixQuote } from "./lib/shell.js";
import {
  findSnippet,
  listTabstops,
  loadSnippets,
  parseBody,
  renderNodes,
  snippetVariables,
  usesVariable,
} from "./lib/snippets.js";

const USAGE = `Usage:
  snippets [search [query...]]          Pick a snippet with fzf, fill its tabstops, print it
  snippets list [--json]                List snippets
  snippets print [-i] <name> [value...] Print the snippet with this name or prefix

Values fill tabstops in order: $1, $2, ... and finally $0. Tabstops without a
value use their placeholder or first choice; with -i, fzf asks for them instead.
Put -- before values that start with a dash.

fzf keys while filling a tabstop:
  enter      Use the selected choice, or the typed text when nothing matches
  alt-enter  Use the typed text as is, even when it is empty

Set variables such as TM_FILENAME_BASE in the environment to use them.`;

const REPOS = join(home(), ".dotfiles", "repos");
const SNIPPET_DIRS = ["public", "private"].map((source) => ({
  source,
  dir: join(REPOS, source, "nvim", "snippets"),
}));

function printList(snippets) {
  const rows = snippets.map(({ prefixes, name, description }) => [
    prefixes.join(",") || "-",
    name,
    description.replaceAll("\n", " "),
  ]);
  const widths = [0, 1].map((column) => Math.max(...rows.map((row) => Bun.stringWidth(row[column]))));
  for (const row of rows) {
    const cells = row.map((cell, column) => cell + " ".repeat(Math.max(0, (widths[column] ?? 0) - Bun.stringWidth(cell))));
    console.log(cells.join("  ").trimEnd());
  }
}

function printJson(snippets) {
  const variables = snippetVariables();
  const items = snippets.map((snippet) => {
    const nodes = parseBody(snippet.body);
    return {
      ...snippet,
      preview: renderNodes(nodes, { variables }),
      tabstops: listTabstops(nodes, { variables }),
    };
  });
  console.log(JSON.stringify(items, null, 2));
}

async function runFzf(args, items) {
  const { code, stdout } = await fzf(
    ["--read0", "--print0", "--no-multi", ...args],
    items.join("\0"),
  );
  if (code !== 0) process.exit(code);
  return stdout.replace(/\0$/, "");
}

async function askTabstop({ number, default: value, choices }, soFar) {
  const args = ["--prompt", `$${number}> `, "--header", soFar, "--bind", "alt-enter:print-query"];
  return choices
    ? runFzf([...args, "--bind", "enter:accept-or-print-query"], choices)
    : runFzf([...args, "--disabled", "--query", value, "--bind", "enter:print-query"], []);
}

async function printSnippet({ name, body }, args, interactive) {
  const nodes = parseBody(body);
  const variables = snippetVariables();
  if (usesVariable(nodes, "CLIPBOARD")) variables.CLIPBOARD = await readClipboard();

  const values = new Map();
  const options = { values, variables };
  const tabstops = listTabstops(nodes, options);
  if (args.length > tabstops.length) {
    throw new Error(`${name} takes at most ${tabstops.length} value(s), got ${args.length}`);
  }
  args.forEach((arg, index) => values.set(tabstops[index].number, arg));

  if (interactive) {
    for (const { number } of tabstops) {
      if (number === 0 || values.has(number)) continue;
      const tabstop = listTabstops(nodes, options).find((item) => item.number === number);
      const answer = await askTabstop(tabstop, renderNodes(nodes, options));
      // An accepted placeholder stays unset so tabstops nested in it still apply.
      if (answer !== tabstop.default) values.set(number, answer);
    }
  }

  const text = renderNodes(nodes, options);
  process.stdout.write(process.stdout.isTTY ? `${text}\n` : text);
}

function previewCommand() {
  const self = Bun.isStandaloneExecutable ? [process.execPath] : [process.execPath, Bun.main];
  const quote = process.platform === "win32" ? (arg) => `"${arg}"` : posixQuote;
  return `${self.map(quote).join(" ")} print -- {1}`;
}

async function search(snippets, query) {
  const items = snippets.map(({ name, prefixes, description }) =>
    [name, prefixes.join(","), description.replaceAll("\n", " ")].join("\t"),
  );
  const selected = await runFzf(
    ["--delimiter", "\t", "--query", query, "--preview", previewCommand(), "--preview-window", "down:50%:wrap"],
    items,
  );
  await printSnippet(findSnippet(snippets, selected.split("\t")[0]), [], true);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      interactive: { type: "boolean", short: "i" },
      json: { type: "boolean" },
    },
  });
  const [command = "search", ...args] = positionals;
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const snippets = await loadSnippets(SNIPPET_DIRS);
  if (command === "list" && args.length === 0) {
    if (values.json) printJson(snippets);
    else printList(snippets);
  } else if (command === "print" && args.length > 0) {
    await printSnippet(findSnippet(snippets, args[0]), args.slice(1), values.interactive);
  } else if (command === "search") {
    await search(snippets, args.join(" "));
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});

/**
 * Load VS Code style snippets and expand their bodies.
 */
import { join } from "node:path";
import { home } from "./env.js";
import { exists, readJsoncObject } from "./fs.js";
import { readClipboard } from "./io.js";

/** The public and private folders shared with Neovim; private snippets win. */
export function snippetDirs() {
  return ["public", "private"].map((source) => ({
    source,
    dir: join(home(), ".dotfiles", "repos", source, "nvim", "snippets"),
  }));
}

// Editors know these names, but outside an editor they have no value.
const EDITOR_VARIABLE = /^(TM_|WORKSPACE_|CURSOR_|RELATIVE_FILEPATH$|LINE_COMMENT$|BLOCK_COMMENT_)/;

function appliesToMarkdown({ scope }) {
  return !scope || scope.split(",").some((language) => language.trim() === "markdown");
}

/**
 * Global and markdown snippets in `dirs`. A snippet in a later directory
 * replaces one with the same name from an earlier directory.
 * @param {{ source: string, dir: string }[]} dirs
 */
export async function loadSnippets(dirs) {
  const snippets = new Map();
  for (const { source, dir } of dirs) {
    // sync-snippets generates all.json from global.code-snippets, so all.json
    // can be stale and only counts when it is the sole global file.
    const globalFile = join(dir, "global.code-snippets");
    const files = [
      ["global", (await exists(globalFile)) ? globalFile : join(dir, "all.json")],
      ["markdown", join(dir, "markdown.json")],
    ];
    for (const [scope, file] of files) {
      for (const [name, entry] of Object.entries(await readJsoncObject(file))) {
        if (!appliesToMarkdown(entry)) continue;
        snippets.set(name, {
          name,
          prefixes: [entry.prefix ?? []].flat(),
          description: [entry.description ?? []].flat().join("\n"),
          scope,
          source,
          file,
          body: [entry.body ?? []].flat().join("\n"),
        });
      }
    }
  }
  return [...snippets.values()];
}

/** Find a snippet by exact name, or else by prefix. */
export function findSnippet(snippets, key) {
  const named = snippets.find(({ name }) => name === key);
  if (named) return named;
  const matches = snippets.filter(({ prefixes }) => prefixes.includes(key));
  if (matches.length === 0) throw new Error(`No snippet named ${key}`);
  if (matches.length > 1) {
    throw new Error(`Prefix ${key} is ambiguous: ${matches.map(({ name }) => name).join(", ")}`);
  }
  return matches[0];
}

/**
 * Parse a snippet body into text, tabstop and variable nodes. Unsupported or
 * malformed constructs, such as `${1/regex/format/}`, stay literal text.
 */
export function parseBody(body) {
  let pos = 0;

  function parseNodes(nested) {
    const nodes = [];
    const pushText = (text) => {
      if (typeof nodes.at(-1) === "string") nodes[nodes.length - 1] += text;
      else nodes.push(text);
    };
    while (pos < body.length && !(nested && body[pos] === "}")) {
      if (body[pos] === "\\" && /[\\$}]/.test(body[pos + 1] ?? "")) {
        pushText(body[pos + 1]);
        pos += 2;
        continue;
      }
      const node = body[pos] === "$" ? parsePlaceholder() : null;
      if (node) nodes.push(node);
      else pushText(body[pos++]);
    }
    return nodes;
  }

  function parsePlaceholder() {
    const start = pos;
    const [head, brace, id] = /^\$(\{?)(\d+|[A-Za-z_]\w*)/.exec(body.slice(pos)) ?? [];
    if (!head) return null;
    pos += head.length;
    const node = /^\d/.test(id) ? { tabstop: Number(id) } : { variable: id };
    if (!brace) return node;

    if (body[pos] === "|" && "tabstop" in node) {
      const match = /^\|((?:\\[^]|[^\\|])*)\|/.exec(body.slice(pos));
      if (match) {
        pos += match[0].length;
        node.choices = match[1]
          .match(/(?:^|,)(?:\\[^]|[^\\,])*/g)
          .map((choice, index) => (index ? choice.slice(1) : choice).replace(/\\([\\,|$}])/g, "$1"));
      }
    } else if (body[pos] === ":") {
      pos++;
      node.children = parseNodes(true);
    }
    if (body[pos] === "}") {
      pos++;
      return node;
    }
    pos = start;
    return null;
  }

  return parseNodes(false);
}

function* walk(nodes) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    yield node;
    if (node.children) yield* walk(node.children);
  }
}

/** Tabstops keyed by number, in the order they are visited: ascending, then $0. */
function collectTabstops(nodes) {
  const tabstops = new Map();
  for (const node of walk(nodes)) {
    if (!("tabstop" in node)) continue;
    const known = tabstops.get(node.tabstop);
    if (!known || (!known.choices && !known.children)) tabstops.set(node.tabstop, node);
  }
  return new Map([...tabstops].sort(([a], [b]) => (a || Infinity) - (b || Infinity)));
}

function createRenderer(nodes, { values = new Map(), variables = {} } = {}) {
  const tabstops = collectTabstops(nodes);
  const active = new Set();

  const renderTabstop = (number) => {
    if (values.has(number)) return values.get(number);
    const { choices, children = [] } = tabstops.get(number);
    if (choices) return choices[0];
    if (active.has(number)) return "";
    active.add(number);
    const text = render(children);
    active.delete(number);
    return text;
  };
  const renderVariable = ({ variable, children }) => {
    if (variables[variable]) return variables[variable];
    if (children) return render(children);
    return variable in variables || EDITOR_VARIABLE.test(variable) ? "" : variable;
  };
  const render = (list) =>
    list
      .map((node) => {
        if (typeof node === "string") return node;
        return "tabstop" in node ? renderTabstop(node.tabstop) : renderVariable(node);
      })
      .join("");

  return { render, renderTabstop };
}

/**
 * Expand parsed nodes to text. Tabstops missing from `values` use their
 * placeholder, their first choice, or nothing.
 * @param {ReturnType<typeof parseBody>} nodes
 * @param {{ values?: Map<number, string>, variables?: Record<string, string> }} [options]
 */
export function renderNodes(nodes, options) {
  return createRenderer(nodes, options).render(nodes);
}

/**
 * Describe the tabstops in the order `print` takes their values.
 * @returns {{ number: number, default: string, choices?: string[] }[]}
 */
export function listTabstops(nodes, options) {
  const { renderTabstop } = createRenderer(nodes, options);
  return [...collectTabstops(nodes)].map(([number, { choices }]) => ({
    number,
    default: renderTabstop(number),
    ...(choices && { choices }),
  }));
}

/**
 * Ask for each tabstop missing from `options.values` except $0, and store the answers there.
 * @param {(tabstop: ReturnType<typeof listTabstops>[number], text: string) => Promise<string>} ask
 *   Receives the tabstop and the text expanded so far.
 */
export async function fillTabstops(nodes, options, ask) {
  const { values } = options;
  for (const { number } of listTabstops(nodes, options)) {
    if (number === 0 || values.has(number)) continue;
    const tabstop = listTabstops(nodes, options).find((item) => item.number === number);
    const answer = await ask(tabstop, renderNodes(nodes, options));
    // An accepted placeholder stays unset so tabstops nested in it still apply.
    if (answer !== tabstop.default) values.set(number, answer);
  }
}

/** Snippet variables for these nodes, reading the clipboard only when they use it. */
export async function loadVariables(nodes) {
  const variables = snippetVariables();
  const usesClipboard = [...walk(nodes)].some((node) => node.variable === "CLIPBOARD");
  if (usesClipboard) variables.CLIPBOARD = await readClipboard();
  return variables;
}

/** Values of the snippet variables that make sense outside an editor. */
export function snippetVariables(now = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  const name = (options) => now.toLocaleDateString("en-US", options);
  const offset = -now.getTimezoneOffset();
  const editor = Object.entries(process.env).filter(([key]) => EDITOR_VARIABLE.test(key));
  return {
    ...Object.fromEntries(editor),
    CURRENT_YEAR: String(now.getFullYear()),
    CURRENT_YEAR_SHORT: pad(now.getFullYear() % 100),
    CURRENT_MONTH: pad(now.getMonth() + 1),
    CURRENT_MONTH_NAME: name({ month: "long" }),
    CURRENT_MONTH_NAME_SHORT: name({ month: "short" }),
    CURRENT_DATE: pad(now.getDate()),
    CURRENT_DAY_NAME: name({ weekday: "long" }),
    CURRENT_DAY_NAME_SHORT: name({ weekday: "short" }),
    CURRENT_HOUR: pad(now.getHours()),
    CURRENT_MINUTE: pad(now.getMinutes()),
    CURRENT_SECOND: pad(now.getSeconds()),
    CURRENT_SECONDS_UNIX: String(Math.floor(now.getTime() / 1000)),
    CURRENT_TIMEZONE_OFFSET:
      (offset < 0 ? "-" : "+") + pad(Math.floor(Math.abs(offset) / 60)) + ":" + pad(Math.abs(offset) % 60),
    RANDOM: String(Math.floor(Math.random() * 1e6)).padStart(6, "0"),
    RANDOM_HEX: Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, "0"),
    UUID: crypto.randomUUID(),
    CLIPBOARD: "",
  };
}

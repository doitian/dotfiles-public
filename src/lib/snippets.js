/**
 * Load VS Code style snippets and expand their bodies.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { home, stateDir } from "./env.js";
import { exists } from "./fs.js";
import { readClipboard } from "./io.js";

/** The public and private folders shared with Neovim; private snippets win. */
export function snippetDirs() {
  return ["public", "private"].map((source) => ({
    source,
    dir: join(home(), ".dotfiles", "repos", source, "nvim", "snippets"),
  }));
}

/** Vim plugin file whose `noreabbrev` definitions are also snippets. */
export function abbreviationFile() {
  return join(home(), ".dotfiles", "repos", "public", "nvim", "plugin", "iy-public-init.vim");
}

const CACHE_VERSION = 1;

export function snippetsCachePath() {
  return join(stateDir(), "snippets", "cache.json");
}

export function abbreviationCachePath() {
  return snippetsCachePath();
}

function hashText(text) {
  return createHash("sha256").update(text).digest("hex");
}

function parseQuotedString(source, start) {
  const quote = source[start];
  let pos = start + 1;
  let value = "";
  while (pos < source.length) {
    const char = source[pos];
    if (quote === "'" && char === "'") {
      if (source[pos + 1] !== "'") return { value, pos: pos + 1 };
      value += "'";
      pos += 2;
      continue;
    }
    if (quote === '"' && char === '"') return { value, pos: pos + 1 };
    if (quote === '"' && char === "\\") {
      const next = source[++pos];
      value += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
      pos++;
      continue;
    }
    value += char;
    pos++;
  }
  throw new Error("Unterminated Vim string");
}

/**
 * Parse the subset of Vim expressions used by simple abbreviations: string and
 * number literals, string concatenation with `.`, and calls to strftime and
 * substitute. Returns null for anything else.
 */
export function parseVimExpression(source) {
  let pos = 0;
  const allowed = new Set(["strftime", "substitute"]);

  const skip = () => {
    while (/\s/.test(source[pos] ?? "")) pos++;
  };
  const parseValue = () => {
    skip();
    const quote = source[pos];
    if (quote === "'" || quote === '"') {
      const { value, pos: next } = parseQuotedString(source, pos);
      pos = next;
      return { type: "string", value };
    }
    const number = /^\d+/.exec(source.slice(pos));
    if (number) {
      pos += number[0].length;
      return { type: "string", value: number[0] };
    }
    const name = /^[A-Za-z_]\w*/.exec(source.slice(pos));
    if (!name) throw new Error("Expected a Vim value");
    const fn = name[0];
    if (!allowed.has(fn)) throw new Error(`Unsupported Vim function ${fn}`);
    pos += fn.length;
    skip();
    if (source[pos] !== "(") throw new Error(`Expected ( after ${fn}`);
    pos++;
    const args = [];
    skip();
    if (source[pos] !== ")") {
      for (; ;) {
        args.push(parseExpression());
        skip();
        if (source[pos] === ",") {
          pos++;
          continue;
        }
        if (source[pos] === ")") break;
        throw new Error("Expected , or )");
      }
    }
    pos++;
    return { type: "call", fn, args };
  };
  const parseExpression = () => {
    let node = parseValue();
    for (; ;) {
      skip();
      if (source[pos] !== ".") return node;
      pos++;
      node = { type: "concat", left: node, right: parseValue() };
    }
  };

  try {
    const node = parseExpression();
    skip();
    if (pos !== source.length) return null;
    return node;
  } catch {
    return null;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (value, width = 2, fill = "0") => String(value).padStart(width, fill);

function strftime(format, date) {
  const hour = date.getHours();
  const start = new Date(date.getFullYear(), 0, 1);
  const dayOfYear = Math.floor((date - start) / 86400000) + 1;
  const zone = -date.getTimezoneOffset();
  const replacements = {
    "%": "%",
    Y: String(date.getFullYear()),
    y: pad(date.getFullYear() % 100),
    m: pad(date.getMonth() + 1),
    d: pad(date.getDate()),
    e: String(date.getDate()).padStart(2, " "),
    H: pad(hour),
    I: pad(hour % 12 || 12),
    M: pad(date.getMinutes()),
    S: pad(date.getSeconds()),
    p: hour < 12 ? "AM" : "PM",
    b: MONTHS[date.getMonth()],
    B: MONTHS_FULL[date.getMonth()],
    a: DAYS[date.getDay()],
    A: DAYS_FULL[date.getDay()],
    j: pad(dayOfYear, 3),
    s: String(Math.floor(date.getTime() / 1000)),
    z: `${zone < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(zone) / 60))}${pad(Math.abs(zone) % 60)}`,
    u: String(date.getDay() || 7),
    w: String(date.getDay()),
    F: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    T: `${pad(hour)}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
    R: `${pad(hour)}:${pad(date.getMinutes())}`,
    D: `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${pad(date.getFullYear() % 100)}`,
    n: "\n",
    t: "\t",
  };
  return format.replace(/%(.?)/g, (whole, code) => {
    if (!(code in replacements)) throw new Error(`Unsupported strftime format ${whole}`);
    return replacements[code];
  });
}

function substitute(text, pattern, replacement, flags = "") {
  if (/\\[()+|<>?{}]/.test(pattern)) throw new Error("Unsupported Vim regex pattern");
  const regexp = new RegExp(pattern, flags.includes("g") ? "g" : "");
  const jsReplacement = replacement
    .replaceAll("\\&", "\u0000")
    .replaceAll("&", "$$&")
    .replaceAll("\u0000", "&")
    .replace(/\\([1-9])/g, "$$$1");
  return text.replace(regexp, jsReplacement);
}

function evaluateNode(node, date) {
  if (node.type === "string") return node.value;
  if (node.type === "concat") {
    return evaluateNode(node.left, date) + evaluateNode(node.right, date);
  }
  const args = node.args.map((arg) => evaluateNode(arg, date));
  if (node.fn === "strftime") {
    return strftime(args[0] ?? "", args[1] ? new Date(Number(args[1]) * 1000) : date);
  }
  return substitute(args[0] ?? "", args[1] ?? "", args[2] ?? "", args[3] ?? "");
}

export function evaluateVimExpression(source, date = new Date()) {
  const node = parseVimExpression(source);
  if (!node) throw new Error(`Unsupported Vim expression: ${source}`);
  return evaluateNode(node, date);
}

/** Parse noreabbrev lines into plain text bodies or allowed Vim expressions. */
export function parseAbbreviations(text) {
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*noreabbrev\s+((?:<[^>\s]+>\s+)*)(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const [, modifiers, prefix, expansion] = match;
    if (modifiers || (prefix.startsWith("<") && prefix.endsWith(">"))) continue;
    if (!/<c-r/i.test(expansion)) {
      entries.push({ prefix, body: expansion });
      continue;
    }
    const script = /^<c-r>=(.*)<cr>$/is.exec(expansion);
    if (!script) continue;
    const expression = script[1].trim();
    const node = parseVimExpression(expression);
    if (!node) continue;
    try {
      evaluateNode(node, new Date(2020, 0, 2, 3, 4, 5));
    } catch {
      continue;
    }
    entries.push({ prefix, expression });
  }
  return entries;
}

function sameLocalDay(a, b) {
  const left = new Date(a);
  const right = new Date(b);
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

async function readSnippetsCache() {
  const path = snippetsCachePath();
  try {
    const entry = JSON.parse(await readFile(path, "utf8"));
    if (entry?.version === CACHE_VERSION && entry.files && typeof entry.files === "object") {
      return { path, files: entry.files, dirty: false };
    }
  } catch {
    // Missing or malformed caches are rebuilt from the source files.
  }
  return { path, files: {}, dirty: false };
}

async function writeSnippetsCache(cache) {
  if (!cache.dirty) return;
  try {
    await mkdir(dirname(cache.path), { recursive: true });
    await writeFile(cache.path, JSON.stringify({ version: CACHE_VERSION, files: cache.files }));
  } catch {
    // A read-only or unavailable state directory must not break listing.
  }
}

async function readSource(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function cachedValue(cache, file, text, date, parse) {
  if (text === null) {
    if (file in cache.files) {
      delete cache.files[file];
      cache.dirty = true;
    }
    return null;
  }
  const hash = hashText(text);
  const entry = cache.files[file];
  if (
    entry &&
    entry.hash === hash &&
    typeof entry.updated === "number" &&
    "value" in entry
  ) {
    if (!sameLocalDay(entry.updated, date.getTime())) {
      entry.updated = date.getTime();
      cache.dirty = true;
    }
    return entry.value;
  }
  const value = parse(text);
  cache.files[file] = { hash, updated: date.getTime(), value };
  cache.dirty = true;
  return value;
}

async function readCachedJsonObject(cache, file, date) {
  const text = await readSource(file);
  if (text === null || !text.trim()) return {};
  return cachedValue(cache, file, text, date, (source) => {
    let value;
    try {
      value = Bun.JSONC.parse(source);
    } catch (err) {
      throw new Error(`Cannot parse ${file}: ${err.message}`);
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${file} must contain a JSON object`);
    }
    return value;
  });
}

async function loadAbbreviationEntries(cache, date) {
  const file = abbreviationFile();
  const text = await readSource(file);
  if (text === null) {
    if (file in cache.files) {
      delete cache.files[file];
      cache.dirty = true;
    }
    return [];
  }
  return cachedValue(cache, file, text, date, parseAbbreviations);
}

async function abbreviationSnippets(cache, date) {
  const file = abbreviationFile();
  const entries = await loadAbbreviationEntries(cache, date);
  const snippets = [];
  for (const entry of entries) {
    if (!entry || typeof entry.prefix !== "string") continue;
    let body = entry.body;
    if (entry.expression) {
      try {
        body = evaluateVimExpression(entry.expression, date);
      } catch {
        continue;
      }
    }
    if (typeof body !== "string") continue;
    snippets.push({
      name: entry.prefix,
      prefixes: [entry.prefix],
      description: "",
      scope: "global",
      source: "public",
      file,
      body,
    });
  }
  return snippets;
}

export async function purgeAbbreviationCache() {
  await rm(dirname(snippetsCachePath()), { recursive: true, force: true });
}

export async function loadAbbreviations(date = new Date()) {
  const cache = await readSnippetsCache();
  const snippets = await abbreviationSnippets(cache, date);
  await writeSnippetsCache(cache);
  return snippets;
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
export async function loadSnippets(dirs, date = new Date()) {
  const cache = await readSnippetsCache();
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
      for (const [name, entry] of Object.entries(await readCachedJsonObject(cache, file, date))) {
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
    if (source === "public") {
      for (const snippet of await abbreviationSnippets(cache, date)) snippets.set(snippet.name, snippet);
    }
  }
  await writeSnippetsCache(cache);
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

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listTabstops, parseBody, renderNodes, snippetVariables } from "../src/lib/snippets.js";
import { removeDir } from "./helpers/remove-dir.js";

const script = fileURLToPath(new URL("../src/snippets.js", import.meta.url));

function render(body, values = {}, variables = {}) {
  const map = new Map(Object.entries(values).map(([key, value]) => [Number(key), value]));
  return renderNodes(parseBody(body), { values: map, variables });
}

describe("snippet bodies", () => {
  test.each([
    ["a $1 b${2}c$0", {}, "a  bc"],
    ["${1:x} $1", {}, "x x"],
    ["$1 ${1:x}", { 1: "y" }, "y y"],
    ["${1:a ${2:b}} $2", { 2: "c" }, "a c c"],
    ["${1:a ${2:b}}", { 1: "z" }, "z"],
    ["cmd${1| w/ a, w/ b|}", {}, "cmd w/ a"],
    ["cmd${1| w/ a, w/ b|}", { 1: "" }, "cmd"],
    ["${1:$1}", {}, ""],
    ["\\$1 \\} \\\\ \\n", {}, "$1 } \\ \\n"],
    ["${1/a/b/} ${1:open $ {}", {}, "${1/a/b/} open $ {"],
    ["${1:unclosed", {}, "${1:unclosed"],
  ])("renders %p with %p", (body, values, expected) => {
    expect(render(body, values)).toBe(expected);
  });

  test("resolves variables, their defaults and unknown names", () => {
    expect(render("$A ${A:x} ${TM_FILENAME:x} [$TM_FILENAME] $NOPE", {}, { A: "1" })).toBe("1 1 x [] NOPE");
    const variables = snippetVariables(new Date(2026, 0, 2, 3, 4, 5));
    expect(render("$CURRENT_YEAR-$CURRENT_MONTH-$CURRENT_DATE $CURRENT_HOUR:$CURRENT_MINUTE", {}, variables))
      .toBe("2026-01-02 03:04");
  });

  test("lists tabstops in argument order with unescaped choices", () => {
    expect(listTabstops(parseBody("$0 ${2:two $1} ${1|a\\,b,,c\\|d|}"))).toEqual([
      { number: 1, default: "a,b", choices: ["a,b", "", "c|d"] },
      { number: 2, default: "two a,b" },
      { number: 0, default: "" },
    ]);
  });
});

describe("snippets CLI", () => {
  let home;

  async function run(...args) {
    const child = Bun.spawn([process.execPath, script, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, code };
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "snippets-test-"));
    const write = (path, value) =>
      Bun.write(join(home, ".dotfiles", "repos", path), JSON.stringify(value));
    await write("public/nvim/snippets/global.code-snippets", {
      Shared: { prefix: "sh", body: "public" },
      Java: { prefix: "jv", body: "java", scope: "java" },
    });
    await write("public/nvim/snippets/all.json", { Stale: { prefix: "stale", body: "stale" } });
    await write("public/nvim/snippets/python.json", { Python: { prefix: "py", body: "py" } });
    await write("public/nvim/snippets/markdown.json", {
      Code: { prefix: ["cb", "code"], body: ["```${1:lang}", "$0", "```"], description: "Block" },
      "No Prefix": { body: ["plain"] },
    });
    await write("private/nvim/snippets/all.json", {
      Shared: { prefix: "sh", body: "private" },
      Other: { prefix: "cb", body: "other" },
    });
  });

  afterAll(() => removeDir(home));

  test("lists global and markdown snippets, preferring private ones", async () => {
    const { stdout, code } = await run("list", "--json");
    expect(code).toBe(0);
    const items = JSON.parse(stdout);
    expect(items.map(({ name, scope, source }) => [name, scope, source])).toEqual([
      ["Shared", "global", "private"],
      ["Code", "markdown", "public"],
      ["No Prefix", "markdown", "public"],
      ["Other", "global", "private"],
    ]);
    expect(items[1]).toMatchObject({
      prefixes: ["cb", "code"],
      description: "Block",
      body: "```${1:lang}\n$0\n```",
      preview: "```lang\n\n```",
      tabstops: [{ number: 1, default: "lang" }, { number: 0, default: "" }],
    });
    expect((await run("list")).stdout).toContain("cb,code  Code       Block\n");
  });

  test("prints by name or prefix and fills tabstops from arguments", async () => {
    expect((await run("print", "Code")).stdout).toBe("```lang\n\n```");
    expect((await run("print", "code", "js", "x")).stdout).toBe("```js\nx\n```");
    expect((await run("print", "code", "--", "-x")).stdout).toBe("```-x\n\n```");
    expect((await run("print", "sh")).stdout).toBe("private");
  });

  test.each([
    [["print", "missing"], 1, "No snippet named missing"],
    [["print", "cb"], 1, "Prefix cb is ambiguous: Code, Other"],
    [["print", "sh", "x"], 1, "takes at most 0 value(s)"],
    [["print"], 2, "Usage:"],
    [["bogus"], 2, "Usage:"],
  ])("rejects %p", async (args, code, message) => {
    const result = await run(...args);
    expect(result.code).toBe(code);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
  });
});

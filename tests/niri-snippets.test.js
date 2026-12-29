import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../src/niri-scripts/niri-snippets.js", import.meta.url));
const posixTest = test.skipIf(process.platform === "win32");

let dir;

async function stub(name, body) {
  const path = join(dir, "bin", name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "niri-snippets-"));
  await mkdir(join(dir, "bin"));
  // Each rofi call replays the next "<exit code> <index> <typed text>" answer.
  await stub("rofi", `
for arg; do printf '%s\\n' "$arg" >> "$TEST_DIR/rofi.log"; done
cat >> "$TEST_DIR/rofi.log"
read -r code index typed < "$TEST_DIR/answers"
sed 1d "$TEST_DIR/answers" > "$TEST_DIR/rest" && mv "$TEST_DIR/rest" "$TEST_DIR/answers"
[ -z "$index" ] || printf '%s\\t%s\\n' "$index" "$typed"
exit "$code"`);
  await stub("wl-copy", 'cat > "$TEST_DIR/clipboard"');
  await stub("niri", 'echo \'{"app_id":"kitty"}\'');
  await stub("ydotool", 'echo "$@" > "$TEST_DIR/keys"');
  await stub("notify-send", "exit 0");
  await Bun.write(join(dir, ".dotfiles/repos/public/nvim/snippets/markdown.json"), JSON.stringify({
    Plain: { prefix: "pl", body: "plain" },
    Agent: { prefix: "ag", body: "agent${1| w/ a, w/ b|}" },
    Meta: { body: ["<${1:title}>", "$2", "$0"] },
  }));
});

beforeEach(async () => {
  for (const file of ["clipboard", "keys", "rofi.log"]) await rm(join(dir, file), { force: true });
});

afterAll(() => rm(dir, { recursive: true, force: true }));

async function run(answers) {
  await writeFile(join(dir, "answers"), answers.map((answer) => `${answer}\n`).join(""));
  const proc = Bun.spawn([process.execPath, script], {
    env: {
      ...process.env,
      HOME: dir,
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      TEST_DIR: dir,
      WAYLAND_DISPLAY: "wayland-test",
      WSL_DISTRO_NAME: "",
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  const read = async (name) => {
    const file = Bun.file(join(dir, name));
    return (await file.exists()) ? file.text() : null;
  };
  return { code, clipboard: await read("clipboard"), keys: await read("keys"), log: await read("rofi.log") };
}

posixTest("copies a snippet without tabstops and does not paste", async () => {
  const result = await run(["0 0"]);
  expect(result).toMatchObject({ code: 0, clipboard: "plain", keys: null });
  expect(result.log).toContain("Agent  ·  ag");
});

posixTest.each([
  ["a choice", "0 1 b", "agent w/ b"],
  ["typed text", "0 -1 !", "agent!"],
  ["empty text", "0 -1", "agent"],
])("fills a choice tabstop with %s", async (_, answer, expected) => {
  expect((await run(["0 1", answer])).clipboard).toBe(expected);
});

posixTest("fills text tabstops, escapes the preview and pastes after Ctrl+Enter", async () => {
  const result = await run(["0 2", "11 -1 My title", "0 -1 x"]);
  expect(result.clipboard).toBe("<My title>\nx\n");
  expect(result.keys).toStartWith("key 29:1 42:1");
  expect(result.log).toContain("&lt;title&gt;");
  expect(result.log).toContain("&lt;My title&gt;");
});

posixTest("leaves the clipboard alone when a prompt is cancelled", async () => {
  expect(await run(["11 1", "1"])).toMatchObject({ code: 0, clipboard: null, keys: null });
});

posixTest("reports rofi failures", async () => {
  expect(await run(["2"])).toMatchObject({ code: 1, clipboard: null });
});

#!/usr/bin/env bun
/**
 * gopass + fzf/choose/rofi. Port of default/bin/fpass.
 */
import { $ } from "bun";
import { ensureGpgTty } from "./lib/env.js";
import { fzf } from "./lib/fzf.js";
import { spawnOrExit } from "./lib/shell.js";

const args = process.argv.slice(2);
const isChooseGui = args[0] === "--choose-gui";
const argv = isChooseGui ? args.slice(1) : args;
const isRofi = argv[0] === "--rofi";
const isCpi = argv[0] === "cpi";
const isShowCi = argv[0] === "show" && argv[1] === "-ci";
const rest = isRofi ? argv.slice(1) : argv;

function copyFieldLoop(entry, fields) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    let selected = 0;
    let done = false;
    let busy = false;

    const cleanup = () => {
      process.stdout.write("\x1b[?25h\n");
      stdin.setRawMode(false);
      stdin.pause();
    };

    const quit = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    };

    const render = () => {
      const maxVisible = Math.max(1, (process.stdout.rows || 24) - 2);
      let start = selected - Math.floor(maxVisible / 2);
      if (start < 0) start = 0;
      if (start + maxVisible > fields.length)
        start = Math.max(0, fields.length - maxVisible);

      const out = ["\x1b[?25l\x1b[H\x1b[2J"];
      out.push(`${entry}  (j/k/Tab move · Enter copy · q quit)`);
      const visible = fields.slice(start, start + maxVisible);
      for (let i = 0; i < visible.length; i++) {
        const idx = start + i;
        out.push(
          idx === selected
            ? "\x1b[7m> " + visible[i].label + "\x1b[0m"
            : "  " + visible[i].label,
        );
      }
      out.push(`\x1b[2m${selected + 1}/${fields.length}\x1b[0m`);
      process.stdout.write(out.join("\n"));
    };

    const copy = async () => {
      const field = fields[selected];
      const args = field.key
        ? ["show", "-c", entry, field.key]
        : ["show", "-c", entry];
      busy = true;
      stdin.setRawMode(false);
      stdin.pause();
      const proc = Bun.spawn(["gopass", ...args], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
      });
      await proc.exited;
      stdin.setRawMode(true);
      stdin.resume();
      busy = false;
      render();
    };

    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    stdin.on("data", (chunk) => {
      if (busy) return;
      for (const ch of chunk) {
        if (ch === "\x03" || ch === "q" || ch === "Q") {
          quit();
          return;
        }
        if (ch === "j") {
          selected = Math.min(fields.length - 1, selected + 1);
          render();
        } else if (ch === "k") {
          selected = Math.max(0, selected - 1);
          render();
        } else if (ch === "\t") {
          selected = (selected + 1) % fields.length;
          render();
        } else if (ch === "\r" || ch === "\n") {
          copy();
          return;
        }
      }
    });

    render();
  });
}

async function chooseGui(list) {
  const proc = Bun.spawn(["choose"], {
    stdin: new Blob([list]),
    stdout: "pipe",
    stderr: "inherit",
    env: process.env,
  });
  const [code, stdout] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
  ]);
  return { code, stdout };
}

async function fzfSelect(list) {
  const { code, stdout } = isChooseGui
    ? await chooseGui(list)
    : await fzf([], list);
  return { code, selected: stdout.trim().split("\n")[0] };
}

async function interactiveCopy() {
  ensureGpgTty();
  const listR = await $`gopass list -f`.quiet().nothrow();
  if (listR.exitCode !== 0) process.exit(listR.exitCode);
  const entries = (listR.stdout?.toString() ?? "")
    .trim()
    .split("\n")
    .filter(Boolean);
  if (entries.length === 0) process.exit(0);
  if (!process.stdin.isTTY) {
    console.error("cpi requires an interactive terminal");
    process.exit(1);
  }
  const { selected: entry } = await fzfSelect(entries.join("\n"));
  if (!entry) process.exit(0);

  const showR = await $`gopass show ${entry}`.quiet().nothrow();
  if (showR.exitCode !== 0) process.exit(showR.exitCode);
  const lines = (showR.stdout?.toString() ?? "").split("\n");
  const password = { label: "password", key: null };
  const extras = [];
  let username = null;
  for (const line of lines.slice(1)) {
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    const field = { label: match[1], key: match[1] };
    if (match[1].toLowerCase() === "username") username = field;
    else extras.push(field);
  }
  const fields = username
    ? [username, password, ...extras]
    : [password, ...extras];
  await copyFieldLoop(entry, fields);
}

async function main() {
  if (isRofi) {
    if (rest.length === 0) {
      const r = await $`gopass list -f`.nothrow();
      process.exit(r.exitCode ?? 0);
    }
    const proc = Bun.spawn(["gopass", "show", "-c", ...rest], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.unref();
    return;
  }

  if (isCpi || isShowCi) {
    await interactiveCopy();
    return;
  }

  ensureGpgTty();
  const listR = await $`gopass list -f`.quiet().nothrow();
  if (listR.exitCode !== 0) process.exit(listR.exitCode);
  const list = { stdout: (listR.stdout?.toString() ?? "").trim() };
  const { code: chooserCode, selected: chooserSelected } = await fzfSelect(
    list.stdout,
  );
  if (chooserCode !== 0 || !chooserSelected) process.exit(chooserCode || 1);
  const entry = chooserSelected;
  // The `choose` GUI has no terminal left to show output in, so copy by default
  // unless the caller passed an explicit gopass command.
  const cmd =
    isChooseGui && rest.length === 0
      ? ["gopass", "show", "-c", entry]
      : ["gopass", ...rest, entry];
  // Inherit the terminal instead of Bun Shell's pipes so interactive
  // subcommands like `edit` can launch a full-screen editor.
  await spawnOrExit(...cmd);
}

main();

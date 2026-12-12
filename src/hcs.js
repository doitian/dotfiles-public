#!/usr/bin/env bun
/**
 * Run one command in a shell on several herdr-core machines.
 *
 * Usage:
 *   hcs new  [--on local,d7l] [--on !wsl] [--no-notify] [--open] [--group NAME]
 *            [--pwd PATH|MACHINE=PATH]
 *   hcs open  [--group NAME]
 *   hcs close [--group NAME]
 *   hcs ls    [--group NAME]
 *   hcs send  [--group NAME] [--no-notes] [--] <command...>
 *   hcs send  [--group NAME] [--no-notes] < commands
 *
 * `new` starts a default shell on this computer and every connected machine.
 * `open` shows each shell in a pane right of this terminal, stacked vertically
 * with equal heights, names each pane `[hcs] MACHINE`, then puts focus back
 * here.
 * `close` closes those panes and then ends the shells.
 * `ls` prints the group's live shells.
 * `send` types a command into every shell and presses Enter, sending to
 * several shells at once but never more than there are CPU cores (4 if the
 * count is unknown); without a command it sends each line read from stdin as
 * it arrives, looking up the group's live shells again before every line, and
 * ignoring lines that start with `<hc `, which are notes from a child
 * terminal back to its own parent.
 * `--no-notes` sends the text without the note wrapper herdr-core puts around
 * messages to agents.
 *
 * `--on` takes machine names and `!name` to leave a machine out.
 *
 * Shells carry the label hcs=<group>. The group is $HC_TERMINAL_ID
 * unless --group says otherwise, so commands from the same terminal act on the
 * shells started there. Pane IDs are remembered in a state file per group.
 * A pane's machine cannot reach this computer's core, so `open` can attach
 * only shells on that same machine when the current pane is on a remote
 * machine.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { $ } from "bun";
import { home, stateDir } from "./lib/env.js";
import skill from "./lib/hcs-skill.md" with { type: "text" };
import { readLines } from "./lib/io.js";

const LABEL = "hcs";
const LABEL_PWD = "hcs.pwd";
const PANE_PREFIX = "[hcs] ";
const NOTE_PREFIX = "<hc ";
const LOCAL = "local";
const FALLBACK_SENDS = 4;

const usage = `Usage: hcs new  [--on local,d7l] [--on !wsl] [--no-notify] [--open]
            [--group NAME] [--pwd PATH|MACHINE=PATH]
       hcs open  [--group NAME]
       hcs close [--group NAME]
       hcs ls    [--group NAME]
       hcs send  [--group NAME] [--no-notes] [--] <command...>
       hcs send  [--group NAME] [--no-notes] < commands

  new    Start a default shell on this computer and every connected machine.
  open   Show each shell in a pane right of this terminal, stacked with equal
         heights, name each pane [hcs] and its machine, then put focus back in
         this terminal.
  close  Close those panes, then end the shells.
  ls     List the group's live shells.
  send   Type the command into every shell and press Enter, in parallel but
         with no more at once than there are CPU cores (4 when the count is
         unknown). Without a command, send each line read from stdin as it
         arrives, looking up the group's live shells again before every line.
         Lines that start with "<hc ", notes a child terminal sends to its
         own parent, are ignored.

Options:
  --on HOSTS      Machines to start shells on, comma separated and repeatable;
                  write !NAME to leave one out (quote it in bash and zsh).
                  local is this computer. Default: local and every connected
                  machine from hc machine ls.
  --pwd SPEC      Folder for the shells, repeatable. PATH applies to every
                  machine; MACHINE=PATH applies to one. A folder inside this
                  computer's home is translated to each machine's home.
                  Default: the current folder.
  --open          With new: show the new shells in panes, like hcs open.
  --no-notify     With new: leave out hc's notes about the new shells, so this
                  terminal is not told when they exit or need a person.
  --no-notes      With send: unset $HC_TERMINAL_ID for the send, so every shell
                  gets the text without the <hc ...> note wrapper.
  --group NAME    Group of shells (default: $HC_TERMINAL_ID, else "default").
  --skill         Print the skill for agents, on what to run and when, and exit.
  -h, --help      Show this help.

Environment:
  HCS_SEND_SLOTS  How many shells a line is sent to at once. Default: the
                  number of CPU cores, else 4. Unusable values are ignored.

A pane can attach only shells on the machine its tab belongs to, so when the
current pane is on a remote machine, open skips shells on other machines.`;

class UserError extends Error { }

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;]*m/g, "");
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new UserError(`${what} printed invalid JSON: ${text.trim().slice(0, 200)}`);
  }
}

async function runProgram(program, args) {
  let result;
  try {
    result = await $`${[program, ...args]}`.quiet().nothrow();
  } catch (err) {
    return { code: 127, stdout: "", stderr: String(err?.message ?? err) };
  }
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function failure(result) {
  return (
    stripAnsi(result.stderr).trim() ||
    stripAnsi(result.stdout).trim() ||
    `exit code ${result.code}`
  );
}

async function hc(args, { required = true } = {}) {
  const result = await runProgram("hc", args);
  if (required && result.code !== 0) {
    throw new UserError(`hc ${args[0]} failed: ${failure(result)}`);
  }
  return result;
}

async function hcJson(args) {
  const result = await hc([...args, "--json"]);
  return parseJson(result.stdout, `hc ${args[0]}`);
}

async function herdrJson(args) {
  const result = await runProgram("herdr-app", args);
  let data = null;
  try {
    data = JSON.parse(result.stdout);
  } catch { }
  if (result.code !== 0 || (data && data.error)) {
    const message = data?.error ?? failure(result);
    throw new UserError(`herdr-app ${args.slice(0, 2).join(" ")} failed: ${message}`);
  }
  return data;
}

function splitOption(arg) {
  if (!arg.startsWith("--")) return [arg, undefined];
  const index = arg.indexOf("=");
  return index === -1 ? [arg, undefined] : [arg.slice(0, index), arg.slice(index + 1)];
}

function parseArgv(argv) {
  const options = {
    on: [],
    pwd: [],
    group: null,
    help: false,
    open: false,
    noNotify: false,
    noNotes: false,
    skill: false,
  };
  let command = null;
  let text = [];

  for (let i = 0; i < argv.length;) {
    const arg = argv[i];
    if (arg === "--") {
      if (command === "send") {
        text = argv.slice(i + 1);
        break;
      }
      const next = argv[i + 1];
      if (!next) throw new UserError(`${arg} needs a command after it`);
      if (command) throw new UserError(`unexpected argument "${next}"`);
      command = next;
      i += 2;
      continue;
    }
    const [name, inline] = splitOption(arg);
    if (name === "--on" || name === "--pwd" || name === "--group" || name === "-g") {
      let value = inline;
      if (value === undefined) {
        value = argv[i + 1];
        i += 1;
      }
      if (value === undefined) throw new UserError(`${name} needs a value`);
      if (name === "--on") options.on.push(value);
      else if (name === "--pwd") options.pwd.push(value);
      else options.group = value;
      i += 1;
      continue;
    }
    if (name === "--open") {
      options.open = true;
      i += 1;
      continue;
    }
    if (name === "--no-notify" || name === "--no-notes") {
      if (name === "--no-notify") options.noNotify = true;
      else options.noNotes = true;
      i += 1;
      continue;
    }
    if (name === "--help" || name === "-h") {
      options.help = true;
      i += 1;
      continue;
    }
    if (name === "--skill") {
      options.skill = true;
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      if (command === "send") {
        text = argv.slice(i);
        break;
      }
      throw new UserError(`unknown option ${arg}`);
    }
    if (command === null) {
      command = arg;
      i += 1;
      continue;
    }
    if (command === "send") {
      text = argv.slice(i);
      break;
    }
    throw new UserError(`unexpected argument "${arg}"`);
  }

  if (options.noNotify && command !== "new") {
    throw new UserError("--no-notify is only for new");
  }
  if (options.noNotes && command !== "send") {
    throw new UserError("--no-notes is only for send");
  }

  return { ...options, command, text };
}

function resolveGroup(override) {
  const group = override || process.env.HC_TERMINAL_ID || "default";
  if (!group.trim()) throw new UserError("the group name must not be blank");
  return group;
}

function groupFile(group) {
  const safe = group.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 48);
  const name = safe === group ? safe : `${safe}-${Bun.hash(group).toString(36)}`;
  return join(stateDir(), LABEL, `${name}.json`);
}

async function readState(group) {
  try {
    const value = JSON.parse(await readFile(groupFile(group), "utf8"));
    return {
      children: Array.isArray(value.children) ? value.children : [],
      panes: Array.isArray(value.panes) ? value.panes : [],
    };
  } catch {
    return { children: [], panes: [] };
  }
}

async function writeState(group, state) {
  const path = groupFile(group);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ group, ...state }, null, 2)}\n`);
}

async function clearState(group) {
  await rm(groupFile(group), { force: true });
}

async function machineList() {
  const data = await hcJson(["machine", "ls"]);
  return Array.isArray(data.machines) ? data.machines : [];
}

async function selectHosts(selectors) {
  const machines = await machineList();
  const byName = new Map(machines.map((machine) => [machine.name, machine]));
  const defaults = [
    LOCAL,
    ...machines.filter((machine) => machine.state === "connected").map((machine) => machine.name),
  ];

  const wanted = [];
  const leftOut = new Set();
  for (const selector of selectors) {
    for (const name of selector.split(",").map((part) => part.trim()).filter(Boolean)) {
      if (!name.startsWith("!")) {
        wanted.push(name);
        continue;
      }
      const out = name.slice(1);
      if (!out) throw new UserError(`"${name}" needs a machine name after "!"`);
      if (out !== LOCAL && !byName.has(out)) {
        throw new UserError(`unknown machine "${out}"; see hc machine ls`);
      }
      leftOut.add(out);
    }
  }

  const hosts = [];
  for (const name of wanted.length > 0 ? wanted : defaults) {
    if (leftOut.has(name) || hosts.includes(name)) continue;
    if (name !== LOCAL) {
      const machine = byName.get(name);
      if (!machine) throw new UserError(`unknown machine "${name}"; see hc machine ls`);
      if (machine.state !== "connected") {
        throw new UserError(
          `machine "${name}" is ${machine.state}${machine.why ? `: ${machine.why}` : ""}`,
        );
      }
    }
    hosts.push(name);
  }
  if (hosts.length === 0) throw new UserError("no machines selected");
  return { hosts, machines };
}

function asLocalPath(value) {
  if (process.platform !== "win32") return value;
  const drive = /^\/([a-zA-Z])(?=\/|$)/.exec(value);
  if (!drive) return value;
  const rest = value.slice(2).replaceAll("/", "\\").replace(/^\\/, "");
  return `${drive[1].toUpperCase()}:\\${rest}`;
}

function normalizeLocalPath(value) {
  return process.platform === "win32" ? value.replaceAll("/", "\\") : value;
}

/** Part of target below base, or null when target is outside base. */
function homeRelative(target, base) {
  const fold = process.platform === "win32" ? (value) => value.toLowerCase() : (value) => value;
  const normalizedBase = normalizeLocalPath(base).replace(/[\\/]+$/, "");
  if (!normalizedBase) return null;
  const normalizedTarget = normalizeLocalPath(target);
  const foldedBase = fold(normalizedBase);
  const foldedTarget = fold(normalizedTarget);
  if (foldedTarget === foldedBase) return "";
  const separator = process.platform === "win32" ? "\\" : "/";
  if (!foldedTarget.startsWith(foldedBase + separator)) return null;
  // Slice the unfolded path: remote paths are case sensitive.
  return normalizedTarget.slice(normalizedBase.length + 1);
}

function isWindowsPath(value) {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function joinRemotePath(base, relative) {
  if (isWindowsPath(base)) {
    return `${base.replace(/[\\/]+$/, "")}\\${relative.replaceAll("/", "\\")}`;
  }
  return `${base.replace(/\/+$/, "")}/${relative.replaceAll("\\", "/")}`;
}

const remoteHomes = new Map();

async function machineHome(host) {
  if (host === LOCAL) return home();
  if (remoteHomes.has(host)) return remoteHomes.get(host);
  let value = null;
  const attempts = [
    ["exec", "--on", host, "--timeout", "15", "printenv", "HOME"],
    [
      "exec",
      "--on",
      host,
      "--timeout",
      "15",
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Write-Output $env:USERPROFILE",
    ],
  ];
  for (const args of attempts) {
    const result = await hc(args, { required: false });
    const text = result.stdout.trim();
    if (result.code === 0 && text) {
      value = text;
      break;
    }
  }
  remoteHomes.set(host, value);
  return value;
}

function parsePwdSpec(value, machineNames) {
  const index = value.indexOf("=");
  if (index > 0) {
    const host = value.slice(0, index);
    if (host === LOCAL || machineNames.has(host)) {
      return { host, value: value.slice(index + 1) };
    }
  }
  return { host: null, value };
}

async function resolvePwds(hosts, specs, machines) {
  const machineNames = new Set(["local", ...machines.map((machine) => machine.name)]);
  const parsed = specs.map((value) => parsePwdSpec(value, machineNames));
  const fallback = parsed.filter((spec) => spec.host === null).at(-1)?.value;
  const perHost = new Map(
    parsed.filter((spec) => spec.host !== null).map((spec) => [spec.host, spec.value]),
  );
  const localHome = home();
  const pwds = new Map();

  for (const host of hosts) {
    const perMachine = perHost.has(host);
    const explicit = perMachine || fallback !== undefined;
    let raw = perHost.get(host) ?? fallback ?? process.cwd();
    const relativePath = !raw.startsWith("/") && !isAbsolute(raw);

    if (host === LOCAL) {
      pwds.set(host, relativePath ? resolve(raw) : asLocalPath(raw));
      continue;
    }

    // A path given for one machine is already that machine's path.
    if (perMachine) {
      if (relativePath) {
        const remoteHome = await machineHome(host);
        if (!remoteHome) {
          throw new UserError(`cannot resolve "${raw}" for ${host}: its home folder is unknown`);
        }
        pwds.set(host, joinRemotePath(remoteHome, raw));
        continue;
      }
      if (isWindowsPath(raw)) {
        throw new UserError(`--pwd ${raw} is a Windows path and does not exist on ${host}`);
      }
      pwds.set(host, raw);
      continue;
    }

    raw = relativePath ? resolve(raw) : asLocalPath(raw);

    const relative = homeRelative(raw, localHome);
    if (relative !== null) {
      const remoteHome = await machineHome(host);
      if (remoteHome) {
        pwds.set(host, joinRemotePath(remoteHome, relative));
        continue;
      }
      if (explicit) {
        throw new UserError(`cannot translate "${raw}" for ${host}: its home folder is unknown`);
      }
      console.error(`hcs: ${host}: cannot translate "${raw}"; using its home folder`);
      pwds.set(host, "");
      continue;
    }

    if (isWindowsPath(raw)) {
      if (explicit) {
        throw new UserError(`--pwd ${raw} is a Windows path and does not exist on ${host}`);
      }
      console.error(`hcs: ${host}: "${raw}" does not exist on ${host}; using its home folder`);
      pwds.set(host, "");
      continue;
    }

    pwds.set(host, raw);
  }

  return pwds;
}

function machineOfAddress(address) {
  const index = address.indexOf("/");
  return index === -1 ? LOCAL : address.slice(0, index);
}

function bareAddress(address) {
  const index = address.indexOf("/");
  return index === -1 ? address : address.slice(index + 1);
}

async function liveChildren(group) {
  const data = await hcJson(["ls", "--label", `${LABEL}=${group}`]);
  return (data.terminals ?? []).filter((terminal) => terminal.state === "live");
}

async function groupChildren(group) {
  const state = await readState(group);
  const live = await liveChildren(group);
  const remaining = new Map(live.map((terminal) => [terminal.address, terminal]));
  const children = [];

  for (const saved of state.children) {
    const terminal = remaining.get(saved.address);
    if (!terminal) continue;
    remaining.delete(saved.address);
    children.push({
      machine: machineOfAddress(terminal.address),
      address: terminal.address,
      pwd: saved.pwd ?? terminal.cwd ?? "",
    });
  }
  for (const terminal of remaining.values()) {
    children.push({
      machine: machineOfAddress(terminal.address),
      address: terminal.address,
      pwd: terminal.cwd ?? "",
    });
  }

  return { state, children };
}

function allPanes(ls) {
  const panes = new Set();
  for (const space of ls.spaces ?? []) {
    for (const tab of space.tabs ?? []) {
      for (const terminal of tab.terminals ?? []) panes.add(terminal.pane);
    }
  }
  return panes;
}

function findTerminal(ls, terminal) {
  for (const space of ls.spaces ?? []) {
    for (const tab of space.tabs ?? []) {
      for (const entry of tab.terminals ?? []) {
        if (entry.terminal === terminal) return { space, tab, entry };
      }
    }
  }
  return null;
}

function findPane(ls, pane) {
  for (const space of ls.spaces ?? []) {
    for (const tab of space.tabs ?? []) {
      for (const entry of tab.terminals ?? []) {
        if (entry.pane === pane) return { space, tab, entry };
      }
    }
  }
  return null;
}

function findAnchor(ls, status) {
  const invoker = process.env.HC_TERMINAL_ID;
  if (invoker) {
    const exact = findTerminal(ls, invoker);
    if (exact) return exact;
    if (!invoker.includes("/")) {
      for (const space of ls.spaces ?? []) {
        for (const tab of space.tabs ?? []) {
          for (const entry of tab.terminals ?? []) {
            if (entry.terminal.endsWith(`/${invoker}`)) return { space, tab, entry };
          }
        }
      }
    }
  }
  if (status?.focused_pane) return findPane(ls, status.focused_pane);
  return null;
}

function paneMachine(pane) {
  return machineOfAddress(pane);
}

function attachTarget(argv) {
  if (!Array.isArray(argv) || argv.length < 3) return null;
  const program = String(argv[0]).split(/[\\/]/).pop()?.replace(/\.exe$/i, "").toLowerCase();
  if (program !== "hc" || String(argv[1]).toLowerCase() !== "attach") return null;
  return String(argv[2]);
}

function matchesAttach(target, child, host) {
  if (target === child.address) return true;
  return !target.includes("/") && child.machine === host && target === bareAddress(child.address);
}

function attachAddress(child, host) {
  if (host === LOCAL) return child.address;
  return child.machine === host ? bareAddress(child.address) : null;
}

async function terminalArgvs(terminals) {
  const argvs = new Map();
  for (const terminal of new Set(terminals)) {
    try {
      const data = await hcJson(["get", terminal]);
      if (Array.isArray(data.argv)) argvs.set(terminal, data.argv);
    } catch { }
  }
  return argvs;
}

async function appSnapshot() {
  const [ls, status] = await Promise.all([herdrJson(["ls"]), herdrJson(["status"])]);
  return { ls, status };
}

async function namePane(pane, machine) {
  try {
    await herdrJson([
      "do",
      "pane.rename",
      "--pane",
      pane,
      "--name",
      `${PANE_PREFIX}${machine}`,
    ]);
  } catch (err) {
    console.error(`hcs: cannot name ${pane}: ${err.message}`);
  }
}

async function focusPane(pane) {
  try {
    await herdrJson(["do", "pane.focus", "--pane", pane]);
  } catch (err) {
    console.error(`hcs: cannot focus ${pane}: ${err.message}`);
  }
}

/**
 * Give every pane of the stack the same height by moving the dividers between
 * them. Rows come from the panes' terminals; the pixel size of a row is
 * calibrated from the first move, so zoom and font size do not matter.
 *
 * The divider between a pane and the one below moves down with the upper
 * pane's "down" border and up with the lower pane's "up" border; the other
 * directions act on borders at the ends of the stack.
 */
async function equalizeStack(panes, tab, anchorPane) {
  if (panes.length < 2) return;

  const readRows = async () => {
    const rows = [];
    for (const pane of panes) {
      try {
        const data = await hcJson(["get", pane.terminal]);
        rows.push(Number(data.rows) || 0);
      } catch (err) {
        console.error(`hcs: cannot measure ${pane.terminal}: ${err.message}`);
        return null;
      }
    }
    return rows;
  };

  const moveDivider = async (index, px) => {
    const target = px > 0 ? panes[index] : panes[index + 1];
    try {
      await herdrJson([
        "do",
        "pane.resize",
        "--direction",
        px > 0 ? "down" : "up",
        "--pane",
        target.pane,
        "--px",
        String(Math.abs(px)),
      ]);
      return true;
    } catch (err) {
      console.error(`hcs: cannot resize ${target.pane}: ${err.message}`);
      return false;
    }
  };

  const shown = async () => {
    try {
      const status = await herdrJson(["status"]);
      if (status?.tab === tab) return true;
    } catch { }
    await focusPane(anchorPane);
    try {
      const status = await herdrJson(["status"]);
      return status?.tab === tab;
    } catch {
      return false;
    }
  };

  let rows = await readRows();
  if (!rows) return;
  let pxPerRow = null;

  for (let index = 0; index < panes.length - 1; index += 1) {
    let flips = 0;
    let lastSign = 0;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const remaining = panes.length - index;
      const total = rows.slice(index).reduce((sum, value) => sum + value, 0);
      const target = Math.round(total / remaining);
      const needed = target - rows[index];
      if (needed === 0) break;
      if (lastSign !== 0 && Math.sign(needed) !== lastSign) {
        flips += 1;
        if (flips > 1) break;
      }
      const px = pxPerRow === null ? (needed > 0 ? 80 : -80) : Math.round(needed * pxPerRow);
      lastSign = Math.sign(needed);
      if (!(await shown())) {
        console.error("hcs: cannot resize panes while this tab is not shown");
        return;
      }
      const before = rows[index];
      if (!(await moveDivider(index, px))) return;
      const next = await readRows();
      if (!next) return;
      if (pxPerRow === null) {
        const delta = Math.abs(next[index] - before);
        if (delta > 0) pxPerRow = Math.abs(px) / delta;
      }
      const changed = next[index] !== before;
      rows = next;
      if (!changed) break;
    }
  }
}

function groupPanesInTab(anchor, children, argvs) {
  const panes = [];
  for (const entry of anchor.tab.terminals ?? []) {
    const target = attachTarget(argvs.get(entry.terminal));
    if (!target) continue;
    const child = children.find((candidate) =>
      matchesAttach(target, candidate, paneMachine(entry.pane)),
    );
    if (child) panes.push({ pane: entry.pane, terminal: entry.terminal, child });
  }
  return panes;
}

async function cmdNew(options) {
  const group = resolveGroup(options.group);
  const { state, children } = await groupChildren(group);
  const recorded = Math.max(children.length, state.children.length);
  if (recorded > 0) {
    throw new UserError(
      `group "${group}" already has ${recorded} recorded shell(s); run \`hcs close\` first`,
    );
  }

  const { hosts, machines } = await selectHosts(options.on);
  const pwds = await resolvePwds(hosts, options.pwd, machines);
  const started = [];
  const failed = [];

  for (const host of hosts) {
    const cwd = pwds.get(host);
    const args = ["run", "--bg"];
    if (options.noNotify) args.push("--no-notify");
    args.push("--label", `${LABEL}=${group}`);
    if (host !== LOCAL) args.push("--on", host);
    if (cwd) args.push("--label", `${LABEL_PWD}=${cwd}`, "--cwd", cwd);
    try {
      const data = await hcJson(args);
      started.push({ machine: host, address: data.address, pwd: cwd });
      console.log(`started ${data.address} in ${cwd || "its home folder"}`);
    } catch (err) {
      failed.push(host);
      console.error(`hcs: ${host}: ${err.message}`);
    }
  }

  let openError = null;
  if (started.length > 0) {
    await writeState(group, { children: started, panes: [] });
    if (options.open) {
      try {
        await cmdOpen(options);
      } catch (err) {
        openError = err.message;
      }
    }
  }
  if (failed.length > 0 || openError) {
    const problems = [];
    if (failed.length > 0) problems.push(`${failed.length} of ${hosts.length} machine(s) failed`);
    if (openError) problems.push(openError);
    const hint = started.length > 0 ? "; run `hcs close` before retrying" : "";
    throw new UserError(problems.join("; ") + hint);
  }
}

async function cmdOpen(options) {
  const group = resolveGroup(options.group);
  const { state, children } = await groupChildren(group);
  if (children.length === 0) {
    throw new UserError(`no shells in group "${group}"; run \`hcs new\` first`);
  }

  const { ls, status } = await appSnapshot();
  const anchor = findAnchor(ls, status);
  if (!anchor) {
    throw new UserError("cannot find this terminal in the Herdr window; run open inside Herdr");
  }
  const host = paneMachine(anchor.entry.pane);
  const argvs = await terminalArgvs(anchor.tab.terminals.map((entry) => entry.terminal));
  const groupPanes = groupPanesInTab(anchor, children, argvs);
  const attached = new Set(groupPanes.map((entry) => entry.child.address));
  const existingPanes = allPanes(ls);
  const panes = state.panes.filter((pane) => existingPanes.has(pane.pane));
  const targets = [];

  for (const child of children) {
    if (attached.has(child.address)) {
      console.log(`already open ${child.address}`);
      continue;
    }
    const address = attachAddress(child, host);
    if (!address) {
      console.error(`hcs: cannot attach ${child.address} from a ${host} pane`);
      continue;
    }
    targets.push({ child, address });
  }

  let openFailed = false;
  let previousPane = groupPanes.at(-1)?.pane ?? anchor.entry.pane;
  let stacked = groupPanes.length > 0;
  const created = [];
  for (const { child, address } of targets) {
    try {
      const result = await herdrJson([
        "do",
        "pane.split",
        "--direction",
        stacked ? "down" : "right",
        "--pane",
        previousPane,
        "--argv",
        JSON.stringify(["hc", "attach", address]),
      ]);
      previousPane = result.pane;
      stacked = true;
      created.push({ pane: result.pane, terminal: result.terminal, child: child.address });
      panes.push({ pane: result.pane, terminal: result.terminal, child: child.address });
      await namePane(result.pane, child.machine);
      console.log(`opened ${child.address} in pane ${result.pane}`);
    } catch (err) {
      openFailed = true;
      console.error(`hcs: ${child.address}: ${err.message}`);
    }
  }

  if (created.length > 0) {
    await focusPane(anchor.entry.pane);
    await equalizeStack([...groupPanes, ...created], anchor.tab.id, anchor.entry.pane);
    await focusPane(anchor.entry.pane);
  }

  await writeState(group, { children, panes });
  if (openFailed) throw new UserError("some shells could not be shown");
  if (attached.size === 0 && targets.length === 0) {
    throw new UserError(`cannot attach any shell in group "${group}" from a ${host} pane`);
  }
}

async function removeTerminal(address) {
  const kill = await hc(["kill", address], { required: false });
  const remove = await hc(["rm", address], { required: false });
  if (remove.code === 0 || remove.code === 3) return;
  throw new UserError(`could not remove ${address}: ${failure(kill.code !== 0 ? kill : remove)}`);
}

async function cmdClose(options) {
  const group = resolveGroup(options.group);
  const { state, children } = await groupChildren(group);
  if (children.length === 0 && state.children.length === 0 && state.panes.length === 0) {
    await clearState(group);
    console.log(`no shells in group "${group}"`);
    return;
  }

  const failures = [];
  const closedPanes = new Set();
  const removed = new Set();
  const targets = [...children];
  const seen = new Set(children.map((child) => child.address));

  // Live discovery misses shells on offline machines and shells that already
  // exited, so check the recorded ones before forgetting them.
  for (const saved of state.children) {
    if (seen.has(saved.address)) continue;
    seen.add(saved.address);
    const result = await hc(["get", saved.address], { required: false });
    if (result.code === 3) continue;
    const target = { machine: machineOfAddress(saved.address), address: saved.address, pwd: saved.pwd ?? "" };
    if (result.code !== 0) {
      failures.push(saved.address);
      targets.push({ ...target, unknown: true });
      console.error(`hcs: ${saved.address}: ${failure(result)}`);
      continue;
    }
    let data = {};
    try {
      data = JSON.parse(result.stdout);
    } catch { }
    if (data.labels?.[LABEL] !== group) {
      console.error(`hcs: ${saved.address} is not this group's shell; forgetting it`);
      continue;
    }
    targets.push(target);
  }

  let snapshot = null;
  try {
    snapshot = await appSnapshot();
  } catch (err) {
    console.error(`hcs: cannot inspect the Herdr window: ${err.message}`);
  }
  if (snapshot) {
    try {
      const anchor = findAnchor(snapshot.ls, snapshot.status);
      if (anchor) {
        const argvs = await terminalArgvs(anchor.tab.terminals.map((entry) => entry.terminal));
        for (const entry of anchor.tab.terminals) {
          const target = attachTarget(argvs.get(entry.terminal));
          if (!target) continue;
          const host = paneMachine(entry.pane);
          const live = targets.find((candidate) => matchesAttach(target, candidate, host));
          const recorded = live
            ? null
            : state.panes.find(
              (pane) =>
                pane.pane === entry.pane &&
                pane.terminal === entry.terminal &&
                matchesAttach(target, { address: pane.child, machine: machineOfAddress(pane.child) }, host),
            );
          const child = live ??
            (recorded
              ? { address: recorded.child, machine: machineOfAddress(recorded.child) }
              : null);
          if (!child) continue;
          try {
            await herdrJson(["do", "pane.close", "--pane", entry.pane]);
            closedPanes.add(entry.pane);
            console.log(`closed pane ${entry.pane} (${child.address})`);
          } catch (err) {
            failures.push(child.address);
            console.error(`hcs: ${child.address}: ${err.message}`);
          }
        }
      } else {
        console.error("hcs: cannot find this terminal's tab; leaving panes open");
      }
    } catch (err) {
      console.error(`hcs: cannot close panes: ${err.message}`);
    }
  }

  for (const child of targets) {
    if (child.unknown) continue;
    try {
      await removeTerminal(child.address);
      removed.add(child.address);
      console.log(`closed ${child.address}`);
    } catch (err) {
      failures.push(child.address);
      console.error(`hcs: ${child.address}: ${err.message}`);
    }
  }

  if (failures.length === 0) {
    await clearState(group);
    return;
  }

  await writeState(group, {
    children: targets
      .filter((child) => !removed.has(child.address))
      .map(({ machine, address, pwd }) => ({ machine, address, pwd })),
    panes: state.panes.filter((pane) => !closedPanes.has(pane.pane)),
  });
  throw new UserError(`${failures.length} step(s) failed; run \`hcs close\` again`);
}

async function cmdSend(options) {
  const group = resolveGroup(options.group);
  const first = await groupChildren(group);
  if (first.children.length === 0) {
    throw new UserError(`no shells in group "${group}"; run \`hcs new\` first`);
  }

  // herdr-core wraps a message to an agent in <hc ...> when the caller is one;
  // without the caller's id, hc pastes the text as a person would.
  if (options.noNotes) delete process.env.HC_TERMINAL_ID;

  const failures = [];
  let missing = 0;
  let unresolved = 0;
  if (options.text.length > 0) {
    const text = options.text.join(" ").trim();
    if (!text) throw new UserError("nothing to send");
    await sendText(first.children, text, failures);
  } else {
    let lines = 0;
    await readLines(
      async (line) => {
        lines += 1;
        // Notes a child terminal sends back to its own parent are not commands
        // for these shells.
        if (line.startsWith(NOTE_PREFIX)) return;
        // Shells come and go while this runs, so look them up again per line.
        let children;
        try {
          ({ children } = await groupChildren(group));
        } catch (err) {
          if (!(err instanceof UserError)) throw err;
          unresolved += 1;
          console.error(`hcs: line ${lines} skipped: ${err.message}`);
          return;
        }
        if (children.length === 0) {
          missing += 1;
          console.error(`hcs: line ${lines} skipped: no shells in group "${group}"`);
          return;
        }
        await sendText(children, line, failures);
      },
      { prompt: "> " },
    );
    if (lines === 0) throw new UserError("nothing to send");
  }
  const problems = [];
  if (failures.length > 0) problems.push(`${failures.length} send(s) failed`);
  if (missing > 0) problems.push(`${missing} line(s) had no shells`);
  if (unresolved > 0) problems.push(`${unresolved} line(s) could not look up the group`);
  if (problems.length > 0) throw new UserError(problems.join("; "));
}

function sendSlots() {
  const chosen = Number(process.env.HCS_SEND_SLOTS);
  if (Number.isInteger(chosen) && chosen > 0) return chosen;
  try {
    const cores = availableParallelism();
    if (Number.isInteger(cores) && cores > 0) return cores;
  } catch { }
  return FALLBACK_SENDS;
}

async function sendText(children, text, failures) {
  const results = [];
  let next = 0;
  const sendNext = async () => {
    while (next < children.length) {
      const index = next;
      next += 1;
      const { address } = children[index];
      try {
        await hc(["send", address, "--", text]);
        results[index] = { address };
      } catch (err) {
        results[index] = { address, error: String(err?.message ?? err) };
      }
    }
  };
  const slots = Math.min(sendSlots(), children.length);
  await Promise.all(Array.from({ length: slots }, sendNext));
  // Report in group order so parallel sends do not shuffle the output.
  for (const { address, error } of results) {
    if (error === undefined) {
      console.log(`sent to ${address}`);
    } else {
      failures.push(address);
      console.error(`hcs: ${address}: ${error}`);
    }
  }
}

async function cmdLs(options) {
  const group = resolveGroup(options.group);
  const { children } = await groupChildren(group);
  const addressWidth = Math.max(0, ...children.map((child) => child.address.length));
  const machineWidth = Math.max(LOCAL.length, ...children.map((child) => child.machine.length));
  for (const child of children) {
    const machine = child.machine === LOCAL ? LOCAL : child.machine;
    console.log(
      `${child.address.padEnd(addressWidth)}  ${machine.padEnd(machineWidth)}  ${child.pwd}`,
    );
  }
}

async function main(argv) {
  const options = parseArgv(argv);
  if (options.skill) {
    console.log(skill.replace(/\r\n/g, "\n"));
    return 0;
  }
  if (options.help || options.command === "help") {
    console.log(usage);
    return 0;
  }

  switch (options.command) {
    case "new":
      await cmdNew(options);
      break;
    case "open":
      await cmdOpen(options);
      break;
    case "close":
      await cmdClose(options);
      break;
    case "ls":
      await cmdLs(options);
      break;
    case "send":
      await cmdSend(options);
      break;
    case null:
      console.error(usage);
      return 1;
    default:
      throw new UserError(`unknown command "${options.command}"\n\n${usage}`);
  }
  return 0;
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`hcs: ${err instanceof UserError ? err.message : err.message || err}`);
      process.exitCode = 1;
    });
}
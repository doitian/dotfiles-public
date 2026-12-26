#!/usr/bin/env bun
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { readCache, writeCache } from "./lib/cache.js";
import { home, stateDir } from "./lib/env.js";
import { fzf, queryHistoryFile } from "./lib/fzf.js";

function fail(message) {
  console.error(`fa: ${message}`);
  process.exit(1);
}

/** Return stdout of a successful command, forwarding its stderr; throws otherwise. */
function output(result) {
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString().trim() || `command exited with code ${result.exitCode}`);
  }
  process.stderr.write(result.stderr);
  return result.stdout.toString();
}

const MODEL_CACHE_TTL_MS = 60 * 60 * 1000;
const THINKING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const EFFORT_LEVELS = THINKING_EFFORTS.filter((level) => level !== "none");
const AGY_EFFORT_LEVELS = EFFORT_LEVELS.filter((level) => level !== "minimal");
const AGY_EFFORT_SUFFIX = new RegExp(`-(?:${THINKING_EFFORTS.join("|")})$`);

// Claude Code has no model-list command, so these aliases are the fallback when
// its cached picker catalog is missing.
const CLAUDE_MODEL_ALIASES = ["best", "fable", "opus", "sonnet", "haiku", "opusplan", "default"];

/** Model IDs from Claude Code's newest cached picker catalog, or [] without one. */
async function claudeCatalogModels() {
  const dir = join(home(), ".claude", "cache", "model-catalog");
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const entries = await Promise.all(
    names
      .filter((name) => name.endsWith("-cc.json"))
      .map(async (name) => {
        try {
          const entry = JSON.parse(await readFile(join(dir, name), "utf8"));
          return entry?.catalog?.surface === "cc" ? entry : null;
        } catch {
          // Ignore unreadable or malformed catalog entries and try the rest.
          return null;
        }
      }),
  );
  const newest = entries.reduce(
    (best, entry) =>
      entry && (!best || (entry.fetchedAt ?? 0) > (best.fetchedAt ?? 0)) ? entry : best,
    null,
  );
  const models = newest?.catalog?.config?.models;
  if (!Array.isArray(models)) return [];
  const ids = models.map((model) => model?.id).filter((id) => typeof id === "string" && id);
  return [...new Set(ids)];
}

const AGENTS = [
  {
    name: "omp",
    bin: "omp",
    aliases: ["omp"],
    efforts: EFFORT_LEVELS,
    async models() {
      const parsed = JSON.parse(output(await $`omp models --json`.quiet().nothrow()));
      const models = Array.isArray(parsed) ? parsed : parsed?.models;
      if (!Array.isArray(models)) return [];
      const ids = models.map((model) => {
        if (typeof model === "string") return model;
        if (typeof model?.selector === "string" && model.selector) return model.selector;
        if (model?.provider && model?.id) return `${model.provider}/${model.id}`;
        return typeof model?.id === "string" ? model.id : "";
      });
      return [...new Set(ids.filter(Boolean))];
    },
    launch(model, args, effort) {
      const effortArgs = effort ? ["--thinking", effort] : [];
      return ["--model", model, ...effortArgs, ...args];
    },
  },
  {
    name: "pi",
    bin: "pi",
    aliases: ["pi"],
    efforts: EFFORT_LEVELS,
    async models() {
      return output(await $`pi --list-models`.quiet().nothrow())
        .split("\n")
        .slice(1)
        .map((line) => line.trim().split(/\s+/))
        .filter(([provider, model]) => provider && model)
        .map(([provider, model]) => `${provider}/${model}`);
    },
    launch(model, args, effort) {
      const effortArgs = effort ? ["--thinking", effort] : [];
      return ["--model", model, ...effortArgs, ...args];
    },
  },
  {
    name: "claude",
    bin: "claude",
    aliases: ["claude"],
    efforts: EFFORT_LEVELS,
    async models() {
      const models = await claudeCatalogModels();
      return models.length ? models : [...CLAUDE_MODEL_ALIASES];
    },
    launch(model, args, effort) {
      const effortArgs = effort ? ["--effort", effort] : [];
      return ["--model", model, ...effortArgs, ...args];
    },
  },
  {
    name: "agy",
    bin: "agy",
    aliases: ["agy"],
    efforts: AGY_EFFORT_LEVELS,
    async models() {
      const ids = output(await $`agy models`.quiet().nothrow())
        .split("\n")
        .map((line) => line.trim().split(/\s+/)[0]?.replace(AGY_EFFORT_SUFFIX, ""))
        .filter(Boolean);
      return [...new Set(ids)];
    },
    launch(model, args, effort) {
      const effortArgs = effort ? ["--effort", effort] : [];
      return ["--model", model, ...effortArgs, ...args];
    },
  },
];

function findAgentOption(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "-a" || arg === "--agent") {
      return { index, span: 2, flag: arg, value: args[index + 1] };
    }
    if (arg.startsWith("--agent=")) {
      return { index, span: 1, flag: "--agent", value: arg.slice("--agent=".length) };
    }
  }
  return null;
}

function resolveAgent(value) {
  const agent = AGENTS.find((candidate) => candidate.aliases.includes(value));
  if (!agent) {
    const names = AGENTS.flatMap((candidate) => candidate.aliases).join(", ");
    fail(`unknown agent "${value}" (expected ${names})`);
  }
  return agent;
}

/** Fetch an agent's models, retrying once when the command fails or returns none. */
async function fetchModels(agent) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const models = await agent.models();
      if (models.length) return models;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
  return [];
}

async function listModels(agents, explicit, refresh) {
  const results = await Promise.all(
    agents.map(async (agent) => {
      if (!Bun.which(agent.bin)) return { agent, missing: true };
      const cachePath = join(stateDir(), "fa", `${agent.name}-models.json`);
      if (!refresh) {
        const cached = await readCache(cachePath, MODEL_CACHE_TTL_MS);
        if (Array.isArray(cached) && cached.length) return { agent, models: cached };
      }
      const models = await fetchModels(agent);
      if (models.length) await writeCache(cachePath, models);
      return { agent, models };
    }),
  );
  const lines = [];
  for (const { agent, missing, models } of results) {
    if (missing) {
      if (explicit) fail(`${agent.name} is not installed`);
      console.error(`fa: skipping ${agent.name}: ${agent.bin} not found`);
      continue;
    }
    for (const model of models) lines.push(`${agent.name}\t${model}`);
  }
  return lines;
}

function effortLevels(agents) {
  const lists = agents.map((agent) => agent.efforts).filter((list) => list?.length);
  if (!lists.length) return [];
  return lists[0].filter((level) => lists.every((list) => list.includes(level)));
}

function effortHeader(levels, current) {
  if (!current || current === "none") return "";
  return `Effort: ${levels.map((level) => (level === current ? `[${level}]` : level)).join(" ")}`;
}

function shellQuote(value) {
  const text = String(value);
  return process.platform === "win32"
    ? `"${text.replaceAll('"', '""')}"`
    : `'${text.replaceAll("'", "'\\''")}'`;
}

function selfCommand(args) {
  const self = Bun.isStandaloneExecutable || Bun.main.startsWith("/$bunfs/")
    ? [process.execPath]
    : [process.execPath, Bun.main];
  return [...self, ...args];
}

async function cycleEffort() {
  const statePath = process.env.FA_EFFORT_STATE;
  const levels = JSON.parse(process.env.FA_EFFORT_LEVELS || "[]");
  if (!statePath || !Array.isArray(levels) || !levels.length) process.exit(1);
  let current = "none";
  try {
    current = (await readFile(statePath, "utf8")).trim();
  } catch { }
  const index = levels.indexOf(current);
  const next = index === -1 ? levels[0] : index === levels.length - 1 ? "none" : levels[index + 1];
  await writeFile(statePath, next);
  const header = effortHeader(levels, next);
  if (header) process.stdout.write(header);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--cycle-effort") {
    await cycleEffort();
    return;
  }
  const separator = args.indexOf("--");
  const before = separator === -1 ? args : args.slice(0, separator);
  const forwarded = separator === -1 ? [] : args.slice(separator + 1);

  const option = findAgentOption(before);
  if (option && (!option.value || option.value.startsWith("-"))) {
    fail(`${option.flag} requires an agent`);
  }
  const agents = option ? [resolveAgent(option.value)] : AGENTS;
  if (option) before.splice(option.index, option.span);
  const refreshIndex = before.indexOf("-r");
  const refresh = refreshIndex !== -1;
  if (refresh) before.splice(refreshIndex, 1);
  const query = before.join(" ").trim();

  const lines = await listModels(agents, Boolean(option), refresh);
  if (!lines.length) fail("no models found");

  const levels = effortLevels(agents);
  let effortDir;
  let effortState;
  if (levels.length) {
    effortDir = await mkdtemp(join(tmpdir(), "fa-"));
    effortState = join(effortDir, "effort");
    await writeFile(effortState, "none");
  }

  const history = await queryHistoryFile("fa");
  const fzfArgs = ["--no-multi", "--ignore-case", `--history=${history}`];
  if (levels.length) {
    const command = selfCommand(["--cycle-effort"]).map(shellQuote).join(" ");
    fzfArgs.push(`--bind=shift-tab:transform-header:${command}`);
  }
  if (query) fzfArgs.push(`--query=${query}`, "--select-1", "--exit-0");

  const fzfEnv = effortState
    ? {
      ...process.env,
      FA_EFFORT_STATE: effortState,
      FA_EFFORT_LEVELS: JSON.stringify(levels),
    }
    : process.env;
  let picker;
  let selectedEffort = "none";
  try {
    picker = await fzf(fzfArgs, lines.join("\n") + "\n", fzfEnv);
    if (effortState) {
      selectedEffort = await readFile(effortState, "utf8")
        .then((value) => value.trim())
        .catch(() => "none");
    }
  } finally {
    if (effortDir) await rm(effortDir, { recursive: true, force: true });
  }

  const selected = picker.stdout.trim();
  if (picker.code !== 0) process.exit(picker.code);
  if (!selected) process.exit(1);

  const [agentName, model] = selected.split("\t");
  const agent = AGENTS.find((candidate) => candidate.name === agentName);
  if (!agent || !model) fail(`unexpected selection from fzf: ${selected}`);

  const effort = selectedEffort !== "none" && levels.includes(selectedEffort) ? selectedEffort : undefined;
  const child = Bun.spawn([agent.bin, ...agent.launch(model, forwarded, effort)], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });
  process.exit(await child.exited);
}

main().catch((error) => {
  console.error(`fa: ${error.message}`);
  process.exit(1);
});
#!/usr/bin/env bun
import { $ } from "bun";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { home, localAppData } from "../lib/env";
import { exists, readJsoncObject } from "../lib/fs";

/** mbx cache root: %LOCALAPPDATA%\mbx on Windows, ~/.cache/mbx elsewhere. */
function mbxCacheRoot() {
  if (process.platform === "win32") {
    return join(localAppData(), "mbx");
  }
  return join(home(), ".cache/mbx");
}

/** Existing config parsed as JSON(C), or `makeDefault()` when the file has not been created yet. */
async function readConfig(path, makeDefault) {
  return (await exists(path)) ? await readJsoncObject(path) : makeDefault();
}

const DEFAULT_EFFORT = "medium";
const CLAUDE_DEFAULTS = {
  theme: "auto",
  skipDangerousModePermissionPrompt: true,
  advisorModel: "fable",
};
const CLAUDE_DISABLED_PLUGINS = ["cc-plugin-keep-awake@builtin"];

/**
 * Claude Code ignores a user-level `effortLevel` for Opus 5.5 and newer, which default to medium
 * unless `modelSettings` holds a saved level, so saved levels are reset along with the global one.
 */
async function patchClaude() {
  const path = join(home(), ".claude/settings.json");
  const settings = await readConfig(path, () => ({}));

  const saved = Object.values(settings.modelSettings ?? {}).filter(
    (model) => model?.effortLevel !== undefined,
  );
  const outdated = [settings, ...saved].filter(({ effortLevel }) => effortLevel !== DEFAULT_EFFORT);

  let changed = false;
  for (const target of outdated) {
    target.effortLevel = DEFAULT_EFFORT;
    changed = true;
  }
  for (const [key, value] of Object.entries(CLAUDE_DEFAULTS)) {
    if (settings[key] === value) continue;
    settings[key] = value;
    changed = true;
  }
  const enabledPlugins =
    settings.enabledPlugins && typeof settings.enabledPlugins === "object"
      ? settings.enabledPlugins
      : (settings.enabledPlugins = {});
  for (const plugin of CLAUDE_DISABLED_PLUGINS) {
    if (enabledPlugins[plugin] === false) continue;
    enabledPlugins[plugin] = false;
    changed = true;
  }
  if (!changed) return;

  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const CODEX_DEFAULT_MODEL = "gpt-6.2-sol";

async function patchCodex() {
  const path = join(home(), ".codex/config.toml");
  const text = (await exists(path)) ? await Bun.file(path).text() : "";
  const config = text.trim() === "" ? {} : Bun.TOML.parse(text);

  let changed = false;
  if (config.model !== CODEX_DEFAULT_MODEL) {
    config.model = CODEX_DEFAULT_MODEL;
    changed = true;
  }
  if (config.model_reasoning_effort !== DEFAULT_EFFORT) {
    config.model_reasoning_effort = DEFAULT_EFFORT;
    changed = true;
  }
  const sandbox = (config.sandbox_workspace_write ??= {});
  const roots = (sandbox.writable_roots ??= []);
  const root = mbxCacheRoot();
  if (!roots.includes(root)) {
    roots.push(root);
    changed = true;
  }
  if (!changed) return;

  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, Bun.TOML.stringify(config));
  console.log(`Updated ${path}`);
}

const PI_DEFAULT_PROVIDER = "radius";
const PI_DEFAULT_MODEL = "deepseek-v4.1-flash-1214";

function isBlank(value) {
  return typeof value !== "string" || value.trim() === "";
}

/**
 * Enforce Pi's thinking level, default provider and default model, and enable codemode by default.
 * `force` also replaces a configured default tool list.
 */
async function patchPi({ force = false } = {}) {
  const path = join(home(), ".pi/agent/settings.json");
  const settings = await readConfig(path, () => ({}));

  let changed = false;
  if (settings.defaultThinkingLevel !== DEFAULT_EFFORT) {
    settings.defaultThinkingLevel = DEFAULT_EFFORT;
    changed = true;
  }
  const defaultTools = Array.isArray(settings.defaultTools) ? settings.defaultTools : [];
  const nextDefaultTools = force
    ? ["+codemode"]
    : defaultTools.includes("+codemode")
      ? defaultTools
      : [...defaultTools, "+codemode"];
  if (
    !Array.isArray(settings.defaultTools) ||
    settings.defaultTools.length !== nextDefaultTools.length ||
    settings.defaultTools.some((tool, index) => tool !== nextDefaultTools[index])
  ) {
    settings.defaultTools = nextDefaultTools;
    changed = true;
  }
  if (settings.defaultProvider !== PI_DEFAULT_PROVIDER) {
    settings.defaultProvider = PI_DEFAULT_PROVIDER;
    changed = true;
  }
  if (settings.defaultModel !== PI_DEFAULT_MODEL) {
    settings.defaultModel = PI_DEFAULT_MODEL;
    changed = true;
  }
  if (!changed) return;

  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const PI_ADVISOR_MODEL = "anthropic/claude-fable-5-2";
const PI_ADVISOR_FALLBACK_MODEL = "radius/gpt-6.2-sol";
const PI_ADVISOR_EFFORT = "high";
const ANTHROPIC_ENV_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"];

/** Pi can use Anthropic when a credential is stored in auth.json or supplied by the environment. */
async function hasAnthropicCredentials() {
  if (ANTHROPIC_ENV_VARS.some((name) => !isBlank(process.env[name]))) return true;
  const auth = await readJsoncObject(join(home(), ".pi/agent/auth.json"));
  return auth.anthropic != null;
}

/**
 * Give Pi's advisor plugin a default model unless one is already configured, and replace the
 * Anthropic default when Pi has no Anthropic credential. `force` replaces either.
 */
async function patchPiAdvisor({ force = false } = {}) {
  const path = join(home(), ".pi/agent/advisor.json");
  const config = await readConfig(path, () => ({}));
  const anthropicAvailable = await hasAnthropicCredentials();
  const preferred = anthropicAvailable ? PI_ADVISOR_MODEL : PI_ADVISOR_FALLBACK_MODEL;
  const configured = isBlank(config.advisor) ? "" : config.advisor.trim();
  // Keep a model the user chose, but replace the Anthropic default when it cannot be used.
  const replaceable = configured === "" || (!anthropicAvailable && configured === PI_ADVISOR_MODEL);
  if ((!force && !replaceable) || config.advisor === preferred) return;

  config.advisor = preferred;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

/** Enforce the advisor's thinking effort independently of Pi's session thinking level. */
async function patchPiAdvisorEffort() {
  const path = join(home(), ".pi/agent/advisor.json");
  const config = await readConfig(path, () => ({}));
  if (config.advisorEffort === PI_ADVISOR_EFFORT) return;

  config.advisorEffort = PI_ADVISOR_EFFORT;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const ADVISOR_REVIEW_INTERVAL = 7;

const PI_ADVISOR_JEV_DEFAULTS = {
  advisorJevClassifier: "radius/jev",
  advisorJevFilterEnabled: true,
  advisorJevTurnGateEveryTurns: ADVISOR_REVIEW_INTERVAL,
};

/**
 * Turn on Jev screening with the default classifier unless the plugin's Jev settings already exist.
 * `force` replaces those settings with the defaults.
 */
async function patchPiAdvisorJev({ force = false } = {}) {
  const path = join(home(), ".pi/agent/advisor.json");
  const config = await readConfig(path, () => ({}));
  const jevKeys = Object.keys(PI_ADVISOR_JEV_DEFAULTS);
  // Outside --force any Jev setting means the user chose their own; inside it, only stale values change.
  const outOfDate = force
    ? jevKeys.some((key) => config[key] !== PI_ADVISOR_JEV_DEFAULTS[key])
    : !jevKeys.some((key) => key in config);
  if (!outOfDate) return;

  Object.assign(config, PI_ADVISOR_JEV_DEFAULTS);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const PI_RECAP_PACKAGE = "@tifan/pi-recap";
const PI_RECAP_MODEL = "radius/deepseek-v4.1-flash-1214";

/**
 * Give pi-recap a default model once the package is installed; keep a model the user picked, or
 * replace it under `force`.
 */
async function patchPiRecap({ force = false } = {}) {
  if (!(await exists(join(home(), ".pi/agent/npm/node_modules", PI_RECAP_PACKAGE)))) return;

  const path = join(home(), ".pi/agent/extensions/pi-recap.json");
  const config = await readConfig(path, () => ({}));
  if (force ? config.model === PI_RECAP_MODEL : !isBlank(config.model)) return;

  config.model = PI_RECAP_MODEL;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const OMP_DEFAULTS = {
  defaultThinkingLevel: DEFAULT_EFFORT,
  symbolPreset: "nerd",
  "theme.light": "light-catppuccin",
  "update.auto": false,
  "composer.shape": "band",
  "advisor.reviewMode": "turn",
  "advisor.reviewInterval": ADVISOR_REVIEW_INTERVAL,
  "power.sleepPrevention": "off",
};

const OMP_MODEL_ROLES = {
  default: "openai-codex/gpt-6.2-sol",
  slow: "anthropic/claude-fable-5-2",
  advisor: "anthropic/claude-fable-5-2:high",
};

async function patchOmp() {
  const settings = await $`omp config list --scope global --json`.json();
  for (const [key, value] of Object.entries(OMP_DEFAULTS)) {
    if (settings[key]?.value === value) continue;
    await $`omp config set ${key} ${String(value)}`.quiet();
    console.log(`Updated omp ${key}`);
  }

  const currentRoles =
    settings.modelRoles?.value && typeof settings.modelRoles.value === "object"
      ? settings.modelRoles.value
      : {};
  const rolesOutdated = Object.entries(OMP_MODEL_ROLES).some(
    ([role, model]) => currentRoles[role] !== model,
  );
  if (rolesOutdated) {
    const nextRoles = { ...currentRoles, ...OMP_MODEL_ROLES };
    await $`omp config set modelRoles ${JSON.stringify(nextRoles)}`.quiet();
    console.log("Updated omp modelRoles");
  }
}

/** Matches the effort in a model label, `Gemini Neon (High)`, or a model ID, `gemini-4-neon-high`. */
const AGY_MODEL_EFFORT = /(?<=\()(?:low|medium|high|xhigh|max)(?=\)$)|(?<=-)(?:low|medium|high|xhigh|max)$/i;

/** Default agy's theme and model, and normalize effort on a saved model. */
async function patchAgy({ force = false } = {}) {
  const path = join(home(), ".gemini/antigravity-cli/settings.json");
  const settings = await readJsoncObject(path);
  const colorScheme = force || isBlank(settings.colorScheme) ? "Catppuccin Latte" : settings.colorScheme;
  const model =
    force || isBlank(settings.model)
      ? "Gemini Neon (Medium)"
      : settings.model.replace(AGY_MODEL_EFFORT, (effort) =>
          effort === effort.toLowerCase() ? "medium" : "Medium",
        );
  if (colorScheme === settings.colorScheme && model === settings.model) return;

  settings.colorScheme = colorScheme;
  settings.model = model;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const OPENCODE_DEFAULT_MODEL = "github-copilot/auto";

async function patchOpencode() {
  const path = join(home(), ".config/opencode/opencode.jsonc");
  const config = await readConfig(path, () => ({ $schema: "https://opencode.ai/config.json" }));
  if (config.model === OPENCODE_DEFAULT_MODEL) return;

  config.model = OPENCODE_DEFAULT_MODEL;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

/** CLI settings this task enforces; the TUI rewrites cli.json, so re-apply them on every run. */
const OPENCODE_CLI = {
  theme: { name: "catppuccin", mode: "light" },
  keybinds: { "prompt.editor": "ctrl+g" },
  tabs: { mode: "off" },
};

/** Apply OPENCODE_CLI to ~/.config/opencode/cli.json, leaving unrelated settings alone. */
async function patchOpencodeCli() {
  const path = join(home(), ".config/opencode/cli.json");
  const config = await readConfig(path, () => ({
    $schema: "https://opencode.ai/v2/cli.json",
  }));

  let changed = false;
  for (const [group, values] of Object.entries(OPENCODE_CLI)) {
    const section = (config[group] ??= {});
    for (const [key, value] of Object.entries(values)) {
      if (section[key] === value) continue;
      section[key] = value;
      changed = true;
    }
  }
  if (!changed) return;

  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const ULANZI_HOOK_NAMES = new Set(["ulanzi-studio", "ai-tool-state-monitor"]);
const ULANZI_HOOK_MARKER = "ai-tool-state-monitor/hooks/monitor-hook.js";

/** The Ulanzi hook installer; while it exists, Ulanzi may (re)install hooks into agent configs. */
function ulanziHookInstallerPath() {
  const appData = process.env.APPDATA || join(home(), "AppData", "Roaming");
  return join(appData, "Ulanzi/UlanziDeck/ustudio-cli/installers/install.js");
}

function hookCommands(entry) {
  const commands = [];
  for (const key of ["command", "bash", "powershell"]) {
    if (typeof entry[key] === "string") commands.push(entry[key]);
  }
  for (const hook of entry.hooks ?? []) commands.push(...hookCommands(hook));
  return commands;
}

function isUlanziHookEntry(entry) {
  if (ULANZI_HOOK_NAMES.has(entry.name)) return true;
  if ((entry.hooks ?? []).some(isUlanziHookEntry)) return true;
  return hookCommands(entry).some(
    (command) => command.includes(ULANZI_HOOK_MARKER) || command.includes("ustudio-cli"),
  );
}

function scrubHooks(hooks) {
  let removed = 0;
  for (const event of Object.keys(hooks)) {
    const entries = hooks[event];
    if (!Array.isArray(entries)) continue;
    const kept = entries.filter((entry) => !isUlanziHookEntry(entry));
    removed += entries.length - kept.length;
    hooks[event] = kept;
  }
  return removed;
}

async function scrubHooksFile(path) {
  if (!(await exists(path))) return;

  const settings = await Bun.file(path).json();
  const hooks = settings.hooks;
  if (hooks == null || typeof hooks !== "object") return;

  const removed = scrubHooks(hooks);
  if (removed === 0) return;

  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Removed ${removed} Ulanzi hook(s) from ${path}`);
}

async function scrubUlanziHooks() {
  if (!(await exists(ulanziHookInstallerPath()))) return;

  await scrubHooksFile(join(home(), ".claude/settings.json"));
  await scrubHooksFile(join(home(), ".codex/hooks.json"));
}

async function summarizeClaude() {
  const settings = await readJsoncObject(join(home(), ".claude/settings.json"));
  const parts = [];
  if (!isBlank(settings.model)) parts.push(`model=${settings.model}`);
  if (!isBlank(settings.effortLevel)) parts.push(`effort=${settings.effortLevel}`);
  if (!isBlank(settings.advisorModel)) parts.push(`advisor=${settings.advisorModel}`);
  return parts;
}

async function summarizeCodex() {
  const path = join(home(), ".codex/config.toml");
  const text = (await exists(path)) ? await Bun.file(path).text() : "";
  const config = text.trim() === "" ? {} : Bun.TOML.parse(text);
  const parts = [];
  if (!isBlank(config.model)) parts.push(`model=${config.model}`);
  if (!isBlank(config.model_reasoning_effort)) {
    parts.push(`effort=${config.model_reasoning_effort}`);
  }
  return parts;
}

async function summarizePi() {
  const settings = await readJsoncObject(join(home(), ".pi/agent/settings.json"));
  const advisor = await readJsoncObject(join(home(), ".pi/agent/advisor.json"));
  const parts = [];
  const model = [settings.defaultProvider, settings.defaultModel]
    .filter((v) => !isBlank(v))
    .join("/");
  if (model) parts.push(`model=${model}`);
  if (!isBlank(settings.defaultThinkingLevel)) {
    parts.push(`effort=${settings.defaultThinkingLevel}`);
  }
  if (!isBlank(advisor.advisor)) {
    const effort = !isBlank(advisor.advisorEffort) ? ` (effort=${advisor.advisorEffort})` : "";
    parts.push(`advisor=${advisor.advisor}${effort}`);
  }
  return parts;
}

async function summarizeOpencode() {
  const config = await readJsoncObject(join(home(), ".config/opencode/opencode.jsonc"));
  const parts = [];
  if (typeof config.model === "string" && !isBlank(config.model)) {
    parts.push(`model=${config.model}`);
  } else if (config.model != null && typeof config.model === "object") {
    parts.push(`model=${JSON.stringify(config.model)}`);
  }
  return parts;
}

async function summarizeOmp() {
  const settings = await $`omp config list --scope global --json`.json();
  const parts = [];
  if (!isBlank(settings.defaultThinkingLevel?.value)) {
    parts.push(`effort=${settings.defaultThinkingLevel.value}`);
  }
  const roles = settings.modelRoles?.value;
  if (roles && typeof roles === "object" && Object.keys(roles).length > 0) {
    const formatted = Object.entries(roles)
      .map(([role, model]) => `${role}=${model}`)
      .join(", ");
    parts.push(`modelRoles={${formatted}}`);
  }
  return parts;
}

async function summarizeAgy() {
  const settings = await readJsoncObject(join(home(), ".gemini/antigravity-cli/settings.json"));
  return !isBlank(settings.model) ? [`model=${settings.model}`] : [];
}

/** Config patchers grouped by the CLI that owns them. */
const AGENT_PATCHES = [
  { command: "claude", patch: [patchClaude], summarize: summarizeClaude },
  { command: "codex", patch: [patchCodex], summarize: summarizeCodex },
  {
    command: "pi",
    patch: [patchPi, patchPiAdvisor, patchPiAdvisorEffort, patchPiAdvisorJev, patchPiRecap],
    summarize: summarizePi,
  },
  { command: "opencode", patch: [patchOpencode, patchOpencodeCli], summarize: summarizeOpencode },
  { command: "omp", patch: [patchOmp], summarize: summarizeOmp },
  { command: "agy", patch: [patchAgy], summarize: summarizeAgy },
];

/** Patchers of the agents installed here; a CLI missing from PATH means the agent is unused. */
export function installedAgentPatches(which = (command) => Bun.which(command)) {
  return AGENT_PATCHES.filter(({ command }) => which(command));
}

/**
 * Patches installed agents only, creating config files that do not exist yet. Some defaults are
 * enforced on every run; `force` also overwrites settings that otherwise keep configured values.
 */
export async function patchAgents(which = (command) => Bun.which(command), { force = false } = {}) {
  for (const { patch } of installedAgentPatches(which)) {
    for (const apply of patch) await apply({ force });
  }
}

export async function formatAgentSummary(which = (command) => Bun.which(command)) {
  const installed = installedAgentPatches(which);
  if (installed.length === 0) return "";

  const lines = ["Agent settings:"];
  for (const { command, summarize } of installed) {
    const parts = await summarize();
    lines.push(`  ${command}: ${parts.length > 0 ? parts.join(", ") : "(unset)"}`);
  }
  return lines.join("\n");
}

async function main() {
  await patchAgents(undefined, { force: process.argv.includes("--force") });
  await scrubUlanziHooks();
  const summary = await formatAgentSummary();
  if (summary) console.log(summary);
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

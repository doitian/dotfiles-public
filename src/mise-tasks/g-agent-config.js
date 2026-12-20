#!/usr/bin/env bun
import { $ } from "bun";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { home, localAppData } from "../lib/env";
import { exists, readJsoncObject } from "../lib/fs";
import { getOpenAICredentials } from "../lib/secrets";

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

async function patchCodex() {
  const path = join(home(), ".codex/config.toml");
  const text = (await exists(path)) ? await Bun.file(path).text() : "";
  const config = text.trim() === "" ? {} : Bun.TOML.parse(text);
  const sandbox = (config.sandbox_workspace_write ??= {});
  const roots = (sandbox.writable_roots ??= []);
  const root = mbxCacheRoot();
  if (roots.includes(root)) return;

  roots.push(root);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, Bun.TOML.stringify(config));
  console.log(`Updated ${path}`);
}

/** Opencode's default provider/model pair; opencode stores it as the single `provider/model` string. */
const OC_DEFAULT_PROVIDER = "opencode-go";
const OC_DEFAULT_MODEL = "deepseek-v4.1-flash";
const OC_DEFAULT_AGENT_MODEL = `${OC_DEFAULT_PROVIDER}/${OC_DEFAULT_MODEL}`;

const PI_DEFAULT_PROVIDER = "radius";
const PI_DEFAULT_MODEL = "deepseek-v4.1-flash";

function isBlank(value) {
  return typeof value !== "string" || value.trim() === "";
}

/**
 * Raise Pi's thinking level, enable codemode by default, and give it a default provider and model
 * when neither is configured. `force` replaces a configured pair and default tool list with the
 * defaults.
 */
async function patchPi({ force = false } = {}) {
  const path = join(home(), ".pi/agent/settings.json");
  const settings = await readConfig(path, () => ({}));

  let changed = false;
  if (settings.defaultThinkingLevel !== "high") {
    settings.defaultThinkingLevel = "high";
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
  if (force || (isBlank(settings.defaultProvider) && isBlank(settings.defaultModel))) {
    if (
      settings.defaultProvider !== PI_DEFAULT_PROVIDER ||
      settings.defaultModel !== PI_DEFAULT_MODEL
    ) {
      changed = true;
    }
    settings.defaultProvider = PI_DEFAULT_PROVIDER;
    settings.defaultModel = PI_DEFAULT_MODEL;
  }
  if (!changed) return;

  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Updated ${path}`);
}

const PI_ADVISOR_MODEL = "anthropic/claude-fable-5-2";
const PI_ADVISOR_FALLBACK_MODEL = "radius/gpt-6.2-sol";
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

const PI_ADVISOR_JEV_DEFAULTS = {
  advisorJevClassifier: "radius/jev",
  advisorJevFilterEnabled: true,
  advisorJevTurnGateEveryTurns: 7,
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
const PI_RECAP_MODEL = "radius/deepseek-v4.1-flash";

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

/** Limits and pricing from models.dev's alibaba-cn catalog; compat follows Pi's per-family provider data. */
const ALIBABA_CN_MODELS = [
  {
    id: "qwen4-max",
    name: "Qwen4 Max",
    reasoning: true,
    thinkingLevelMap: {
      off: "none",
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: "xhigh",
      max: null,
    },
    input: ["text", "image"],
    cost: { input: 1.497163, output: 4.491489, cacheRead: 0.074858, cacheWrite: 1.871454 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: "max_tokens",
      thinkingFormat: "qwen",
      supportsStrictMode: true,
    },
    contextWindow: 1000000,
    maxTokens: 262144,
  },
  {
    id: "glm-5.4",
    name: "GLM-5.4",
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: "max",
    },
    input: ["text", "image"],
    // Aliyun's catalog only lists ZHIPU/GLM-5.4, which is glm-5.3's plain-listing price plus a ~9% markup.
    cost: { input: 1.1, output: 3.851, cacheRead: 0.275, cacheWrite: 0 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: "max_tokens",
      thinkingFormat: "zai",
      supportsStrictMode: true,
    },
    contextWindow: 1000000,
    maxTokens: 131072,
  },
  {
    id: "deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash (1214)",
    reasoning: true,
    thinkingLevelMap: {
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      max: "max",
    },
    input: ["text", "image"],
    cost: { input: 0.29754, output: 1.19015, cacheRead: 0.01488, cacheWrite: 0 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: "max_tokens",
      thinkingFormat: "deepseek",
      requiresReasoningContentOnAssistantMessages: true,
      supportsStrictMode: true,
    },
    contextWindow: 1000000,
    maxTokens: 384000,
  },
];

function isAliyunEndpoint(baseURL) {
  return Boolean(baseURL?.includes("aliyuncs"));
}

/** Write the full alibaba-cn provider into Pi's models.json when the secret points at Aliyun. */
async function patchPiModels() {
  const { apiKey, baseURL } = await getOpenAICredentials();
  if (!isAliyunEndpoint(baseURL)) return;

  const path = join(home(), ".pi/agent/models.json");
  const config = await readConfig(path, () => ({
    $schema: "https://pi.dev/schemas/models.schema.json",
  }));
  const providers = (config.providers ??= {});
  const provider = {
    name: "Alibaba (China)",
    baseUrl: baseURL,
    api: "openai-completions",
    apiKey,
    models: ALIBABA_CN_MODELS,
  };
  if (JSON.stringify(providers["alibaba-cn"]) === JSON.stringify(provider)) return;

  providers["alibaba-cn"] = provider;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  await chmod(path, 0o600);
  console.log(`Updated ${path}`);
}

/**
 * Default opencode's model, and point its alibaba-cn provider at Aliyun's
 * OpenAI-compatible endpoint when the secret is one.
 */
async function patchOpencode({ force = false } = {}) {
  const { baseURL } = await getOpenAICredentials();
  const path = join(home(), ".config/opencode/opencode.jsonc");
  const config = await readConfig(path, () => ({
    $schema: "https://opencode.ai/config.json",
    mcp: {},
    plugin: [],
  }));

  let changed = false;
  // An object model (`{providerID, model}`) is a set model too; only fill in a missing or blank one.
  const hasModel =
    config.model != null && (typeof config.model !== "string" || config.model.trim() !== "");
  if (force || !hasModel) {
    if (config.model !== OC_DEFAULT_AGENT_MODEL) changed = true;
    config.model = OC_DEFAULT_AGENT_MODEL;
  }

  if (isAliyunEndpoint(baseURL)) {
    const providers = (config.providers ??= {});
    const provider = (providers["alibaba-cn"] ??= {});
    const settings = (provider.settings ??= {});
    if (settings.baseURL !== baseURL) {
      settings.baseURL = baseURL;
      changed = true;
    }
  }

  if (!changed) return;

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

async function patchOmp() {
  const settings = await $`omp config list --scope global --json`.json();
  if (Object.hasOwn(settings, "title.icons")) return;

  await $`omp config set title.icons emoji`;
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

/** Config patchers grouped by the CLI that owns them. */
const AGENT_PATCHES = [
  { command: "codex", patch: [patchCodex] },
  { command: "pi", patch: [patchPi, patchPiAdvisor, patchPiAdvisorJev, patchPiModels, patchPiRecap] },
  { command: "opencode", patch: [patchOpencode, patchOpencodeCli] },
  { command: "omp", patch: [patchOmp] },
];

/** Patchers of the agents installed here; a CLI missing from PATH means the agent is unused. */
export function installedAgentPatches(which = (command) => Bun.which(command)) {
  return AGENT_PATCHES.filter(({ command }) => which(command));
}

/**
 * Patches installed agents only, creating config files that do not exist yet. Where supported,
 * `force` overwrites configured values with the defaults instead of keeping them.
 */
export async function patchAgents(which = (command) => Bun.which(command), { force = false } = {}) {
  for (const { patch } of installedAgentPatches(which)) {
    for (const apply of patch) await apply({ force });
  }
}

async function main() {
  await patchAgents(undefined, { force: process.argv.includes("--force") });
  await scrubUlanziHooks();
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

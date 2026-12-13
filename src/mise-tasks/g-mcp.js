#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { home } from "../lib/env";
import { exists } from "../lib/fs";

const TEMPLATE = join(
  home(),
  ".dotfiles/repos/public/ai/mcp.jsonc",
);

const AGENTS = ["opencode", "claude-desktop", "claude-code", "pi"];
const ACTIONS = ["enable", "disable", "status"];
const PI_SCHEMA = "https://pi.dev/schemas/mcp.schema.json";
const OPENCODE_PROJECT_FILES = [
  "opencode.jsonc",
  "opencode.json",
  ".opencode/opencode.jsonc",
  ".opencode/opencode.json",
];

function claudeDesktopConfigPath() {
  const h = home();
  if (process.platform === "darwin") {
    return join(
      h,
      "Library/Application Support/Claude/claude_desktop_config.json",
    );
  }
  if (process.platform === "win32") {
    return join(
      process.env.APPDATA || join(h, "AppData", "Roaming"),
      "Claude",
      "claude_desktop_config.json",
    );
  }
  return join(h, ".config", "Claude", "claude_desktop_config.json");
}

function agentConfig(agent) {
  if (agent === "opencode") {
    return {
      path: join(home(), ".config/opencode/opencode.jsonc"),
      defaultConfig: { $schema: "https://opencode.ai/config.json" },
      style: "opencode",
    };
  }
  if (agent === "claude-code") {
    return {
      path: join(home(), ".claude.json"),
      defaultConfig: {},
      key: "mcpServers",
      style: "claude",
    };
  }
  if (agent === "claude-desktop") {
    return {
      path: claudeDesktopConfigPath(),
      defaultConfig: {},
      key: "mcpServers",
      style: "claude",
    };
  }
  if (agent === "pi") {
    return {
      path: join(home(), ".pi/agent/mcp.json"),
      defaultConfig: { $schema: PI_SCHEMA },
      key: "mcpServers",
      style: "pi",
    };
  }
  return null;
}

/** Walk up to the repo root so enabling from a subdirectory does not split the config. */
function projectRoot(cwd) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}

/** Prefer an OpenCode config the project already uses so enabling does not split it in two. */
function openCodeProjectConfig(cwd) {
  const path = OPENCODE_PROJECT_FILES.map((name) => join(cwd, name)).find(existsSync)
    ?? join(cwd, "opencode.json");
  return {
    path,
    defaultConfig: { $schema: "https://opencode.ai/config.json" },
    style: "opencode",
  };
}

/** Claude Desktop has no project scope; it only reads its user-level config. */
function projectAgentConfig(agent, cwd = process.cwd()) {
  const root = projectRoot(cwd);
  if (agent === "opencode") return openCodeProjectConfig(root);
  if (agent === "claude-code") {
    return { path: join(root, ".mcp.json"), defaultConfig: {}, key: "mcpServers", style: "claude" };
  }
  if (agent === "pi") {
    return { path: join(root, ".pi/mcp.json"), defaultConfig: { $schema: PI_SCHEMA }, key: "mcpServers", style: "pi" };
  }
  return null;
}

/** Rewrite OpenCode `{env:NAME}` placeholders as Claude's `${NAME}`. */
export function toClaudeEnvSyntax(value) {
  if (typeof value === "string") {
    return value.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => `\${${name}}`);
  }
  if (Array.isArray(value)) return value.map(toClaudeEnvSyntax);
  if (value != null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, toClaudeEnvSyntax(item)]),
    );
  }
  return value;
}

function isRemoteTemplate(mcpTemplate) {
  return (
    mcpTemplate.type === "remote" ||
    mcpTemplate.type === "http" ||
    mcpTemplate.type === "sse" ||
    (mcpTemplate.url != null && mcpTemplate.command == null)
  );
}

// OpenCode local: { type: "local", command: string[], environment? }
// Claude stdio:   { command: string, args?: string[], env? }
function toClaudeStdioEntry(mcpTemplate) {
  const entry = {};

  if (Array.isArray(mcpTemplate.command)) {
    if (mcpTemplate.command.length === 0) {
      throw new Error("local mcp template missing command");
    }
    entry.command = mcpTemplate.command[0];
    if (mcpTemplate.command.length > 1) {
      entry.args = mcpTemplate.command.slice(1);
    }
  } else if (typeof mcpTemplate.command === "string") {
    entry.command = mcpTemplate.command;
    if (mcpTemplate.args != null) entry.args = mcpTemplate.args;
  } else {
    throw new Error("local mcp template missing command");
  }

  const env = mcpTemplate.environment ?? mcpTemplate.env;
  if (env != null) entry.env = env;

  return toClaudeEnvSyntax(entry);
}

function toClaudeCodeEntry(mcpTemplate) {
  if (isRemoteTemplate(mcpTemplate)) {
    const entry = { ...mcpTemplate };
    delete entry.enabled;
    delete entry.disabled;
    // OpenCode's `oauth: false` disables discovery; Claude only accepts an options object.
    if (entry.oauth == null || typeof entry.oauth !== "object") delete entry.oauth;
    if (entry.type === "remote") entry.type = "http";
    return toClaudeEnvSyntax(entry);
  }
  return toClaudeStdioEntry(mcpTemplate);
}

// Claude Desktop only accepts stdio servers in claude_desktop_config.json
// ({ command, args?, env? }). Bridge remote/http templates via mcp-remote.
function toClaudeDesktopEntry(mcpTemplate) {
  if (isRemoteTemplate(mcpTemplate)) {
    if (mcpTemplate.url == null) {
      throw new Error("remote mcp template missing url");
    }
    const args = ["mcp-remote", mcpTemplate.url];
    if (new URL(mcpTemplate.url).protocol === "http:") args.push("--allow-http");
    if (mcpTemplate.headers && typeof mcpTemplate.headers === "object") {
      // mcp-remote expands ${NAME} in header values from its own environment.
      for (const [key, value] of Object.entries(toClaudeEnvSyntax(mcpTemplate.headers))) {
        args.push("--header", `${key}:${value}`);
      }
    }
    return { command: "bunx", args };
  }

  return toClaudeStdioEntry(mcpTemplate);
}

export function toClaudeEntry(mcpTemplate, agent) {
  if (agent === "claude-desktop") return toClaudeDesktopEntry(mcpTemplate);
  return toClaudeCodeEntry(mcpTemplate);
}

// Pi accepts stdio and streamable HTTP, takes `enabled: false` for disables, and
// rejects the legacy SSE transport. `type: "remote"` is OpenCode-only.
export function toPiEntry(mcpTemplate) {
  if (!isRemoteTemplate(mcpTemplate)) return toClaudeStdioEntry(mcpTemplate);

  const entry = { ...mcpTemplate };
  delete entry.enabled;
  delete entry.disabled;
  // Pi uses OAuth unless a header or `auth` is configured; it has no boolean oauth flag.
  if (entry.oauth == null || typeof entry.oauth !== "object") delete entry.oauth;
  if (entry.type === "remote") delete entry.type;
  if (entry.type === "sse") {
    throw new Error("pi does not support legacy sse mcp servers");
  }
  return toClaudeEnvSyntax(entry);
}

/** Pi server fields the template owns; other fields, such as `exposure`, belong to the user. */
const PI_TEMPLATE_KEYS = ["enabled", "disabled", "type", "command", "args", "env", "url", "headers"];

function mergePiEntry(existing, entry) {
  if (existing == null) return entry;
  // A template without an `oauth` object (OpenCode writes `oauth: false`) leaves a hand-added one alone.
  const managed = new Set([...PI_TEMPLATE_KEYS, ...Object.keys(entry)]);
  const kept = Object.entries(existing).filter(([key]) => !managed.has(key));
  return { ...Object.fromEntries(kept), ...entry };
}

function usage(code = 1) {
  console.error(
    `Usage: g-mcp [-p|--project] <enable|disable|status> <agent> <name>\nAgents: ${AGENTS.join(", ")}`,
  );
  process.exit(code);
}

function parseArgs(argv) {
  let action;
  let agent;
  let name;
  let project = false;
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      usage(0);
    } else if (arg === "-p" || arg === "--project") {
      project = true;
    } else if (arg.startsWith("-")) {
      console.error(`Unknown flag: ${arg}`);
      usage(1);
    } else if (action == null) {
      action = arg;
    } else if (agent == null) {
      agent = arg;
    } else if (name == null) {
      name = arg;
    } else {
      console.error(`Unexpected argument: ${arg}`);
      usage(1);
    }
  }
  if (action == null || agent == null || name == null) usage(1);
  if (!ACTIONS.includes(action)) {
    console.error(`Unknown action: ${action}`);
    usage(1);
  }
  if (!AGENTS.includes(agent)) {
    console.error(`Unknown agent: ${agent}`);
    usage(1);
  }
  return { action, agent, name, project };
}

async function readJson(path) {
  return Bun.JSONC.parse(await Bun.file(path).text());
}

async function writeJson(path, data) {
  await Bun.write(path, `${JSON.stringify(data, null, 2)}\n`);
}

/** JSONC comments do not survive a rewrite; warn instead of dropping them silently. */
async function warnAboutComments(path) {
  if (!path.endsWith(".jsonc") || !(await exists(path))) return;
  if (!/^\s*(\/\/|\/\*)/m.test(await Bun.file(path).text())) return;
  console.error(`${path}: comments are not preserved when rewriting`);
}

function isServerEntry(value) {
  return (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value.type != null || value.command != null || value.url != null)
  );
}

function normalizeOpenCodeEntry(entry) {
  const next = { ...entry };
  if (next.enabled === false && next.disabled == null) next.disabled = true;
  delete next.enabled;
  if (next.disabled === false) delete next.disabled;
  return next;
}

/** V1 servers lived directly under `mcp` and used `enabled`. V2 uses `mcp.servers` and `disabled`. */
function normalizeOpenCodeMcp(config) {
  config.mcp ??= {};
  const mcp = config.mcp;
  if (mcp.servers == null || typeof mcp.servers !== "object" || Array.isArray(mcp.servers)) {
    mcp.servers = {};
  }
  for (const [name, entry] of Object.entries(mcp)) {
    if (name === "servers" || name === "timeout") continue;
    if (!isServerEntry(entry)) continue;
    if (!isServerEntry(mcp.servers[name])) mcp.servers[name] = entry;
    delete mcp[name];
  }
  for (const [name, entry] of Object.entries(mcp.servers)) {
    if (!isServerEntry(entry)) continue;
    mcp.servers[name] = normalizeOpenCodeEntry(entry);
  }
  return mcp.servers;
}

function openCodeEntry(mcpTemplate) {
  const entry = { ...mcpTemplate };
  delete entry.enabled;
  delete entry.disabled;
  return entry;
}

function serversOf(cfg, config) {
  if (cfg.style === "opencode") return normalizeOpenCodeMcp(config);
  config[cfg.key] ??= {};
  return config[cfg.key];
}

function mcpStatus(cfg, servers, name) {
  if (cfg.style === "opencode") {
    if (servers[name] == null) return "not configured";
    if (servers[name].disabled === true) return "disabled";
    return "enabled";
  }
  if (cfg.style === "pi") {
    if (servers[name] == null) return "not configured";
    if (servers[name].enabled === false) return "disabled";
    return "enabled";
  }
  return servers[name] != null ? "enabled" : "not configured";
}

async function enable(cfg, servers, name, mcpTemplate, agent) {
  if (cfg.style === "opencode") {
    const entry = openCodeEntry(mcpTemplate);
    if (
      servers[name] != null &&
      JSON.stringify(servers[name]) === JSON.stringify(entry)
    ) {
      console.log(`${agent}: ${name} mcp already enabled`);
      return;
    }
    servers[name] = entry;
    return `${agent}: ${name} mcp enabled`;
  }

  if (cfg.style === "pi") {
    const entry = mergePiEntry(servers[name], toPiEntry(mcpTemplate));
    const existing = servers[name];
    if (existing != null) {
      const normalized = { ...existing };
      delete normalized.enabled;
      if (existing.enabled !== false && isDeepStrictEqual(normalized, entry)) {
        console.log(`${agent}: ${name} mcp already enabled`);
        return;
      }
    }
    servers[name] = entry;
    return `${agent}: ${name} mcp enabled`;
  }

  const entry = toClaudeEntry(mcpTemplate, agent);
  if (
    servers[name] != null &&
    JSON.stringify(servers[name]) === JSON.stringify(entry)
  ) {
    console.log(`${agent}: ${name} mcp already enabled`);
    return;
  }
  servers[name] = entry;
  return `${agent}: ${name} mcp enabled`;
}

async function disable(cfg, servers, name, agent) {
  if (cfg.style === "opencode") {
    if (servers[name] == null) {
      console.log(`${agent}: ${name} mcp not configured`);
      return;
    }
    if (servers[name].disabled === true) {
      console.log(`${agent}: ${name} mcp already disabled`);
      return;
    }
    servers[name].disabled = true;
    return `${agent}: ${name} mcp disabled`;
  }

  if (cfg.style === "pi") {
    if (servers[name] == null) {
      console.log(`${agent}: ${name} mcp not configured`);
      return;
    }
    if (servers[name].enabled === false) {
      console.log(`${agent}: ${name} mcp already disabled`);
      return;
    }
    servers[name].enabled = false;
    return `${agent}: ${name} mcp disabled`;
  }

  if (servers[name] == null) {
    console.log(`${agent}: ${name} mcp not configured`);
    return;
  }
  delete servers[name];
  return `${agent}: ${name} mcp disabled`;
}

async function main() {
  const { action, agent, name, project } = parseArgs(process.argv.slice(2));
  const cfg = project ? projectAgentConfig(agent) : agentConfig(agent);
  if (cfg == null) {
    console.error(`${agent} has no project scope; use g-mcp without --project`);
    process.exit(1);
  }

  if (!(await exists(TEMPLATE))) {
    console.error(`Template not found: ${TEMPLATE}`);
    process.exit(1);
  }

  const template = await readJson(TEMPLATE);
  const mcpTemplate = template.mcp?.servers?.[name];
  if (mcpTemplate == null) {
    console.error(`${name} mcp not in template`);
    process.exit(1);
  }

  const config = (await exists(cfg.path))
    ? await readJson(cfg.path)
    : { ...cfg.defaultConfig };
  const servers = serversOf(cfg, config);

  if (action === "status") {
    console.log(`${agent}: ${name} mcp ${mcpStatus(cfg, servers, name)}`);
    return;
  }

  let message;
  try {
    message =
      action === "enable"
        ? await enable(cfg, servers, name, mcpTemplate, agent)
        : await disable(cfg, servers, name, agent);
  } catch (err) {
    console.error(err.message ?? err);
    process.exit(1);
  }

  if (message == null) return;

  await warnAboutComments(cfg.path);
  await writeJson(cfg.path, config);
  console.log(message);
}

if (import.meta.main || Bun.isStandaloneExecutable) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

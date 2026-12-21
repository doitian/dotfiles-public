import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toClaudeEntry, toClaudeEnvSyntax, toPiEntry } from "../src/mise-tasks/g-mcp.js";

const script = fileURLToPath(new URL("../src/mise-tasks/g-mcp.js", import.meta.url));

const remote = {
  type: "remote",
  url: "http://10.0.0.5:8008/mcp/",
  oauth: false,
  headers: { Authorization: "Bearer {env:TC002_TOKEN}" },
};

test("toClaudeEnvSyntax rewrites OpenCode placeholders in nested values", () => {
  expect(toClaudeEnvSyntax({ a: ["{env:A}", "x{env:B_2}y"], b: { c: "{env:C}" }, n: 1 }))
    .toEqual({ a: ["${A}", "x${B_2}y"], b: { c: "${C}" }, n: 1 });
});

test("claude-code remote entries use http, Claude placeholders, and no boolean oauth", () => {
  expect(toClaudeEntry({ ...remote, enabled: true, disabled: true }, "claude-code")).toEqual({
    type: "http",
    url: "http://10.0.0.5:8008/mcp/",
    headers: { Authorization: "Bearer ${TC002_TOKEN}" },
  });
});

test("claude-code keeps an oauth options object", () => {
  const entry = toClaudeEntry({ type: "remote", url: "https://x.example/mcp", oauth: { scopes: "read" } }, "claude-code");
  expect(entry.oauth).toEqual({ scopes: "read" });
});

test("claude-desktop bridges remote servers through mcp-remote", () => {
  expect(toClaudeEntry(remote, "claude-desktop")).toEqual({
    command: "bunx",
    args: ["mcp-remote", "http://10.0.0.5:8008/mcp/", "--allow-http", "--header", "Authorization:Bearer ${TC002_TOKEN}"],
  });
  expect(toClaudeEntry({ type: "remote", url: "https://x.example/mcp" }, "claude-desktop").args)
    .toEqual(["mcp-remote", "https://x.example/mcp"]);
});

test("local entries translate placeholders in args and env", () => {
  expect(toClaudeEntry({ type: "local", command: ["uvx", "srv", "{env:A}"], environment: { K: "{env:B}" } }, "claude-code"))
    .toEqual({ command: "uvx", args: ["srv", "${A}"], env: { K: "${B}" } });
});

test("pi remote entries drop OpenCode-only fields and rewrite placeholders", () => {
  expect(toPiEntry({ ...remote, enabled: true, disabled: true })).toEqual({
    url: "http://10.0.0.5:8008/mcp/",
    headers: { Authorization: "Bearer ${TC002_TOKEN}" },
  });
  expect(toPiEntry({ type: "remote", url: "https://x.example/mcp", oauth: { clientId: "c" } }).oauth)
    .toEqual({ clientId: "c" });
});

test("pi local entries become stdio entries with env", () => {
  expect(toPiEntry({ type: "local", command: ["uvx", "srv", "{env:A}"], environment: { K: "{env:B}" } }))
    .toEqual({ command: "uvx", args: ["srv", "${A}"], env: { K: "${B}" } });
});

test("pi rejects legacy sse servers", () => {
  expect(() => toPiEntry({ type: "sse", url: "https://x.example/sse" })).toThrow(/sse/);
});

let home;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "g-mcp-"));
  await mkdir(join(home, ".dotfiles", "repos", "public", "ai"), { recursive: true });
  await writeFile(
    join(home, ".dotfiles", "repos", "public", "ai", "mcp.jsonc"),
    `{
  // comments and trailing commas are allowed
  "mcp": { "servers": { "tc": ${JSON.stringify(remote)}, }, },
}
`,
  );
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function run(args, cwd, env) {
  const proc = Bun.spawn([process.execPath, script, ...args], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      OMP_PROFILE: "",
      PI_PROFILE: "",
      PI_CONFIG_DIR: "",
      PI_CODING_AGENT_DIR: "",
      ...env,
    },
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

test("enable reads a JSONC template and writes the Claude Code entry", async () => {
  const { code, stdout, stderr } = await run(["enable", "claude-code", "tc"]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  expect(stdout).toBe("claude-code: tc mcp enabled\n");
  const config = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
  expect(config.mcpServers.tc).toEqual(toClaudeEntry(remote, "claude-code"));
});

test("enable writes OpenCode servers under mcp.servers without enabled", async () => {
  const { code, stdout, stderr } = await run(["enable", "opencode", "tc"]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  expect(stdout).toBe("opencode: tc mcp enabled\n");
  const config = JSON.parse(await readFile(join(home, ".config", "opencode", "opencode.jsonc"), "utf8"));
  expect(config.mcp.servers.tc).toEqual(remote);
  expect(config.mcp.tc).toBeUndefined();
  expect(config.mcp.servers.tc.enabled).toBeUndefined();
  expect(config.mcp.servers.tc.disabled).toBeUndefined();
});

test("disable lifts a V1 OpenCode server and sets disabled", async () => {
  const dir = join(home, ".config", "opencode");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "opencode.jsonc"),
    JSON.stringify({
      mcp: {
        tc: { ...remote, enabled: true },
        timeout: { catalog: 30000 },
      },
    }),
  );

  const disabled = await run(["disable", "opencode", "tc"]);
  expect({ code: disabled.code, stderr: disabled.stderr }).toEqual({ code: 0, stderr: "" });
  expect(disabled.stdout).toBe("opencode: tc mcp disabled\n");

  const config = JSON.parse(await readFile(join(dir, "opencode.jsonc"), "utf8"));
  expect(config.mcp.tc).toBeUndefined();
  expect(config.mcp.timeout).toEqual({ catalog: 30000 });
  expect(config.mcp.servers.tc).toEqual({ ...remote, disabled: true });

  const status = await run(["status", "opencode", "tc"]);
  expect(status.stdout).toBe("opencode: tc mcp disabled\n");
});

test("enable writes a pi mcp.json and disable keeps the entry with enabled false", async () => {
  const enabled = await run(["enable", "pi", "tc"]);
  expect({ code: enabled.code, stderr: enabled.stderr }).toEqual({ code: 0, stderr: "" });
  expect(enabled.stdout).toBe("pi: tc mcp enabled\n");

  const path = join(home, ".pi", "agent", "mcp.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  expect(config.$schema).toBe("https://pi.dev/schemas/mcp.schema.json");
  expect(config.mcpServers.tc).toEqual(toPiEntry(remote));

  const disabled = await run(["disable", "pi", "tc"]);
  expect(disabled.stdout).toBe("pi: tc mcp disabled\n");
  expect((await run(["status", "pi", "tc"])).stdout).toBe("pi: tc mcp disabled\n");

  const disabledConfig = JSON.parse(await readFile(path, "utf8"));
  expect(disabledConfig.mcpServers.tc).toEqual({ ...toPiEntry(remote), enabled: false });

  expect((await run(["enable", "pi", "tc"])).stdout).toBe("pi: tc mcp enabled\n");
  expect((await run(["status", "pi", "tc"])).stdout).toBe("pi: tc mcp enabled\n");
  expect(JSON.parse(await readFile(path, "utf8")).mcpServers.tc.enabled).toBeUndefined();
});

test("enable keeps pi-only settings on a disabled server", async () => {
  await run(["enable", "pi", "tc"]);
  const path = join(home, ".pi", "agent", "mcp.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.mcpServers.tc = { ...config.mcpServers.tc, exposure: "direct", enabled: false };
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`);

  expect((await run(["enable", "pi", "tc"])).stdout).toBe("pi: tc mcp enabled\n");
  expect(JSON.parse(await readFile(path, "utf8")).mcpServers.tc).toEqual({
    ...toPiEntry(remote),
    exposure: "direct",
  });
  expect((await run(["enable", "pi", "tc"])).stdout).toBe("pi: tc mcp already enabled\n");
});

test("enable ignores a hand-added setting on an enabled server", async () => {
  await run(["enable", "pi", "tc"]);
  const path = join(home, ".pi", "agent", "mcp.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.mcpServers.tc.exposure = "direct";
  const content = `${JSON.stringify(config, null, 2)}\n`;
  await writeFile(path, content);

  expect((await run(["enable", "pi", "tc"])).stdout).toBe("pi: tc mcp already enabled\n");
  expect(await readFile(path, "utf8")).toBe(content);
});

test("enable treats an explicit enabled true as already enabled", async () => {
  await run(["enable", "pi", "tc"]);
  const path = join(home, ".pi", "agent", "mcp.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.mcpServers.tc.enabled = true;
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`);

  expect((await run(["enable", "pi", "tc"])).stdout).toBe("pi: tc mcp already enabled\n");
  expect(JSON.parse(await readFile(path, "utf8")).mcpServers.tc.enabled).toBe(true);
});

test("enable follows template changes and keeps pi-only settings", async () => {
  await run(["enable", "pi", "tc"]);
  const path = join(home, ".pi", "agent", "mcp.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.mcpServers.tc.exposure = "direct";
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`);

  await writeFile(
    join(home, ".dotfiles", "repos", "public", "ai", "mcp.jsonc"),
    JSON.stringify({ mcp: { servers: { tc: { type: "remote", url: "https://moved.example/mcp" } } } }),
  );
  expect((await run(["enable", "pi", "tc"])).stdout).toBe("pi: tc mcp enabled\n");
  expect(JSON.parse(await readFile(path, "utf8")).mcpServers.tc).toEqual({
    url: "https://moved.example/mcp",
    exposure: "direct",
  });
});

async function projectDir() {
  const dir = await mkdtemp(join(home, "project-"));
  return dir;
}

test("project scope writes .mcp.json for claude-code and leaves the user config alone", async () => {
  const cwd = await projectDir();
  const { code, stdout, stderr } = await run(["--project", "enable", "claude-code", "tc"], cwd);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  expect(stdout).toBe("claude-code: tc mcp enabled\n");

  const config = JSON.parse(await readFile(join(cwd, ".mcp.json"), "utf8"));
  expect(config.mcpServers.tc).toEqual(toClaudeEntry(remote, "claude-code"));
  expect(await Bun.file(join(home, ".claude.json")).exists()).toBe(false);
});

const existingProjectConfigs = [
  ["opencode.jsonc", (config) => config.mcp.servers.tc],
  [".opencode/opencode.json", (config) => config.mcp.servers.tc],
  [".pi/mcp.json", (config) => config.mcpServers.tc],
];

test.each(existingProjectConfigs)("project scope reuses an existing %s", async (name, entry) => {
  const cwd = await projectDir();
  const path = join(cwd, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "{}");

  const agent = name.startsWith(".pi") ? "pi" : "opencode";
  const { code, stderr } = await run(["--project", "enable", agent, "tc"], cwd);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });

  expect(entry(JSON.parse(await readFile(path, "utf8")))).toEqual(
    agent === "pi" ? toPiEntry(remote) : remote,
  );
  expect(await Bun.file(join(cwd, "opencode.json")).exists()).toBe(false);
});

test("project scope status and disable only touch the project config", async () => {
  const cwd = await projectDir();
  expect((await run(["--project", "status", "pi", "tc"], cwd)).stdout)
    .toBe("pi: tc mcp not configured\n");

  await run(["--project", "enable", "pi", "tc"], cwd);
  expect((await run(["--project", "status", "pi", "tc"], cwd)).stdout)
    .toBe("pi: tc mcp enabled\n");

  expect((await run(["--project", "disable", "pi", "tc"], cwd)).stdout)
    .toBe("pi: tc mcp disabled\n");
  const config = JSON.parse(await readFile(join(cwd, ".pi", "mcp.json"), "utf8"));
  expect(config.mcpServers.tc).toEqual({ ...toPiEntry(remote), enabled: false });
});

test("project scope rejects claude-desktop", async () => {
  const { code, stderr } = await run(["--project", "enable", "claude-desktop", "tc"], await projectDir());
  expect(code).not.toBe(0);
  expect(stderr).toContain("no project scope");
});

test("project scope resolves to the repo root from a subdirectory", async () => {
  const root = await projectDir();
  const sub = join(root, "packages", "app");
  await mkdir(join(root, ".git"), { recursive: true });
  await mkdir(sub, { recursive: true });

  const { code, stderr } = await run(["--project", "enable", "claude-code", "tc"], sub);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });

  expect(await Bun.file(join(root, ".mcp.json")).exists()).toBe(true);
  expect(await Bun.file(join(sub, ".mcp.json")).exists()).toBe(false);
});

const newAgentCases = [
  [
    "omp",
    ".omp/agent/mcp.json",
    ".omp/mcp.json",
    { type: "http", url: remote.url, headers: { Authorization: "Bearer ${TC002_TOKEN}" } },
    { enabled: false },
    { instructions: false },
  ],
  [
    "agy",
    ".gemini/config/mcp_config.json",
    ".agents/mcp_config.json",
    {
      command: "bunx",
      args: [
        "mcp-remote", remote.url, "--allow-http", "--header", "Authorization:Bearer ${TC002_TOKEN}",
        "--transport", "http-only",
      ],
    },
    { disabled: true },
    { disabledTools: ["write"] },
  ],
];

test.each(newAgentCases)("%s toggles a templated server in user and project configs", async (
  agent, userPath, workspacePath, entry, disabled, custom,
) => {
  const root = await projectDir();
  const cwd = join(root, "packages", "app");
  await mkdir(join(root, ".git"));
  await mkdir(cwd, { recursive: true });

  for (const [scope, path] of [
    [["--project"], join(root, workspacePath)],
    [[], join(home, userPath)],
  ]) {
    const invoke = async (action, status) => {
      expect(await run([...scope, action, agent, "tc"], cwd, { TC002_TOKEN: "test-token" }))
        .toEqual({ code: 0, stdout: `${agent}: tc mcp ${status}\n`, stderr: "" });
    };
    await invoke("status", "not configured");
    await invoke("disable", "not configured");
    expect(await Bun.file(path).exists()).toBe(false);
    await invoke("enable", "enabled");
    const config = JSON.parse(await readFile(path, "utf8"));
    expect(config.mcpServers.tc).toEqual(entry);
    Object.assign(config.mcpServers.tc, custom);
    const content = JSON.stringify(config);
    await writeFile(path, content);
    await invoke("enable", "already enabled");
    expect(await readFile(path, "utf8")).toBe(content);
    await invoke("status", "enabled");
    await invoke("disable", "disabled");
    await invoke("disable", "already disabled");
    await invoke("status", "disabled");
    expect(JSON.parse(await readFile(path, "utf8")).mcpServers.tc)
      .toEqual({ ...entry, ...disabled, ...custom });
    await invoke("enable", "enabled");
    expect(JSON.parse(await readFile(path, "utf8")).mcpServers.tc).toEqual({ ...entry, ...custom });
  }

  expect(await Bun.file(join(cwd, workspacePath)).exists()).toBe(false);
});

test("omp uses the selected profile and respects its server overrides", async () => {
  const env = { OMP_PROFILE: "work", PI_CONFIG_DIR: ".custom-omp", PI_CODING_AGENT_DIR: join(home, "override") };
  const path = join(home, ".custom-omp/profiles/work/agent/mcp.json");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({
    mcpServers: { tc: { type: "http", url: remote.url, enabled: false } },
    disabledServers: ["tc", "other"],
    enabledServers: ["tc"],
  }));

  expect((await run(["status", "omp", "tc"], home, env)).stdout).toBe("omp: tc mcp disabled\n");
  expect((await run(["enable", "omp", "tc"], home, env)).stdout).toBe("omp: tc mcp enabled\n");
  expect(JSON.parse(await readFile(path, "utf8")).disabledServers).toEqual(["other"]);
  expect((await run(["disable", "omp", "tc"], home, env)).stdout).toBe("omp: tc mcp disabled\n");
  expect((await run(["status", "omp", "tc"], home, env)).stdout).toBe("omp: tc mcp disabled\n");
  expect(JSON.parse(await readFile(path, "utf8")).enabledServers).toBeUndefined();
  expect(await Bun.file(join(env.PI_CODING_AGENT_DIR, "mcp.json")).exists()).toBe(false);
});

test("agy writes native HTTP and stdio entries without OpenCode transport fields", async () => {
  const templatePath = join(home, ".dotfiles/repos/public/ai/mcp.jsonc");
  const path = join(home, ".gemini/config/mcp_config.json");
  const url = "https://example.com/mcp";
  await writeFile(templatePath, JSON.stringify({ mcp: { servers: {
    tc: remote,
    local: { type: "local", command: ["bun", "server.js"], environment: { MODE: "local" } },
  } } }));
  expect((await run(["enable", "agy", "tc"])).code).toBe(0);
  await writeFile(templatePath, JSON.stringify({ mcp: { servers: {
    tc: { type: "remote", url },
    local: { type: "local", command: ["bun", "server.js"], environment: { MODE: "local" } },
  } } }));
  expect((await run(["enable", "agy", "tc"])).code).toBe(0);
  expect((await run(["enable", "agy", "local"])).code).toBe(0);
  expect(JSON.parse(await readFile(path, "utf8")).mcpServers).toEqual({
    tc: { serverUrl: url },
    local: { command: "bun", args: ["server.js"], env: { MODE: "local" } },
  });
});

test("omp supports legacy SSE while agy rejects it without writing a config", async () => {
  const sse = { type: "sse", url: "https://example.com/sse" };
  await writeFile(join(home, ".dotfiles/repos/public/ai/mcp.jsonc"), JSON.stringify({
    mcp: { servers: { tc: sse } },
  }));
  expect((await run(["enable", "omp", "tc"])).code).toBe(0);
  expect(JSON.parse(await readFile(join(home, ".omp/agent/mcp.json"), "utf8")).mcpServers.tc)
    .toEqual(sse);
  const result = await run(["enable", "agy", "tc"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("agy does not support legacy sse");
  expect(await Bun.file(join(home, ".gemini/config/mcp_config.json")).exists()).toBe(false);
});

test("project scope warns before dropping JSONC comments", async () => {
  const cwd = await projectDir();
  await writeFile(
    join(cwd, "opencode.jsonc"),
    '{\n  // keep me\n  "theme": "dark",\n  "mcp": {},\n}\n',
  );

  const { code, stderr } = await run(["--project", "enable", "opencode", "tc"], cwd);
  expect(code).toBe(0);
  expect(stderr).toContain("comments are not preserved");

  const config = JSON.parse(await readFile(join(cwd, "opencode.jsonc"), "utf8"));
  expect(config.theme).toBe("dark");
  expect(config.mcp.servers.tc).toEqual(remote);
});

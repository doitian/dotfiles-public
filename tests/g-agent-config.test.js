import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { exists } from "../src/lib/fs.js";
import { installedAgentPatches, patchAgents } from "../src/mise-tasks/g-agent-config.js";

const ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "NO_SECRET_ENV_VAR",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_AUTH_TOKEN",
];

let home;
let savedEnv;

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  home = await mkdtemp(join(tmpdir(), "g-agent-config-"));
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    NO_SECRET_ENV_VAR: "",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_OAUTH_TOKEN: "",
    ANTHROPIC_AUTH_TOKEN: "",
  });
});

afterEach(async () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(home, { recursive: true, force: true });
});

const ADVISOR_EFFORT = { advisorEffort: "medium" };

/** Jev settings the patcher adds when advisor.json has none of them. */
const JEV_SETTINGS = {
  advisorJevClassifier: "radius/jev",
  advisorJevFilterEnabled: true,
  advisorJevTurnGateEveryTurns: 7,
};

const ADVISOR_DEFAULTS = { ...ADVISOR_EFFORT, ...JEV_SETTINGS };

/** Resolves only `commands`; the returned paths are never executed. */
function whichOf(commands) {
  const installed = new Set(commands);
  return (command) => (installed.has(command) ? `/stub/${command}` : null);
}

function mbxCacheRoot() {
  return process.platform === "win32"
    ? join(home, "AppData", "Local", "mbx")
    : join(home, ".cache/mbx");
}

test("installedAgentPatches keeps only agents whose CLI resolves", () => {
  expect(installedAgentPatches(() => null)).toEqual([]);
  const installed = installedAgentPatches(whichOf(["pi", "opencode"]));
  expect(installed.map(({ command }) => command)).toEqual(["pi", "opencode"]);
});

test("patchAgents creates missing configs of installed agents", async () => {
  await patchAgents(whichOf(["codex", "pi"]));

  const codex = Bun.TOML.parse(await Bun.file(join(home, ".codex/config.toml")).text());
  expect(codex.sandbox_workspace_write.writable_roots).toEqual([mbxCacheRoot()]);
  expect(await Bun.file(join(home, ".pi/agent/settings.json")).json()).toEqual({
    defaultThinkingLevel: "medium",
    defaultProvider: "radius",
    defaultModel: "deepseek-v4.1-flash-1214",
    defaultTools: ["+codemode"],
  });
  expect(await Bun.file(join(home, ".pi/agent/advisor.json")).json()).toEqual({
    advisor: "radius/gpt-6.2-sol",
    ...ADVISOR_DEFAULTS,
  });
});

test("patchAgents skips agents whose CLI is absent", async () => {
  await patchAgents(whichOf(["codex"]));

  expect(await exists(join(home, ".codex/config.toml"))).toBe(true);
  for (const path of [
    ".pi/agent/settings.json",
    ".pi/agent/models.json",
    ".pi/agent/advisor.json",
    ".config/opencode/opencode.jsonc",
    ".config/opencode/cli.json",
  ]) {
    expect(await exists(join(home, path)), path).toBe(false);
  }
});

test("patchAgents patches opencode's cli.json and defaults its model to Copilot auto", async () => {
  await patchAgents(whichOf(["opencode"]));

  expect(await Bun.file(join(home, ".config/opencode/cli.json")).json()).toMatchObject({
    theme: { name: "catppuccin", mode: "light" },
    keybinds: { "prompt.editor": "ctrl+g" },
    tabs: { mode: "off" },
  });
  expect(await Bun.file(join(home, ".config/opencode/opencode.jsonc")).json()).toEqual({
    $schema: "https://opencode.ai/config.json",
    model: "github-copilot/auto",
  });
});

test("patchAgents replaces any other opencode model with the default", async () => {
  const path = join(home, ".config/opencode/opencode.jsonc");
  await mkdir(dirname(path), { recursive: true });

  for (const model of [
    "anthropic/claude-sonnet-5-5",
    { providerID: "openai", model: "gpt-6.1-sol" },
    "",
    undefined,
  ]) {
    await Bun.write(path, JSON.stringify({ model, share: "disabled" }));

    await patchAgents(whichOf(["opencode"]));

    expect(await Bun.file(path).json()).toEqual({ model: "github-copilot/auto", share: "disabled" });
  }
});

test("patchAgents resets claude's global and saved per-model effort to medium", async () => {
  const path = join(home, ".claude/settings.json");
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(
    path,
    JSON.stringify({
      model: "claude-opus-5-6",
      modelSettings: {
        "claude-opus-5-6": { effortLevel: "high", autoCompactWindow: 200000 },
        "claude-sonnet-5-5": { autoCompactWindow: 200000 },
      },
    }),
  );

  await patchAgents(whichOf(["claude"]));

  expect(await Bun.file(path).json()).toEqual({
    model: "claude-opus-5-6",
    effortLevel: "medium",
    modelSettings: {
      "claude-opus-5-6": { effortLevel: "medium", autoCompactWindow: 200000 },
      "claude-sonnet-5-5": { autoCompactWindow: 200000 },
    },
  });
});

test("patchAgents switches agy's saved model to its medium effort variant", async () => {
  const path = join(home, ".gemini/antigravity-cli/settings.json");
  await patchAgents(whichOf(["agy"]));
  expect(await exists(path)).toBe(false);
  await mkdir(dirname(path), { recursive: true });

  for (const [model, expected] of [
    ["Gemini Neon (High)", "Gemini Neon (Medium)"],
    ["Gemini Helium (XHigh)", "Gemini Helium (Medium)"],
    ["gemini-4-neon-xhigh", "gemini-4-neon-medium"],
    ["Orchestrator (Neon)", "Orchestrator (Neon)"],
  ]) {
    await Bun.write(path, JSON.stringify({ colorScheme: "x", model }));
    await patchAgents(whichOf(["agy"]));
    expect(await Bun.file(path).json()).toEqual({ colorScheme: "x", model: expected });
  }
});

test("patchAgents enforces pi's default provider and model", async () => {
  const path = join(home, ".pi/agent/settings.json");
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ defaultProvider: "", defaultModel: "" }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    defaultThinkingLevel: "medium",
    defaultProvider: "radius",
    defaultModel: "deepseek-v4.1-flash-1214",
    defaultTools: ["+codemode"],
  });

  for (const [configured, expected] of [
    [
      { defaultProvider: "alibaba-cn", defaultModel: "deepseek-v4.1-flash-1214" },
      { defaultProvider: "radius", defaultModel: "deepseek-v4.1-flash-1214" },
    ],
    [{ defaultProvider: "alibaba-cn" }, { defaultProvider: "radius", defaultModel: "deepseek-v4.1-flash-1214" }],
    [{ defaultModel: "qwen3.8-max" }, { defaultProvider: "radius", defaultModel: "deepseek-v4.1-flash-1214" }],
  ]) {
    await Bun.write(path, JSON.stringify(configured));
    await patchAgents(whichOf(["pi"]));
    expect(await Bun.file(path).json()).toEqual({
      ...expected,
      defaultThinkingLevel: "medium",
      defaultTools: ["+codemode"],
    });
  }
});

test("patchAgents adds codemode to pi's default tools without dropping the others", async () => {
  const path = join(home, ".pi/agent/settings.json");
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ defaultTools: ["+grep", "-write"] }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    defaultThinkingLevel: "medium",
    defaultProvider: "radius",
    defaultModel: "deepseek-v4.1-flash-1214",
    defaultTools: ["+grep", "-write", "+codemode"],
  });
});

test("patchAgents gives pi the Anthropic advisor when an Anthropic credential is available", async () => {
  const path = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(path), { recursive: true });

  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    advisor: "anthropic/claude-fable-5-2",
    ...ADVISOR_DEFAULTS,
  });

  await rm(path);
  delete process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_AUTH_TOKEN = "test-token";
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    advisor: "anthropic/claude-fable-5-2",
    ...ADVISOR_DEFAULTS,
  });
});

test("patchAgents reads a stored Anthropic login from pi's auth.json", async () => {
  const authPath = join(home, ".pi/agent/auth.json");
  const advisorPath = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(authPath), { recursive: true });
  await Bun.write(authPath, JSON.stringify({ radius: { type: "oauth" } }));

  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(advisorPath).json()).toEqual({
    advisor: "radius/gpt-6.2-sol",
    ...ADVISOR_DEFAULTS,
  });

  await Bun.write(
    authPath,
    JSON.stringify({ radius: { type: "oauth" }, anthropic: { type: "api_key", key: "k" } }),
  );
  await rm(advisorPath);
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(advisorPath).json()).toEqual({
    advisor: "anthropic/claude-fable-5-2",
    ...ADVISOR_DEFAULTS,
  });
});

test("patchAgents enforces pi advisor effort to medium", async () => {
  const path = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ advisor: "openai/gpt-5", advisorEffort: "xhigh" }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    advisor: "openai/gpt-5",
    ...ADVISOR_DEFAULTS,
  });
});

test("patchAgents fills in Jev settings only when none of them exist", async () => {
  const path = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ advisor: "openai/gpt-5" }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    advisor: "openai/gpt-5",
    ...ADVISOR_DEFAULTS,
  });

  const { advisorJevClassifier: _omitted, ...partial } = JEV_SETTINGS;
  await Bun.write(
    path,
    JSON.stringify({ advisor: "openai/gpt-5", ...ADVISOR_EFFORT, ...partial }),
  );
  const before = await Bun.file(path).text();
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).text()).toEqual(before);

  const disabled = { advisor: "openai/gpt-5", advisorJevFilterEnabled: false, ...ADVISOR_EFFORT };
  await Bun.write(path, JSON.stringify(disabled));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual(disabled);
});

test("patchAgents fills in a missing advisor without touching a configured one", async () => {
  const path = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ advisorActivation: "session" }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    advisorActivation: "session",
    advisor: "radius/gpt-6.2-sol",
    ...ADVISOR_DEFAULTS,
  });

  await Bun.write(
    path,
    JSON.stringify({
      advisor: "openai/gpt-5",
      advisorActivation: "session",
      ...ADVISOR_DEFAULTS,
    }),
  );
  const before = await Bun.file(path).text();
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).text()).toEqual(before);
});

test("patchAgents swaps an unusable Anthropic advisor for Radius", async () => {
  const path = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(
    path,
    JSON.stringify({ advisor: "anthropic/claude-fable-5-2", advisorActivation: "session" }),
  );

  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).json()).toEqual({
    advisor: "radius/gpt-6.2-sol",
    advisorActivation: "session",
    ...ADVISOR_DEFAULTS,
  });

  const written = await Bun.file(path).text();
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(path).text()).toEqual(written);
});

test("patchAgents sets a recap model once pi-recap is installed", async () => {
  const recapPath = join(home, ".pi/agent/extensions/pi-recap.json");
  await mkdir(join(home, ".pi/agent/npm/node_modules/@tifan/pi-recap"), { recursive: true });

  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(recapPath).json()).toEqual({ model: "radius/deepseek-v4.1-flash-1214" });
});

test("patchAgents leaves the recap config alone without pi-recap", async () => {
  await patchAgents(whichOf(["pi"]));
  expect(await exists(join(home, ".pi/agent/extensions/pi-recap.json"))).toBe(false);
});

test("patchAgents keeps a recap model that is already set", async () => {
  const recapPath = join(home, ".pi/agent/extensions/pi-recap.json");
  await mkdir(join(home, ".pi/agent/npm/node_modules/@tifan/pi-recap"), { recursive: true });
  await mkdir(dirname(recapPath), { recursive: true });

  await Bun.write(recapPath, JSON.stringify({ model: "openai-codex/gpt-5.6-luna" }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(recapPath).json()).toEqual({ model: "openai-codex/gpt-5.6-luna" });

  await Bun.write(recapPath, JSON.stringify({ color: "accent" }));
  await patchAgents(whichOf(["pi"]));
  expect(await Bun.file(recapPath).json()).toEqual({
    color: "accent",
    model: "radius/deepseek-v4.1-flash-1214",
  });
});

test("patchAgents keeps existing settings and is idempotent", async () => {
  const which = whichOf(["codex", "pi", "opencode"]);
  const paths = [
    join(home, ".codex/config.toml"),
    join(home, ".pi/agent/settings.json"),
    join(home, ".config/opencode/cli.json"),
  ];

  await patchAgents(which);
  const settings = Bun.file(join(home, ".pi/agent/settings.json"));
  const kept = {
    defaultThinkingLevel: "medium",
    defaultProvider: "radius",
    defaultModel: "deepseek-v4.1-flash-1214",
    defaultTools: ["+codemode"],
    theme: "dark",
  };
  await settings.write(JSON.stringify(kept));
  const before = await Promise.all(paths.map((path) => Bun.file(path).text()));

  await patchAgents(which);
  expect(await Promise.all(paths.map((path) => Bun.file(path).text()))).toEqual(before);
  expect(await settings.json()).toMatchObject({ theme: "dark" });
});

test("patchAgents --force overwrites configured values with the defaults", async () => {
  const piSettings = join(home, ".pi/agent/settings.json");
  const advisorPath = join(home, ".pi/agent/advisor.json");
  const recapPath = join(home, ".pi/agent/extensions/pi-recap.json");
  const opencodePath = join(home, ".config/opencode/opencode.jsonc");
  await mkdir(join(home, ".pi/agent/npm/node_modules/@tifan/pi-recap"), { recursive: true });
  for (const path of [piSettings, advisorPath, recapPath, opencodePath]) {
    await mkdir(dirname(path), { recursive: true });
  }

  await Bun.write(
    piSettings,
    JSON.stringify({
      defaultThinkingLevel: "low",
      defaultProvider: "openai",
      defaultModel: "gpt-5",
      defaultTools: ["read", "bash"],
    }),
  );
  await Bun.write(
    advisorPath,
    JSON.stringify({ advisor: "openai/gpt-5", advisorJevFilterEnabled: false }),
  );
  await Bun.write(recapPath, JSON.stringify({ model: "openai/gpt-5" }));
  await Bun.write(opencodePath, JSON.stringify({ model: "openai/gpt-5" }));

  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await patchAgents(whichOf(["pi", "opencode"]), { force: true });
    expect(log).toHaveBeenCalled();

    expect(await Bun.file(piSettings).json()).toEqual({
      defaultThinkingLevel: "medium",
      defaultProvider: "radius",
      defaultModel: "deepseek-v4.1-flash-1214",
      defaultTools: ["+codemode"],
    });
    expect(await Bun.file(advisorPath).json()).toEqual({
      advisor: "radius/gpt-6.2-sol",
      ...ADVISOR_DEFAULTS,
    });
    expect(await Bun.file(recapPath).json()).toEqual({ model: "radius/deepseek-v4.1-flash-1214" });
    expect(await Bun.file(opencodePath).json()).toEqual({ model: "github-copilot/auto" });

    const settled = await Promise.all(
      [piSettings, advisorPath, recapPath, opencodePath].map((path) => Bun.file(path).text()),
    );
    log.mockClear();
    await patchAgents(whichOf(["pi", "opencode"]), { force: true });
    expect(log).not.toHaveBeenCalled();
    expect(
      await Promise.all(
        [piSettings, advisorPath, recapPath, opencodePath].map((path) => Bun.file(path).text()),
      ),
    ).toEqual(settled);
  } finally {
    log.mockRestore();
  }
});

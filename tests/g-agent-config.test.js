import { $ } from "bun";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { exists } from "../src/lib/fs.js";
import {
  formatAgentSummary,
  installedAgentPatches,
  patchAgents,
} from "../src/mise-tasks/g-agent-config.js";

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
  $.env();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(home, { recursive: true, force: true });
});

const ADVISOR_EFFORT = { advisorEffort: "high" };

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
  expect(codex.model).toBe("gpt-6.2-sol");
  expect(codex.model_reasoning_effort).toBe("medium");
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

test("patchAgents resets claude's global and saved per-model effort and applies defaults", async () => {
  const path = join(home, ".claude/settings.json");
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(
    path,
    JSON.stringify({
      model: "claude-opus-5-6",
      enabledPlugins: { "composio@composio": true },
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
    theme: "auto",
    skipDangerousModePermissionPrompt: true,
    advisorModel: "fable",
    enabledPlugins: {
      "composio@composio": true,
      "cc-plugin-keep-awake@builtin": false,
    },
    modelSettings: {
      "claude-opus-5-6": { effortLevel: "medium", autoCompactWindow: 200000 },
      "claude-sonnet-5-5": { autoCompactWindow: 200000 },
    },
  });
});

async function installOmpStub(initialState) {
  const binDir = join(home, "bin");
  const statePath = join(home, "omp-config.json");
  await mkdir(binDir, { recursive: true });
  await Bun.write(statePath, JSON.stringify(initialState));

  const stubJs = join(binDir, "omp-stub.js");
  await Bun.write(
    stubJs,
    `import { readFileSync, writeFileSync } from "node:fs";
const statePath = ${JSON.stringify(statePath)};
const state = JSON.parse(readFileSync(statePath, "utf8"));
const [, , action, sub, key, value] = process.argv;
if (action === "config" && sub === "list") {
  const out = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, { value: v }]));
  process.stdout.write(JSON.stringify(out));
} else if (action === "config" && sub === "set") {
  if (value === "true" || value === "false") state[key] = value === "true";
  else if (/^\\d+$/.test(value)) state[key] = Number(value);
  else if (value.startsWith("{")) state[key] = JSON.parse(value);
  else state[key] = value;
  writeFileSync(statePath, JSON.stringify(state));
} else {
  process.exit(1);
}
`,
  );
  // On Windows, Bun's shell refuses to pass JSON to a .cmd shim, so compile the stub.
  const ompBin = join(binDir, process.platform === "win32" ? "omp.exe" : "omp");
  const build = await Bun.build({ entrypoints: [stubJs], compile: { outfile: ompBin } });
  if (!build.success) throw new AggregateError(build.logs);

  // On Windows, Bun's shell misses runtime changes to process.env.PATH, and in an
  // explicit env it finds commands only through "PATH", not the native "Path".
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const path = env[pathKey] ?? "";
  delete env[pathKey];
  $.env({ ...env, PATH: `${binDir}${delimiter}${path}` });
  return statePath;
}

test("patchAgents enforces omp defaults and merges modelRoles", async () => {
  const statePath = await installOmpStub({
    symbolPreset: "unicode",
    modelRoles: { smol: "radius/deepseek-v4.1-flash-1214" },
  });

  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await patchAgents(whichOf(["omp"]));
    expect(await Bun.file(statePath).json()).toEqual({
      defaultThinkingLevel: "medium",
      symbolPreset: "nerd",
      "theme.light": "light-catppuccin",
      "update.auto": false,
      "composer.shape": "band",
      "advisor.reviewMode": "turn",
      "advisor.reviewInterval": 7,
      "power.sleepPrevention": "off",
      modelRoles: {
        smol: "radius/deepseek-v4.1-flash-1214",
        default: "openai-codex/gpt-6.2-sol",
        slow: "anthropic/claude-fable-5-2",
        advisor: "anthropic/claude-fable-5-2:high",
      },
    });

    log.mockClear();
    await patchAgents(whichOf(["omp"]));
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
}, 30000);

test("formatAgentSummary prints model, effort, modelRoles, and advisor settings", async () => {
  await installOmpStub({});
  const agyPath = join(home, ".gemini/antigravity-cli/settings.json");
  await mkdir(dirname(agyPath), { recursive: true });
  await Bun.write(agyPath, JSON.stringify({ model: "Gemini Neon (High)" }));

  const claudePath = join(home, ".claude/settings.json");
  await mkdir(dirname(claudePath), { recursive: true });
  await Bun.write(claudePath, JSON.stringify({ model: "claude-opus-5-6" }));

  const which = whichOf(["claude", "codex", "pi", "opencode", "omp", "agy"]);
  await patchAgents(which);

  expect(await formatAgentSummary(which)).toBe(
    [
      "Agent settings:",
      "  claude: model=claude-opus-5-6, effort=medium, advisor=fable",
      "  codex: model=gpt-6.2-sol, effort=medium",
      "  pi: model=radius/deepseek-v4.1-flash-1214, effort=medium, advisor=radius/gpt-6.2-sol (effort=high)",
      "  opencode: model=github-copilot/auto",
      "  omp: effort=medium, modelRoles={default=openai-codex/gpt-6.2-sol, slow=anthropic/claude-fable-5-2, advisor=anthropic/claude-fable-5-2:high}",
      "  agy: model=Gemini Neon (Medium)",
    ].join("\n"),
  );
}, 30000);

test("patchAgents creates agy's settings with theme and model defaults and is a no-op on rerun", async () => {
  const path = join(home, ".gemini/antigravity-cli/settings.json");
  const which = whichOf(["agy"]);
  await patchAgents(which);
  expect(await Bun.file(path).json()).toEqual({
    colorScheme: "Catppuccin Latte",
    model: "Gemini Neon (Medium)",
  });

  const before = await Bun.file(path).text();
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await patchAgents(which);
    expect(log).not.toHaveBeenCalled();
    expect(await Bun.file(path).text()).toBe(before);
  } finally {
    log.mockRestore();
  }
});

test("patchAgents switches agy's saved model to its medium effort variant", async () => {
  const path = join(home, ".gemini/antigravity-cli/settings.json");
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

test("patchAgents fills agy's defaults independently and --force leaves local access settings alone", async () => {
  const path = join(home, ".gemini/antigravity-cli/settings.json");
  const which = whichOf(["agy"]);
  const local = {
    allowNonWorkspaceAccess: true,
    permissions: { allow: ["command(bun local-tool.js)"], v2Migrated: true },
    trustedWorkspaces: [home],
  };
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ ...local, model: "Gemini Helium (Medium)" }));
  await patchAgents(which);
  expect(await Bun.file(path).json()).toEqual({
    ...local,
    colorScheme: "Catppuccin Latte",
    model: "Gemini Helium (Medium)",
  });

  await Bun.write(path, JSON.stringify({ ...local, colorScheme: "Dark", model: " " }));
  await patchAgents(which);
  expect(await Bun.file(path).json()).toEqual({
    ...local,
    colorScheme: "Dark",
    model: "Gemini Neon (Medium)",
  });

  await Bun.write(path, JSON.stringify({ ...local, colorScheme: "Dark", model: "Gemini Helium (High)" }));
  await patchAgents(which, { force: true });
  expect(await Bun.file(path).json()).toEqual({
    ...local,
    colorScheme: "Catppuccin Latte",
    model: "Gemini Neon (Medium)",
  });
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

test("patchAgents enforces pi advisor effort to high", async () => {
  const path = join(home, ".pi/agent/advisor.json");
  await mkdir(dirname(path), { recursive: true });

  await Bun.write(path, JSON.stringify({ advisor: "openai/gpt-5", advisorEffort: "medium" }));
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

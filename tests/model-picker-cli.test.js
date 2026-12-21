import { expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeDir } from "./helpers/remove-dir.js";

const OMP_MODELS = ["test/alpha", "test/shared"];
const PI_MODELS = ["test/pi-alpha", "test/shared"];
const CLAUDE_MODELS = ["best", "fable", "opus", "sonnet", "haiku", "opusplan", "default"];
const AGY_RAW_MODELS = [
  "gemini-4-neon-high",
  "gemini-4-neon-low",
  "gemini-4-carbon-medium",
  "gemini-pro-orchestrator",
];
const AGY_MODELS = ["gemini-4-neon", "gemini-4-carbon", "gemini-pro-orchestrator"];
const ALL_MODELS = [
  "omp\ttest/alpha",
  "omp\ttest/shared",
  "pi\ttest/pi-alpha",
  "pi\ttest/shared",
  ...CLAUDE_MODELS.map((model) => `claude\t${model}`),
  ...AGY_MODELS.map((model) => `agy\t${model}`),
];
const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const AGY_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const HOUR_MS = 60 * 60 * 1000;

function shellQuote(value) {
  return process.platform === "win32"
    ? `"${String(value).replaceAll('"', '""')}"`
    : `'${String(value).replaceAll("'", "'\\''")}'`;
}

test("fa lists models, forwards args, and caches per agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fa cli "));
  const suffix = process.platform === "win32" ? ".exe" : "";
  try {
    const compiled = join(dir, `command${suffix}`);
    const build = await Bun.build({
      entrypoints: [fileURLToPath(new URL("./fixtures/model-picker-command.js", import.meta.url))],
      compile: { outfile: compiled },
    });
    expect(build.success).toBe(true);
    for (const name of ["omp", "pi", "claude", "agy", "fzf"]) await copyFile(compiled, join(dir, name + suffix));
    const log = join(dir, "calls.jsonl");
    const env = { ...process.env };
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = dir + delimiter + (env[pathKey] ?? "");
    const stateDir = join(dir, "state");
    // Point HOME at an empty directory so claude's picker catalog is absent and
    // its alias fallback is deterministic regardless of the host.
    const homeDir = join(dir, "home");
    Object.assign(env, {
      HOME: homeDir,
      USERPROFILE: homeDir,
      PICKER_LOG: log,
      XDG_STATE_HOME: stateDir,
      LOCALAPPDATA: stateDir,
      PICKER_MODELS_OMP: JSON.stringify(OMP_MODELS),
      PICKER_MODELS_PI: JSON.stringify(PI_MODELS),
      PICKER_MODELS_AGY: JSON.stringify(AGY_RAW_MODELS),
    });

    const cacheFile = (agent) => join(stateDir, "fa", `${agent}-models.json`);
    const clearCache = () => rm(join(stateDir, "fa"), { recursive: true, force: true });
    const seedCache = (agent, models, ageMs = 0) =>
      Bun.write(cacheFile(agent), JSON.stringify({ updated: Date.now() - ageMs, value: models }));

    const catalogDir = join(homeDir, ".claude", "cache", "model-catalog");
    const clearCatalog = () => rm(catalogDir, { recursive: true, force: true });
    const seedCatalog = (ids) =>
      Bun.write(
        join(catalogDir, "org-cc.json"),
        JSON.stringify({
          fetchedAt: Date.now(),
          catalog: { surface: "cc", config: { models: ids.map((id) => ({ id })) } },
        }),
      );

    const sourcePath = fileURLToPath(new URL("../src/fa.js", import.meta.url));
    const effortBind = (levels) =>
      "--bind=shift-tab:transform-header:" +
      [process.execPath, sourcePath, "--cycle-effort"].map(shellQuote).join(" ");

    const cases = [
      {
        args: [],
        selection: "pi\ttest/pi-alpha",
        listing: ["omp", "pi", "agy"],
        picker: ALL_MODELS,
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "pi", args: ["--model", "test/pi-alpha"] },
      },
      {
        args: ["-a", "omp", "alpha", "--", "run", "hello"],
        selection: "omp\ttest/alpha",
        listing: ["omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "alpha",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha", "run", "hello"] },
      },
      {
        args: ["--agent=pi", "pi", "alpha"],
        selection: "pi\ttest/pi-alpha",
        listing: ["pi"],
        picker: ["pi\ttest/pi-alpha", "pi\ttest/shared"],
        query: "pi alpha",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "pi", args: ["--model", "test/pi-alpha"] },
      },
      {
        args: ["alpha"],
        selection: "omp\ttest/alpha",
        listing: ["omp", "pi", "agy"],
        picker: ALL_MODELS,
        query: "alpha",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
      },
      {
        args: ["-a", "pi", "--", "hello"],
        selection: "pi\ttest/pi-alpha",
        listing: ["pi"],
        picker: ["pi\ttest/pi-alpha", "pi\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "pi", args: ["--model", "test/pi-alpha", "hello"] },
      },
      {
        args: ["-a", "nope"],
        code: 1,
        stderr: "unknown agent",
        listing: [],
        picker: null,
      },
      {
        args: ["-a"],
        code: 1,
        stderr: "requires an agent",
        listing: [],
        picker: null,
      },
      {
        args: ["alpha"],
        selection: "",
        code: 1,
        listing: ["omp", "pi", "agy"],
        picker: ALL_MODELS,
        query: "alpha",
        effortBind: effortBind(EFFORT_LEVELS),
      },
      {
        args: [],
        prep: clearCache,
        selection: "pi\ttest/pi-alpha",
        listing: ["omp", "pi", "agy"],
        picker: ALL_MODELS,
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "pi", args: ["--model", "test/pi-alpha"] },
        expectCache: { omp: OMP_MODELS, pi: PI_MODELS, agy: AGY_MODELS },
      },
      {
        args: [],
        prep: "keep",
        selection: "omp\ttest/shared",
        listing: [],
        picker: ALL_MODELS,
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/shared"] },
      },
      {
        args: ["-r", "alpha"],
        prep: "keep",
        selection: "omp\ttest/alpha",
        listing: ["omp", "pi", "agy"],
        picker: ALL_MODELS,
        query: "alpha",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
      },
      {
        args: ["-a", "omp"],
        prep: () => seedCache("omp", OMP_MODELS, 2 * HOUR_MS),
        selection: "omp\ttest/shared",
        listing: ["omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/shared"] },
        expectCache: { omp: OMP_MODELS },
      },
      {
        args: ["-a", "omp"],
        prep: "keep",
        selection: "omp\ttest/alpha",
        listing: [],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
      },
      {
        args: [],
        prep: async () => {
          await seedCache("omp", OMP_MODELS);
          await seedCache("agy", AGY_MODELS);
          await rm(cacheFile("pi"), { force: true });
        },
        selection: "pi\ttest/pi-alpha",
        listing: ["pi"],
        picker: ALL_MODELS,
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "pi", args: ["--model", "test/pi-alpha"] },
      },
      {
        args: ["-a", "omp"],
        prep: () => Bun.write(cacheFile("omp"), "{ not json"),
        selection: "omp\ttest/alpha",
        listing: ["omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
      },
      {
        args: ["-a", "omp"],
        sequence: { OMP: ["fail", "ok"] },
        selection: "omp\ttest/alpha",
        listing: ["omp", "omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
        expectCache: { omp: OMP_MODELS },
      },
      {
        args: ["-a", "omp"],
        sequence: { OMP: ["empty", "ok"] },
        selection: "omp\ttest/shared",
        listing: ["omp", "omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/shared"] },
        expectCache: { omp: OMP_MODELS },
      },
      {
        args: ["-a", "omp"],
        sequence: { OMP: ["empty"] },
        code: 1,
        stderr: "no models found",
        listing: ["omp", "omp"],
        picker: null,
        expectNoCache: "omp",
      },
      {
        args: ["-a", "omp"],
        sequence: { OMP: ["fail"] },
        code: 1,
        stderr: "models unavailable",
        listing: ["omp", "omp"],
        picker: null,
        expectNoCache: "omp",
      },
      {
        args: ["-a", "omp"],
        prep: () => seedCache("omp", []),
        selection: "omp\ttest/alpha",
        listing: ["omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
        expectCache: { omp: OMP_MODELS },
      },
      {
        args: ["-a", "claude"],
        selection: "claude\topus",
        listing: [],
        picker: CLAUDE_MODELS.map((model) => `claude\t${model}`),
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "claude", args: ["--model", "opus"] },
        expectCache: { claude: CLAUDE_MODELS },
      },
      {
        args: ["-a", "claude", "-r"],
        prep: () => seedCatalog(["claude-opus-5-5", "claude-sonnet-5-5"]),
        selection: "claude\tclaude-sonnet-5-5",
        listing: [],
        picker: ["claude\tclaude-opus-5-5", "claude\tclaude-sonnet-5-5"],
        query: "",
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "claude", args: ["--model", "claude-sonnet-5-5"] },
        expectCache: { claude: ["claude-opus-5-5", "claude-sonnet-5-5"] },
      },
      {
        args: ["-a", "omp"],
        selection: "omp\ttest/alpha",
        listing: ["omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        shiftTabs: 3,
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha", "--thinking", "medium"] },
        expectHeaders: [
          "Effort: [minimal] low medium high xhigh max",
          "Effort: minimal [low] medium high xhigh max",
          "Effort: minimal low [medium] high xhigh max",
        ],
      },
      {
        args: ["-a", "claude"],
        selection: "claude\topus",
        listing: [],
        picker: CLAUDE_MODELS.map((model) => `claude\t${model}`),
        query: "",
        shiftTabs: 3,
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "claude", args: ["--model", "opus", "--effort", "medium"] },
        expectHeaders: [
          "Effort: [minimal] low medium high xhigh max",
          "Effort: minimal [low] medium high xhigh max",
          "Effort: minimal low [medium] high xhigh max",
        ],
      },
      {
        args: ["-a", "omp"],
        selection: "omp\ttest/alpha",
        listing: ["omp"],
        picker: ["omp\ttest/alpha", "omp\ttest/shared"],
        query: "",
        shiftTabs: EFFORT_LEVELS.length + 1,
        effortBind: effortBind(EFFORT_LEVELS),
        expect: { tool: "omp", args: ["--model", "test/alpha"] },
        expectHeaders: [
          "Effort: [minimal] low medium high xhigh max",
          "Effort: minimal [low] medium high xhigh max",
          "Effort: minimal low [medium] high xhigh max",
          "Effort: minimal low medium [high] xhigh max",
          "Effort: minimal low medium high [xhigh] max",
          "Effort: minimal low medium high xhigh [max]",
          "",
        ],
      },
      {
        args: ["-a", "agy", "--", "-p", "hello"],
        selection: "agy\tgemini-4-neon",
        listing: ["agy"],
        picker: AGY_MODELS.map((model) => `agy\t${model}`),
        query: "",
        effortBind: effortBind(AGY_EFFORT_LEVELS),
        expect: { tool: "agy", args: ["--model", "gemini-4-neon", "-p", "hello"] },
        expectCache: { agy: AGY_MODELS },
      },
      {
        args: ["-a", "agy"],
        selection: "agy\tgemini-4-carbon",
        listing: ["agy"],
        picker: AGY_MODELS.map((model) => `agy\t${model}`),
        query: "",
        shiftTabs: 2,
        effortBind: effortBind(AGY_EFFORT_LEVELS),
        expect: { tool: "agy", args: ["--model", "gemini-4-carbon", "--effort", "medium"] },
        expectHeaders: [
          "Effort: [low] medium high xhigh max",
          "Effort: low [medium] high xhigh max",
        ],
      },
      {
        args: ["-a", "agy"],
        sequence: { AGY: ["fail", "ok"] },
        selection: "agy\tgemini-4-neon",
        listing: ["agy", "agy"],
        picker: AGY_MODELS.map((model) => `agy\t${model}`),
        query: "",
        effortBind: effortBind(AGY_EFFORT_LEVELS),
        expect: { tool: "agy", args: ["--model", "gemini-4-neon"] },
        expectCache: { agy: AGY_MODELS },
      },
      {
        args: [],
        selection: "agy\tgemini-4-neon",
        listing: ["omp", "pi", "agy"],
        picker: ALL_MODELS,
        query: "",
        shiftTabs: 3,
        effortBind: effortBind(AGY_EFFORT_LEVELS),
        expect: { tool: "agy", args: ["--model", "gemini-4-neon", "--effort", "high"] },
        expectHeaders: [
          "Effort: [low] medium high xhigh max",
          "Effort: low [medium] high xhigh max",
          "Effort: low medium [high] xhigh max",
        ],
      },
    ];

    for (const scenario of cases) {
      await Bun.write(log, "");
      for (const key of ["OMP", "PI", "AGY"]) {
        delete env[`PICKER_SEQUENCE_${key}`];
        await Bun.write(`${log}.${key}.count`, "0");
      }
      for (const [key, sequence] of Object.entries(scenario.sequence ?? {})) {
        env[`PICKER_SEQUENCE_${key}`] = JSON.stringify(sequence);
      }
      await clearCatalog();
      const prep = scenario.prep ?? clearCache;
      if (prep !== "keep") await prep();
      if ("selection" in scenario) env.PICKER_FZF_SELECTION = scenario.selection;
      else delete env.PICKER_FZF_SELECTION;
      if (scenario.shiftTabs) env.PICKER_FZF_SHIFT_TABS = String(scenario.shiftTabs);
      else delete env.PICKER_FZF_SHIFT_TABS;
      const child = Bun.spawn(
        [
          process.execPath,
          sourcePath,
          ...scenario.args,
        ],
        { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
      const [exitCode, stderr] = await Promise.all([
        child.exited,
        new Response(child.stderr).text(),
      ]);
      const label = `fa ${scenario.args.join(" ")}: ${stderr}`;
      expect(exitCode, label).toBe(scenario.code ?? 0);
      if (scenario.stderr) expect(stderr, label).toContain(scenario.stderr);

      const calls = (await Bun.file(log).text())
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse);
      const listing = calls
        .filter(({ args }) => args?.[0] === "models" || args?.[0] === "--list-models")
        .map(({ tool }) => tool)
        .sort();
      expect(listing, label).toEqual([...scenario.listing].sort());

      for (const [agent, models] of Object.entries(scenario.expectCache ?? {})) {
        const entry = JSON.parse(await Bun.file(cacheFile(agent)).text());
        expect(entry.value, label).toEqual(models);
        expect(Date.now() - entry.updated, label).toBeLessThan(HOUR_MS);
      }
      if (scenario.expectNoCache) {
        expect(await Bun.file(cacheFile(scenario.expectNoCache)).exists(), label).toBe(false);
      }

      const fzf = calls.find(({ tool }) => tool === "fzf");
      if (!scenario.picker) {
        expect(fzf, label).toBeUndefined();
        continue;
      }
      expect(fzf.args, label).toEqual([
        "--no-multi",
        "--ignore-case",
        `--history=${join(stateDir, "fzf", "fa-history")}`,
        ...(scenario.effortBind ? [scenario.effortBind] : []),
        ...(scenario.query ? [`--query=${scenario.query}`, "--select-1", "--exit-0"] : []),
      ]);
      expect(fzf.input, label).toBe(scenario.picker.join("\n") + "\n");
      if (scenario.expectHeaders) {
        const headers = calls.filter(({ tool }) => tool === "effort").map(({ header }) => header);
        expect(headers, label).toEqual(scenario.expectHeaders);
      }
      if (scenario.expect) {
        const last = calls.at(-1);
        expect(last.tool, label).toBe(scenario.expect.tool);
        expect(last.args, label).toEqual(scenario.expect.args);
        if (scenario.expect.config) expect(last.config, label).toEqual(scenario.expect.config);
      }
    }
  } finally {
    await removeDir(dir);
  }
}, 30000);

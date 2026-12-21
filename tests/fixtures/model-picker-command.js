import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const tool = basename(process.execPath).replace(/\.exe$/, "");
const args = process.argv.slice(2);
if (tool !== "fzf") {
  const entry = { tool, args };
  if (process.env.OPENCODE_CONFIG_CONTENT) {
    entry.config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
  }
  appendFileSync(process.env.PICKER_LOG, JSON.stringify(entry) + "\n");
}

if (tool === "fzf") {
  const output = await new Response(Bun.stdin.stream()).text();
  appendFileSync(process.env.PICKER_LOG, JSON.stringify({ tool, args, input: output }) + "\n");
  const cycles = Number(process.env.PICKER_FZF_SHIFT_TABS ?? 0);
  const bind = args.find((arg) => arg.startsWith("--bind=shift-tab:transform-header:"));
  if (cycles > 0 && bind) {
    const command = bind.slice("--bind=shift-tab:transform-header:".length);
    for (let index = 0; index < cycles; index++) {
      // fzf passes the full `/s/c "<command>"` string verbatim to CreateProcess on
      // Windows, so extra argv quoting would make the command fail there.
      const windows = process.platform === "win32";
      const shell = windows ? "cmd" : (process.env.SHELL || "sh");
      const shellArgs = windows ? ["/s/c", `"${command}"`] : ["-c", command];
      const result = Bun.spawnSync([shell, ...shellArgs], {
        stdout: "pipe",
        stderr: "pipe",
        windowsVerbatimArguments: windows,
      });
      appendFileSync(
        process.env.PICKER_LOG,
        JSON.stringify({ tool: "effort", header: result.stdout.toString(), code: result.exitCode }) + "\n",
      );
    }
  }
  if (process.env.PICKER_FZF_SELECTION !== undefined) {
    console.log(process.env.PICKER_FZF_SELECTION);
    process.exit(0);
  }
  const rows = output.split("\n").filter(Boolean);
  if (!rows.length) process.exit(1);
  console.log(rows[0]);
} else if (args[0] === "models" || args[0] === "--list-models") {
  const key = tool.toUpperCase();
  const sequence = JSON.parse(process.env[`PICKER_SEQUENCE_${key}`] ?? "null");
  if (sequence) {
    const counterPath = `${process.env.PICKER_LOG}.${key}.count`;
    let call = 0;
    try {
      call = Number(readFileSync(counterPath, "utf8")) || 0;
    } catch { }
    writeFileSync(counterPath, String(call + 1));
    const outcome = sequence[Math.min(call, sequence.length - 1)];
    if (outcome === "fail") {
      console.error(`${tool} models unavailable`);
      process.exit(1);
    }
    if (outcome === "empty") {
      if (tool === "pi") console.log("provider  model  context  max-out  thinking  images");
      if (tool === "omp") console.log(JSON.stringify({ models: [] }));
      process.exit(0);
    }
  }
  const models = JSON.parse(
    process.env[`PICKER_MODELS_${key}`] ?? process.env.PICKER_MODELS,
  );
  if (tool === "pi") {
    console.log("provider  model  context  max-out  thinking  images");
    for (const model of models) console.log(model.replace("/", "  ") + "  200K  64K  yes  yes");
    console.log("");
  } else if (tool === "omp") {
    const entries = models.map((selector) => {
      const separator = selector.indexOf("/");
      return separator === -1
        ? { id: selector, selector }
        : { provider: selector.slice(0, separator), id: selector.slice(separator + 1), selector };
    });
    console.log(JSON.stringify({ models: entries }));
  } else if (tool === "agy") {
    for (const model of models) console.log(`${model}\tDisplay ${model}`);
  } else {
    console.log(models.join("\n"));
  }
}
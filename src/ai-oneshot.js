#!/usr/bin/env bun
/**
 * One-shot OpenAI chat completion: read user content from stdin, optional system
 * prompt from -s/--system, stream response to stdout.
 *
 * With -f/--file or positional args: read stdin once (or skip on TTY), send, exit.
 * Otherwise: interactive line mode.
 *
 * Positional args are prepended to the user prompt.
 */
import { parseArgs as parseArgsUtil } from "node:util";
import { loadFileContent, prependToInput } from "./lib/ai-input.js";
import { resolveThinking, thinkingHelp } from "./lib/ai-thinking.js";
import { readLines, readStdin } from "./lib/io.js";
import { OpenAI, runOneshot } from "./lib/openai.js";
import { openAIEnvVars, setMiseEnv as writeMiseEnv } from "./lib/mise.js";
import { getOpenAICredentials } from "./lib/secrets.js";

const USAGE = `Usage: ai-oneshot [options] [user prompt...]

Send stdin (or piped input) to OpenAI, stream response to stdout.

Options:
  -f, --file <path>     Prepend file contents to the user message (- for stdin)
  -m, --model <name>    Override OpenAI model
${thinkingHelp("medium")}
  --no-thinking        Alias for --thinking none; conflicts with other efforts
  -s, --system <text>  System prompt (instruction for the model)
  --set-mise-env       Write the effective OpenAI environment variables to mise.local.toml
  -h, --help            Show this help
`;

function parseArgs() {
  const { values, positionals } = parseArgsUtil({
    allowPositionals: true,
    options: {
      file: { type: "string", short: "f" },
      help: { type: "boolean", short: "h" },
      model: { type: "string", short: "m" },
      "no-thinking": { type: "boolean" },
      "set-mise-env": { type: "boolean" },
      thinking: { type: "string" },
      system: { type: "string", short: "s" },
    },
  });
  if (values.help) {
    console.log(USAGE.trim());
    process.exit(0);
  }
  const prefix = positionals.length ? positionals.join(" ") : "";
  return {
    file: values.file ?? null,
    model: values.model ?? null,
    thinking: resolveThinking(values.thinking, "medium", values["no-thinking"]),
    prefix,
    setMiseEnv: values["set-mise-env"],
    systemPrompt: values.system ?? null,
  };
}

async function main() {
  const { file, model: cliModel, thinking, prefix, setMiseEnv, systemPrompt } = parseArgs();
  if (setMiseEnv) {
    await writeMiseEnv(openAIEnvVars(await getOpenAICredentials()));
    return;
  }

  const { apiKey, baseURL, model } = await getOpenAICredentials();
  const selectedModel = cliModel ?? model;
  const client = new OpenAI({ apiKey, baseURL });

  const fileContent = await loadFileContent(file);

  const oneshot = file || prefix;
  if (oneshot) {
    const stdinText = file === "-" || process.stdin.isTTY ? "" : await readStdin();
    const input = prependToInput(prefix, fileContent, stdinText);
    await runOneshot(client, selectedModel, { systemPrompt, input, thinking });
  } else {
    await readLines(async (input) => {
      await runOneshot(client, selectedModel, {
        systemPrompt,
        input,
        thinking,
      });
    });
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});

#!/usr/bin/env bun
/**
 * Set secrets from ev. Run: bun run ev-secrets
 */
import { secrets, } from "bun";
import { SERVICE_NAME, gopass } from "../src/lib/secrets.js";

export async function main(args = Bun.argv.slice(2), { readEntry = gopass, store = secrets } = {}) {
  async function set(name, value) {
    await store.set({ service: SERVICE_NAME, name, value });
  }

  const openaiEntry = args[0] ?? "default"
  const [openai, pushover, flomo, grokbot] = await Promise.all([
    readEntry(`key/openai/${openaiEntry}`),
    readEntry("web/pushover.net/ian"),
    readEntry("web/flomoapp.com/ian"),
    readEntry("key/grok-bot/webhook-inbox"),
  ]);

  await set("openai-api-key", openai.password);
  await set("openai-base-url", openai.fields.get("OPENAI_BASE_URL"));
  await set("openai-model", openai.fields.get("OPENAI_DEFAULT_MODEL"));

  await set("pushover-user-key", pushover.fields.get("key"));
  await set("pushover-agent-token", pushover.fields.get("agent"));
  await set("pushover-personal-token", pushover.fields.get("personal"));
  await set("pushover-desktop-notification-token", pushover.fields.get("desktop-notification"));

  await set("flomo-mcp-token", flomo.fields.get("FLOMO_MCP_TOKEN"));

  await set("grokbot-webhook-url", grokbot.fields.get("webhook_url"));
  await set("grokbot-webhook-token", grokbot.password);
}

if (import.meta.main) main().catch(error => {
  console.error(error.message ?? error);
  process.exitCode = 1;
});

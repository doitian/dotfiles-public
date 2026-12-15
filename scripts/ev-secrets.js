#!/usr/bin/env bun
/**
 * Set secrets from ev. Run: bun run ev-secrets
 * Every gopass entry under key/grok-bot becomes a bot webhook: webhook-inbox is the default,
 * any other entry (e.g. herdr) is stored under its basename as the bot key. Bots that vanish
 * from gopass have their webhook secrets removed, using the index stored in grokbot-bots.
 */
import { secrets, } from "bun";
import { SERVICE_NAME, gopass, gopassList } from "../src/lib/secrets.js";
import {
  BOT_INDEX_SECRET,
  CREDENTIALS_ENTRY,
  GROKBOT_ENTRY_PREFIX,
  botKeyFromEntry,
  secretNamesForBot,
} from "../src/grokbot-send.js";

export async function main(args = Bun.argv.slice(2), {
  listEntries = gopassList,
  readEntry = gopass,
  store = secrets,
} = {}) {
  async function set(name, value) {
    await store.set({ service: SERVICE_NAME, name, value });
  }

  async function remove(name) {
    await store.delete({ service: SERVICE_NAME, name });
  }

  async function readSeededBots() {
    const raw = await store.get({ service: SERVICE_NAME, name: BOT_INDEX_SECRET });
    if (!raw) return [];
    try {
      const keys = JSON.parse(raw);
      return Array.isArray(keys) ? keys : [];
    } catch {
      return [];
    }
  }

  async function readGrokBots() {
    const entries = new Set(await listEntries(GROKBOT_ENTRY_PREFIX));
    entries.add(CREDENTIALS_ENTRY);
    const seen = new Map();
    return await Promise.all([...entries].map(async entry => {
      const key = botKeyFromEntry(entry);
      if (seen.has(key)) {
        throw new Error(`gopass entries ${seen.get(key)} and ${entry} share the bot key ${key}`);
      }
      seen.set(key, entry);
      const { password, fields } = await readEntry(entry);
      const webhookUrl = fields.get("webhook_url");
      if (!webhookUrl || !password) {
        throw new Error(`gopass entry ${entry} needs a webhook_url field and a password token`);
      }
      return { key, webhookUrl, token: password };
    }));
  }

  const openaiEntry = args[0] ?? "default"
  const [openai, pushover, flomo, grokBots, seededBots] = await Promise.all([
    readEntry(`key/openai/${openaiEntry}`),
    readEntry("web/pushover.net/ian"),
    readEntry("web/flomoapp.com/ian"),
    readGrokBots(),
    readSeededBots(),
  ]);

  await set("openai-api-key", openai.password);
  await set("openai-base-url", openai.fields.get("OPENAI_BASE_URL"));
  await set("openai-model", openai.fields.get("OPENAI_DEFAULT_MODEL"));

  await set("pushover-user-key", pushover.fields.get("key"));
  await set("pushover-agent-token", pushover.fields.get("agent"));
  await set("pushover-personal-token", pushover.fields.get("personal"));
  await set("pushover-desktop-notification-token", pushover.fields.get("desktop-notification"));

  await set("flomo-mcp-token", flomo.fields.get("FLOMO_MCP_TOKEN"));

  for (const { key, webhookUrl, token } of grokBots) {
    const names = secretNamesForBot(key);
    await set(names.endpoint, webhookUrl);
    await set(names.token, token);
  }

  const botKeys = grokBots.map(bot => bot.key);
  for (const key of seededBots) {
    if (botKeys.includes(key)) continue;
    const names = secretNamesForBot(key);
    await remove(names.endpoint);
    await remove(names.token);
  }
  await set(BOT_INDEX_SECRET, JSON.stringify(botKeys));
}

if (import.meta.main) main().catch(error => {
  console.error(error.message ?? error);
  process.exitCode = 1;
});

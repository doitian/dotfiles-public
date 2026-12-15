#!/usr/bin/env bun
/**
 * Clear stored credentials by category. No args clears all categories.
 */
import { secrets } from "bun";
import { SERVICE_NAME } from "../src/lib/secrets.js";
import { BOT_INDEX_SECRET, secretNamesForBot } from "../src/grokbot-send.js";

export const CATEGORIES = {
  openai: ["openai-api-key", "openai-base-url", "openai-model"],
  opencode: ["opencode-api-key"],
  pushover: [
    "pushover-user-key",
    "pushover-personal-token",
    "pushover-agent-token",
    "pushover-desktop-notification-token",
  ],
  grokbot: ["grokbot-webhook-url", "grokbot-webhook-token"],
};

export const SECRET_NAMES = Object.values(CATEGORIES).flat();

/** Every bot seeded by ev-secrets, read from the index Bun secrets cannot enumerate itself. */
export async function indexedBotSecrets(store = secrets) {
  const raw = await store.get({ service: SERVICE_NAME, name: BOT_INDEX_SECRET });
  let keys;
  try {
    keys = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(keys)) return [];
  return keys.flatMap(key => {
    const { endpoint, token } = secretNamesForBot(key);
    return [endpoint, token];
  });
}

if (import.meta.main) {
  function usage() {
    process.stderr.write(
      "Usage: bun run clear-secrets [openai|opencode|pushover|grokbot]\n  No args = clear all categories.\n",
    );
    process.exit(1);
  }

  const arg = process.argv[2];
  let names;
  if (arg === undefined) {
    names = SECRET_NAMES;
  } else if (Object.hasOwn(CATEGORIES, arg)) {
    names = CATEGORIES[arg];
  } else {
    usage();
  }
  if (arg === undefined || arg === "grokbot") {
    names = [...new Set([...names, ...await indexedBotSecrets(), BOT_INDEX_SECRET])];
  }

  for (const name of names) {
    const deleted = await secrets.delete({
      service: SERVICE_NAME,
      name,
    });
    console.log(deleted ? `Deleted: ${name}` : `Not found: ${name}`);
  }
}

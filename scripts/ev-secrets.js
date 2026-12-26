#!/usr/bin/env bun
/**
 * Set secrets from ev. Run: bun run ev-secrets
 */
import { SERVICE_NAME, gopass, secretStore } from "../src/lib/secrets.js";

export async function main({
  readEntry = gopass,
  store = secretStore,
} = {}) {
  async function set(name, value) {
    await store.set({ service: SERVICE_NAME, name, value });
  }

  const pushover = await readEntry("web/pushover.net/ian");

  await set("pushover-user-key", pushover.fields.get("key"));
  await set("pushover-agent-token", pushover.fields.get("agent"));
  await set("pushover-personal-token", pushover.fields.get("personal"));
  await set("pushover-desktop-notification-token", pushover.fields.get("desktop-notification"));
}

if (import.meta.main) main().catch(error => {
  console.error(error.message ?? error);
  process.exitCode = 1;
});

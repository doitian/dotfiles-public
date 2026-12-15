import { expect, test } from "bun:test";
import { main } from "../scripts/ev-secrets.js";
import { indexedBotSecrets } from "../scripts/clear-secrets.js";
import { BOT_INDEX_SECRET } from "../src/grokbot-send.js";

function entry(password, fields = {}) {
  return { password, fields: new Map(Object.entries(fields)) };
}

function gopassFixture(extraBots = {}) {
  return {
    "key/openai/default": entry("sk-openai", {
      OPENAI_BASE_URL: "https://api.test/v1",
      OPENAI_DEFAULT_MODEL: "test-model",
    }),
    "web/pushover.net/ian": entry("", {
      key: "user",
      agent: "agent",
      personal: "personal",
      "desktop-notification": "desktop",
    }),
    "web/flomoapp.com/ian": entry("", { FLOMO_MCP_TOKEN: "flomo-token" }),
    "key/grok-bot/webhook-inbox": entry("inbox-token", { webhook_url: "https://inbox.test/webhook" }),
    ...extraBots,
  };
}

function recordingStore(initial = {}) {
  const stored = new Map(Object.entries(initial));
  const deleted = [];
  return {
    stored,
    deleted,
    async get({ name }) {
      return stored.get(name) ?? null;
    },
    async set({ name, value }) {
      stored.set(name, value);
    },
    async delete({ name }) {
      deleted.push(name);
      return stored.delete(name);
    },
  };
}

function fakeGopass(fixture) {
  return {
    listEntries: async prefix =>
      Object.keys(fixture).filter(name => name.startsWith(`${prefix}/`)),
    readEntry: async name => fixture[name],
  };
}

test("ev-secrets seeds every bot webhook under key/grok-bot", async () => {
  const fixture = gopassFixture({
    "key/grok-bot/herdr": entry("herdr-token", { webhook_url: "https://herdr.test/webhook" }),
    "key/grok-bot/scout": entry("scout-token", { webhook_url: "https://scout.test/webhook" }),
  });
  const store = recordingStore();
  await main([], { ...fakeGopass(fixture), store });

  expect(store.stored.get("grokbot-webhook-url")).toBe("https://inbox.test/webhook");
  expect(store.stored.get("grokbot-webhook-token")).toBe("inbox-token");
  expect(store.stored.get("grokbot-herdr-webhook-url")).toBe("https://herdr.test/webhook");
  expect(store.stored.get("grokbot-herdr-webhook-token")).toBe("herdr-token");
  expect(store.stored.get("grokbot-scout-webhook-url")).toBe("https://scout.test/webhook");
  expect(store.stored.get("grokbot-scout-webhook-token")).toBe("scout-token");
});

test("ev-secrets tolerates a missing key/grok-bot prefix but still requires the default entry", async () => {
  const reads = [];
  await main([], {
    listEntries: async () => [],
    readEntry: async name => {
      reads.push(name);
      throw new Error(`gopass: ${name} not found`);
    },
    store: recordingStore(),
  }).catch(() => {});
  expect(reads).toContain("key/grok-bot/webhook-inbox");
});

test("ev-secrets rejects a bot entry without a webhook_url or token", async () => {
  for (const bad of [
    { password: "token", fields: {} },
    { password: "", fields: { webhook_url: "https://bad.test/webhook" } },
  ]) {
    const fixture = gopassFixture({ "key/grok-bot/broken": entry(bad.password, bad.fields) });
    const error = await main([], { ...fakeGopass(fixture), store: recordingStore() })
      .catch(cause => cause);
    expect(error.message).toBe(
      "gopass entry key/grok-bot/broken needs a webhook_url field and a password token",
    );
  }
});

test("ev-secrets uses the requested openai entry", async () => {
  const fixture = {
    ...gopassFixture(),
    "key/openai/work": entry("sk-work", { OPENAI_BASE_URL: "https://work.test/v1" }),
  };
  const store = recordingStore();
  await main(["work"], { ...fakeGopass(fixture), store });

  expect(store.stored.get("openai-api-key")).toBe("sk-work");
  expect(store.stored.get("openai-model")).toBeUndefined();
});

test("ev-secrets records the seeded bot keys and prunes bots removed from gopass", async () => {
  const fixture = gopassFixture({
    "key/grok-bot/herdr": entry("herdr-token", { webhook_url: "https://herdr.test/webhook" }),
  });
  const store = recordingStore({ [BOT_INDEX_SECRET]: JSON.stringify(["webhook-inbox", "gone"]) });
  await main([], { ...fakeGopass(fixture), store });

  expect(JSON.parse(store.stored.get(BOT_INDEX_SECRET)).sort()).toEqual(["herdr", "webhook-inbox"]);
  expect(store.deleted).toEqual(["grokbot-gone-webhook-url", "grokbot-gone-webhook-token"]);
  expect(store.stored.has("grokbot-gone-webhook-token")).toBe(false);
});

test("ev-secrets rejects gopass entries that collapse to the same bot key", async () => {
  const fixture = gopassFixture({
    "key/grok-bot/team-a/herdr": entry("a-token", { webhook_url: "https://a.test/webhook" }),
    "key/grok-bot/team-b/herdr": entry("b-token", { webhook_url: "https://b.test/webhook" }),
  });
  const error = await main([], { ...fakeGopass(fixture), store: recordingStore() })
    .catch(cause => cause);
  expect(error.message).toContain("share the bot key herdr");
});

test("clear-secrets resolves per-bot secrets from the stored index", async () => {
  const store = recordingStore({
    [BOT_INDEX_SECRET]: JSON.stringify(["webhook-inbox", "herdr"]),
  });
  expect(await indexedBotSecrets(store)).toEqual([
    "grokbot-webhook-url",
    "grokbot-webhook-token",
    "grokbot-herdr-webhook-url",
    "grokbot-herdr-webhook-token",
  ]);
});

test("clear-secrets ignores a missing or malformed index", async () => {
  expect(await indexedBotSecrets(recordingStore())).toEqual([]);
  expect(await indexedBotSecrets(recordingStore({ [BOT_INDEX_SECRET]: "not json" }))).toEqual([]);
});

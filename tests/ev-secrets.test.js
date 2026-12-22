import { expect, test } from "bun:test";
import { main } from "../scripts/ev-secrets.js";

function entry(password, fields = {}) {
  return { password, fields: new Map(Object.entries(fields)) };
}

function gopassFixture() {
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
  };
}

function recordingStore(initial = {}) {
  const stored = new Map(Object.entries(initial));
  return {
    stored,
    async get({ name }) {
      return stored.get(name) ?? null;
    },
    async set({ name, value }) {
      stored.set(name, value);
    },
    async delete({ name }) {
      return stored.delete(name);
    },
  };
}

function fakeGopass(fixture) {
  return {
    readEntry: async name => fixture[name],
  };
}

test("ev-secrets seeds the openai and pushover secrets", async () => {
  const store = recordingStore();
  await main([], { ...fakeGopass(gopassFixture()), store });

  expect(store.stored.get("openai-api-key")).toBe("sk-openai");
  expect(store.stored.get("openai-base-url")).toBe("https://api.test/v1");
  expect(store.stored.get("openai-model")).toBe("test-model");
  expect(store.stored.get("pushover-user-key")).toBe("user");
  expect(store.stored.get("pushover-agent-token")).toBe("agent");
  expect(store.stored.get("pushover-personal-token")).toBe("personal");
  expect(store.stored.get("pushover-desktop-notification-token")).toBe("desktop");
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

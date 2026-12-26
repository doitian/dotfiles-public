import { expect, test } from "bun:test";
import { main } from "../scripts/ev-secrets.js";

function entry(password, fields = {}) {
  return { password, fields: new Map(Object.entries(fields)) };
}

function gopassFixture() {
  return {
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

test("ev-secrets seeds the pushover secrets", async () => {
  const store = recordingStore();
  await main({ ...fakeGopass(gopassFixture()), store });

  expect(store.stored.get("pushover-user-key")).toBe("user");
  expect(store.stored.get("pushover-agent-token")).toBe("agent");
  expect(store.stored.get("pushover-personal-token")).toBe("personal");
  expect(store.stored.get("pushover-desktop-notification-token")).toBe("desktop");
});

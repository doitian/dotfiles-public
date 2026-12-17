import { expect, test } from "bun:test";
import {
  ENDPOINT_SECRET,
  TOKEN_SECRET,
  botKeyFromEntry,
  getCredentials,
  run,
  secretNamesForBot,
  send,
} from "../src/grokbot-send.js";

const credentials = { endpoint: "https://example.test/webhook", token: "test-key" };

function recordingFetch(response = new Response("{}")) {
  const calls = [];
  const fetchImpl = async (...args) => {
    calls.push(args);
    return response;
  };
  return { calls, fetchImpl };
}

function memoryStore(values = {}) {
  const stored = new Map(Object.entries(values));
  return {
    stored,
    async get({ name }) {
      return stored.get(name);
    },
    async set({ name, value }) {
      stored.set(name, value);
    },
  };
}

function storedCredentials() {
  return memoryStore({
    [ENDPOINT_SECRET]: " https://example.test/stored ",
    [TOKEN_SECRET]: " stored-key \n",
  });
}

test("send posts the webhook payload with bearer authentication", async () => {
  const { calls, fetchImpl } = recordingFetch();
  const payload = { from: "someone", to: ["Scout", "Harbor"], message: "Hello 世界" };
  await send(payload, credentials, fetchImpl);
  expect(calls).toHaveLength(1);
  const [url, options] = calls[0];
  expect(url).toBe(credentials.endpoint);
  expect(options.method).toBe("POST");
  expect(options.headers).toEqual({
    Authorization: "Bearer test-key",
    "Content-Type": "application/json",
  });
  expect(JSON.parse(options.body)).toEqual(payload);
});

test("send includes HTTP errors without exposing the sender key", async () => {
  const { fetchImpl } = recordingFetch(new Response("bad payload", { status: 400 }));
  await expect(send({ from: "a", to: ["Scout"], message: "hi" }, credentials, fetchImpl))
    .rejects.toThrow("Grok Bot webhook error: 400 bad payload");
});

test("getCredentials reads both values from Bun secrets", async () => {
  expect(await getCredentials({}, { isTTY: false, store: storedCredentials() })).toEqual({
    endpoint: "https://example.test/stored",
    token: "stored-key",
  });
});

test("getCredentials prefers the environment over Bun secrets", async () => {
  let reads = 0;
  const store = memoryStore();
  const counted = {
    async get(args) {
      reads++;
      return store.get(args);
    },
  };
  expect(await getCredentials({
    GROK_BOT_WEBHOOK_URL: " https://example.test/env ",
    GROK_BOT_WEBHOOK_TOKEN: "env-key",
  }, { isTTY: false, store: counted })).toEqual({
    endpoint: "https://example.test/env",
    token: "env-key",
  });
  expect(reads).toBe(0);
});

test("getCredentials accepts GROK_BOT_WEBHOOK_ENDPOINT as an alias", async () => {
  expect(await getCredentials({
    GROK_BOT_WEBHOOK_ENDPOINT: "https://example.test/alias",
    GROK_BOT_WEBHOOK_TOKEN: "env-key",
  }, { isTTY: false, store: memoryStore() })).toEqual({
    endpoint: "https://example.test/alias",
    token: "env-key",
  });
});

test("getCredentials reports a missing secret and how to seed it", async () => {
  const error = await getCredentials({}, { isTTY: false, store: memoryStore() })
    .catch(cause => cause);
  expect(error.message).toContain(`Missing secret "${ENDPOINT_SECRET}"`);
  expect(error.message).toContain("bun run ev-secrets");
});

test("getCredentials prompts for each missing secret in order", async () => {
  const store = memoryStore();
  const prompts = [];
  const result = await getCredentials({}, {
    isTTY: true,
    store,
    ask: async question => {
      prompts.push(question);
      return `value-${prompts.length}`;
    },
  });
  expect(prompts).toEqual([
    `Enter value for ${ENDPOINT_SECRET}: `,
    `Enter value for ${TOKEN_SECRET}: `,
  ]);
  expect(result).toEqual({ endpoint: "value-1", token: "value-2" });
});

test("run supports comma-separated recipients and stored credentials", async () => {
  const { calls, fetchImpl } = recordingFetch();
  await run(["--from", "someone", "--to", "Scout, Harbor", "hello", "world"], {
    env: {},
    fetchImpl,
    secretOptions: { isTTY: false, store: storedCredentials() },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(JSON.parse(calls[0][1].body)).toEqual({
    from: "someone",
    to: ["Scout", "Harbor"],
    message: "hello world",
  });
});

test("run supports repeated recipients, stdin, and the default sender", async () => {
  const { calls, fetchImpl } = recordingFetch();
  await run(["-t", "Scout", "--to", "Harbor"], {
    env: {
      GROK_BOT_FROM: "queue",
      GROK_BOT_WEBHOOK_URL: credentials.endpoint,
      GROK_BOT_WEBHOOK_TOKEN: credentials.token,
    },
    fetchImpl,
    secretOptions: { isTTY: false, store: memoryStore() },
    readInput: async () => "line one\nline two\n",
  });
  expect(JSON.parse(calls[0][1].body)).toEqual({
    from: "queue",
    to: ["Scout", "Harbor"],
    message: "line one\nline two",
  });
});

test("run allows the recipient to be omitted", async () => {
  const { calls, fetchImpl } = recordingFetch();
  await run(["hello", "world"], {
    env: {
      GROK_BOT_FROM: "queue",
      GROK_BOT_WEBHOOK_URL: credentials.endpoint,
      GROK_BOT_WEBHOOK_TOKEN: credentials.token,
    },
    fetchImpl,
    secretOptions: { isTTY: false, store: memoryStore() },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(JSON.parse(calls[0][1].body)).toEqual({
    from: "queue",
    to: [],
    message: "hello world",
  });
});

test("run rejects an empty message before resolving credentials", async () => {
  await expect(run([], {
    env: {},
    secretOptions: { isTTY: false, store: memoryStore() },
    readInput: async () => " \n",
  })).rejects.toThrow("Message is empty");
});

test("secretNamesForBot keeps the default names and keys other bots by basename", () => {
  expect(secretNamesForBot()).toEqual({ endpoint: ENDPOINT_SECRET, token: TOKEN_SECRET });
  expect(secretNamesForBot("herdr")).toEqual({
    endpoint: "grokbot-herdr-webhook-url",
    token: "grokbot-herdr-webhook-token",
  });
  expect(botKeyFromEntry("key/grok-bot/herdr")).toBe("herdr");
});

test("bot keys are case-insensitive so seeded and looked-up names always agree", () => {
  expect(botKeyFromEntry("key/grok-bot/Herdr")).toBe("herdr");
  expect(secretNamesForBot("Herdr")).toEqual(secretNamesForBot("herdr"));
  expect(secretNamesForBot("WEBHOOK-INBOX")).toEqual(secretNamesForBot());
});

test("run sends a recipient with its own secrets directly to that bot", async () => {
  const { calls, fetchImpl } = recordingFetch();
  const store = memoryStore({
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
    "grokbot-herdr-webhook-token": "herdr-key",
  });
  await run(["-t", "Herdr", "hello"], {
    env: { GROK_BOT_FROM: "queue" },
    fetchImpl,
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toBe("https://herdr.test/webhook");
  expect(calls[0][1].headers.Authorization).toBe("Bearer herdr-key");
  expect(JSON.parse(calls[0][1].body)).toEqual({ from: "queue", to: ["Herdr"], message: "hello" });
});

test("run falls back to the default inbox for a recipient without its own secrets", async () => {
  const { calls, fetchImpl } = recordingFetch();
  await run(["-t", "Herdr", "hello"], {
    env: { GROK_BOT_FROM: "queue" },
    fetchImpl,
    secretOptions: { isTTY: false, store: storedCredentials() },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toBe("https://example.test/stored");
  expect(JSON.parse(calls[0][1].body).to).toEqual(["Herdr"]);
});

test("run splits mixed recipients across direct bot webhooks and the default inbox", async () => {
  const { calls, fetchImpl } = recordingFetch();
  const store = memoryStore({
    [ENDPOINT_SECRET]: "https://example.test/stored",
    [TOKEN_SECRET]: "stored-key",
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
    "grokbot-herdr-webhook-token": "herdr-key",
  });
  await run(["-t", "Harbor,Herdr", "--to", "Scout", "hello"], {
    env: { GROK_BOT_FROM: "queue" },
    fetchImpl,
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(calls.map(call => [call[0], JSON.parse(call[1].body).to])).toEqual([
    ["https://example.test/stored", ["Harbor", "Scout"]],
    ["https://herdr.test/webhook", ["Herdr"]],
  ]);
});

test("run ignores a partially configured bot webhook", async () => {
  const { calls, fetchImpl } = recordingFetch();
  const store = memoryStore({
    [ENDPOINT_SECRET]: "https://example.test/stored",
    [TOKEN_SECRET]: "stored-key",
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
  });
  await run(["-t", "Herdr", "hello"], {
    env: {},
    fetchImpl,
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(calls[0][0]).toBe("https://example.test/stored");
});

test("run sends directly without resolving default credentials that are absent", async () => {
  const { calls, fetchImpl } = recordingFetch();
  const store = memoryStore({
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
    "grokbot-herdr-webhook-token": "herdr-key",
  });
  await run(["-t", "herdr", "hello"], {
    env: {},
    fetchImpl,
    secretOptions: {
      isTTY: true,
      store,
      ask: async () => { throw new Error("no prompt expected"); },
    },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toBe("https://herdr.test/webhook");
});

test("run attempts every route and reports each failure by recipient", async () => {
  const store = memoryStore({
    [ENDPOINT_SECRET]: "https://example.test/stored",
    [TOKEN_SECRET]: "stored-key",
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
    "grokbot-herdr-webhook-token": "herdr-key",
  });
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    if (url === "https://herdr.test/webhook") throw new Error("connection refused");
    return new Response("{}");
  };
  const error = await run(["-t", "Harbor,Herdr", "hello"], {
    env: {},
    fetchImpl,
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
  }).catch(cause => cause);
  expect(urls).toEqual(["https://example.test/stored", "https://herdr.test/webhook"]);
  expect(error.message).toBe("already sent to Harbor\nHerdr: connection refused");
});

test("run still delivers direct routes when the default inbox is unconfigured", async () => {
  const { calls, fetchImpl } = recordingFetch();
  const store = memoryStore({
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
    "grokbot-herdr-webhook-token": "herdr-key",
  });
  const error = await run(["-t", "Harbor,Herdr", "hello"], {
    env: {},
    fetchImpl,
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
  }).catch(cause => cause);
  expect(calls.map(call => call[0])).toEqual(["https://herdr.test/webhook"]);
  expect(error.message).toContain("already sent to Herdr");
  expect(error.message).toContain("Harbor: Missing secret");
});

test("run surfaces secret store failures instead of quietly using the default inbox", async () => {
  const store = {
    async get() {
      throw new Error("keychain locked");
    },
  };
  const error = await run(["-t", "Herdr", "hello"], {
    env: {},
    fetchImpl: recordingFetch().fetchImpl,
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
  }).catch(cause => cause);
  expect(error.message).toBe("keychain locked");
});

import { envNamesForBot, parseArgs } from "../src/grokbot-send.js";

test("parseArgs supports --set-mise-env with optional bot key", () => {
  expect(parseArgs(["--set-mise-env"])).toMatchObject({ setMiseEnv: "webhook-inbox" });
  expect(parseArgs(["--set-mise-env", "herdr"])).toMatchObject({ setMiseEnv: "herdr" });
  expect(parseArgs(["--set-mise-env=herdr"])).toMatchObject({ setMiseEnv: "herdr" });
});

test("envNamesForBot keeps default names and keys other bots by name", () => {
  expect(envNamesForBot()).toEqual({
    endpoints: ["GROK_BOT_WEBHOOK_URL", "GROK_BOT_WEBHOOK_ENDPOINT"],
    token: "GROK_BOT_WEBHOOK_TOKEN",
  });
  expect(envNamesForBot("herdr")).toEqual({
    endpoints: ["GROK_BOT_HERDR_WEBHOOK_URL", "GROK_BOT_HERDR_WEBHOOK_ENDPOINT"],
    token: "GROK_BOT_HERDR_WEBHOOK_TOKEN",
  });
});

test("run --set-mise-env defaults to webhook-inbox and writes mise env", async () => {
  const calls = [];
  await run(["--set-mise-env"], {
    env: {},
    secretOptions: { isTTY: false, store: storedCredentials() },
    readInput: async () => { throw new Error("stdin should not be read"); },
    miseSet: async vars => { calls.push(vars); },
  });
  expect(calls).toEqual([{
    GROK_BOT_WEBHOOK_URL: "https://example.test/stored",
    GROK_BOT_WEBHOOK_TOKEN: "stored-key",
  }]);
});

test("run --set-mise-env selects a named bot", async () => {
  const calls = [];
  const store = memoryStore({
    "grokbot-herdr-webhook-url": "https://herdr.test/webhook",
    "grokbot-herdr-webhook-token": "herdr-key",
  });
  await run(["--set-mise-env", "herdr"], {
    env: {},
    secretOptions: { isTTY: false, store },
    readInput: async () => { throw new Error("stdin should not be read"); },
    miseSet: async vars => { calls.push(vars); },
  });
  expect(calls).toEqual([{
    GROK_BOT_HERDR_WEBHOOK_URL: "https://herdr.test/webhook",
    GROK_BOT_HERDR_WEBHOOK_TOKEN: "herdr-key",
  }]);
});

test("run sends a named bot directly from its environment without reading secrets", async () => {
  const { calls, fetchImpl } = recordingFetch();
  await run(["-t", "Herdr", "hello"], {
    env: {
      GROK_BOT_FROM: "queue",
      GROK_BOT_HERDR_WEBHOOK_URL: "https://herdr.test/env",
      GROK_BOT_HERDR_WEBHOOK_TOKEN: "env-key",
    },
    fetchImpl,
    secretOptions: { isTTY: false, store: { async get() { throw new Error("keystore read"); } } },
    readInput: async () => { throw new Error("stdin should not be read"); },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toBe("https://herdr.test/env");
  expect(calls[0][1].headers.Authorization).toBe("Bearer env-key");
});

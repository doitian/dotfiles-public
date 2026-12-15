import { expect, test } from "bun:test";
import {
  ENDPOINT_SECRET,
  TOKEN_SECRET,
  getCredentials,
  run,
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

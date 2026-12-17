import { afterEach, expect, spyOn, test } from "bun:test";
import { send } from "../src/lib/pushover.js";

const credentials = { userKey: "test-user", appToken: "test-token" };
let fetchSpy;

afterEach(() => {
  fetchSpy?.mockRestore();
});

test("send posts credentials and correctly encodes message fields", async () => {
  fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  const fields = { message: "Hello & 世界 + friends", title: "Test", priority: "1" };
  await send(fields, credentials);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const [url, options] = fetchSpy.mock.calls[0];
  expect(url).toBe("https://api.pushover.net/1/messages.json");
  expect(options.method).toBe("POST");
  expect(options.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
  expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({
    user: "test-user",
    token: "test-token",
    ...fields,
  });
});

test("send includes the status and response body in API errors", async () => {
  fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("invalid token", { status: 400 }),
  );
  await expect(send({ message: "test" }, credentials)).rejects.toThrow(
    "Pushover API error: 400 invalid token",
  );
});

test("send propagates network failures", async () => {
  fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("connection failed"));
  await expect(send({ message: "test" }, credentials)).rejects.toThrow("connection failed");
});

import { parseArgs as parseSendArgs, run as runSend, USAGE as SEND_USAGE } from "../src/pushover-send.js";
import {
  parseArgs as parseExecArgs,
  run as runExec,
  USAGE as EXEC_USAGE,
} from "../src/pushover-exec.js";

test("pushover-send and pushover-exec support --help", async () => {
  expect(parseSendArgs(["--help"])).toEqual({ help: true });
  expect(parseExecArgs(["-h"])).toEqual({ help: true });
  const sendOutput = { value: "", write(text) { this.value += text; } };
  const execOutput = { value: "", write(text) { this.value += text; } };
  await runSend(["--help"], { output: sendOutput });
  await runExec(["--help"], { output: execOutput });
  expect(sendOutput.value).toBe(SEND_USAGE);
  expect(execOutput.value).toBe(EXEC_USAGE);
  expect(SEND_USAGE).toContain("--set-mise-env");
  expect(EXEC_USAGE).toContain("--set-mise-env");
});

test("pushover-send --set-mise-env defaults to the agent app", async () => {
  const calls = [];
  await runSend(["--set-mise-env"], {
    env: { PUSHOVER_USER_KEY: "user", PUSHOVER_AGENT_TOKEN: "agent-token" },
    secretOptions: { isTTY: false, store: { async get() { throw new Error("keystore read"); } } },
    miseSet: async vars => { calls.push(vars); },
  });
  expect(calls).toEqual([{ PUSHOVER_USER_KEY: "user", PUSHOVER_AGENT_TOKEN: "agent-token" }]);
});

test("pushover-send --set-mise-env selects an application", async () => {
  const calls = [];
  await runSend(["--set-mise-env=personal"], {
    env: { PUSHOVER_USER_KEY: "user", PUSHOVER_PERSONAL_TOKEN: "personal-token" },
    secretOptions: { isTTY: false, store: { async get() { throw new Error("keystore read"); } } },
    miseSet: async vars => { calls.push(vars); },
  });
  expect(calls).toEqual([{ PUSHOVER_USER_KEY: "user", PUSHOVER_PERSONAL_TOKEN: "personal-token" }]);
});

test("pushover-exec --set-mise-env selects an application in mise", async () => {
  const calls = [];
  await runExec(["--set-mise-env", "personal"], {
    env: { PUSHOVER_USER_KEY: "user", PUSHOVER_PERSONAL_TOKEN: "personal-token" },
    secretOptions: { isTTY: false, store: { async get() { throw new Error("keystore read"); } } },
    miseSet: async vars => { calls.push(vars); },
  });
  expect(calls).toEqual([{ PUSHOVER_USER_KEY: "user", PUSHOVER_PERSONAL_TOKEN: "personal-token" }]);
});

test("pushover commands use the agent app credentials by default", async () => {
  const creds = [];
  await runSend(["hello"], {
    env: { PUSHOVER_USER_KEY: "user", PUSHOVER_AGENT_TOKEN: "agent-token" },
    secretOptions: { isTTY: false, store: { async get() { throw new Error("keystore read"); } } },
    sendImpl: async (form, credentials) => { creds.push({ form, credentials }); },
  });
  await runExec(["true"], {
    env: { PUSHOVER_USER_KEY: "user", PUSHOVER_AGENT_TOKEN: "agent-token" },
    secretOptions: { isTTY: false, store: { async get() { throw new Error("keystore read"); } } },
    runCommandImpl: async () => 0,
    sendImpl: async (form, credentials) => { creds.push({ form, credentials }); },
  });
  expect(creds.map(entry => entry.credentials)).toEqual([
    { userKey: "user", appToken: "agent-token" },
    { userKey: "user", appToken: "agent-token" },
  ]);
});

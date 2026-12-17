import { expect, test } from "bun:test";
import { createKeychainStore } from "../src/lib/keychain.js";

const item = { service: "test.service", name: "token" };

function fakeSecurity(results = {}) {
  const calls = [];
  const run = async (args, input) => {
    calls.push({ args, input });
    return { exitCode: 0, stderr: "", ...results[args[0]] };
  };
  return { calls, run };
}

const noLegacy = { get: async () => { throw new Error("unexpected legacy read"); } };

function storeReading(result, legacy = noLegacy) {
  return createKeychainStore({ run: fakeSecurity({ "find-generic-password": result }).run, legacy });
}

test("get parses the plain and hex forms security prints", async () => {
  for (const [line, value] of [
    ['password: "sk-plain"', "sk-plain"],
    ['password: "68c3a96c"', "68c3a96c"],
    ['password: "a "quoted" b"', 'a "quoted" b'],
    ['password: 0x68C3A96C6C6F  "h\\303\\251llo"', "héllo"],
    ['password: 0x610A62  "a\\012b"', "a\nb"],
    ["password: ", ""],
  ]) {
    expect(await storeReading({ stderr: `${line}\n` }).get(item)).toBe(value);
  }
});

test("get returns null for a missing item", async () => {
  expect(await storeReading({ exitCode: 44 }).get(item)).toBeNull();
});

test("get falls back to Bun.secrets for items it may not read", async () => {
  const legacy = { get: async options => `${options.service}/${options.name}` };
  expect(await storeReading({ exitCode: 36 }, legacy).get(item)).toBe("test.service/token");
});

test("get explains how to recover when the fallback is denied too", async () => {
  const cause = new Error("User interaction is not allowed.");
  const legacy = { get: async () => { throw cause; } };
  const error = await storeReading({ exitCode: 36 }, legacy).get(item).catch(e => e);
  expect(error.message).toContain("security unlock-keychain");
  expect(error.message).toContain("bun run ev-secrets");
  expect(error.cause).toBe(cause);
});

test("get reports other failures without falling back", async () => {
  await expect(storeReading({ exitCode: 1 }).get(item)).rejects.toThrow("security exited with 1");
});

test("set recreates the item and keeps the value out of argv", async () => {
  const { calls, run } = fakeSecurity({ "delete-generic-password": { exitCode: 44 } });
  await createKeychainStore({ run }).set({ service: "s", name: 'we"ird\\', value: "sécret" });
  expect(calls.map(call => call.args)).toEqual([
    ["delete-generic-password", "-s", "s", "-a", 'we"ird\\'],
    ["-i"],
  ]);
  const hex = Buffer.from("sécret").toString("hex");
  expect(calls[1].input).toBe(`add-generic-password -s "s" -a "we\\"ird\\\\" -X ${hex}\n`);
});

test("set leaves the old item alone when the new one cannot be stored", async () => {
  for (const bad of [{ value: undefined }, { value: "x".repeat(2000) }, { name: "a\nb", value: "x" }]) {
    const { calls, run } = fakeSecurity();
    await expect(createKeychainStore({ run }).set({ ...item, ...bad })).rejects.toThrow();
    expect(calls).toEqual([]);
  }
});

test("set with an empty value deletes the item, like Bun.secrets", async () => {
  const { calls, run } = fakeSecurity();
  await createKeychainStore({ run }).set({ ...item, value: "" });
  expect(calls.map(call => call.args[0])).toEqual(["delete-generic-password"]);
});

test("set and delete report failures", async () => {
  const failingAdd = createKeychainStore({ run: fakeSecurity({ "-i": { exitCode: 45 } }).run });
  await expect(failingAdd.set({ ...item, value: "x" })).rejects.toThrow("security exited with 45");
  const failingDelete = createKeychainStore({ run: fakeSecurity({ "delete-generic-password": { exitCode: 1 } }).run });
  await expect(failingDelete.delete(item)).rejects.toThrow("security exited with 1");
});

test("delete tells whether the item existed", async () => {
  expect(await createKeychainStore({ run: fakeSecurity().run }).delete(item)).toBe(true);
  const missing = fakeSecurity({ "delete-generic-password": { exitCode: 44 } });
  expect(await createKeychainStore({ run: missing.run }).delete(item)).toBe(false);
});

/**
 * macOS secret store with the Bun.secrets interface, backed by /usr/bin/security.
 *
 * A keychain item is readable without a prompt only by the code hashes recorded when it was
 * created. `bun run build` and every bun upgrade change those hashes, and sessions started over
 * SSH cannot show the prompt, so Bun.secrets fails there with -25308. Items created by
 * `security` stay readable through `security`, whose Apple signature does not change.
 */
import { $, secrets } from "bun";

const SECURITY = "/usr/bin/security";
const NOT_FOUND = 44;
const INTERACTION_NOT_ALLOWED = 36;
/** `security -i` cuts longer lines, stores the partial value and runs the rest as a command. */
const MAX_COMMAND_BYTES = 4000;

async function runSecurity(args, input = "") {
  const { exitCode, stderr } = await $`${SECURITY} ${args} < ${Buffer.from(input)}`.quiet().nothrow();
  return { exitCode, stderr: stderr.toString() };
}

function quoteArgument(value) {
  if (/[\r\n\0]/.test(value)) throw new Error(`Invalid keychain item name: ${JSON.stringify(value)}`);
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

/** Parse `find-generic-password -g`, which prints hex whenever the plain form would be ambiguous. */
function parsePassword(output) {
  const line = output.split("\n").find(text => text.startsWith("password: "));
  if (line === undefined) throw new Error("Could not parse the keychain item");
  const hex = line.match(/^password: 0x([0-9A-F]+)/);
  if (hex) return Buffer.from(hex[1], "hex").toString();
  return line.match(/^password: "(.*)"$/)?.[1] ?? "";
}

function failure(action, name, { exitCode }) {
  return new Error(`Could not ${action} keychain item "${name}" (security exited with ${exitCode})`);
}

/**
 * @param {{ run?: typeof runSecurity, legacy?: { get: Function } }} [options]
 *   `legacy` reads items created before this store, which only the bun that wrote them can open.
 */
export function createKeychainStore({ run = runSecurity, legacy = secrets } = {}) {
  async function remove({ service, name }) {
    const result = await run(["delete-generic-password", "-s", service, "-a", name]);
    if (result.exitCode === NOT_FOUND) return false;
    if (result.exitCode !== 0) throw failure("delete", name, result);
    return true;
  }

  return {
    async get({ service, name }) {
      const result = await run(["find-generic-password", "-s", service, "-a", name, "-g"]);
      if (result.exitCode === 0) return parsePassword(result.stderr);
      if (result.exitCode === NOT_FOUND) return null;
      if (result.exitCode !== INTERACTION_NOT_ALLOWED) throw failure("read", name, result);
      try {
        return await legacy.get({ service, name });
      } catch (cause) {
        throw new Error(
          `macOS refused access to keychain item "${name}". Unlock the keychain with `
          + "`security unlock-keychain`, or if it is unlocked, recreate the item with "
          + "`bun run ev-secrets` or `bun run set-secret`.",
          { cause },
        );
      }
    },

    async set({ service, name, value }) {
      if (typeof value !== "string") throw new TypeError(`Expected a string value for "${name}"`);
      if (value === "") {
        await remove({ service, name });
        return;
      }
      // Hex on stdin keeps the value out of argv and needs no quoting.
      const command = `add-generic-password -s ${quoteArgument(service)} -a ${quoteArgument(name)}`
        + ` -X ${Buffer.from(value).toString("hex")}\n`;
      if (Buffer.byteLength(command) > MAX_COMMAND_BYTES) {
        throw new Error(`Value for "${name}" is too long to store in the keychain`);
      }
      // Updating in place (-U) keeps the old access list, leaving an item nobody can read.
      await remove({ service, name });
      const result = await run(["-i"], command);
      if (result.exitCode !== 0) throw failure("store", name, result);
    },

    delete: remove,
  };
}

import { $ } from "bun";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// Temporary: shows how Bun's shell resolves a command on Windows.
test("diag", async () => {
  const dir = await mkdtemp(join(tmpdir(), "diag-"));
  const saved = process.env.PATH;
  const js = join(dir, "s.js");
  await Bun.write(js, "console.log(JSON.stringify(process.argv.slice(2)))");
  await Bun.write(join(dir, "stubcmd.cmd"), `@"${process.execPath}" "${js}" %*\r\n`);
  const built = await Bun.build({ entrypoints: [js], compile: { outfile: join(dir, "stubexe.exe") } });
  console.error("DIAG build", built.success, "keys", Object.keys(process.env).filter((k) => /^path$/i.test(k)));
  process.env.PATH = dir + delimiter + saved;
  const json = JSON.stringify({ a: "b c", d: "e/f:high" });
  const show = async (label) => {
    for (const c of ["stubcmd", "stubexe"]) {
      const r = await $`${c} set ${json}`.quiet().nothrow();
      console.error("DIAG", label, c, "which", !!Bun.which(c), "code", r.exitCode, r.stdout.toString().trim(), r.stderr.toString().trim());
    }
  };
  await show("mutated");
  $.env({ ...process.env });
  await show("spread");
  const { Path: _a, PATH: _b, ...rest } = process.env;
  $.env({ ...rest, PATH: dir + delimiter + saved });
  await show("normalised");
  $.env();
  await show("reset");
  process.env.PATH = saved;
  await rm(dir, { recursive: true, force: true });
}, 60000);

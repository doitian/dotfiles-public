import { appendFileSync } from "node:fs";
import { basename } from "node:path";

const tool = basename(process.execPath).replace(/\.exe$/, "");
const args = process.argv.slice(2);

if (tool === "hc") {
  appendFileSync(process.env.CAPTURE, `CALL\n${args.join(" ")}\n`);
  if (process.env.HC_FAIL) process.exit(1);
  console.log(JSON.stringify({ address: "t9" }));
} else if (tool === "gh") {
  console.log(JSON.stringify({ number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN", headRefOid: "abcdef1234567890" }));
} else {
  process.exit(1);
}

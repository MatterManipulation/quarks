// Checks every pin of marketplace.json as the publish does, with no key and
// no bucket: the commit is on its repository's default branch, its tree is
// the pin's, its quark.json names the pin's kit, Matter would take its files,
// and its archive unpacks to the pin's tree. Run on every pull request.

import { readFileSync } from "node:fs";
import { checkList } from "./publish.ts";

try {
  const { checked } = await checkList(readFileSync("marketplace.json", "utf8"), undefined, (line) =>
    process.stdout.write(`${line}\n`),
  );
  process.stdout.write(`Every pin checks: ${checked.length}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

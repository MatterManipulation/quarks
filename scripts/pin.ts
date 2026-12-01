// Prints the pin of a repository at a ref, for the person moving an entry of
// marketplace.json: `node scripts/pin.ts <Git URL> [branch, tag or commit]`,
// its default branch when no ref is given.

import { pinAt } from "./publish.ts";

const [url, ref] = process.argv.slice(2);
if (!url) {
  process.stderr.write("Usage: node scripts/pin.ts <Git URL> [branch, tag or commit]\n");
  process.exitCode = 2;
} else {
  try {
    process.stdout.write(`${JSON.stringify(await pinAt(url, ref), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

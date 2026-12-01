// Publishes Matter's official marketplace from this checkout: run by the
// Publish workflow on a merge to main, or by hand with the same variables.
//
//   MARKETPLACE_SIGNING_KEY     the private key of marketplace-1, in PEM
//   R2_ACCOUNT_ID               the Cloudflare account the bucket is in
//   R2_ACCESS_KEY_ID            a token that may write the marketplace's bucket alone
//   R2_SECRET_ACCESS_KEY
//   R2_BUCKET                   matter-marketplace unless given
//   MARKETPLACE_SITE            https://mattermanipulation.com unless given

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Refused } from "./listing.ts";
import { publish } from "./publish.ts";
import { reachSite } from "./site.ts";
import { r2Storage } from "./storage.ts";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Refused(`${name} isn't set`);
  return value;
};

/** How long one git command may take. */
const GIT_MS = 120_000;

/** What git says, with none of the publish's secrets in its environment. */
const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf8",
    timeout: GIT_MS,
    env: { PATH: process.env.PATH ?? "", GIT_TERMINAL_PROMPT: "0" },
  }).trim();

/** The commit `main` is at on the repository now. */
const mainTip = () => git("ls-remote", "--", "origin", "refs/heads/main").split("\t")[0];

try {
  // Only main's newest list is signed: a run of an older commit, started
  // again, would publish what has since been replaced.
  const head = git("rev-parse", "HEAD");
  const main = mainTip();
  if (head !== main)
    throw new Refused(
      `This checkout is at ${head}, and main is at ${main}: only main's tip is published`,
    );
  const storage = r2Storage({
    accountId: required("R2_ACCOUNT_ID"),
    bucket: process.env.R2_BUCKET ?? "matter-marketplace",
    accessKeyId: required("R2_ACCESS_KEY_ID"),
    secretAccessKey: required("R2_SECRET_ACCESS_KEY"),
  });
  await publish({
    list: readFileSync("marketplace.json", "utf8"),
    listCommit: head,
    site: process.env.MARKETPLACE_SITE ?? "https://mattermanipulation.com",
    storage,
    keys: [
      {
        id: "marketplace-1",
        privateKeyPem: required("MARKETPLACE_SIGNING_KEY"),
      },
    ],
    // As anyone reaches it: no credential, never a cached copy.
    reach: reachSite(),
    // Main may have moved while pins were checked and archives uploaded.
    stillTip: async () => mainTip() === head,
    log: (line) => process.stdout.write(`${line}\n`),
  });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

// The official marketplace's frozen formats, as Matter reads them: the pins
// in marketplace.json, the two paths on Matter's site, and the v1 listing,
// signed as Matter checks it. Matter's own reader is the source of truth
// (`src/sdk/marketplace-site.ts`, `src/sdk/marketplace-schema.ts` and
// `src/signatures.ts` in Matter's repository); this file writes what it reads.

import { createPrivateKey, sign } from "node:crypto";

/** Where the listing every Matter of this version reads is. */
export const LISTING_PATH = "/marketplace/v1/listing.json";

/** What the listing's signatures are over: never Matter's update manifest. */
export const LISTING_SIGNED_AS = "matter marketplace listing\n";

/** Where the archive of one listed repository at one commit is. */
export const archivePath = (repository: string, commit: string) =>
  `/marketplace/archives/${repository}/${commit}.tar.gz`;

/** The object a path is kept under in the marketplace's bucket. */
export const keyOf = (path: string) => path.slice(1);

/** One of Matter's repositories, its name as GitHub takes one: at most 100 ASCII
 * letters, digits, `.`, `-` and `_` (GitHub Docs, "Creating a new repository"). */
const OFFICIAL_URL = /^https:\/\/github\.com\/MatterManipulation\/([A-Za-z0-9._-]{1,100})\.git$/;
/** A Git object's ID: SHA-1's 40 hex digits, or SHA-256's 64. */
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const KIT = /^\d{4}\.(0[1-9]|1[0-2])\.(0[1-9]|[12]\d|3[01])\.([01]\d|2[0-3])$/;

/** The bounds Matter's listing reader holds each field to. */
export const BOUNDS = {
  name: 60,
  description: 200,
  id: 64,
  title: 60,
  version: 64,
  summary: 1024,
  platforms: 32,
  iconBytes: 32 * 1024,
  readmeBytes: 256 * 1024,
  screenshotBytes: 2 * 1024 * 1024,
  screenshots: 8,
  archiveBytes: 128 * 1024 * 1024,
  listed: 100,
} as const;

/** One entry of the official list: a repository of Matter's at an exact
 * commit, Git's ID of that commit's tree, and the kit its quark.json names. */
export interface Pin {
  url: string;
  repository: string;
  commit: string;
  tree: string;
  kit: string;
}

export interface OfficialList {
  name: string;
  description?: string;
  pins: Pin[];
}

/** A refusal of the list or of one of its pins, in a sentence for the log. */
export class Refused extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown, field: string, max: number) => {
  if (typeof value !== "string" || value.length === 0 || [...value].length > max)
    throw new Refused(`${field} must be text of 1 to ${max} characters`);
  return value;
};

/** The official list in `marketplace.json`, which must pin every entry with
 * `url`, `commit`, `tree` and `kit`, each a repository of Matter's at its
 * root. A plain URL follows a branch, which the official list never does. */
export function officialList(json: string): OfficialList {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Refused("marketplace.json isn't JSON");
  }
  if (!isObject(raw)) throw new Refused("marketplace.json isn't an object");
  if (raw.version !== undefined && raw.version !== 1)
    throw new Refused("marketplace.json's version must be 1");
  const name = text(raw.name, "name", BOUNDS.name);
  const description =
    raw.description === undefined
      ? undefined
      : text(raw.description, "description", BOUNDS.description);
  if (!Array.isArray(raw.quarks) || raw.quarks.length > BOUNDS.listed)
    throw new Refused(`quarks must be a list of at most ${BOUNDS.listed} pins`);
  const seen = new Set<string>();
  const pins = raw.quarks.map((entry, index): Pin => {
    const at = `quarks[${index}]`;
    if (!isObject(entry))
      throw new Refused(`${at} isn't pinned: the official list pins every entry`);
    const { url, commit, tree, kit, path } = entry;
    const repository = typeof url === "string" ? OFFICIAL_URL.exec(url)?.[1] : undefined;
    if (!repository || repository === "." || repository === "..")
      throw new Refused(`${at}.url must be one of Matter's repositories on GitHub`);
    if (path !== undefined) throw new Refused(`${at} names a path: each quark is its repository`);
    if (typeof commit !== "string" || !OBJECT_ID.test(commit))
      throw new Refused(`${at} has no commit: the official list pins every entry`);
    if (typeof tree !== "string" || !OBJECT_ID.test(tree))
      throw new Refused(`${at} has no tree: the official list pins every entry`);
    if (typeof kit !== "string" || !KIT.test(kit))
      throw new Refused(`${at} has no kit: the official list pins every entry with its kit`);
    // One repository whatever letter case its name is written in, as GitHub's are.
    if (seen.has(repository.toLowerCase()))
      throw new Refused(`${at} lists ${repository} a second time`);
    seen.add(repository.toLowerCase());
    return { url: url as string, repository, commit, tree, kit };
  });
  return { name, ...(description === undefined ? {} : { description }), pins };
}

/** JSON with every object's keys in order, so the same fields always sign the same bytes. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** A private key by its ID, in PEM. */
export interface SigningKey {
  id: string;
  privateKeyPem: string;
}

/** The listing's text: its fields with `signatures` beside them, one by each key. */
export function signedListing(fields: Record<string, unknown>, keys: readonly SigningKey[]) {
  if (!keys.length) throw new Refused("No key to sign the listing with");
  const bytes = Buffer.from(LISTING_SIGNED_AS + canonical(fields), "utf8");
  const signatures = Object.fromEntries(
    keys.map(({ id, privateKeyPem }) => [
      id,
      sign(null, bytes, createPrivateKey(privateKeyPem)).toString("base64"),
    ]),
  );
  return `${JSON.stringify({ ...fields, signatures }, null, 2)}\n`;
}

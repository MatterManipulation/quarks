import { createHash } from "node:crypto";
import { pack } from "./archive.ts";
import { type Commit, fetchCommit as fetchFromGit, resolveRef } from "./git.ts";
import {
  archivePath,
  BOUNDS,
  keyOf,
  LISTING_PATH,
  officialList,
  type Pin,
  Refused,
  type SigningKey,
  signedListing,
} from "./listing.ts";
import { pathRefusal } from "./paths.ts";
import type { Storage } from "./storage.ts";
import { treeOfArchive } from "./tree.ts";

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SCREENSHOT = /^screenshots\/[^/]+\.(png|jpe?g|webp)$/i;
const MANIFEST_BYTES = 64 * 1024;

/** What a listed quark's tile shows, from its quark.json at the pin. */
interface Summary {
  id: string;
  title: string;
  version: string;
  summary: string;
  platforms?: string[];
  icon?: string;
}

/** One pin checked against its repository, and its archive packed. */
interface Checked {
  pin: Pin;
  summary: Summary;
  readme: boolean;
  screenshots: number;
  archive: Buffer;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const field = (manifest: Record<string, unknown>, name: string, max: number, at: string) => {
  const value = manifest[name];
  if (typeof value !== "string" || value.length === 0 || [...value].length > max)
    throw new Refused(`${at}: quark.json's ${name} must be text of 1 to ${max} characters`);
  return value;
};

/** A file at the commit's root, by its path, when it is a plain file. */
const fileAt = (commit: Commit, path: string) =>
  commit.files.find(
    (file) => file.path === path && (file.mode === "100644" || file.mode === "100755"),
  );

/** The quark.json at `commit`, read as every kit reads one, and the kit it names. */
async function manifestAt(commit: Commit, at: string) {
  const file = fileAt(commit, "quark.json");
  if (!file || file.size > MANIFEST_BYTES)
    throw new Refused(`${at} has no quark.json at its root, as a file of at most 64 KB`);
  let manifest: unknown;
  try {
    manifest = JSON.parse((await commit.read(file.object)).toString("utf8"));
  } catch {
    throw new Refused(`${at}: its quark.json isn't JSON`);
  }
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest))
    throw new Refused(`${at}: its quark.json isn't an object`);
  const fields = manifest as Record<string, unknown>;
  const kit = fields.kit;
  if (typeof kit !== "string") throw new Refused(`${at}: its quark.json names no kit`);
  const platforms = fields.platforms;
  if (
    platforms !== undefined &&
    (!Array.isArray(platforms) ||
      platforms.length > BOUNDS.platforms ||
      platforms.some((each) => typeof each !== "string" || each.length === 0 || each.length > 32))
  )
    throw new Refused(`${at}: its quark.json's platforms must be a list of systems`);
  const summary: Summary = {
    id: field(fields, "id", BOUNDS.id, at),
    title: field(fields, "title", BOUNDS.title, at),
    version: field(fields, "version", BOUNDS.version, at),
    summary: field(fields, "description", BOUNDS.summary, at),
    ...(platforms ? { platforms: platforms as string[] } : {}),
  };
  return { kit, summary };
}

/** A pin checked against its repository: the commit exists, its tree is the
 * pin's, its quark.json reads and names the pin's kit; then its archive. */
async function checkPin(
  pin: Pin,
  fetchCommit: (url: string, commit: string) => Promise<Commit>,
): Promise<Checked> {
  const at = `${pin.repository} at ${pin.commit}`;
  // Git's IDs in SHA-256 read in the list, but this publish computes SHA-1
  // trees alone: it would check such a repository's archive wrongly.
  if (pin.commit.length !== 40 || pin.tree.length !== 40)
    throw new Refused(
      `${at} is a repository whose objects are named in SHA-256, which the publish can't check yet`,
    );
  const commit = await fetchCommit(pin.url, pin.commit);
  try {
    if (commit.tree !== pin.tree)
      throw new Refused(`${at} holds tree ${commit.tree}, not the pin's ${pin.tree}`);
    // A commit served by its ID alone may be one no one merged.
    if (!(await commit.onDefaultBranch()))
      throw new Refused(`${at} isn't on the repository's default branch`);
    const refused = pathRefusal(commit.files);
    if (refused) throw new Refused(`${at} can't install in Matter: ${refused}`);
    const { kit, summary } = await manifestAt(commit, at);
    if (kit !== pin.kit)
      throw new Refused(`${at}: its quark.json names kit ${kit}, not the pin's ${pin.kit}`);
    const icon = fileAt(commit, "icon.svg");
    const readme = fileAt(commit, "README.md");
    const screenshots = commit.files.filter(
      (file) => SCREENSHOT.test(file.path) && file.size <= BOUNDS.screenshotBytes,
    ).length;
    const top = topOf(pin);
    const archive = await pack(commit, top);
    if (archive.length > BOUNDS.archiveBytes)
      throw new Refused(`${at} packs to ${archive.length} bytes, more than Matter downloads`);
    // What Matter will check it against, before anyone gets it.
    if (treeOfArchive(archive, top) !== pin.tree)
      throw new Refused(`${at}: its archive doesn't unpack to the pin's tree`);
    return {
      pin,
      summary: {
        ...summary,
        ...(icon && icon.size > 0 && icon.size <= BOUNDS.iconBytes
          ? {
              icon: `data:image/svg+xml;base64,${(await commit.read(icon.object)).toString("base64")}`,
            }
          : {}),
      },
      readme: readme !== undefined && readme.size <= BOUNDS.readmeBytes,
      screenshots: Math.min(screenshots, BOUNDS.screenshots),
      archive,
    };
  } finally {
    await commit.close();
  }
}

/** Whether a published archive's files are `pin`'s tree; an object that is
 * no archive isn't. */
const holdsPin = (archive: Uint8Array, pin: Pin) => {
  try {
    return treeOfArchive(archive, topOf(pin)) === pin.tree;
  } catch {
    return false;
  }
};

/** The one top folder of a pin's archive. */
const topOf = (pin: Pin) => `${pin.repository}-${pin.commit}`;

/** Every pin of the list, checked against its repository as a publish
 * checks it, and its archive packed: what a pull request's check runs, with
 * no key and no bucket. */
export async function checkList(
  text: string,
  fetchCommit: (url: string, commit: string) => Promise<Commit> = fetchFromGit,
  log: (line: string) => void = () => {},
) {
  const list = officialList(text);
  const checked: Checked[] = [];
  for (const pin of list.pins) {
    checked.push(await checkPin(pin, fetchCommit));
    log(`Checked ${pin.repository} at ${pin.commit}`);
  }
  return { list, checked };
}

export interface Publishing {
  /** `marketplace.json`'s text at the commit published. */
  list: string;
  /** The `quarks` repository's commit it is published from. */
  listCommit: string;
  /** Matter's site, as Matter reaches it: `https://mattermanipulation.com`. */
  site: string;
  storage: Storage;
  keys: readonly SigningKey[];
  /** What anyone gets at a URL of the site, none only when the site says
   * there is none; any other answer it can't read rejects (`reachSite`). */
  reach: (url: string) => Promise<Uint8Array | undefined>;
  /** Whether the list's commit is still the tip of `main`, asked just before
   * signing; a list replaced meanwhile is never signed. */
  stillTip?: () => Promise<boolean>;
  fetchCommit?: (url: string, commit: string) => Promise<Commit>;
  /** Now, in milliseconds since 1970 UTC: when the listing is signed. */
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * Publishes the official marketplace: every pin checked against its
 * repository, each pinned commit's archive packed and created once (one
 * already there is checked by the tree it unpacks to, never by its bytes,
 * and listed as it is), every archive checked as anyone reaches it, at the
 * size and sha256 the listing will say, and only then the signed listing
 * written, issued after the one published now. Any refusal leaves the
 * listing Matter reads as it was.
 */
export async function publish(options: Publishing): Promise<string> {
  const log = options.log ?? (() => {});
  if (!COMMIT.test(options.listCommit)) throw new Refused("The list's commit isn't a commit");
  const { list, checked } = await checkList(options.list, options.fetchCommit ?? fetchFromGit, log);
  // An archive already there is the one people check against: it is listed
  // as it is, once it unpacks to the pin's tree, and never replaced.
  const published = new Map<Checked, Uint8Array>();
  for (const each of checked) {
    const key = keyOf(archivePath(each.pin.repository, each.pin.commit));
    const there = await options.storage.get(key);
    if (there === undefined) continue;
    if (!holdsPin(there, each.pin))
      throw new Refused(`${key} is already published with files that aren't the pin's tree`);
    published.set(each, there);
  }
  for (const each of checked) {
    if (published.has(each)) continue;
    const key = keyOf(archivePath(each.pin.repository, each.pin.commit));
    const made = await options.storage.create(key, each.archive, "application/gzip");
    if (made === "exists") {
      // Written meanwhile by another publish: checked as any already there.
      const there = await options.storage.get(key);
      if (!there || !holdsPin(there, each.pin))
        throw new Refused(`${key} is already published with files that aren't the pin's tree`);
      published.set(each, there);
    } else {
      published.set(each, each.archive);
      log(`Uploaded ${key}`);
    }
  }
  const quarks = [];
  for (const each of checked) {
    const bytes = published.get(each) ?? each.archive;
    const url = `${options.site}${archivePath(each.pin.repository, each.pin.commit)}`;
    const reached = await options.reach(url);
    if (!reached) throw new Refused(`${url} can't be reached, so no listing is written`);
    if (reached.length !== bytes.length || sha256(reached) !== sha256(bytes))
      throw new Refused(`${url} isn't the archive published, so no listing is written`);
    quarks.push({
      ...each.pin,
      archive: { url, size: bytes.length, sha256: sha256(bytes) },
      summary: each.summary,
      readme: each.readme,
      screenshots: each.screenshots,
    });
  }
  // A Matter refuses a listing older than one it accepted: never sign one
  // that isn't newer than what anyone can read now.
  const issued = Math.floor((options.now ?? Date.now)() / 1000);
  const current = await options.reach(`${options.site}${LISTING_PATH}`);
  const before = current === undefined ? undefined : issuedOf(current);
  if (before !== undefined && before >= issued)
    throw new Refused(
      `The listing published was issued at ${before}, not before this one's ${issued}, so no listing is written`,
    );
  if (options.stillTip && !(await options.stillTip()))
    throw new Refused(
      `main moved past ${options.listCommit} while it was published, so no listing is written`,
    );
  const listing = signedListing(
    {
      version: 1,
      name: list.name,
      ...(list.description === undefined ? {} : { description: list.description }),
      commit: options.listCommit,
      issued,
      quarks,
    },
    options.keys,
  );
  await options.storage.put(keyOf(LISTING_PATH), Buffer.from(listing, "utf8"), "application/json");
  log(`Wrote ${LISTING_PATH} with ${quarks.length} quarks, issued at ${issued}`);
  return listing;
}

/** The `issued` of a listing's text; one that names none was never one a
 * Matter accepts, and is refused. */
function issuedOf(text: Uint8Array) {
  let listing: unknown;
  try {
    listing = JSON.parse(Buffer.from(text).toString("utf8"));
  } catch {
    throw new Refused("The listing published now isn't JSON");
  }
  const issued =
    listing !== null && typeof listing === "object" && "issued" in listing
      ? listing.issued
      : undefined;
  if (typeof issued !== "number" || !Number.isInteger(issued))
    throw new Refused("The listing published now names no issued time");
  return issued;
}

/** An entry's pin for the repository at `url` at `ref` (its default branch
 * when absent, or a commit), for the person moving one. */
export async function pinAt(
  url: string,
  ref?: string,
  fetchCommit: (url: string, commit: string) => Promise<Commit> = fetchFromGit,
): Promise<{ url: string; commit: string; tree: string; kit: string }> {
  const at = ref !== undefined && COMMIT.test(ref) ? ref : await resolveRef(url, ref);
  const commit = await fetchCommit(url, at);
  try {
    const { kit } = await manifestAt(commit, `${url} at ${at}`);
    return { url, commit: at, tree: commit.tree, kit };
  } finally {
    await commit.close();
  }
}

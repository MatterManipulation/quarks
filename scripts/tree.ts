import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { CommitFile } from "./git.ts";
import { Refused } from "./listing.ts";
import { pathRefusal } from "./paths.ts";

// Git's ID of the files an archive holds under its one top folder, computed
// from the archive's bytes alone: what Matter checks a download against. An
// archive already published is checked this way, never by comparing its
// gzip bytes with a fresh pack, which change with zlib and the system.

const BLOCK = 512;

/** A file of an archive: its path under the top folder, its bytes and mode. */
interface ArchiveFile {
  path: string;
  executable: boolean;
  bytes: Buffer;
}

const field = (block: Buffer, offset: number, length: number) => {
  const raw = block.subarray(offset, offset + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString("utf8");
};
const octal = (block: Buffer, offset: number, length: number) =>
  Number.parseInt(field(block, offset, length).trim() || "0", 8);

/** The pax records' `path`. Any other record (a size, a link, a time) is
 * refused: the packer writes none, and a reader would apply it. */
const paxPath = (records: Buffer) => {
  let at = 0;
  let path: string | undefined;
  while (at < records.length) {
    const space = records.indexOf(32, at);
    const length = Number(records.subarray(at, space).toString("latin1"));
    if (!Number.isInteger(length) || length <= 0 || space < 0)
      throw new Refused("The archive holds a pax record that can't be read");
    const [key, ...value] = records
      .subarray(space + 1, at + length - 1)
      .toString("utf8")
      .split("=");
    if (key !== "path") throw new Refused(`The archive holds a pax record of ${key}`);
    path = value.join("=");
    at += length;
  }
  return path;
};

/**
 * The plain files of a gzipped tar, under its one top folder `top`, judged
 * by the rules Matter installs by: one entry per path, no link, folder or
 * other special entry, nothing outside `top/`, and names and sizes Matter
 * would write (`pathRefusal`). Anything else is refused, so an archive is
 * never taken for its pin's tree on the files a reader would keep of it.
 */
export function archiveFiles(archive: Uint8Array, top: string): ArchiveFile[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive);
  } catch {
    throw new Refused("It isn't a gzipped archive");
  }
  const files: ArchiveFile[] = [];
  const paths = new Set<string>();
  const listed: CommitFile[] = [];
  let at = 0;
  let longPath: string | undefined;
  // A tar ends at a block boundary with two zero blocks, and only zeros
  // after them. Matter's reader (node-tar, strict) takes a tar cut inside a
  // header, keeping the files before it, so the publish holds the archive it
  // lists to the stricter rule: one cut short anywhere is refused here, and
  // what it accepts, Matter reads whole.
  let ended = false;
  while (at < tar.length) {
    if (at + BLOCK > tar.length) throw new Refused("The archive ends inside a header");
    const block = tar.subarray(at, at + BLOCK);
    if (block.every((byte) => byte === 0)) {
      if (at + 2 * BLOCK > tar.length || tar.subarray(at).some((byte) => byte !== 0))
        throw new Refused("The archive doesn't end with its two empty blocks alone");
      ended = true;
      break;
    }
    const size = octal(block, 124, 12);
    const type = String.fromCharCode(block[156] ?? 0);
    const body = tar.subarray(at + BLOCK, at + BLOCK + size);
    if (body.length !== size) throw new Refused("The archive ends inside a file");
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      if (longPath !== undefined) throw new Refused("The archive holds two pax headers in a row");
      longPath = paxPath(body);
      continue;
    }
    const prefix = field(block, 345, 155);
    const name = field(block, 0, 100);
    const path = longPath ?? (prefix ? `${prefix}/${name}` : name);
    longPath = undefined;
    if (type !== "0" && type !== "\0")
      throw new Refused(`The archive holds ${path}, which is no plain file`);
    if (!path.startsWith(`${top}/`)) throw new Refused(`The archive holds ${path} outside ${top}/`);
    const inside = path.slice(top.length + 1);
    if (paths.has(inside)) throw new Refused(`The archive holds ${inside} twice`);
    paths.add(inside);
    const executable = (octal(block, 100, 8) & 0o100) !== 0;
    listed.push({
      path: inside,
      utf8: !inside.includes("\uFFFD"),
      mode: executable ? "100755" : "100644",
      object: "",
      size,
    });
    files.push({ path: inside, executable, bytes: Buffer.from(body) });
  }
  if (longPath !== undefined) throw new Refused("The archive ends on a pax header");
  if (!ended) throw new Refused("The archive ends without its two empty blocks");
  const refused = pathRefusal(listed);
  if (refused) throw new Refused(`Matter would refuse the archive: ${refused}`);
  return files;
}

const sha1 = (data: Buffer) => createHash("sha1").update(data).digest();
const object = (kind: string, content: Buffer) =>
  sha1(Buffer.concat([Buffer.from(`${kind} ${content.length}\0`), content]));

interface Folder {
  files: Map<string, { mode: string; id: Buffer }>;
  folders: Map<string, Folder>;
}

/** Git's ID of a folder: its entries in Git's order, a folder's name
 * compared as though it ended in `/`. */
function treeOf(folder: Folder): Buffer {
  const entries = [
    ...[...folder.files].map(([name, { mode, id }]) => ({ name, sort: name, mode, id })),
    ...[...folder.folders].map(([name, inner]) => ({
      name,
      sort: `${name}/`,
      mode: "40000",
      id: treeOf(inner),
    })),
  ].sort((a, b) => Buffer.compare(Buffer.from(a.sort), Buffer.from(b.sort)));
  return object(
    "tree",
    Buffer.concat(
      entries.map(({ name, mode, id }) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), id])),
    ),
  );
}

/** Git's ID of the tree an archive's files make under `top/`. */
export function treeOfArchive(archive: Uint8Array, top: string): string {
  const root: Folder = { files: new Map(), folders: new Map() };
  for (const { path, executable, bytes } of archiveFiles(archive, top)) {
    const names = path.split("/");
    const name = names.pop() ?? "";
    let folder = root;
    for (const each of names) {
      const next = folder.folders.get(each) ?? { files: new Map(), folders: new Map() };
      folder.folders.set(each, next);
      folder = next;
    }
    folder.files.set(name, { mode: executable ? "100755" : "100644", id: object("blob", bytes) });
  }
  return treeOf(root).toString("hex");
}

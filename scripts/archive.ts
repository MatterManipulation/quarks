import { gzipSync } from "node:zlib";
import type { Commit } from "./git.ts";
import { Refused } from "./listing.ts";

// One commit's files as the archive Matter downloads: a gzipped tar under one
// top folder, made from Git's objects alone, so the same commit packs to the
// same bytes on every run (paths in order, no time, no owner). An archive is
// uploaded once and checked against its bytes forever after, so a change to
// how this packs would refuse every pin already published: keep it as it is.

const BLOCK = 512;
const encoder = new TextEncoder();

const octal = (value: number, width: number) => `${value.toString(8).padStart(width - 1, "0")}\0`;

/** A ustar header, its checksum filled in. */
function header(fields: {
  name: string;
  prefix?: string;
  mode: number;
  size: number;
  type: "0" | "x";
}): Buffer {
  const block = Buffer.alloc(BLOCK);
  const put = (text: string, offset: number, length: number) => {
    const bytes = encoder.encode(text);
    if (bytes.length > length) throw new Error(`${text} is longer than ${length} bytes`);
    block.set(bytes, offset);
  };
  put(fields.name, 0, 100);
  put(octal(fields.mode, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(fields.size, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  put("        ", 148, 8);
  put(fields.type, 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  if (fields.prefix) put(fields.prefix, 345, 155);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return block;
}

const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** A path's ustar name and prefix, or none when it fits neither. */
function split(path: string): { name: string; prefix?: string } | undefined {
  if (encoder.encode(path).length <= 100) return { name: path };
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
    const prefix = path.slice(0, at);
    const name = path.slice(at + 1);
    if (encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100)
      return { name, prefix };
  }
  return undefined;
}

/** A pax header naming `path`, for one too long for ustar's fields. */
function paxPath(path: string): Buffer[] {
  const body = (length: number) => `${length} path=${path}\n`;
  let length = encoder.encode(body(0)).length;
  while (encoder.encode(body(length)).length !== length)
    length = encoder.encode(body(length)).length;
  const record = Buffer.from(body(length), "utf8");
  return [
    header({ name: "PaxHeader", mode: 0o644, size: record.length, type: "x" }),
    record,
    padding(record.length),
  ];
}

/** The tar.gz of `commit` under `<top>/`. A link or a submodule refuses it,
 * as Matter refuses one in a quark. */
export async function pack(commit: Commit, top: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  const files = [...commit.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of files) {
    if (file.mode !== "100644" && file.mode !== "100755")
      throw new Refused(`${file.path} is a link or a submodule, which Matter doesn't install`);
    const bytes = await commit.read(file.object);
    const path = `${top}/${file.path}`;
    const fitted = split(path);
    if (!fitted) parts.push(...paxPath(path));
    // A path too long for ustar is the pax header's, whatever the name here says.
    const { name, prefix } = fitted ?? { name: "long-path" };
    parts.push(
      header({
        name,
        ...(prefix ? { prefix } : {}),
        mode: file.mode === "100755" ? 0o755 : 0o644,
        size: bytes.length,
        type: "0",
      }),
      bytes,
      padding(bytes.length),
    );
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: 9 });
}

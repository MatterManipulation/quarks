import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { pack } from "./archive.ts";
import { fetchCommit } from "./git.ts";
import { Refused } from "./listing.ts";
import { treeOfArchive } from "./tree.ts";

const folders: string[] = [];
after(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    encoding: "utf8",
  }).trim();

/** The paths an archive must carry whole: one past ustar's 100-byte name,
 * which its prefix holds; one past what prefix and name hold together, which
 * a pax record does; a script; and names in another script than Latin. */
export const AWKWARD = {
  long: `${"folder-".repeat(10)}deep/${"file-".repeat(15)}name.txt`,
  pax: `${"very-long-folder-name/".repeat(14)}${"f".repeat(60)}.txt`,
  script: "bin/run.sh",
  unicode: "名前/ファイル-ü.md",
};

test("an archive the packer makes unpacks to the commit's tree, long, executable and non-ASCII names too", async () => {
  const work = await mkdtemp(join(tmpdir(), "quarks-tree-"));
  folders.push(work);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  for (const path of Object.values(AWKWARD)) {
    await mkdir(join(work, path, ".."), { recursive: true });
    await writeFile(join(work, path), `${path}\n`);
  }
  await chmod(join(work, AWKWARD.script), 0o755);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "Awkward names");
  const commit = await fetchCommit(work, git(work, "rev-parse", "HEAD"));
  try {
    const archive = await pack(commit, "quark-awkward-top");
    assert.ok(Buffer.byteLength(`quark-awkward-top/${AWKWARD.pax}`) > 255);
    assert.equal(treeOfArchive(archive, "quark-awkward-top"), commit.tree);
    assert.equal(git(work, "ls-tree", "HEAD", "bin/run.sh").split(" ")[0], "100755");
    // The fixture Matter's own reader is tested with, written when asked.
    const out = process.env.WRITE_ARCHIVE_FIXTURE;
    if (out) {
      await mkdir(out, { recursive: true });
      await writeFile(join(out, "archive.tar.gz"), archive);
      await writeFile(join(out, "tree"), `${commit.tree}\n`);
    }
  } finally {
    await commit.close();
  }
});

/** A tar of `entries` as any writer could make one, gzipped: each a header
 * of its name, type and mode, then its body. */
function tarOf(entries: { name: string; type?: string; mode?: number; body?: string }[]) {
  const blocks: Buffer[] = [];
  for (const { name, type = "0", mode = 0o644, body = "" } of entries) {
    const header = Buffer.alloc(512);
    const bytes = Buffer.from(body);
    header.write(name, 0, 100);
    header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${bytes.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write(type, 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

test("an archive the installer would refuse is refused before its tree is compared", () => {
  for (const entries of [
    // The same path twice: a reader keeping either could hash to the pin's tree.
    [
      { name: "top/README.md", body: "one" },
      { name: "top/README.md", body: "two" },
    ],
    [
      { name: "top/Notes.md", body: "a" },
      { name: "top/notes.md", body: "b" },
    ],
    [{ name: "top/hosts", type: "2" }],
    [{ name: "top/folder", type: "5" }],
    [{ name: "elsewhere/README.md", body: "x" }],
    [{ name: "top/a:b.md", body: "x" }],
  ])
    assert.throws(() => treeOfArchive(tarOf(entries), "top"), Refused);
});

test("an archive cut short is refused, a header cut halfway among them, however intact its gzip", () => {
  const whole = gunzipSync(
    tarOf([
      { name: "top/a.txt", body: "a" },
      { name: "top/b.txt", body: "b" },
    ]),
  );
  // a.txt's header and body, then 256 bytes of b.txt's header.
  const cutInHeader = gzipSync(whole.subarray(0, 512 * 2 + 256));
  const noEnd = gzipSync(whole.subarray(0, 512 * 4));
  const trailing = gzipSync(Buffer.concat([whole, Buffer.from("x")]));
  for (const archive of [cutInHeader, noEnd, trailing])
    assert.throws(() => treeOfArchive(archive, "top"), Refused);
  assert.match(treeOfArchive(gzipSync(whole), "top"), /^[0-9a-f]{40}$/);
});

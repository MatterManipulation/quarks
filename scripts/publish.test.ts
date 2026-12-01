import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fetchCommit } from "./git.ts";
import { LISTING_SIGNED_AS, Refused } from "./listing.ts";
import { checkList, pinAt, publish } from "./publish.ts";
import { memoryStorage } from "./storage.ts";

const SITE = "https://site.test";
const pair = generateKeyPairSync("ed25519");
const key = {
  id: "marketplace-1",
  privateKeyPem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
};
const folders: string[] = [];
after(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

const scratch = async () => {
  const folder = await mkdtemp(join(tmpdir(), "quarks-test-"));
  folders.push(folder);
  return folder;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    encoding: "utf8",
  }).trim();

/** A quark's repository, its quark.json naming `kit`, with an icon, a README,
 * a screenshot and a script whose executable bit the archive keeps. */
async function quarkRepository(name: string, kit = "2026.11.21.22") {
  const work = join(await scratch(), name);
  await mkdir(join(work, "screenshots"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  await writeFile(
    join(work, "quark.json"),
    JSON.stringify({
      id: name,
      title: "Draw",
      version: "0.1.1",
      kit,
      description: "Boards.",
    }),
  );
  await writeFile(join(work, "icon.svg"), "<svg/>");
  await writeFile(join(work, "README.md"), "# Draw\n");
  await writeFile(join(work, "screenshots", "1.png"), "png");
  await writeFile(join(work, "run.sh"), "#!/bin/sh\n");
  await chmod(join(work, "run.sh"), 0o755);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "First");
  const commit = git(work, "rev-parse", "HEAD");
  return { work, commit, tree: git(work, "rev-parse", "HEAD^{tree}"), kit };
}

type Repository = Awaited<ReturnType<typeof quarkRepository>>;
const urlOf = (name: string) => `https://github.com/MatterManipulation/${name}.git`;

/** A publish against local repositories, an in-memory bucket and a site that
 * serves what the bucket holds, unless `reach` says otherwise. */
function publishing(
  repositories: Record<string, Repository>,
  entries: unknown[],
  options: {
    reach?: (url: string) => Promise<Uint8Array | undefined>;
    objects?: Map<string, Uint8Array>;
    stillTip?: () => Promise<boolean>;
  } = {},
) {
  const storage = memoryStorage(options.objects);
  let clock = 1_800_000_000_000;
  const run = () =>
    publish({
      list: JSON.stringify({
        name: "Matter",
        description: "Matter's own quarks.",
        quarks: entries,
      }),
      listCommit: "c".repeat(40),
      site: SITE,
      storage,
      keys: [key],
      reach: options.reach ?? (async (url) => storage.objects.get(new URL(url).pathname.slice(1))),
      // A second apart at each run, as two publishes are.
      now: () => (clock += 1000),
      ...(options.stillTip ? { stillTip: options.stillTip } : {}),
      fetchCommit: (url, commit) => {
        const name = /\/([\w.-]+)\.git$/.exec(url)?.[1] ?? "";
        const repository = repositories[name];
        if (!repository) throw new Refused(`No ${url}`);
        return fetchCommit(repository.work, commit);
      },
    });
  return { storage, run };
}
const pinOf = (name: string, repository: Repository) => ({
  url: urlOf(name),
  commit: repository.commit,
  tree: repository.tree,
  kit: repository.kit,
});

/** JSON with every object's keys in order, as Matter checks a signature over it. */
const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value !== null && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map(
            (name) =>
              `${JSON.stringify(name)}:${canonical((value as Record<string, unknown>)[name])}`,
          )
          .join(",")}}`
      : JSON.stringify(value);

describe("publishing the official marketplace", () => {
  test("uploads each pinned commit's archive, which unpacks to its tree, then writes the signed listing", async () => {
    const draw = await quarkRepository("quark-draw");
    const { storage, run } = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)]);
    const text = await run();
    const archiveKey = `marketplace/archives/quark-draw/${draw.commit}.tar.gz`;
    assert.deepEqual(
      [...storage.objects.keys()].sort(),
      [archiveKey, "marketplace/v1/listing.json"].sort(),
    );
    const archive = storage.objects.get(archiveKey) ?? new Uint8Array();

    const { signatures, ...fields } = JSON.parse(text);
    const { issued, ...rest } = fields;
    assert.equal(issued, 1_800_000_001);
    assert.deepEqual(rest, {
      version: 1,
      name: "Matter",
      description: "Matter's own quarks.",
      commit: "c".repeat(40),
      quarks: [
        {
          url: urlOf("quark-draw"),
          repository: "quark-draw",
          commit: draw.commit,
          tree: draw.tree,
          kit: draw.kit,
          archive: {
            url: `${SITE}/${archiveKey}`,
            size: archive.length,
            sha256: createHash("sha256").update(archive).digest("hex"),
          },
          summary: {
            id: "quark-draw",
            title: "Draw",
            version: "0.1.1",
            summary: "Boards.",
            icon: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
          },
          readme: true,
          screenshots: 1,
        },
      ],
    });
    const publicKey = createPublicKey(pair.publicKey.export({ format: "pem", type: "spki" }));
    assert.ok(
      verify(
        null,
        Buffer.from(LISTING_SIGNED_AS + canonical(fields)),
        publicKey,
        Buffer.from(signatures["marketplace-1"], "base64"),
      ),
    );

    // Unpacked, the archive is Git's tree of the commit, executable bit and all.
    const unpacked = await scratch();
    await writeFile(join(unpacked, "archive.tar.gz"), archive);
    execFileSync("tar", ["-xzf", "archive.tar.gz"], { cwd: unpacked });
    const top = join(unpacked, `quark-draw-${draw.commit}`);
    execFileSync("git", ["init", "-q", top]);
    git(top, "add", "-A");
    assert.equal(git(top, "write-tree"), draw.tree);

    // Published again, the archive is left and the listing rewritten, later.
    let creates = 0;
    const create = storage.create;
    storage.create = async (name, bytes, type) => {
      creates += 1;
      return create(name, bytes, type);
    };
    const again = JSON.parse(await run());
    assert.equal(creates, 0);
    assert.equal(again.issued, 1_800_000_002);
    assert.deepEqual(storage.objects.get(archiveKey), archive);
  });

  test("refuses an official entry that isn't pinned whole, and writes nothing", async () => {
    const draw = await quarkRepository("quark-draw");
    for (const entry of [
      urlOf("quark-draw"),
      { url: urlOf("quark-draw"), commit: draw.commit, tree: draw.tree },
      { url: urlOf("quark-draw"), commit: draw.commit, kit: draw.kit },
      { ...pinOf("quark-draw", draw), path: "quark" },
      {
        ...pinOf("quark-draw", draw),
        url: "https://example.com/quark-draw.git",
      },
    ]) {
      const { storage, run } = publishing({ "quark-draw": draw }, [entry]);
      await assert.rejects(run(), Refused);
      assert.equal(storage.objects.size, 0);
    }
  });

  test("refuses a pin whose tree isn't its commit's, whose kit isn't its quark.json's, or whose commit isn't there", async () => {
    const draw = await quarkRepository("quark-draw");
    for (const [entry, words] of [
      [{ ...pinOf("quark-draw", draw), tree: "f".repeat(40) }, /holds tree/],
      [{ ...pinOf("quark-draw", draw), kit: "2026.11.01.20" }, /names kit 2026\.11\.21\.22/],
      [{ ...pinOf("quark-draw", draw), commit: "e".repeat(40) }, /has no commit/],
    ] as const) {
      const { storage, run } = publishing({ "quark-draw": draw }, [entry]);
      await assert.rejects(run(), words);
      assert.equal(storage.objects.size, 0);
    }
  });

  test("never replaces a published archive with other bytes, uploading nothing", async () => {
    const draw = await quarkRepository("quark-draw");
    const slides = await quarkRepository("quark-slides");
    const taken = `marketplace/archives/quark-slides/${slides.commit}.tar.gz`;
    const objects = new Map([[taken, new Uint8Array([1, 2, 3])]]);
    const { storage, run } = publishing(
      { "quark-draw": draw, "quark-slides": slides },
      [pinOf("quark-draw", draw), pinOf("quark-slides", slides)],
      { objects },
    );
    await assert.rejects(run(), /already published with files that aren't the pin's tree/);
    assert.deepEqual([...storage.objects.keys()], [taken]);
    assert.deepEqual(storage.objects.get(taken), new Uint8Array([1, 2, 3]));
  });

  test("never writes the listing while an archive can't be reached, or isn't what was packed", async () => {
    const draw = await quarkRepository("quark-draw");
    for (const reach of [async () => undefined, async () => new Uint8Array([0])]) {
      const { storage, run } = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)], {
        reach,
      });
      await assert.rejects(run(), /no listing is written/);
      assert.equal(storage.objects.has("marketplace/v1/listing.json"), false);
    }
  });
});

describe("a pin for the person moving one", () => {
  test("is a repository's commit at a ref, its tree and the kit its quark.json names", async () => {
    const draw = await quarkRepository("quark-draw");
    const pin = await pinAt(draw.work, "main");
    assert.deepEqual(pin, {
      url: draw.work,
      commit: draw.commit,
      tree: draw.tree,
      kit: draw.kit,
    });
    assert.deepEqual(await pinAt(draw.work), pin);
    assert.deepEqual(await pinAt(draw.work, draw.commit), pin);
  });
});

describe("what a publish leaves as it is, and what it refuses", () => {
  test("an archive published before with other bytes but the pin's tree is listed as it is", async () => {
    const draw = await quarkRepository("quark-draw");
    const key = `marketplace/archives/quark-draw/${draw.commit}.tar.gz`;
    const first = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)]);
    await first.run();
    const packed = first.storage.objects.get(key) ?? new Uint8Array();
    // Another zlib's bytes of the same files: the gzip header's system byte differs.
    const elsewhere = Buffer.from(packed);
    elsewhere[9] = elsewhere[9] === 3 ? 0 : 3;
    const objects = new Map([[key, new Uint8Array(elsewhere)]]);
    const { storage, run } = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)], {
      objects,
    });
    const listed = JSON.parse(await run());
    assert.deepEqual(storage.objects.get(key), new Uint8Array(elsewhere));
    assert.equal(
      listed.quarks[0].archive.sha256,
      createHash("sha256").update(elsewhere).digest("hex"),
    );
  });

  test("never writes a listing that isn't newer than the one published", async () => {
    const draw = await quarkRepository("quark-draw");
    const objects = new Map([
      ["marketplace/v1/listing.json", new Uint8Array(Buffer.from('{"issued": 4000000000}'))],
    ]);
    const { storage, run } = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)], {
      objects,
    });
    await assert.rejects(run(), /not before this one's/);
    assert.deepEqual(
      Buffer.from(storage.objects.get("marketplace/v1/listing.json") ?? []).toString(),
      '{"issued": 4000000000}',
    );
  });

  test("refuses a pin whose commit isn't on its repository's default branch", async () => {
    const draw = await quarkRepository("quark-draw");
    git(draw.work, "checkout", "-q", "-b", "elsewhere");
    await writeFile(join(draw.work, "planted.txt"), "planted\n");
    git(draw.work, "add", "-A");
    git(draw.work, "commit", "-q", "-m", "Off main");
    const off = git(draw.work, "rev-parse", "HEAD");
    git(draw.work, "checkout", "-q", "main");
    const entry = {
      ...pinOf("quark-draw", draw),
      commit: off,
      tree: git(draw.work, "rev-parse", `${off}^{tree}`),
    };
    const { storage, run } = publishing({ "quark-draw": draw }, [entry]);
    await assert.rejects(run(), /isn't on the repository's default branch/);
    assert.equal(storage.objects.size, 0);
  });

  test("refuses a pin whose files Matter would refuse: names by case alone, a colon, a link", async () => {
    for (const [name, add, words] of [
      ["case", ["Notes.md", "notes.md"], /only by case/],
      ["colon", ["notes:draft.md"], /a name that could reach outside/],
    ] as const) {
      const repository = await quarkRepository(`quark-${name}`);
      // Into Git's objects and index alone: a volume that folds case would
      // keep one of Notes.md and notes.md in a working folder.
      const blob = execFileSync("git", ["-C", repository.work, "hash-object", "-w", "--stdin"], {
        input: "x\n",
        encoding: "utf8",
      }).trim();
      for (const path of add)
        git(
          repository.work,
          "-c",
          "core.ignorecase=false",
          "update-index",
          "--add",
          "--cacheinfo",
          `100644,${blob},${path}`,
        );
      git(repository.work, "commit", "-q", "-m", "Refused");
      const moved = {
        ...repository,
        commit: git(repository.work, "rev-parse", "HEAD"),
        tree: git(repository.work, "rev-parse", "HEAD^{tree}"),
      };
      const { run } = publishing({ [`quark-${name}`]: moved }, [pinOf(`quark-${name}`, moved)]);
      await assert.rejects(run(), words);
    }
    const linked = await quarkRepository("quark-linked");
    await symlink("/etc/hosts", join(linked.work, "hosts"));
    git(linked.work, "add", "-A");
    git(linked.work, "commit", "-q", "-m", "A link");
    const moved = {
      ...linked,
      commit: git(linked.work, "rev-parse", "HEAD"),
      tree: git(linked.work, "rev-parse", "HEAD^{tree}"),
    };
    await assert.rejects(
      publishing({ "quark-linked": moved }, [pinOf("quark-linked", moved)]).run(),
      /a link or a submodule/,
    );
  });

  test("the pull request's check checks every pin, with no key or bucket", async () => {
    const draw = await quarkRepository("quark-draw");
    const fetching = (_url: string, commit: string) => fetchCommit(draw.work, commit);
    const text = JSON.stringify({ name: "Matter", quarks: [pinOf("quark-draw", draw)] });
    const { checked } = await checkList(text, fetching);
    assert.equal(checked.length, 1);
    const wrong = JSON.stringify({
      name: "Matter",
      quarks: [{ ...pinOf("quark-draw", draw), tree: "f".repeat(40) }],
    });
    await assert.rejects(checkList(wrong, fetching), /holds tree/);
  });
});

describe("a publish that can't read what is published now", () => {
  const listingKey = "marketplace/v1/listing.json";
  for (const [name, reach] of [
    [
      "answers 503",
      async () =>
        Promise.reject(new Refused("https://site.test/marketplace/v1/listing.json answered 503")),
    ],
    ["isn't JSON", async () => new Uint8Array(Buffer.from("<html>"))],
    ["names no issued", async () => new Uint8Array(Buffer.from('{"version":1}'))],
  ] as const)
    test(`writes nothing when the public listing ${name}`, async () => {
      const draw = await quarkRepository("quark-draw");
      const archives = memoryStorage();
      const { storage, run } = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)], {
        objects: archives.objects,
        reach: async (url) =>
          url.endsWith("/listing.json")
            ? reach()
            : archives.objects.get(new URL(url).pathname.slice(1)),
      });
      await assert.rejects(run(), Refused);
      assert.equal(storage.objects.has(listingKey), false);
    });

  test("writes nothing when main moved while it published", async () => {
    const draw = await quarkRepository("quark-draw");
    const { storage, run } = publishing({ "quark-draw": draw }, [pinOf("quark-draw", draw)], {
      stillTip: async () => false,
    });
    await assert.rejects(run(), /main moved past/);
    assert.equal(storage.objects.has(listingKey), false);
  });

  test("refuses a repository named in SHA-256, in words, before fetching it", async () => {
    const draw = await quarkRepository("quark-draw");
    const entry = { ...pinOf("quark-draw", draw), commit: "a".repeat(64), tree: "b".repeat(64) };
    await assert.rejects(publishing({ "quark-draw": draw }, [entry]).run(), /SHA-256/);
  });
});

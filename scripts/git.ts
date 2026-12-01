import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Refused } from "./listing.ts";

const run = promisify(execFile);

/** How long one git command may take: a fetch of a quark's whole history
 * without its files is the longest. */
const GIT_MS = 10 * 60_000;

/** One file of a commit, by its path from the repository's root. */
export interface CommitFile {
  path: string;
  /** Whether the path's bytes are UTF-8: one that isn't reads as another name. */
  utf8: boolean;
  /** Git's mode: 100644, 100755, 120000 (a link) or 160000 (a submodule). */
  mode: string;
  object: string;
  size: number;
}

/** One commit of a repository, fetched alone, read from Git's objects: no
 * checkout, so no filter, hook or attribute of the repository runs. */
export interface Commit {
  commit: string;
  tree: string;
  files: CommitFile[];
  read(object: string): Promise<Buffer>;
  /** Whether the commit is on the repository's default branch now. */
  onDefaultBranch(): Promise<boolean>;
  close(): Promise<void>;
}

/** What a `git` child is given of the environment: enough to run, and none
 * of the publish's secrets, nor the person's own Git configuration. */
const gitEnvironment = (home: string) => ({
  PATH: process.env.PATH ?? "",
  ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
});

const git = async (cwd: string, args: string[], maxBuffer = 256 * 1024 * 1024) =>
  (
    await run("git", args, {
      cwd,
      encoding: "buffer",
      maxBuffer,
      timeout: GIT_MS,
      env: gitEnvironment(cwd),
    })
  ).stdout;

/** `git ls-tree -r -l -z` as files, each path kept as its bytes say. */
function filesOf(listed: Buffer): CommitFile[] {
  const files: CommitFile[] = [];
  let start = 0;
  for (let end = listed.indexOf(0); end >= 0; end = listed.indexOf(0, start)) {
    const line = listed.subarray(start, end);
    start = end + 1;
    const tab = line.indexOf(9);
    const [mode = "", , object = "", size = "0"] = line
      .subarray(0, tab)
      .toString("latin1")
      .split(/ +/);
    const raw = line.subarray(tab + 1);
    const path = raw.toString("utf8");
    files.push({
      path,
      utf8: Buffer.from(path, "utf8").equals(raw),
      mode,
      object,
      size: size === "-" ? 0 : Number(size),
    });
  }
  return files;
}

/** Exactly `commit` of the repository at `url`, shallow, in a scratch
 * repository its `close` removes. A commit the host doesn't have is refused. */
export async function fetchCommit(url: string, commit: string): Promise<Commit> {
  const folder = await mkdtemp(join(tmpdir(), "quarks-pin-"));
  const close = () => rm(folder, { recursive: true, force: true });
  try {
    const shallow = join(folder, "commit");
    await run("git", ["init", "-q", "--bare", shallow], {
      env: gitEnvironment(folder),
      timeout: GIT_MS,
    });
    try {
      await git(shallow, ["fetch", "-q", "--depth", "1", "--no-tags", "--", url, commit]);
      await git(shallow, ["cat-file", "-e", `${commit}^{commit}`]);
    } catch {
      throw new Refused(`${url} has no commit ${commit}`);
    }
    const tree = (await git(shallow, ["rev-parse", `${commit}^{tree}`])).toString("utf8").trim();
    const files = filesOf(await git(shallow, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit]));
    return {
      commit,
      tree,
      files,
      read: (object) => git(shallow, ["cat-file", "blob", object]),
      // The branch's history without its files, into a repository of its own:
      // the shallow one can't say what a commit descends from.
      onDefaultBranch: async () => {
        const history = join(folder, "history");
        await run("git", ["init", "-q", "--bare", history], {
          env: gitEnvironment(folder),
          timeout: GIT_MS,
        });
        await git(history, ["fetch", "-q", "--filter=blob:none", "--no-tags", "--", url, "HEAD"]);
        try {
          await git(history, ["merge-base", "--is-ancestor", commit, "FETCH_HEAD"]);
          return true;
        } catch {
          return false;
        }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The commit a branch or tag of `url` names now, or the default branch's. */
export async function resolveRef(url: string, ref?: string): Promise<string> {
  const listed = (
    await git(tmpdir(), [
      "ls-remote",
      "--",
      url,
      ...(ref ? [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`] : ["HEAD"]),
    ])
  )
    .toString("utf8")
    .trim()
    .split("\n")
    .filter(Boolean);
  const peeled = listed.find((line) => line.endsWith("^{}")) ?? listed[0];
  const commit = peeled?.split("\t")[0];
  if (!commit) throw new Refused(`${url} has no ${ref ?? "default branch"}`);
  return commit;
}

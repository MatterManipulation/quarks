import type { CommitFile } from "./git.ts";

// The paths Matter writes a quark's files to, by the rules it installs them
// by (`src/installer/quark-files.ts` in Matter's repository): a pin whose
// files Matter would refuse can never install, so the publish refuses it.

/** The most Matter takes of one quark's files. */
const LIMITS = { bytes: 256 * 1024 * 1024, files: 50_000 };

/** What some system reads as more than a name: a backslash or a colon, or a
 * control character. */
const unsafeName = (name: string) => /[\\:]/.test(name) || [...name].some((each) => each < " ");
/** Characters macOS ignores when it compares names. */
const IGNORED_BY_HFS = /[‌-‏‪-‮⁪-⁯﻿]/g;

const writable = (path: string) =>
  path.split("/").every((name) => {
    if (name === "" || name === "." || name === ".." || unsafeName(name)) return false;
    const folded = name
      .replace(IGNORED_BY_HFS, "")
      .replace(/[. ]+$/, "")
      .toLowerCase();
    return folded !== ".git" && folded !== "git~1";
  });

/** Why Matter would refuse a commit's files, or none. */
export function pathRefusal(files: readonly CommitFile[]): string | undefined {
  if (files.length > LIMITS.files) return `It holds more than ${LIMITS.files} files`;
  if (files.reduce((sum, file) => sum + file.size, 0) > LIMITS.bytes)
    return `Its files are more than ${LIMITS.bytes} bytes`;
  const seen = new Map<string, string>();
  for (const { path, utf8, mode } of files) {
    if (!utf8) return `${JSON.stringify(path)} isn't a name in UTF-8`;
    if (mode !== "100644" && mode !== "100755")
      return `${path} is a link or a submodule, which Matter doesn't install`;
    if (!writable(path))
      return `${JSON.stringify(path)} is a Git folder or a name that could reach outside the quark's folder`;
    const names = path.split("/");
    for (let end = 1; end <= names.length; end++) {
      const prefix = names.slice(0, end).join("/");
      const folded = prefix.normalize("NFC").toLowerCase();
      const before = seen.get(folded);
      if (before === undefined) seen.set(folded, prefix);
      else if (before !== prefix || end === names.length)
        return `${JSON.stringify(path)} differs from another file's name only by case`;
    }
  }
  return undefined;
}

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { resolveGitDirsSync, sha256Hex } from "./build-cache.mjs";

export const fingerprint = (...values) => sha256Hex(JSON.stringify(values));

function fileIdentity(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });

  if (!stat) return null;

  if (stat.isSymbolicLink()) return ["link", readlinkSync(path)];

  if (!stat.isFile()) throw new Error("Cannot identify a non-file input.");

  return [stat.mode, sha256Hex(readFileSync(path))];
}

// INVARIANT: Git's index alone misses both new files and edits to already dirty files.
export function sourceSnapshot(root, base) {
  if (!resolveGitDirsSync(root)) return null;

  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const checkout = git("rev-parse", "--show-toplevel").trimEnd();
  const head = git("rev-parse", "--verify", "HEAD").trim();

  const target = base
    ? git(
        "rev-parse",
        "--verify",
        "--end-of-options",
        base + "^{commit}",
      ).trim()
    : null;

  const tracked = git(
    "-C",
    checkout,
    "diff",
    "--no-ext-diff",
    "--no-renames",
    "--name-only",
    "-z",
    head,
    "--",
  );

  const others = git(
    "-C",
    checkout,
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  );

  const paths = [
    ...new Set((tracked + others).split("\0").filter(Boolean)),
  ].sort();

  return fingerprint(
    root,
    head,
    target,
    process.execPath,
    process.version,
    process.platform,
    process.arch,
    process.env.NODE_OPTIONS,
    process.env.NODE_ENV,
    process.env.PATH,
    fileIdentity(join(checkout, ".npmrc")),
    paths.map((path) => [path, fileIdentity(join(checkout, path))]),
  );
}

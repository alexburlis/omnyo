import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import { resolveGitDirsSync, sha256Hex } from "./build-cache.mjs";

export const fingerprint = (...values) => sha256Hex(JSON.stringify(values));

const chunkSize = 256 * 1024;

function hashFile(path, buffer) {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");

  try {
    for (;;) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null);

      if (bytes === 0) return hash.digest("hex");
      hash.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
}

function fileIdentity(path, scratch) {
  const stat = lstatSync(path, { throwIfNoEntry: false });

  if (!stat) return null;

  if (stat.isSymbolicLink()) return ["link", readlinkSync(path)];

  if (!stat.isFile()) throw new Error("Cannot identify a non-file input.");

  const digest =
    stat.size <= chunkSize
      ? sha256Hex(readFileSync(path))
      : hashFile(path, (scratch.buffer ??= Buffer.allocUnsafe(chunkSize)));

  return [stat.mode, digest];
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

  const revision = git(
    "rev-parse",
    "--show-toplevel",
    "--verify",
    "HEAD",
  ).trimEnd();

  const split = revision.lastIndexOf("\n");

  if (split < 0) throw new Error("Missing Git checkout or revision.");
  const checkout = revision.slice(0, split).trimEnd();
  const head = revision.slice(split + 1);
  const scratch = {};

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
    fileIdentity(join(checkout, ".npmrc"), scratch),
    paths.map((path) => [path, fileIdentity(join(checkout, path), scratch)]),
  );
}

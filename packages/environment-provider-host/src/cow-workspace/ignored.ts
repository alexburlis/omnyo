import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { CowWorkspaceInstance } from "./types.js";

type IgnoredSnapshot = Pick<
  CowWorkspaceInstance,
  "presealedIgnoredPaths" | "presealedIgnoredDigest"
>;

function ignoredPaths(porcelain: string) {
  const paths = new Set<string>();

  for (const entry of porcelain.split("\0")) {
    if (entry.startsWith("!! ")) paths.add(entry.slice(3));
  }

  return [...paths].sort();
}

function dependencyDirectory(entry: string) {
  return entry === "node_modules/" || entry.endsWith("/node_modules/");
}

async function ignoredDigest(
  root: string,
  entries: string[],
  signal?: AbortSignal,
) {
  const hash = createHash("sha256");

  async function visit(name: string, dependency = false): Promise<void> {
    signal?.throwIfAborted();

    if (name.includes("\uFFFD"))
      throw new Error("Ambiguous ignored file name.");
    const file = path.join(root, name);
    const stat = await fs.lstat(file, { bigint: true });

    if (dependency) {
      if (!stat.isDirectory()) throw new Error("Dependency directory changed.");

      return;
    }

    hash.update(name).update("\0").update(String(stat.mode)).update("\0");

    if (stat.isDirectory()) {
      for (const child of (await fs.readdir(file)).sort()) {
        await visit(`${name}/${child}`);
      }
    } else if (stat.isSymbolicLink()) {
      hash.update(await fs.readlink(file, { encoding: "buffer" })).update("\0");
    } else if (stat.isFile()) {
      const handle = await fs.open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );

      try {
        const content = createHash("sha256");

        for await (const chunk of handle.createReadStream({
          signal,
          autoClose: false,
        })) {
          content.update(chunk as Buffer);
        }

        hash.update(content.digest());
      } finally {
        await handle.close();
      }
    } else {
      throw new Error("Unsupported ignored file type.");
    }

    const after = await fs.lstat(file, { bigint: true });

    if (
      stat.ino !== after.ino ||
      stat.dev !== after.dev ||
      stat.ctimeNs !== after.ctimeNs
    )
      throw new Error("Ignored file changed during verification.");
  }

  for (const entry of entries) {
    const name = entry.replace(/\/$/u, "");
    const parts = name.split("/");

    if (
      parts.some((part) => !part || part === "." || part === "..") ||
      (process.platform === "win32" && /[\\:]/u.test(name))
    )
      throw new Error("Invalid ignored file path.");

    let parent = root;

    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);

      if (!(await fs.lstat(parent)).isDirectory())
        throw new Error("Ignored file parent changed.");
    }

    await visit(name, dependencyDirectory(entry));
  }

  return hash.digest("hex");
}

export async function snapshotIgnoredFiles(
  root: string,
  porcelain: string,
  signal?: AbortSignal,
): Promise<IgnoredSnapshot> {
  const presealedIgnoredPaths = ignoredPaths(porcelain);

  return {
    presealedIgnoredPaths,
    presealedIgnoredDigest: await ignoredDigest(
      root,
      presealedIgnoredPaths,
      signal,
    ),
  };
}

export async function hasUnpreservedIgnoredFiles(
  root: string,
  porcelain: string,
  snapshot: IgnoredSnapshot | null,
  signal?: AbortSignal,
): Promise<boolean> {
  const entries = ignoredPaths(porcelain);

  if (!snapshot) return entries.length > 0;
  const sealed = new Set(snapshot.presealedIgnoredPaths);

  if (entries.some((entry) => !sealed.has(entry))) return true;

  if (
    !snapshot.presealedIgnoredDigest &&
    entries.some((entry) => !dependencyDirectory(entry))
  )
    return true;

  try {
    const digest = await ignoredDigest(root, entries, signal);

    return (
      snapshot.presealedIgnoredDigest !== undefined &&
      digest !== snapshot.presealedIgnoredDigest
    );
  } catch {
    signal?.throwIfAborted();

    return true;
  }
}

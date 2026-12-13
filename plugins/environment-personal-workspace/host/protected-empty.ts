import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, readdir, rmdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ProtectedDirectory, ProtectedDirectoryKey } from "../contract.js";

function location(dataDir: string, key: ProtectedDirectoryKey) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        key.hostId,
        key.workspaceId,
        key.projectId,
        key.assignmentId,
        key.generation,
        key.audience,
        key.operationId,
      ]),
    )
    .digest("hex");

  const root = resolve(dataDir, "private-empty");

  return { root, path: join(root, digest) };
}

async function verifyDirectory(path: string) {
  const info = await lstat(path, { bigint: true });

  if (
    !info.isDirectory() ||
    (info.mode & 0o077n) !== 0n ||
    info.uid !== BigInt(process.getuid!()) ||
    (await realpath(path)) !== path
  )
    throw new Error("Cannot verify private directory ownership.");

  return [info.dev, info.ino, info.birthtimeNs].join("-");
}

export async function provisionEmpty(
  dataDir: string,
  key: ProtectedDirectoryKey,
  previous: ProtectedDirectory | null,
) {
  if (!process.getuid)
    throw new Error(
      "Private directory ownership checks are unsupported on this host.",
    );
  const canonical = await realpath(dataDir);
  const { root, path } = location(canonical, key);

  if (!previous) await mkdir(root, { mode: 0o700, recursive: true });
  await verifyDirectory(root);

  if (!previous) {
    await mkdir(path, { mode: 0o700 });
  }

  const identity = await verifyDirectory(path);

  if (previous && (previous.path !== path || previous.identity !== identity))
    throw new Error("Private directory changed.");

  if ((await readdir(path)).length)
    throw new Error("Private workspace contains unsaved files.");

  return { path, identity };
}

export async function retireEmpty(
  dataDir: string,
  key: ProtectedDirectoryKey,
  previous: ProtectedDirectory,
) {
  const { path } = await provisionEmpty(dataDir, key, previous);

  await rmdir(path);

  return { removed: true };
}

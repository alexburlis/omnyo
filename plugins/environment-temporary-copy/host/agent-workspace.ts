import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, rmdir } from "node:fs/promises";
import { join } from "node:path";

async function location(dataDir: string, pathKey: string) {
  const root = join(await realpath(dataDir), "agent-workspaces");
  const name = createHash("sha256").update(pathKey).digest("hex");

  return { root, path: join(root, name) };
}

async function directoryIdentity(path: string) {
  const info = await lstat(path, { bigint: true });

  if (
    !info.isDirectory() ||
    (process.getuid &&
      (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n)) ||
    (await realpath(path)) !== path
  )
    throw new Error("Cannot verify agent workspace ownership.");

  return [info.dev, info.ino, info.birthtimeNs].join("-");
}

export async function createAgentWorkspace(dataDir: string, pathKey: string) {
  const { root, path } = await location(dataDir, pathKey);

  await mkdir(root, { mode: 0o700, recursive: true });
  await directoryIdentity(root);
  await mkdir(path, { mode: 0o700 });

  return { path, identity: await directoryIdentity(path) };
}

export async function removeAgentWorkspace(
  dataDir: string,
  workspace: { pathKey: string; path: string; identity: string },
) {
  const { root, path } = await location(dataDir, workspace.pathKey);

  if (path !== workspace.path) throw new Error("Agent workspace path changed.");

  try {
    await directoryIdentity(root);

    if ((await directoryIdentity(path)) !== workspace.identity)
      throw new Error("Agent workspace identity changed.");

    await rmdir(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
}

import fs from "node:fs/promises";
import path from "node:path";
import { WorkspaceError } from "omnyo-environment-provider-host/git";
import {
  readInstanceMountMetadataForWorktree,
  resolveAutomaticBase,
  type AutomaticBaseRequest,
  type CowWorkspaceEngine,
} from "omnyo-environment-provider-host/cow-workspace";

export async function forkPreparedWorktree(
  engine: CowWorkspaceEngine,
  args: AutomaticBaseRequest & {
    targetPath: string;
    branchName: string;
  },
) {
  const { targetPath, branchName, ...request } = args;
  const { sourcePath, targetCommit, signal } = request;
  const base = await resolveAutomaticBase(engine, request);

  signal?.throwIfAborted();

  if (!base) return null;

  return engine.forkWorkspace({
    sourcePath,
    targetPath,
    branchName,
    baseRef: targetCommit,
    branchMode: "create",
    basePolicy: "require-existing",
    requirePreparedBase: true,
    allowIncrementalSetup: false,
    signal,
  });
}

export async function recoverWorktreeImage(
  engine: CowWorkspaceEngine | undefined,
  target: string,
  signal?: AbortSignal,
) {
  const instance = await engine?.findInstanceByWorktreePath(target);

  const mismatch = () =>
    new WorkspaceError(
      "worktree_identity",
      `The worktree image for ${target} could not be verified. Its contents were preserved.`,
    );

  if (!instance || !engine) {
    if (await readInstanceMountMetadataForWorktree(target)) throw mismatch();

    return null;
  }

  if (
    instance.worktreePath !== target ||
    instance.mountPoint !== path.dirname(target) ||
    (instance.phase !== "ready" && instance.phase !== "unmounted")
  )
    throw mismatch();

  const active = await engine.ensureMounted(instance.instanceId, signal);

  const [metadata, image, directory] = await Promise.all([
    readInstanceMountMetadataForWorktree(target),
    fs.lstat(active.imagePath, { bigint: true }),
    fs.lstat(target, { bigint: true }),
  ]);

  const owner = active.ownership;

  if (
    !metadata ||
    !owner ||
    metadata.cowRoot !== engine.store.cowRoot ||
    metadata.instanceId !== active.instanceId ||
    metadata.baseId !== active.baseId ||
    metadata.worktreePath !== target ||
    metadata.imagePath !== active.imagePath ||
    active.worktreePath !== target ||
    String(image.dev) !== owner.imageDev ||
    String(image.ino) !== owner.imageIno ||
    !directory.isDirectory() ||
    String(directory.ino) !== owner.ino ||
    String(directory.birthtimeNs) !== owner.birthtimeNs
  )
    throw mismatch();

  return active;
}

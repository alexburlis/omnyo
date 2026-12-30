import fs from "node:fs/promises";
import path from "node:path";
import {
  inspectDirectoryProcesses,
  resolveContainedPath,
} from "@omnyo/process-utils";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "./command-errors.js";
import { resolveNonSymlinkDirectoryPath } from "./command-handlers/root-path.js";
import { removeThreadManagedCopies } from "./managed-files.js";
import { getSharedDirectoryProcessInspectionSession } from "./native-session-path.js";

async function resolveThreadStoragePath(args: {
  rootPath: string;
  threadId: string;
  missingDirectory: "ignore" | "error";
}): Promise<string | null> {
  const candidate = resolveContainedPath({
    rootPath: args.rootPath,
    candidatePath: path.join(args.rootPath, args.threadId),
  });

  if (candidate === null || path.basename(candidate) !== args.threadId)
    throw new CommandDispatchError(
      "invalid_path",
      "Thread storage path escapes the storage root",
    );

  try {
    const root = await resolveNonSymlinkDirectoryPath({
      path: args.rootPath,
      description: "Thread storage root",
    });

    const target = await resolveNonSymlinkDirectoryPath({
      path: candidate,
      description: "Thread storage directory",
    });

    if (
      resolveContainedPath({ rootPath: root, candidatePath: target }) === null
    )
      throw new CommandDispatchError(
        "invalid_path",
        "Thread storage path escapes the storage root",
      );

    return target;
  } catch (error) {
    if (
      args.missingDirectory === "ignore" &&
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return null;
    throw error;
  }
}

export async function removeThreadStorage(args: {
  rootPath: string;
  threadId: string;
  missingDirectory: "ignore" | "error";
}): Promise<void> {
  const storagePath = await resolveThreadStoragePath(args);

  if (storagePath === null)
    return removeThreadManagedCopies(args.rootPath, args.threadId);
  const receiptPath = path.join(storagePath, "storage-retention.json");

  async function requireUnretained() {
    try {
      await fs.lstat(receiptPath);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return;
      throw error;
    }

    throw new ExpectedCommandDispatchError(
      "command_failed",
      "Thread storage has a retention receipt",
    );
  }

  const before = await fs.lstat(storagePath);
  await requireUnretained();

  const inspection = await inspectDirectoryProcesses(storagePath, undefined, {
    session: getSharedDirectoryProcessInspectionSession(),
  });

  if (inspection.kind !== "idle") {
    const message = inspection.message?.trim();

    throw new ExpectedCommandDispatchError(
      "command_failed",
      `Thread storage may still be in use (${message ? `${inspection.kind}: ${message}` : inspection.kind})`,
    );
  }

  await requireUnretained();
  const currentPath = await resolveThreadStoragePath(args);

  if (currentPath === null) return;
  const after = await fs.lstat(currentPath);

  if (
    currentPath !== storagePath ||
    !before.isDirectory() ||
    !after.isDirectory() ||
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.ctimeMs !== after.ctimeMs
  )
    throw new ExpectedCommandDispatchError(
      "command_failed",
      "Thread storage directory changed during cleanup",
    );
  await fs.rm(storagePath, {
    recursive: true,
    force: args.missingDirectory === "ignore",
  });
  await removeThreadManagedCopies(args.rootPath, args.threadId);
}

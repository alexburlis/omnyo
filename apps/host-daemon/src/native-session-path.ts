import fs from "node:fs/promises";
import { inspectDirectoryProcesses } from "@omnyo/process-utils";

export async function checkedPath(target: string, directory = false) {
  const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  if (!stat) return null;

  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    (await fs.realpath(target)) !== target
  ) {
    throw new Error("Unsafe native session path");
  }

  return stat;
}

export async function requireIdle(target: string) {
  const inspection = await inspectDirectoryProcesses(target, undefined, {
    allowFile: true,
  });

  if (inspection.kind !== "idle")
    throw new Error("Native session may still be in use");
}

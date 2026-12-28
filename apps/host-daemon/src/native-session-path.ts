import fs from "node:fs/promises";
import {
  inspectDirectoryProcesses,
  type DirectoryProcessInspection,
  type DirectoryProcessInspectionSession,
} from "@omnyo/process-utils";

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

function formatInspectionReason(
  inspection: Exclude<DirectoryProcessInspection, { kind: "idle" }>,
): string {
  const message = inspection.message?.trim();

  return message ? `${inspection.kind}: ${message}` : inspection.kind;
}

export async function requireIdle(
  target: string,
  session?: DirectoryProcessInspectionSession,
) {
  const inspection = await inspectDirectoryProcesses(target, undefined, {
    allowFile: true,
    ...(session === undefined ? {} : { session }),
  });

  if (inspection.kind !== "idle")
    throw new Error(
      `Native session may still be in use (${formatInspectionReason(inspection)})`,
    );
}

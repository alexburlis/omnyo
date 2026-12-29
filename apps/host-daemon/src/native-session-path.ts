import fs from "node:fs/promises";
import {
  createDirectoryProcessInspectionSession,
  inspectDirectoryProcesses,
  type DirectoryProcessInspection,
  type DirectoryProcessInspectionSession,
} from "@omnyo/process-utils";

const SHARED_PROCESS_INSPECTION_TTL_MS = 2_000;

let sharedInspectionSession: DirectoryProcessInspectionSession | undefined;

export function getSharedDirectoryProcessInspectionSession(): DirectoryProcessInspectionSession {
  if (sharedInspectionSession === undefined) {
    sharedInspectionSession = createDirectoryProcessInspectionSession(
      SHARED_PROCESS_INSPECTION_TTL_MS,
    );
  }

  return sharedInspectionSession;
}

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
  session: DirectoryProcessInspectionSession = getSharedDirectoryProcessInspectionSession(),
) {
  const inspection = await inspectDirectoryProcesses(target, undefined, {
    allowFile: true,
    session,
  });

  if (inspection.kind !== "idle")
    throw new Error(
      `Native session may still be in use (${formatInspectionReason(inspection)})`,
    );
}

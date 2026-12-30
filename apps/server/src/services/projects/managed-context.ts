import {
  getLatestThreadSequence,
  projectAttachments,
  projectAttachmentThreads,
  type DbConnection,
  type DbQueryConnection,
} from "@omnyo/db";
import {
  MANAGED_FILE_PREFIX,
  parseManagedFileKey,
  type Thread,
} from "@omnyo/domain";
import { and, eq, like } from "drizzle-orm";
import { sharedThreadAttachmentPaths } from "../threads/timeline.js";
import { ApiError } from "../../errors.js";

export function retainedManagedFiles(db: DbQueryConnection, threadId: string) {
  return db
    .select({ file: projectAttachments })
    .from(projectAttachments)
    .innerJoin(
      projectAttachmentThreads,
      eq(projectAttachments.id, projectAttachmentThreads.attachmentId),
    )
    .where(
      and(
        eq(projectAttachmentThreads.threadId, threadId),
        like(projectAttachments.storedPath, MANAGED_FILE_PREFIX + "%"),
      ),
    )
    .all()
    .map((row) => row.file);
}

export function activeManagedFiles(
  db: DbConnection,
  thread: Thread,
  maxSeq?: number,
  skipUnlinked = false,
) {
  const retained = retainedManagedFiles(db, thread.id);

  if (skipUnlinked && !retained.length) return [];

  const paths = sharedThreadAttachmentPaths(db, thread, {
    completedTurnDisplay: "flat",
    includeClearedContextHistory: false,
    maxSeq: maxSeq ?? getLatestThreadSequence(db, { threadId: thread.id }),
  });

  const byPath = new Map(retained.map((file) => [file.storedPath, file]));

  return Array.from(paths)
    .filter((path) => path.startsWith(MANAGED_FILE_PREFIX))
    .map((path) => {
      const file = byPath.get(path);
      const ref = parseManagedFileKey(path);

      if (
        !file ||
        !ref ||
        ref.threadId !== thread.id ||
        file.projectId !== thread.projectId ||
        !file.readyAt ||
        file.deletionClaimedAt !== null
      )
        throw new ApiError(
          409,
          "placement_refused",
          "A required attachment is no longer available. Reattach it before moving.",
        );

      return file;
    });
}

export function hasManagedContext(db: DbConnection, thread: Thread) {
  return activeManagedFiles(db, thread, undefined, true).length > 0;
}

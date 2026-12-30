import {
  projectAttachments,
  projectAttachmentThreads,
  getLatestThreadSequence,
  type DbConnection,
} from "@omnyo/db";
import { MANAGED_FILE_PREFIX } from "@omnyo/domain";
import { and, eq, isNull, isNotNull } from "drizzle-orm";
import type { RequestPrincipal } from "../../request-context.js";
import { requirePublicThread } from "../lib/entity-lookup.js";
import { sharedThreadAttachmentPaths } from "./timeline.js";

export function listSharedThreadAttachments(
  db: DbConnection,
  principal: RequestPrincipal,
  threadId: string,
) {
  const thread = requirePublicThread(db, threadId, {
    principal,
    action: "view",
  });

  const visiblePaths = sharedThreadAttachmentPaths(db, thread, {
    completedTurnDisplay: "flat",
    includeClearedContextHistory: false,
    maxSeq: getLatestThreadSequence(db, { threadId }),
  });

  return db
    .select({
      path: projectAttachments.storedPath,
      projectId: projectAttachments.projectId,
      name: projectAttachments.originalName,
      mimeType: projectAttachments.mimeType,
      sizeBytes: projectAttachments.sizeBytes,
    })
    .from(projectAttachments)
    .innerJoin(
      projectAttachmentThreads,
      eq(projectAttachmentThreads.attachmentId, projectAttachments.id),
    )
    .where(
      and(
        eq(projectAttachmentThreads.threadId, threadId),
        eq(projectAttachments.projectId, thread.projectId),
        eq(projectAttachments.ownerUserId, thread.ownerUserId),
        isNotNull(projectAttachments.readyAt),
        isNull(projectAttachments.deletionClaimedAt),
      ),
    )
    .all()
    .filter(
      (attachment) =>
        !attachment.path.startsWith(MANAGED_FILE_PREFIX) &&
        visiblePaths.has(attachment.path),
    )
    .map((attachment) => ({
      ...attachment,
      url: `/api/v1/projects/${encodeURIComponent(attachment.projectId)}/attachments/content?threadId=${encodeURIComponent(threadId)}&path=${encodeURIComponent(attachment.path)}`,
    }));
}

import { and, eq } from "drizzle-orm";
import {
  getThread,
  threadPluginMetadata,
  type DbConnection,
  type DbQueryConnection,
} from "@omnyo/db";
import type { ThreadWorkWait } from "@omnyo/domain";
import { resolveQuestionOwnerThread } from "./thread-parent.js";

export const PARENT_QUESTION_NAMESPACE = "omnyo-core-parent-question";

function parentMetadata(parentId: string) {
  return JSON.stringify({ parentId });
}

export function recordParentQuestion(
  db: DbQueryConnection,
  threadId: string,
  parentId: string,
) {
  const metadataJson = parentMetadata(parentId);
  db.insert(threadPluginMetadata)
    .values({ threadId, pluginId: PARENT_QUESTION_NAMESPACE, metadataJson })
    .onConflictDoUpdate({
      target: [threadPluginMetadata.threadId, threadPluginMetadata.pluginId],
      set: { metadataJson },
    })
    .run();
}

export function resolveParentQuestion(
  db: DbQueryConnection,
  threadId: string,
  senderId: string,
) {
  return (
    db
      .delete(threadPluginMetadata)
      .where(
        and(
          eq(threadPluginMetadata.threadId, threadId),
          eq(threadPluginMetadata.pluginId, PARENT_QUESTION_NAMESPACE),
          eq(threadPluginMetadata.metadataJson, parentMetadata(senderId)),
        ),
      )
      .run().changes > 0
  );
}

export function parentQuestionWait(
  db: DbConnection,
  threadId: string,
  metadataJson: string,
): ThreadWorkWait | null {
  const child = getThread(db, threadId);

  if (!child || child.archivedAt !== null || child.deletedAt !== null)
    return null;
  const parent = resolveQuestionOwnerThread({ db }, child);

  if (parent === null || parentMetadata(parent.id) !== metadataJson)
    return null;

  return {
    id: `parent-question:${threadId}`,
    reason: "Waiting for parent",
    actor: { kind: "thread", id: parent.id, label: "Parent chat" },
  };
}

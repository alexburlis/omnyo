import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import { events, threadComments } from "../schema.js";

export type ThreadCommentRow = typeof threadComments.$inferSelect;

export type CreateThreadCommentInput = Pick<
  ThreadCommentRow,
  "threadId" | "authorUserId" | "anchorMessageId" | "body"
> & { id?: string; kind?: ThreadCommentRow["kind"] };

export function getThreadComment(
  db: DbQueryConnection,
  threadId: string,
  id: string,
): ThreadCommentRow | undefined {
  return db
    .select()
    .from(threadComments)
    .where(
      and(eq(threadComments.threadId, threadId), eq(threadComments.id, id)),
    )
    .get();
}

export function listThreadComments(
  db: DbQueryConnection,
  threadId: string,
): ThreadCommentRow[] {
  return db
    .select()
    .from(threadComments)
    .where(
      and(
        eq(threadComments.threadId, threadId),
        isNull(threadComments.deletedAt),
      ),
    )
    .orderBy(asc(threadComments.createdAt), asc(threadComments.id))
    .all();
}

export function threadHasCommentAnchor(
  db: DbQueryConnection,
  threadId: string,
  messageId: string,
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, threadId),
          eq(events.itemId, messageId),
          inArray(events.itemKind, ["userMessage", "agentMessage"]),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function createThreadComment(
  db: DbQueryConnection,
  input: CreateThreadCommentInput,
): ThreadCommentRow | undefined {
  const now = Date.now();

  return db
    .insert(threadComments)
    .values({
      ...input,
      id: input.id ?? `comment_${randomUUID()}`,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: threadComments.id })
    .returning()
    .get();
}

export function updateThreadComment(
  db: DbQueryConnection,
  input: { threadId: string; id: string; body: string },
): ThreadCommentRow | undefined {
  return db
    .update(threadComments)
    .set({ body: input.body, updatedAt: Date.now() })
    .where(
      and(
        eq(threadComments.threadId, input.threadId),
        eq(threadComments.id, input.id),
        isNull(threadComments.deletedAt),
      ),
    )
    .returning()
    .get();
}

export function deleteThreadComment(
  db: DbQueryConnection,
  input: { threadId: string; id: string },
): boolean {
  const now = Date.now();

  return (
    db
      .update(threadComments)
      .set({ body: "[deleted]", deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(threadComments.threadId, input.threadId),
          eq(threadComments.id, input.id),
          isNull(threadComments.deletedAt),
        ),
      )
      .run().changes > 0
  );
}

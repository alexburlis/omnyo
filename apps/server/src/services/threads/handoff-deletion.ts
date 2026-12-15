import { createHmac, randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  threads,
  events,
  environments,
  nativeThreadImports,
  nativeWriter,
  nativeWriterHeld,
  isPrivateBotThread,
  type DbQueryConnection,
} from "@omnyo/db";
import type { ThreadChildSummaryResponse } from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";

const previewKey = randomBytes(32);

function changed(): never {
  throw new ApiError(
    409,
    "retention_changed",
    "Review the linked chats again before deleting this conversation.",
  );
}

export function deletionGroup(
  db: DbQueryConnection,
  rootId: string,
  userId: string,
): {
  members: (typeof threads.$inferSelect)[];
  preview: ThreadChildSummaryResponse["handoffDeletion"];
} {
  const members = db
    .select()
    .from(threads)
    .where(
      inArray(
        threads.id,
        sql`(
    WITH RECURSIVE members(id) AS (
      SELECT ${rootId}
      UNION SELECT t.id FROM threads t JOIN members m ON t.lifecycle_owner_thread_id=m.id
      UNION SELECT h.source_thread_id FROM thread_handoffs h JOIN members m ON h.target_thread_id=m.id
      UNION SELECT h.target_thread_id FROM thread_handoffs h JOIN members m ON h.source_thread_id=m.id
    ) SELECT id FROM members
  )`,
      ),
    )
    .orderBy(threads.id)
    .all();

  const ids = members.map((t) => t.id);

  const links = db.all<{
    source: string | null;
    target: string;
    completed: number;
  }>(sql`
    SELECT source_thread_id AS source, target_thread_id AS target, 1 AS completed
    FROM thread_handoffs WHERE target_thread_id IN ${ids}
    UNION ALL
    SELECT t.source_thread_id, t.id, 0 FROM threads t
    WHERE t.origin_kind='handoff' AND t.deleted_at IS NULL
      AND (t.id IN ${ids} OR t.source_thread_id IN ${ids})
      AND NOT EXISTS (SELECT 1 FROM thread_handoffs h WHERE h.target_thread_id=t.id AND h.source_thread_id=t.source_thread_id)
    ORDER BY target`);

  if (!links.length) return { members, preview: undefined };
  const incomplete = links.some((link) => !link.completed);

  const byId = new Map(members.map((t) => [t.id, t]));

  for (const link of links) {
    if (!link.completed) continue;
    const target = byId.get(link.target);

    if (
      link.source === null ||
      target?.originKind !== "handoff" ||
      target.sourceThreadId !== link.source ||
      !byId.has(link.source)
    )
      changed();
  }

  const root = byId.get(rootId);

  if (
    !root ||
    members.some(
      (t) =>
        t.ownerUserId !== userId ||
        t.projectId !== root.projectId ||
        t.deletedAt !== null ||
        isPrivateBotThread(db, t.id),
    )
  )
    changed();

  const listed = {
    incomplete,
    members: members.map((t) => ({
      id: t.id,
      providerId: t.providerId,
      dependent:
        t.lifecycleOwnerThreadId !== null && byId.has(t.lifecycleOwnerThreadId),
    })),
    memberIds: ids,
    providers: [...new Set(members.map((t) => t.providerId))],
  };

  const protectedMember = members.some(
    (t) => t.pinnedAt !== null || t.shelvedAt !== null || t.pluginHome,
  );

  if (
    protectedMember ||
    members.some((t) => t.status !== "idle" && t.status !== "error") ||
    nativeWriterHeld(db, ids)
  ) {
    return {
      members,
      preview: {
        ...listed,
        blockedReason: protectedMember
          ? "A listed chat is pinned, on the shelf or reserved by a plugin. Review that chat before deleting."
          : "A listed chat is in use. Try again when it’s idle.",
      },
    };
  }

  const identities = db
    .select({
      thread: events.threadId,
      sequence: events.sequence,
      host: environments.hostId,
      session: events.providerThreadId,
      provider: threads.providerId,
    })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, events.environmentId))
    .where(
      and(inArray(events.threadId, ids), eq(events.type, "thread/identity")),
    )
    .orderBy(events.threadId, events.sequence)
    .all();

  const generations = identities.map((row) =>
    row.host && row.session
      ? nativeWriter(db, {
          hostId: row.host,
          providerId: row.provider,
          sourceProviderThreadId: row.session,
        })?.generation
      : null,
  );

  const imports = db
    .select()
    .from(nativeThreadImports)
    .where(inArray(nativeThreadImports.threadId, ids))
    .orderBy(nativeThreadImports.threadId)
    .all();

  const versions = members.map((t) => [
    t.id,
    t.projectId,
    t.environmentId,
    t.providerId,
    t.claudeProfileBinding,
    t.sourceThreadId,
    t.lifecycleOwnerThreadId,
    t.parentThreadId,
    t.createdAt,
    t.updatedAt,
    t.archivedAt,
    t.status,
    t.statusChangedAt,
    t.pinnedAt,
    t.shelvedAt,
    t.pluginHome,
    t.protectionDigest,
    t.lastMessageAt,
  ]);

  const snapshot = JSON.stringify([
    userId,
    rootId,
    links,
    versions,
    identities,
    generations,
    imports,
  ]);

  const sign = (action: string) =>
    createHmac("sha256", previewKey)
      .update(action)
      .update(snapshot)
      .digest("hex");

  return {
    members,
    preview: {
      ...listed,

      token: sign(incomplete ? "delete-listed" : "delete"),
      ...(!incomplete &&
        members.every((t) => t.archivedAt !== null) && {
          expiryToken: sign("expire"),
        }),
    },
  };
}

export function confirmDeletionGroup(
  db: DbQueryConnection,
  rootId: string,
  userId: string,
  request: {
    archivedBefore?: number | undefined;
    handoffToken?: string | undefined;
  },
) {
  const { members, preview } = deletionGroup(db, rootId, userId);

  const expected =
    request.archivedBefore === undefined
      ? preview?.token
      : preview?.expiryToken;

  if ((preview && !expected) || request.handoffToken !== expected) changed();

  return members;
}

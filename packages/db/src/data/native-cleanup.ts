import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import {
  threads,
  events,
  environments,
  nativeCleanupHolds,
} from "../schema.js";
import { canonicalNativeId, isNativeUuid } from "./native-thread-imports.js";

export function captureNativeCleanupHolds(
  db: DbQueryConnection,
  threadId: string,
  phase: "pending" | "draining" = "pending",
) {
  const identities = db
    .selectDistinct({
      sessionId: events.providerThreadId,
      hostId: environments.hostId,
      providerId: threads.providerId,
      ownerUserId: threads.ownerUserId,
      binding: threads.claudeProfileBinding,
      deletedAt: threads.deletedAt,
    })
    .from(threads)
    .innerJoin(events, eq(events.threadId, threads.id))
    .leftJoin(environments, eq(environments.id, events.environmentId))
    .where(
      and(
        eq(threads.id, threadId),
        isNotNull(threads.deletedAt),
        phase === "draining"
          ? isNotNull(threads.storageDeletedAt)
          : isNull(threads.storageDeletedAt),
        eq(events.type, "thread/identity"),
        isNotNull(events.providerThreadId),
      ),
    )
    .all();

  for (const {
    sessionId,
    hostId,
    providerId,
    ownerUserId,
    binding,
    deletedAt,
  } of identities) {
    if (!sessionId || !isNativeUuid(sessionId) || deletedAt === null) continue;

    if (
      providerId !== "codex" &&
      providerId !== "claude-code" &&
      providerId !== "acp-antigravity"
    )
      continue;

    const knownLocation =
      hostId !== null && (!binding || binding.hostId === hostId);

    const id = canonicalNativeId(sessionId);

    const imported = db.get(sql`SELECT 1 FROM native_thread_imports
      WHERE host_id=${hostId} AND provider_id=${providerId} AND lower(source_provider_thread_id)=${id} LIMIT 1`);

    const upperId = id.toUpperCase();

    const candidateIds =
      sessionId !== id && sessionId !== upperId
        ? [id, upperId, sessionId]
        : [id, upperId];

    const shared =
      db.get(sql`SELECT 1 FROM events e JOIN threads t ON t.id=e.thread_id
      WHERE e.type='thread/identity' AND e.provider_thread_id IN (${sql.join(
        candidateIds.map((value) => sql`${value}`),
        sql`, `,
      )})
        AND e.thread_id!=${threadId}
        AND ${phase === "draining" ? sql`t.storage_deleted_at IS NULL` : sql`t.deleted_at IS NULL`} LIMIT 1`);

    if (phase === "draining" && !shared) continue;

    db.insert(nativeCleanupHolds)
      .values({
        threadId,
        ownerUserId,
        hostId: hostId ?? "",
        providerId,
        sessionId: canonicalNativeId(sessionId),
        profileId: knownLocation ? (binding?.profileId ?? null) : null,
        deletedAt,
        reason: !knownLocation
          ? "unverified-location"
          : imported
            ? "preserved"
            : shared
              ? "not-exclusive"
              : "pending",
      })
      .onConflictDoNothing()
      .run();
  }
}

interface NativeCleanupAcknowledgement {
  kind: "acknowledged";
  threadId: string;
  hostId: string;
  requested?:
    | {
        providerId: string;
        sessionIds: readonly string[];
        claudeProfileId?: string | undefined;
        requireLaunchReceipt?: boolean | undefined;
      }
    | undefined;
  result?:
    | {
        preserved: number;
        antigravityRemovedSessionIds?: readonly string[] | undefined;
        antigravityHolds?:
          | readonly {
              sessionId: string;
              reason:
                | "unverified-location"
                | "unsupported-provider"
                | "preserved"
                | "unconfirmed"
                | "not-exclusive";
            }[]
          | undefined;
        preservedSessionIds?: readonly string[] | undefined;
      }
    | undefined;
}

export function settleNativeCleanupHolds(
  db: DbQueryConnection,
  args:
    | NativeCleanupAcknowledgement
    | { kind: "host-destroyed"; threadId: string; hostId: string }
    | { kind: "unverified-location"; threadId: string },
) {
  if (args.kind !== "acknowledged")
    captureNativeCleanupHolds(db, args.threadId);

  const pending = and(
    eq(nativeCleanupHolds.threadId, args.threadId),
    eq(nativeCleanupHolds.reason, "pending"),
  );

  if (args.kind === "acknowledged") {
    settleAcknowledgedSessions(db, args);
  } else if (args.kind === "host-destroyed") {
    db.update(nativeCleanupHolds)
      .set({ reason: "host-destroyed" })
      .where(and(pending, eq(nativeCleanupHolds.hostId, args.hostId)))
      .run();
  }

  db.update(nativeCleanupHolds)
    .set({ reason: "unverified-location" })
    .where(pending)
    .run();
}

function settleAcknowledgedSessions(
  db: DbQueryConnection,
  args: NativeCleanupAcknowledgement,
) {
  const scope = and(
    eq(nativeCleanupHolds.threadId, args.threadId),
    eq(nativeCleanupHolds.hostId, args.hostId),
    eq(nativeCleanupHolds.reason, "pending"),
  );

  const ids = new Set(args.requested?.sessionIds.map(canonicalNativeId));

  const kept = new Set(
    args.result?.preservedSessionIds?.map(canonicalNativeId),
  );

  if (
    args.result?.preserved === 1 &&
    args.result.preservedSessionIds === undefined &&
    ids.size === 1
  )
    for (const id of ids) kept.add(id);

  const holds = args.result?.antigravityHolds ?? [];

  const reasons = new Map(
    holds.map((row) => [canonicalNativeId(row.sessionId), row.reason]),
  );

  const removed = args.result?.antigravityRemovedSessionIds ?? [];
  const confirmed = new Set(removed.map(canonicalNativeId));

  const exact =
    args.result !== undefined &&
    (args.result.preservedSessionIds === undefined ||
      kept.size === args.result.preservedSessionIds.length) &&
    (args.requested?.providerId !== "acp-antigravity" ||
      (args.requested.requireLaunchReceipt === true &&
        reasons.size === holds.length &&
        reasons.size === kept.size &&
        [...reasons.keys()].every((id) => kept.has(id)) &&
        confirmed.size === removed.length &&
        confirmed.size + kept.size === ids.size &&
        [...confirmed].every((id) => ids.has(id) && !kept.has(id)))) &&
    kept.size === args.result.preserved &&
    [...kept].every((id) => ids.has(id));

  for (const row of db.select().from(nativeCleanupHolds).where(scope).all()) {
    const target = and(
      scope,
      eq(nativeCleanupHolds.providerId, row.providerId),
      eq(nativeCleanupHolds.sessionId, row.sessionId),
    );

    const requested =
      args.requested?.providerId === row.providerId &&
      (args.requested.claudeProfileId ?? null) === row.profileId &&
      ids.has(row.sessionId);

    if (requested && exact && !kept.has(row.sessionId)) {
      db.delete(nativeCleanupHolds).where(target).run();
      db.run(sql`DELETE FROM native_cleanup_holds WHERE reason='not-exclusive' AND host_id=${row.hostId}
        AND session_id=${row.sessionId} AND provider_id=${row.providerId} AND owner_user_id=${row.ownerUserId}
        AND profile_id IS ${row.profileId}
        AND NOT EXISTS (SELECT 1 FROM threads WHERE id=native_cleanup_holds.thread_id
          AND (deleted_at IS NULL OR storage_deleted_at IS NULL))
        AND NOT EXISTS (SELECT 1 FROM events WHERE thread_id=native_cleanup_holds.thread_id
          AND type='thread/identity' AND lower(provider_thread_id)=native_cleanup_holds.session_id)`);
      continue;
    }

    const reason = !requested
      ? "not-exclusive"
      : exact
        ? row.providerId === "acp-antigravity"
          ? (reasons.get(row.sessionId) ?? "unconfirmed")
          : "preserved"
        : "unconfirmed";

    db.update(nativeCleanupHolds).set({ reason }).where(target).run();
  }
}

import { and, eq, isNotNull } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import {
  threads,
  events,
  environments,
  nativeCleanupHolds,
} from "../schema.js";
import { canonicalNativeId, isNativeUuid } from "./native-thread-writers.js";

export function captureNativeCleanupHolds(
  db: DbQueryConnection,
  threadId: string,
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
          : providerId === "acp-antigravity"
            ? "unsupported-provider"
            : "pending",
      })
      .onConflictDoNothing()
      .run();
  }
}

export function settleNativeCleanupHolds(
  db: DbQueryConnection,
  args: {
    threadId: string;
    hostId: string;
    requested?:
      | {
          providerId: string;
          sessionIds: readonly string[];
          claudeProfileId?: string;
        }
      | undefined;
    result?:
      | {
          preserved: number;
          preservedSessionIds?: readonly string[] | undefined;
        }
      | undefined;
  },
) {
  captureNativeCleanupHolds(db, args.threadId);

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

  const exact =
    args.result !== undefined &&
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
      continue;
    }

    const reason = !requested
      ? "not-exclusive"
      : exact
        ? "preserved"
        : "unconfirmed";

    db.update(nativeCleanupHolds).set({ reason }).where(target).run();
  }

  db.update(nativeCleanupHolds)
    .set({ reason: "unverified-location" })
    .where(
      and(
        eq(nativeCleanupHolds.threadId, args.threadId),
        eq(nativeCleanupHolds.reason, "pending"),
      ),
    )
    .run();
}

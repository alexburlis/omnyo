import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import {
  appSettingsValues,
  environments,
  events,
  nativeThreadImports,
  nativeCleanupHolds,
  threads,
} from "../schema.js";
import type { NativeThreadImportSourceKey } from "./native-thread-imports.js";

export interface WriterOperation {
  generation: number;
  operationId: string;
}

export interface NativeWriterScope extends NativeThreadImportSourceKey {
  threadId: string;
  ownerUserId: string;
  environmentId: string;
  profileId: string | null;
  cwd: string;
}

interface TerminalOwner {
  sourceNativeId: string;
  terminalId: string;
  daemonSessionId: string;
  boundary: string;
  accountDigest: string;
  version: string;
  action: "resume" | "fork";
}

export type NativeWriterClaim = NativeWriterScope &
  WriterOperation &
  (
    | { phase: "chat"; requestId: string; turnId: string | null }
    | (TerminalOwner & { phase: "terminal" | "synchronizing" | "review" })
  );

export type NativeWriter =
  | NativeWriterClaim
  | (WriterOperation & { phase: "available" });

const PREFIX = "native-writer.v1.";

export function isNativeUuid(id: string) {
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(id);
}

export function canonicalNativeId(id: string) {
  return isNativeUuid(id) ? id.toLowerCase() : id;
}

function writerKey(key: NativeThreadImportSourceKey) {
  return (
    PREFIX +
    createHash("sha256")
      .update(
        JSON.stringify([
          key.hostId,
          key.providerId,
          canonicalNativeId(key.sourceProviderThreadId),
        ]),
      )
      .digest("hex")
  );
}

export function nativeWriter(
  db: DbQueryConnection,
  key: NativeThreadImportSourceKey,
): NativeWriter | null {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, writerKey(key)))
    .get();

  return row ? (JSON.parse(row.value) as NativeWriter) : null;
}

export function activeNativeWriters(
  db: DbQueryConnection,
  scope?: { threadId: string } | { terminalId: string },
): NativeWriterClaim[] {
  const phase = sql`json_extract(${appSettingsValues.value}, '$.phase')`;

  const filter =
    scope &&
    ("threadId" in scope
      ? sql`json_extract(${appSettingsValues.value}, '$.threadId') = ${scope.threadId}`
      : sql`json_extract(${appSettingsValues.value}, '$.terminalId') = ${scope.terminalId}`);

  return db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(
      and(
        sql`${appSettingsValues.key} GLOB ${PREFIX + "*"}`,
        sql`${phase} != 'available'`,
        filter,
      ),
    )
    .all()
    .map((row) => JSON.parse(row.value) as NativeWriterClaim);
}

export function nativeWriterHeld(
  db: DbQueryConnection,
  threadIds: string[],
  terminalOnly = false,
) {
  if (!threadIds.length) return false;

  const active = activeNativeWriters(db).filter(
    (w) => !terminalOnly || ("terminalId" in w && w.action === "resume"),
  );

  return claimsHeldBy(db, threadIds, active);
}

export function nativeTerminalHeld(db: DbQueryConnection, threadIds: string[]) {
  if (!threadIds.length) return false;

  const active = activeNativeWriters(db).flatMap((writer) => {
    if (writer.phase === "chat") return [];

    return writer.action === "fork"
      ? [writer, { ...writer, sourceProviderThreadId: writer.sourceNativeId }]
      : [writer];
  });

  return claimsHeldBy(db, threadIds, active);
}

function claimsHeldBy(
  db: DbQueryConnection,
  threadIds: string[],
  active: NativeWriterClaim[],
) {
  if (!active.length) return false;

  if (active.some((w) => threadIds.includes(w.threadId))) return true;

  const claims = [
    ...db
      .select({
        hostId: environments.hostId,
        providerId: threads.providerId,
        sourceProviderThreadId: events.providerThreadId,
      })
      .from(events)
      .innerJoin(threads, eq(threads.id, events.threadId))
      .innerJoin(environments, eq(threads.environmentId, environments.id))
      .where(
        and(
          eq(events.type, "thread/identity"),
          inArray(events.threadId, threadIds),
        ),
      )
      .all(),
    ...db
      .select()
      .from(nativeThreadImports)
      .where(inArray(nativeThreadImports.threadId, threadIds))
      .all(),
  ];

  const held = new Set(active.map(writerKey));

  return claims.some(
    (c) =>
      c.sourceProviderThreadId !== null &&
      held.has(
        writerKey({ ...c, sourceProviderThreadId: c.sourceProviderThreadId }),
      ),
  );
}

export function nextWriterOperation(
  previous: NativeWriter | null,
): WriterOperation {
  return {
    operationId: randomUUID(),
    generation: (previous?.generation ?? 0) + 1,
  };
}

export function sameWriterOperation(a: WriterOperation, b: WriterOperation) {
  return a.generation === b.generation && a.operationId === b.operationId;
}

function compareAndSet(
  db: DbQueryConnection,
  scope: NativeThreadImportSourceKey,
  previous: NativeWriter | null,
  next: NativeWriter,
): boolean {
  const key = writerKey(scope);
  const value = JSON.stringify(next);
  const updatedAt = Date.now();

  if (!previous) {
    return (
      db
        .insert(appSettingsValues)
        .values({ key, value, updatedAt })
        .onConflictDoNothing()
        .run().changes === 1
    );
  }

  return (
    db
      .update(appSettingsValues)
      .set({ value, updatedAt })
      .where(
        and(
          eq(appSettingsValues.key, key),
          eq(appSettingsValues.value, JSON.stringify(previous)),
        ),
      )
      .run().changes === 1
  );
}

export function nativeDeletionPending(
  db: DbQueryConnection,
  key: NativeThreadImportSourceKey,
) {
  return (
    db
      .select({ id: nativeCleanupHolds.threadId })
      .from(nativeCleanupHolds)
      .where(
        and(
          eq(nativeCleanupHolds.hostId, key.hostId),
          eq(nativeCleanupHolds.providerId, key.providerId),
          eq(
            nativeCleanupHolds.sessionId,
            canonicalNativeId(key.sourceProviderThreadId),
          ),
          eq(nativeCleanupHolds.reason, "pending"),
        ),
      )
      .get() !== undefined
  );
}

export function compareNativeWriter(
  db: DbQueryConnection,
  previous: NativeWriter | null,
  next: NativeWriterClaim,
): boolean {
  if (previous && previous.phase !== "available") {
    if (
      writerKey(previous) !== writerKey(next) ||
      !sameWriterOperation(previous, next)
    )
      return false;
  } else if (
    next.generation !== (previous?.generation ?? 0) + 1 ||
    nativeDeletionPending(db, next) ||
    ("sourceNativeId" in next &&
      nativeDeletionPending(db, {
        ...next,
        sourceProviderThreadId: next.sourceNativeId,
      }))
  )
    return false;

  return compareAndSet(db, next, previous, next);
}

export function releaseNativeWriter(
  db: DbQueryConnection,
  owner: NativeWriterClaim,
) {
  const { generation, operationId } = owner;

  return compareAndSet(db, owner, owner, {
    generation,
    operationId,
    phase: "available",
  });
}

export function consumeNativeForkPreview(
  db: DbQueryConnection,
  source: NativeThreadImportSourceKey,
  previous: NativeWriter | null,
) {
  if (
    (previous && previous.phase !== "available") ||
    nativeDeletionPending(db, source)
  )
    return false;

  return compareAndSet(db, source, previous, {
    ...nextWriterOperation(previous),
    phase: "available",
  });
}

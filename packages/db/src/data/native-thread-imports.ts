import {
  canonicalNativeId,
  isNativeUuid,
  nativeWriter,
  nativeDeletionPending,
  nativeTerminalHeld,
} from "./native-thread-writers.js";
import { createHash } from "node:crypto";
import {
  and,
  asc,
  eq,
  ne,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { THREAD_CONTEXT_CLEAR_OPERATION } from "@omnyo/domain";
import type { DbQueryConnection, DbTransaction } from "../connection.js";
import {
  environments,
  events,
  nativeThreadImports,
  protectedNativeSessions,
  threads,
  workAttemptThreads,
} from "../schema.js";

const THREAD_EDIT_MESSAGE_OPERATION = "edit_message";

export type NativeThreadImportRow = typeof nativeThreadImports.$inferSelect;

export interface NativeThreadImportSourceKey {
  hostId: string;
  providerId: string;
  sourceProviderThreadId: string;
}

export type NewNativeThreadImport = Omit<NativeThreadImportRow, "threadId">;

export type NativeSessionClaimVia = "import" | "identity";

export interface NativeSessionClaim {
  sourceProviderThreadId: string;
  threadId: string;
  via: NativeSessionClaimVia;
}

export class NativeThreadImportConflictError extends Error {
  constructor() {
    super("This native session is already imported");
    this.name = "NativeThreadImportConflictError";
  }
}

export class NativeSessionUnavailableError extends Error {
  constructor() {
    super("This native session is unavailable");
  }
}

export function nativeSessionExclusions(
  db: DbQueryConnection,
  hostId: string,
  reader: string,
): Set<string> {
  const denied = new Set<string>();

  const add = (provider: string, session: string) =>
    denied.add(
      createHash("sha256")
        .update(JSON.stringify([provider, canonicalNativeId(session)]))
        .digest("hex"),
    );

  for (const row of db.select().from(protectedNativeSessions).all())
    add(row.providerId, row.sessionId);

  const hidden = or(
    ne(threads.ownerUserId, reader),
    isNotNull(threads.protectionDigest),
    isNotNull(threads.protectionScopeJson),
    eq(threads.visibility, "hidden"),
    and(isNotNull(threads.deletedAt), isNull(threads.storageDeletedAt)),
  );

  for (const row of db
    .select({ provider: threads.providerId, session: events.providerThreadId })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(events.type, "thread/identity"),
        isNotNull(events.providerThreadId),
        hidden,
        or(
          isNull(environments.hostId),
          eq(environments.hostId, hostId),
          isNotNull(threads.protectionDigest),
          isNotNull(threads.protectionScopeJson),
        ),
      ),
    )
    .all()) {
    if (row.session) add(row.provider, row.session);
  }

  for (const row of db
    .select({
      provider: nativeThreadImports.providerId,
      session: nativeThreadImports.sourceProviderThreadId,
    })
    .from(nativeThreadImports)
    .innerJoin(threads, eq(threads.id, nativeThreadImports.threadId))
    .where(
      and(
        hidden,
        or(
          eq(nativeThreadImports.hostId, hostId),
          isNotNull(threads.protectionDigest),
          isNotNull(threads.protectionScopeJson),
        ),
      ),
    )
    .all()) {
    add(row.provider, row.session);
  }

  return denied;
}

function hiddenSession(denied: Set<string>, provider: string, id: string) {
  return denied.has(
    createHash("sha256")
      .update(JSON.stringify([provider, canonicalNativeId(id)]))
      .digest("hex"),
  );
}

export function assertNativeSessionReadable(
  db: DbQueryConnection,
  key: NativeThreadImportSourceKey,
  reader: string,
  sourcePath: string,
) {
  const segments = sourcePath.split(/[\\/]/u);
  const filename = segments.at(-1) ?? "";

  const claimed =
    key.providerId === "codex"
      ? filename.replace(/^rollout-(?:\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-)?/u, "")
      : filename;

  if (claimed !== key.sourceProviderThreadId + ".jsonl")
    throw new NativeSessionUnavailableError();
  assertNativeSessionScope(db, key, reader, sourcePath);
}

export function assertNativeSessionScope(
  db: DbQueryConnection,
  key: NativeThreadImportSourceKey,
  reader: string,
  path: string,
) {
  const segments = path.split(/[\\/]/u);

  if (
    segments.some(
      (part) => part === ".." || part.toLowerCase() === ".omnyo-protected",
    ) ||
    hiddenSession(
      nativeSessionExclusions(db, key.hostId, reader),
      key.providerId,
      key.sourceProviderThreadId,
    )
  )
    throw new NativeSessionUnavailableError();
}

function matchesNativeId(
  column:
    | typeof events.providerThreadId
    | typeof nativeThreadImports.sourceProviderThreadId
    | typeof protectedNativeSessions.sessionId,
  id: string,
) {
  return isNativeUuid(id)
    ? sql`lower(${column}) = ${canonicalNativeId(id)}`
    : eq(column, id);
}

export function isProtectedNativeSession(
  db: DbQueryConnection,
  providerId: string,
  id: string,
) {
  return (
    db
      .select({ sessionId: protectedNativeSessions.sessionId })
      .from(protectedNativeSessions)
      .where(
        and(
          eq(protectedNativeSessions.providerId, providerId),
          matchesNativeId(protectedNativeSessions.sessionId, id),
        ),
      )
      .get() !== undefined
  );
}

function sourceKeyWhere(key: NativeThreadImportSourceKey) {
  return and(
    eq(nativeThreadImports.hostId, key.hostId),
    eq(nativeThreadImports.providerId, key.providerId),
    matchesNativeId(
      nativeThreadImports.sourceProviderThreadId,
      key.sourceProviderThreadId,
    ),
  );
}

export function insertNativeThreadImportInTransaction(
  tx: DbTransaction,
  args: { threadId: string; source: NewNativeThreadImport },
): void {
  const writer = nativeWriter(tx, args.source);

  if (
    (writer && writer.phase !== "available") ||
    nativeDeletionPending(tx, args.source)
  )
    throw new NativeSessionUnavailableError();

  const target = tx
    .select({ reader: threads.ownerUserId })
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();

  if (!target) throw new NativeSessionUnavailableError();
  assertNativeSessionReadable(
    tx,
    args.source,
    target.reader,
    args.source.sourcePath,
  );
  tx.delete(nativeThreadImports)
    .where(
      and(
        sourceKeyWhere(args.source),
        inArray(
          nativeThreadImports.threadId,
          tx
            .select({ id: threads.id })
            .from(threads)
            .where(isNotNull(threads.deletedAt)),
        ),
      ),
    )
    .run();

  if (
    listImportClaims(tx, args.source).length > 0 ||
    listIdentityClaims(tx, args.source, true).length > 0
  ) {
    throw new NativeThreadImportConflictError();
  }

  const inserted = tx
    .insert(nativeThreadImports)
    .values({ ...args.source, threadId: args.threadId })
    .onConflictDoNothing()
    .returning({ threadId: nativeThreadImports.threadId })
    .get();

  if (inserted === undefined) {
    throw new NativeThreadImportConflictError();
  }
}

export function deleteNativeThreadImport(
  db: DbQueryConnection,
  threadId: string,
): void {
  db.delete(nativeThreadImports)
    .where(eq(nativeThreadImports.threadId, threadId))
    .run();
}

export function getNativeThreadImport(
  db: DbQueryConnection,
  threadId: string,
): NativeThreadImportRow | null {
  return (
    db
      .select()
      .from(nativeThreadImports)
      .where(eq(nativeThreadImports.threadId, threadId))
      .get() ?? null
  );
}

function listIdentityClaims(
  db: DbQueryConnection,
  args: {
    hostId: string;
    providerId: string;
    sourceProviderThreadId?: string;
  },
  includePendingDeletion = false,
): NativeSessionClaim[] {
  const rows = db
    .select({
      sourceProviderThreadId: events.providerThreadId,
      threadId: events.threadId,
    })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(events.type, "thread/identity"),
        isNotNull(events.providerThreadId),
        args.sourceProviderThreadId === undefined
          ? undefined
          : matchesNativeId(
              events.providerThreadId,
              args.sourceProviderThreadId,
            ),
        eq(threads.providerId, args.providerId),
        includePendingDeletion
          ? or(isNull(threads.deletedAt), isNull(threads.storageDeletedAt))
          : isNull(threads.deletedAt),
        or(isNull(environments.hostId), eq(environments.hostId, args.hostId)),
      ),
    )
    .orderBy(asc(events.createdAt), asc(events.threadId))
    .all();

  return rows.flatMap((row) =>
    row.sourceProviderThreadId === null || row.sourceProviderThreadId === ""
      ? []
      : [
          {
            sourceProviderThreadId: row.sourceProviderThreadId,
            threadId: row.threadId,
            via: "identity" as const,
          },
        ],
  );
}

function listImportClaims(
  db: DbQueryConnection,
  args: {
    hostId: string;
    providerId: string;
    sourceProviderThreadId?: string;
  },
): NativeSessionClaim[] {
  return db
    .select({
      sourceProviderThreadId: nativeThreadImports.sourceProviderThreadId,
      threadId: nativeThreadImports.threadId,
    })
    .from(nativeThreadImports)
    .innerJoin(threads, eq(threads.id, nativeThreadImports.threadId))
    .where(
      and(
        eq(nativeThreadImports.hostId, args.hostId),
        eq(nativeThreadImports.providerId, args.providerId),
        args.sourceProviderThreadId === undefined
          ? undefined
          : matchesNativeId(
              nativeThreadImports.sourceProviderThreadId,
              args.sourceProviderThreadId,
            ),
        isNull(threads.deletedAt),
      ),
    )
    .orderBy(asc(nativeThreadImports.importedAt))
    .all()
    .map((row) => ({ ...row, via: "import" as const }));
}

export function assertNativeTerminalScope(
  db: DbQueryConnection,
  key: NativeThreadImportSourceKey,
  reader: string,
  cwd: string,
) {
  assertNativeSessionScope(db, key, reader, cwd);

  const claims = [
    ...listIdentityClaims(db, key, true),
    ...listImportClaims(db, key),
  ];

  if (
    db
      .select({ id: workAttemptThreads.threadId })
      .from(workAttemptThreads)
      .where(
        inArray(
          workAttemptThreads.threadId,
          claims.map((c) => c.threadId),
        ),
      )
      .get()
  )
    throw new NativeSessionUnavailableError();
}

export function listNativeSessionClaims(
  db: DbQueryConnection,
  args: { hostId: string; providerId: string },
  reader: string,
): NativeSessionClaim[] {
  const denied = nativeSessionExclusions(db, args.hostId, reader);
  const claims = new Map<string, NativeSessionClaim>();

  for (const claim of [
    ...listImportClaims(db, args),
    ...listIdentityClaims(db, args),
  ]) {
    if (
      !hiddenSession(denied, args.providerId, claim.sourceProviderThreadId) &&
      !claims.has(canonicalNativeId(claim.sourceProviderThreadId))
    ) {
      claims.set(canonicalNativeId(claim.sourceProviderThreadId), claim);
    }
  }

  return [...claims.values()];
}

export function findNativeSessionClaim(
  db: DbQueryConnection,
  key: NativeThreadImportSourceKey,
  reader: string,
  sourcePath: string,
): NativeSessionClaim | null {
  assertNativeSessionReadable(db, key, reader, sourcePath);

  return (
    listImportClaims(db, key)[0] ?? listIdentityClaims(db, key, true)[0] ?? null
  );
}

export function hasThreadNativeSessionHistory(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        or(
          eq(events.type, "thread/identity"),
          and(
            eq(events.type, "system/operation"),
            sql`json_extract(${events.data}, '$.operation') IN (${THREAD_CONTEXT_CLEAR_OPERATION}, ${THREAD_EDIT_MESSAGE_OPERATION})`,
            sql`json_extract(${events.data}, '$.status') = 'completed'`,
          ),
        ),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function deletedThreadNativeSessions(
  db: DbQueryConnection,
  threadId: string,
  hostId: string,
) {
  const thread = db
    .select({
      providerId: threads.providerId,
      profile: threads.claudeProfileBinding,
      ownerUserId: threads.ownerUserId,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(threads.id, threadId),
        isNotNull(threads.deletedAt),
        isNull(threads.storageDeletedAt),
        eq(environments.hostId, hostId),
      ),
    )
    .get();

  if (!thread) return;
  const { providerId, profile } = thread;

  if (
    providerId !== "codex" &&
    providerId !== "claude-code" &&
    providerId !== "acp-antigravity"
  )
    return;

  if (nativeTerminalHeld(db, [threadId])) return;

  if (profile && profile.hostId !== hostId) return;

  const identities = db
    .selectDistinct({ id: events.providerThreadId })
    .from(events)
    .innerJoin(environments, eq(events.environmentId, environments.id))
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "thread/identity"),
        eq(environments.hostId, hostId),
        isNotNull(events.providerThreadId),
      ),
    )
    .all();

  const sessionIds: string[] = [];

  for (const { id } of identities) {
    if (
      !id ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        id,
      )
    )
      continue;

    const shared = db
      .select({ id: events.threadId })
      .from(events)
      .where(
        and(
          sql`${events.type} = 'thread/identity'`,
          matchesNativeId(events.providerThreadId, id),
          ne(events.threadId, threadId),
        ),
      )
      .get();

    const imported = db
      .select({ id: nativeThreadImports.threadId })
      .from(nativeThreadImports)
      .where(sourceKeyWhere({ hostId, providerId, sourceProviderThreadId: id }))
      .get();

    const held = db.get(sql`SELECT 1 FROM native_cleanup_holds
      WHERE session_id=${id} AND provider_id=${providerId} AND (host_id=${hostId} OR host_id='')
        AND (owner_user_id!=${thread.ownerUserId} OR profile_id IS NOT ${profile?.profileId ?? null}
          OR (thread_id=${threadId} AND reason!='pending')
          OR (thread_id!=${threadId} AND reason!='not-exclusive')) LIMIT 1`);

    const writer = nativeWriter(db, {
      hostId,
      providerId,
      sourceProviderThreadId: id,
    });

    if (
      !shared &&
      !held &&
      !imported &&
      (!writer || writer.phase === "available") &&
      !isProtectedNativeSession(db, providerId, id)
    )
      sessionIds.push(id);
  }

  if (sessionIds.length === 0) return;

  if (providerId === "acp-antigravity")
    return { providerId, sessionIds, requireLaunchReceipt: true } as const;

  return {
    providerId,
    sessionIds,
    ...(profile ? { claudeProfileId: profile.profileId } : {}),
  } as const;
}

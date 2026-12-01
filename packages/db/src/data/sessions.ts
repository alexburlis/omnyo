import { and, desc, eq, inArray, placeholder, sql } from "drizzle-orm";
import {
  evaluateDaemonSessionLifecycleEvent,
  parseDaemonSessionStatus,
} from "@omnyo/domain";
import {
  prepareCachedQuery,
  type DbConnection,
  type DbTransaction,
} from "../connection.js";
import type { DbNotifier } from "../notifier.js";
import { hostDaemonSessions } from "../schema.js";
import { audienceForHost } from "./audience.js";
import { createHostDaemonSessionId } from "../ids.js";
import { markHostSeen } from "./hosts.js";

type SessionReadConnection = DbConnection | DbTransaction;

export type HostDaemonSessionRow = typeof hostDaemonSessions.$inferSelect;

export interface GetSessionByIdArgs {
  sessionId: string;
}

export interface GetLatestSessionForHostArgs {
  hostId: string;
}

export interface ListLatestClosedSessionsForHostsArgs {
  hostIds: readonly string[];
}

export interface OpenSessionInput {
  hostId: string;
  instanceId: string;
  hostName: string;
  dataDir: string;
  protocolVersion: number;
  heartbeatIntervalMs: number;
  leaseTimeoutMs: number;
}

export function openSession(db: DbConnection, input: OpenSessionInput) {
  return db.transaction(
    (tx) => {
      const now = Date.now();
      const id = createHostDaemonSessionId();

      tx.update(hostDaemonSessions)
        .set({
          status: "closed",
          closedAt: now,
          closeReason: "replaced",
          updatedAt: now,
        })
        .where(
          and(
            eq(hostDaemonSessions.hostId, input.hostId),
            eq(hostDaemonSessions.status, "active"),
          ),
        )
        .run();

      const leaseExpiresAt = now + input.leaseTimeoutMs;

      const row = tx
        .insert(hostDaemonSessions)
        .values({
          id,
          hostId: input.hostId,
          instanceId: input.instanceId,
          hostName: input.hostName,
          dataDir: input.dataDir,
          protocolVersion: input.protocolVersion,
          heartbeatIntervalMs: input.heartbeatIntervalMs,
          leaseTimeoutMs: input.leaseTimeoutMs,
          status: "active",
          leaseExpiresAt,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      markHostSeen(tx, input.hostId, now);

      return row;
    },
    { behavior: "immediate" },
  );
}

export function closeSession(
  db: DbConnection,
  notifier: DbNotifier,
  sessionId: string,
  closeReason: string,
) {
  const result = db.transaction(
    (tx) => {
      const existing = tx
        .select()
        .from(hostDaemonSessions)
        .where(eq(hostDaemonSessions.id, sessionId))
        .get();

      if (!existing) {
        return { row: null, transitioned: false };
      }

      const status = parseDaemonSessionStatus(existing.status);

      if (status === null) {
        return { row: existing, transitioned: false };
      }

      const evaluation = evaluateDaemonSessionLifecycleEvent({
        session: { status },
        event: { type: "session.closed", reason: closeReason },
      });

      if ("noop" in evaluation) {
        return { row: existing, transitioned: false };
      }

      const now = Date.now();

      const updated =
        tx
          .update(hostDaemonSessions)
          .set({
            status: evaluation.to,
            closedAt: now,
            closeReason,
            updatedAt: now,
          })
          .where(
            and(
              eq(hostDaemonSessions.id, sessionId),
              eq(hostDaemonSessions.status, existing.status),
            ),
          )
          .returning()
          .get() ?? null;

      if (updated === null) {
        return {
          row: getSessionById(tx, { sessionId }),
          transitioned: false,
        };
      }

      return { row: updated, transitioned: true };
    },
    { behavior: "immediate" },
  );

  if (result.transitioned && result.row !== null) {
    notifier.notifyHost(
      result.row.hostId,
      ["host-disconnected"],
      audienceForHost(db, result.row.hostId),
    );
  }

  return result.row;
}

export function getLatestSessionForHost(
  db: SessionReadConnection,
  args: GetLatestSessionForHostArgs,
): HostDaemonSessionRow | null {
  return (
    db
      .select()
      .from(hostDaemonSessions)
      .where(eq(hostDaemonSessions.hostId, args.hostId))
      .orderBy(
        desc(hostDaemonSessions.updatedAt),
        desc(hostDaemonSessions.createdAt),
        desc(
          sql<number>`CASE WHEN ${hostDaemonSessions.status} = 'active' THEN 1 ELSE 0 END`,
        ),
        desc(hostDaemonSessions.id),
      )
      .limit(1)
      .get() ?? null
  );
}

export function listLatestClosedSessionsForHosts(
  db: SessionReadConnection,
  args: ListLatestClosedSessionsForHostsArgs,
): HostDaemonSessionRow[] {
  const hostIds = [...new Set(args.hostIds)];

  if (hostIds.length === 0) {
    return [];
  }

  return db
    .select()
    .from(hostDaemonSessions)
    .where(
      and(
        inArray(hostDaemonSessions.hostId, hostIds),
        sql`${hostDaemonSessions.id} = (
          SELECT latest.id
          FROM host_daemon_sessions AS latest
          WHERE latest.host_id = ${hostDaemonSessions.hostId}
            AND latest.status = 'closed'
          ORDER BY latest.closed_at DESC, latest.id DESC
          LIMIT 1
        )`,
      ),
    )
    .all();
}

const prepareGetSessionById = (db: SessionReadConnection) =>
  db
    .select()
    .from(hostDaemonSessions)
    .where(eq(hostDaemonSessions.id, placeholder("sessionId")))
    .prepare();

export function getSessionById(
  db: SessionReadConnection,
  args: GetSessionByIdArgs,
) {
  return (
    prepareCachedQuery(db, prepareGetSessionById).get({
      sessionId: args.sessionId,
    }) ?? null
  );
}

export function heartbeatSession(
  db: DbConnection,
  sessionId: string,
  leaseExpiresAt: number,
) {
  return db.transaction(
    (tx) => {
      const existing = getSessionById(tx, { sessionId });

      if (!existing) {
        return null;
      }

      const status = parseDaemonSessionStatus(existing.status);

      if (status === null) {
        return null;
      }

      const evaluation = evaluateDaemonSessionLifecycleEvent({
        session: { status },
        event: { type: "session.heartbeat" },
      });

      if ("noop" in evaluation) {
        return null;
      }

      const now = Date.now();

      const updated =
        tx
          .update(hostDaemonSessions)
          .set({
            leaseExpiresAt,
            updatedAt: now,
          })
          .where(
            and(
              eq(hostDaemonSessions.id, sessionId),
              eq(hostDaemonSessions.status, existing.status),
            ),
          )
          .returning()
          .get() ?? null;

      if (updated) {
        markHostSeen(tx, updated.hostId, now);
      }

      return updated;
    },
    { behavior: "immediate" },
  );
}

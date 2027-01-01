import { and, eq, inArray, sql } from "drizzle-orm";
import {
  terminalSessions,
  threadWaitConditions,
  threadWaits,
  type DbConnection,
} from "@omnyo/db";
import { HOST_DAEMON_TERMINAL_RETAIN_MAX_IDS } from "@omnyo/host-daemon-contract/protocol";
import type { NotificationHub } from "../../ws/hub.js";

type TerminalRetentionDeps = {
  db: DbConnection;
  hub: Pick<
    NotificationHub,
    "getDaemonSessionIdForHost" | "sendDaemonSessionMessage"
  >;
};

interface LastRetainSent {
  sessionId: string;
  key: string;
}

const lastSentByHub = new WeakMap<object, Map<string, LastRetainSent>>();

const TERMINAL_TARGET_PREFIX = "terminal:";

export function terminalWaitConditionJoin() {
  const target = threadWaitConditions.target;

  return and(
    eq(threadWaitConditions.kind, "event"),
    eq(
      sql`substr(${target}, 1, ${TERMINAL_TARGET_PREFIX.length})`,
      TERMINAL_TARGET_PREFIX,
    ),
    eq(
      terminalSessions.id,
      sql`substr(${target}, ${TERMINAL_TARGET_PREFIX.length + 1})`,
    ),
  );
}

export function syncRetainedExplicitWaitTerminals(
  deps: TerminalRetentionDeps,
  hostIds?: Iterable<string>,
): void {
  const rows = deps.db
    .selectDistinct({
      hostId: terminalSessions.hostId,
      terminalId: terminalSessions.id,
    })
    .from(threadWaits)
    .innerJoin(
      threadWaitConditions,
      eq(threadWaitConditions.waitId, threadWaits.id),
    )
    .innerJoin(terminalSessions, terminalWaitConditionJoin())
    .where(
      inArray(threadWaits.explicitPhase, ["yielding", "waiting", "claimed"]),
    )
    .all();

  const byHost = new Map<string, string[]>();

  for (const row of rows) {
    const list = byHost.get(row.hostId);

    if (list === undefined) {
      byHost.set(row.hostId, [row.terminalId]);
    } else {
      list.push(row.terminalId);
    }
  }

  for (const [hostId, list] of byHost) {
    const sorted = [...new Set(list)].sort();
    byHost.set(
      hostId,
      sorted.length > HOST_DAEMON_TERMINAL_RETAIN_MAX_IDS
        ? sorted.slice(0, HOST_DAEMON_TERMINAL_RETAIN_MAX_IDS)
        : sorted,
    );
  }

  let lastSent = lastSentByHub.get(deps.hub);

  if (lastSent === undefined) {
    lastSent = new Map();
    lastSentByHub.set(deps.hub, lastSent);
  }

  const candidateHosts =
    hostIds !== undefined
      ? new Set(hostIds)
      : new Set([...byHost.keys(), ...lastSent.keys()]);

  for (const hostId of candidateHosts) {
    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

    if (sessionId === null) continue;

    const ids = byHost.get(hostId) ?? [];
    const key = JSON.stringify(ids);
    const prev = lastSent.get(hostId);

    if (prev === undefined && ids.length === 0) continue;

    if (prev?.sessionId === sessionId && prev.key === key) continue;

    const sent = deps.hub.sendDaemonSessionMessage(sessionId, {
      type: "terminal.retain",
      terminalIds: ids,
    });

    if (!sent) continue;

    if (ids.length === 0) {
      lastSent.delete(hostId);
    } else {
      lastSent.set(hostId, { sessionId, key });
    }
  }
}

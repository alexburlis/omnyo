import { z } from "zod";
import { yieldInputSchema } from "@omnyo/domain";
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  events,
  getActiveStoredTurnId,
  getEnvironment,
  getLastStoredProviderThreadId,
  getSessionById,
  getThread,
  isPrivateBotThread,
  readDaemonEventReceiptIndex,
  threadTurnMarks,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
} from "@omnyo/db";
import {
  YIELD_UNTIL_TOOL_NAME,
  type DynamicTool,
  type ToolCallResponse,
} from "@omnyo/domain";
import type { HostDaemonToolCallRequest } from "@omnyo/host-daemon-contract";
import { waitForEventsThrough } from "../hosts/event-receipt-watermarks.js";
import {
  isServerMoveFrozen,
  isServerMoveSnapshotFenced,
} from "../server-move/freeze-state.js";
import { collectAfterCommit } from "../lib/after-commit.js";
import { getOpenMaintenanceRequest } from "../threads/maintenance-run.js";
import { getOpenTurnMark, insertTurnMark } from "./store.js";

export const YIELD_TOOL: DynamicTool = {
  name: YIELD_UNTIL_TOOL_NAME,
  description:
    "Wait for one or more jobs. If the result is yielding, end the turn immediately without further work. A ready result needs no suspension.",
  inputSchema: z.toJSONSchema(yieldInputSchema, { io: "input" }),
};

export interface YieldEvidence {
  threadId: string;
  turnId: string;
  callId: string;
  sessionId: string;
  instanceId: string;
  hostId: string;
  sequence: number;
  origin: NonNullable<HostDaemonToolCallRequest["yieldOrigin"]>;
}

type Register = (
  tx: DbTransaction,
  evidence: YieldEvidence,
  input: unknown,
) => ToolCallResponse;

const yieldHandlers = new WeakMap<DbConnection, Register>();

export function enableExplicitYield(
  db: DbConnection,
  register: Register,
): void {
  yieldHandlers.set(db, register);
}

export function canYield(db: DbConnection, providerId: string): boolean {
  return providerId === "codex" && yieldHandlers.has(db);
}

export function isUnmarkedProviderContinuationTurn(
  db: DbQueryConnection,
  threadId: string,
  turnId: string,
): boolean {
  if (getOpenTurnMark(db, threadId) !== null) return false;

  if (getOpenMaintenanceRequest(db, threadId) !== null) return false;

  const existingMark = db
    .select({ turnId: threadTurnMarks.turnId })
    .from(threadTurnMarks)
    .where(
      and(
        eq(threadTurnMarks.threadId, threadId),
        eq(threadTurnMarks.turnId, turnId),
      ),
    )
    .get();

  if (existingMark !== undefined) return false;

  const accepted = db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.turnId, turnId),
        eq(events.type, "turn/input/accepted"),
      ),
    )
    .limit(1)
    .get();

  return accepted === undefined;
}

function rejected(reason: string): ToolCallResponse {
  return {
    success: false,
    contentItems: [
      { type: "inputText", text: JSON.stringify({ kind: "rejected", reason }) },
    ],
  };
}

type EventRow = typeof events.$inferSelect;

function matchingCall(
  row: EventRow,
  evidence: YieldEvidence,
  status: "pending" | "completed",
): boolean {
  if (
    row.itemId !== evidence.callId ||
    row.itemKind !== "toolCall" ||
    row.parentToolCallId !== null ||
    row.providerThreadId !== evidence.origin.providerThreadId ||
    row.turnId !== evidence.turnId
  )
    return false;
  const { item } = JSON.parse(row.data);

  return (
    item?.server === "omnyo" &&
    item.tool === YIELD_TOOL.name &&
    item.status === status &&
    !item.error &&
    isDeepStrictEqual(item.yieldOrigin, evidence.origin)
  );
}

function currentSession(
  db: DbQueryConnection,
  evidence: YieldEvidence,
): boolean {
  const session = getSessionById(db, { sessionId: evidence.sessionId });

  return (
    session?.status === "active" &&
    session.instanceId === evidence.instanceId &&
    session.hostId === evidence.hostId &&
    session.leaseExpiresAt > Date.now()
  );
}

export async function proposeYield(
  db: DbConnection,
  hostId: string,
  request: HostDaemonToolCallRequest,
  signal: AbortSignal,
): Promise<ToolCallResponse> {
  const {
    threadId,
    turnId,
    callId,
    sessionId,
    daemonInstanceId: instanceId,
    eventsThrough,
    yieldOrigin: origin,
  } = request;

  const register = yieldHandlers.get(db);

  if (!register)
    return rejected("This runtime does not support confirmed suspension.");

  if (
    !origin ||
    !instanceId ||
    !eventsThrough ||
    origin.providerThreadId !== request.providerThreadId
  )
    return rejected("Missing or invalid yield identity.");
  const key = { hostId, instanceId };
  const reached = await waitForEventsThrough(db, { key, eventsThrough });

  if (reached !== "reached")
    return rejected("The event stream is not current.");

  const collected = collectAfterCommit(() =>
    db.transaction(
      (tx) => {
        const thread = getThread(tx, threadId);
        const openMark = getOpenTurnMark(tx, threadId);

        const providerContinuation =
          openMark === null &&
          isUnmarkedProviderContinuationTurn(tx, threadId, turnId);

        if (
          signal.aborted ||
          isServerMoveFrozen(db) ||
          isServerMoveSnapshotFenced(db) ||
          readDaemonEventReceiptIndex(tx, key) < eventsThrough ||
          thread?.providerId !== "codex" ||
          thread.status !== "active" ||
          thread.archivedAt !== null ||
          thread.deletedAt !== null ||
          isPrivateBotThread(tx, threadId) ||
          !thread.environmentId ||
          getEnvironment(tx, thread.environmentId)?.hostId !== hostId ||
          getLastStoredProviderThreadId(tx, threadId) !==
            origin.providerThreadId ||
          getActiveStoredTurnId(tx, threadId) !== turnId ||
          (openMark?.turnId !== turnId && !providerContinuation)
        )
          return rejected("This root turn is not eligible to yield.");

        const latest = tx
          .select()
          .from(events)
          .where(
            and(
              eq(events.threadId, threadId),
              inArray(events.type, [
                "turn/started",
                "turn/input/accepted",
                "client/turn/requested",
                "item/started",
                "item/completed",
                "turn/completed",
                "system/thread/interrupted",
              ]),
            ),
          )
          .orderBy(desc(events.sequence))
          .limit(1)
          .get();

        if (latest?.type !== "item/started")
          return rejected("Stale yield call.");

        const evidence = {
          threadId,
          turnId,
          callId,
          sessionId,
          instanceId,
          hostId,
          origin,
          sequence: latest.sequence,
        };

        if (
          !currentSession(tx, evidence) ||
          !matchingCall(latest, evidence, "pending") ||
          !isDeepStrictEqual(
            JSON.parse(latest.data).item.arguments,
            request.arguments,
          )
        )
          return rejected("The call does not belong to this session.");

        const competitor = tx
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.threadId, threadId),
              eq(events.turnId, turnId),
              eq(events.type, "item/started"),
              inArray(events.itemKind, [
                "toolCall",
                "commandExecution",
                "fileChange",
                "delegation",
              ]),
              sql`${events.sequence} < ${latest.sequence} AND NOT EXISTS (
         SELECT 1 FROM events AS finished WHERE finished.thread_id=${events.threadId}
         AND finished.turn_id=${events.turnId} AND finished.item_id=${events.itemId}
         AND finished.type='item/completed' AND finished.sequence>${events.sequence})`,
            ),
          )
          .limit(1)
          .get();

        if (competitor) return rejected("Another call is still running.");

        const reply = register(tx, evidence, request.arguments);

        if (providerContinuation && reply.success) {
          insertTurnMark(tx, {
            threadId,
            turnId,
            waitId: null,
            waitGeneration: null,
            evaluation: false,
            now: Date.now(),
          });
        }

        return reply;
      },
      { behavior: "immediate" },
    ),
  );

  for (const action of collected.actions) action();

  return collected.result;
}

export function hasConfirmedYield(
  db: DbQueryConnection,
  evidence: YieldEvidence,
): boolean {
  if (!currentSession(db, evidence)) return false;

  const tail = db
    .select()
    .from(events)
    .where(
      and(
        eq(events.threadId, evidence.threadId),
        gt(events.sequence, evidence.sequence),
      ),
    )
    .orderBy(asc(events.sequence))
    .limit(512)
    .all();

  let exchanged = false;
  let closingId: string | null = null;
  const reasoningIds = new Set<string>();

  for (const row of tail) {
    switch (row.type) {
      case "thread/tokenUsage/updated":
      case "thread/contextWindowUsage/updated":
      case "provider/rateLimits/updated":
      case "turn/diff/updated":
      case "thread/goal/updated":
      case "thread/goal/cleared":
        continue;
      case "thread/extensionState/updated": {
        const data = JSON.parse(row.data);

        if (data?.kind === "provider-codex/goal") continue;

        return false;
      }

      case "provider/unhandled": {
        const data = JSON.parse(row.data);

        if (
          data?.providerId === "codex" &&
          (data?.rawType === "thread/readState/changed" ||
            data?.rawType === "item/reasoning/summaryPartAdded") &&
          (data.providerThreadId === undefined ||
            data.providerThreadId === evidence.origin.providerThreadId)
        )
          continue;

        return false;
      }

      case "item/started":
      case "item/completed":
        if (
          row.type === "item/completed" &&
          !exchanged &&
          matchingCall(row, evidence, "completed")
        ) {
          exchanged = true;
          continue;
        }

        if (
          !exchanged ||
          row.turnId !== evidence.turnId ||
          row.providerThreadId !== evidence.origin.providerThreadId ||
          row.parentToolCallId !== null ||
          !row.itemId
        )
          return false;

        if (row.itemKind === "reasoning") {
          if (row.itemId === closingId) return false;
          reasoningIds.add(row.itemId);
          continue;
        }

        if (
          row.itemKind !== "agentMessage" ||
          reasoningIds.has(row.itemId) ||
          (closingId !== null && closingId !== row.itemId)
        )
          return false;
        closingId = row.itemId;
        continue;
      case "item/agentMessage/delta":
        if (
          !exchanged ||
          row.turnId !== evidence.turnId ||
          row.providerThreadId !== evidence.origin.providerThreadId ||
          row.parentToolCallId !== null ||
          !row.itemId ||
          reasoningIds.has(row.itemId) ||
          (closingId !== null && closingId !== row.itemId)
        )
          return false;
        closingId = row.itemId;
        continue;
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        if (
          !exchanged ||
          row.turnId !== evidence.turnId ||
          row.providerThreadId !== evidence.origin.providerThreadId ||
          row.parentToolCallId !== null ||
          !row.itemId ||
          row.itemId === closingId
        )
          return false;
        reasoningIds.add(row.itemId);
        continue;
      case "turn/completed": {
        const data = JSON.parse(row.data);

        return (
          exchanged &&
          row.turnId === evidence.turnId &&
          row.providerThreadId === evidence.origin.providerThreadId &&
          data.status === "completed" &&
          isDeepStrictEqual(data.yieldOrigin, evidence.origin) &&
          data.providerCheckpointId === evidence.origin.providerTurnId
        );
      }

      default:
        return false;
    }
  }

  return false;
}

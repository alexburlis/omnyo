import {
  events,
  getActiveStoredTurnId,
  getEnvironment,
  getHost,
  getThread,
  hasRootStoredTurnStarted,
  isPrivateBotThread,
  listStoredClientTurnRequestRowsByKeys,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  mayReceiveThreadCallback,
  projects,
  threadTurnMarks,
  threadWaitResults as results,
  type DbQueryConnection,
} from "@omnyo/db";
import type {
  ChatRequestHandle,
  ChatRequestResponse,
  Thread,
} from "@omnyo/domain";
import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import type { ChatRequestCommand } from "@omnyo/server-contract";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import {
  getActiveCallerHostScope,
  isCrossHostCallerOptedIn,
} from "../hosts/caller-host-scope.js";
import type { InboxRunOutcome } from "./engine.js";
import { newInboxId, type TurnMarkRow, type WaitResultRow } from "./store.js";

type Reply = Extract<ChatRequestCommand, { action: "reply" }>;

function unavailable(): never {
  throw new ApiError(404, "invalid_request", "Chat request unavailable.");
}

function participant(db: DbQueryConnection, id: string) {
  const thread = getThread(db, id);

  if (
    !thread ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.visibility !== "visible" ||
    isPrivateBotThread(db, id) ||
    !thread.environmentId ||
    !db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, thread.projectId), isNull(projects.deletedAt)))
      .get()
  )
    return null;

  const environment = getEnvironment(db, thread.environmentId);
  const scope = getActiveCallerHostScope();

  if (!environment || (scope && !scope.allowedHostIds.has(environment.hostId)))
    return null;

  const host = getHost(db, environment.hostId);

  if (!host || host.destroyedAt !== null || host.phase !== "active")
    return null;

  return { thread, hostId: environment.hostId };
}

function sourceFor(
  db: DbQueryConnection,
  threadId: string,
  sourceThreadId: string,
) {
  if (
    threadId === sourceThreadId ||
    !mayReceiveThreadCallback(db, sourceThreadId, threadId)
  )
    return null;

  const consumer = participant(db, threadId);
  const source = participant(db, sourceThreadId);

  if (!consumer || !source) return null;

  return { consumer, source };
}

export function requireChatSource(
  db: DbQueryConnection,
  threadId: string,
  sourceThreadId: string,
): Thread {
  return (
    sourceFor(db, threadId, sourceThreadId)?.source.thread ?? unavailable()
  );
}

export function mayReadChatResult(
  db: DbQueryConnection,
  row: WaitResultRow,
  config?: Pick<AppDeps["config"], "crossHostAllowedCallerHosts">,
): boolean {
  return readableChatSource(db, row, config) !== null;
}

export function readableChatSource(
  db: DbQueryConnection,
  row: WaitResultRow,
  config?: Pick<AppDeps["config"], "crossHostAllowedCallerHosts">,
): Thread | null {
  if (row.handleKind !== "chat" || !row.sourceThreadId) return null;
  const participants = sourceFor(db, row.threadId, row.sourceThreadId);

  if (!participants) return null;
  const { consumer, source } = participants;

  return !config ||
    consumer.hostId === source.hostId ||
    isCrossHostCallerOptedIn(
      new Set([consumer.hostId]),
      config.crossHostAllowedCallerHosts,
    )
    ? source.thread
    : null;
}

export function getTurnMark(
  db: DbQueryConnection,
  threadId: string,
  turnId: string,
): TurnMarkRow | null {
  return (
    db
      .select()
      .from(threadTurnMarks)
      .where(
        and(
          eq(threadTurnMarks.threadId, threadId),
          eq(threadTurnMarks.turnId, turnId),
        ),
      )
      .get() ?? null
  );
}

export function createChatRequest(
  db: DbQueryConnection,
  args: {
    threadId: string;
    sourceThreadId: string;
    producerRequestId: string;
    producerTurnId?: string;
  },
): ChatRequestHandle {
  requireChatSource(db, args.threadId, args.sourceThreadId);

  const handle: ChatRequestHandle = {
    kind: "chat",
    id: newInboxId("chat"),
    generation: 1,
  };

  db.insert(results)
    .values({
      id: newInboxId("wres"),
      threadId: args.threadId,
      sourceThreadId: args.sourceThreadId,
      handleKind: handle.kind,
      correlationId: handle.id,
      producerAttempt: handle.generation,
      producerRequestId: args.producerRequestId,
      producerTurnId: args.producerTurnId ?? null,
      marker: handle.id,
      text: "",
      late: false,
      receivedAt: Date.now(),
    })
    .run();

  return handle;
}

export function attachChatRequest(
  db: DbQueryConnection,
  threadId: string,
  command: Extract<ChatRequestCommand, { action: "attach" }>,
): ChatRequestHandle {
  const { sourceThreadId, producerRequestId } = command;
  const source = requireChatSource(db, threadId, sourceThreadId);
  const turnId = getActiveStoredTurnId(db, sourceThreadId);

  if (
    source.status !== "active" ||
    !turnId ||
    getTurnMark(db, sourceThreadId, turnId)?.endedAt !== null ||
    !hasRootStoredTurnStarted(db, { threadId: sourceThreadId, turnId })
  )
    unavailable();

  const [request] = listStoredClientTurnRequestRowsByKeys(db, {
    keys: [
      {
        threadId: sourceThreadId,
        requestId: producerRequestId,
        beforeSequence: null,
      },
    ],
  });

  if (
    !request ||
    !listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
      threadId: sourceThreadId,
      clientRequestIds: [producerRequestId],
      afterSequence: request.sequence,
    }).some((row) => row.turnId === turnId && row.parentToolCallId === null)
  )
    unavailable();

  return createChatRequest(db, {
    threadId,
    sourceThreadId,
    producerRequestId,
    producerTurnId: turnId,
  });
}

function fromChat(sourceThreadId: string) {
  return and(
    eq(results.handleKind, "chat"),
    eq(results.sourceThreadId, sourceThreadId),
  );
}

export function inboundChatRequests(
  db: DbQueryConnection,
  sourceThreadId: string,
): ChatRequestResponse {
  if (!participant(db, sourceThreadId)) unavailable();

  const rows = db
    .select()
    .from(results)
    .where(and(fromChat(sourceThreadId), isNull(results.outcome)))
    .orderBy(results.receivedAt)
    .all();

  return {
    kind: "inbound",
    requests: rows.flatMap((row) =>
      row.correlationId &&
      row.producerAttempt &&
      row.producerRequestId &&
      mayReadChatResult(db, row)
        ? [
            {
              threadId: row.threadId,
              handle: {
                kind: "chat" as const,
                id: row.correlationId,
                generation: row.producerAttempt,
              },
              producerRequestId: row.producerRequestId,
              producerTurnId: row.producerTurnId,
            },
          ]
        : [],
    ),
  };
}

export function bindChatRequests(
  db: DbQueryConnection,
  args: {
    threadId: string;
    turnId: string;
  } & (
    | { requestId: string; predecessorTurnId?: string }
    | { requestId?: never; predecessorTurnId: string }
  ),
): void {
  if (!hasRootStoredTurnStarted(db, args)) return;
  const previous = args.predecessorTurnId;

  const binding = or(
    args.requestId !== undefined
      ? and(
          eq(results.producerRequestId, args.requestId),
          isNull(results.producerTurnId),
        )
      : undefined,
    previous &&
      getTurnMark(db, args.threadId, previous)?.endedOutcome === "yielded"
      ? eq(results.producerTurnId, previous)
      : undefined,
  );

  if (!binding) return;

  db.update(results)
    .set({ producerTurnId: args.turnId })
    .where(and(fromChat(args.threadId), binding))
    .run();
}

function complete(
  db: DbQueryConnection,
  row: WaitResultRow,
  outcome: Reply["outcome"],
  summary: string,
  now: number,
): boolean {
  return (
    db
      .update(results)
      .set({
        outcome,
        text: summary,
        resultRef: row.id,
        receivedAt: now,
      })
      .where(and(eq(results.id, row.id), isNull(results.outcome)))
      .run().changes === 1
  );
}

export function storeChatReply(
  db: DbQueryConnection,
  sourceThreadId: string,
  command: Reply,
): boolean {
  const { handle, threadId, outcome, summary } = command;

  const row = db
    .select()
    .from(results)
    .where(
      and(
        fromChat(sourceThreadId),
        eq(results.threadId, threadId),
        eq(results.correlationId, handle.id),
        eq(results.producerAttempt, handle.generation),
      ),
    )
    .get();

  if (!row || !mayReadChatResult(db, row)) unavailable();

  if (row.outcome === outcome && row.text === summary) return false;

  if (!complete(db, row, outcome, summary, Date.now()))
    throw new ApiError(
      409,
      "invalid_request",
      "This request already has a result.",
    );

  return true;
}

export interface ChildTurnIdentity {
  childThreadId: string;
  parentThreadId: string;
  turnId?: string;
  requestId?: string;
}

function childRequest(args: ChildTurnIdentity) {
  const binding = args.turnId
    ? eq(results.producerTurnId, args.turnId)
    : args.requestId
      ? and(
          eq(results.producerRequestId, args.requestId),
          isNull(results.producerTurnId),
        )
      : undefined;

  if (!binding) return null;

  return and(
    fromChat(args.childThreadId),
    eq(results.threadId, args.parentThreadId),
    binding,
  );
}

export function hasBoundChildRequest(
  db: DbQueryConnection,
  args: ChildTurnIdentity,
): boolean {
  const condition = childRequest(args);

  return (
    !!condition &&
    !!db.select({ id: results.id }).from(results).where(condition).get()
  );
}

function childOutput(
  db: DbQueryConnection,
  threadId: string,
  turnId: string,
): string {
  const row = db
    .select({
      text: sql<
        string | null
      >`substr(json_extract(${events.data}, '$.item.text'), 1, 2000)`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.turnId, turnId),
        eq(events.type, "item/completed"),
        eq(events.itemKind, "agentMessage"),
        isNull(events.parentToolCallId),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return sliceUtf16Head(
    row?.text?.trim() || "No final output was recorded.",
    2_000,
  );
}

export function settleBoundChatRequests(
  db: DbQueryConnection,
  args: {
    threadId: string;
    turnId: string | null;
    requestId?: string;
    outcome: InboxRunOutcome;
    now: number;
  },
): string[] {
  if (args.outcome === "suspended") return [];
  const child = getThread(db, args.threadId);

  if (!child?.parentThreadId || child.originKind !== null) return [];

  const condition = childRequest({
    childThreadId: child.id,
    parentThreadId: child.parentThreadId,
    ...(args.turnId ? { turnId: args.turnId } : {}),
    ...(args.requestId ? { requestId: args.requestId } : {}),
  });

  if (!condition) return [];

  const pending = db
    .select()
    .from(results)
    .where(and(condition, isNull(results.outcome)))
    .all();

  if (!pending.length || !mayReadChatResult(db, pending[0]!)) return [];

  const outcome =
    args.outcome === "completed"
      ? "succeeded"
      : args.outcome === "stopped"
        ? "cancelled"
        : "failed";

  const summary =
    outcome === "succeeded" && args.turnId
      ? childOutput(db, child.id, args.turnId)
      : outcome === "cancelled"
        ? "Child request stopped."
        : "Child request failed.";

  let changed = false;

  for (const row of pending)
    if (complete(db, row, outcome, summary, args.now)) changed = true;

  return changed ? [child.parentThreadId] : [];
}

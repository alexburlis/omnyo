import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, gt, inArray, isNull, isNotNull } from "drizzle-orm";
import {
  getLatestSessionForHost,
  getTerminalSession,
  getEnvironment,
  getHost,
  getThread,
  isPrivateBotThread,
  threadWaitResults,
  threadWaits,
  threadOwnerInputs,
  type DbConnection,
  type DbQueryConnection,
  type DbTransaction,
  type TerminalSessionRow,
} from "@omnyo/db";
import {
  explicitHandleSchema,
  yieldInputSchema,
  INBOX_AGENT_WAIT_CAP_MS,
  INBOX_FOR_TEXT_MAX,
  type ClientTurnRequestId,
  type ExplicitHandle,
  type ExplicitResult,
  type ExplicitInspection,
  type ExplicitWaitContext,
  type ExplicitWaitState,
  type QueuedMessageWaitingOn,
  type ToolCallResponse,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { audienceForThread } from "../../ws/audience.js";
import { afterCommit } from "../lib/after-commit.js";
import { syncRetainedExplicitWaitTerminals } from "../terminals/terminal-retention.js";
import { lastOwnerTouchAt } from "./touch.js";
import {
  canYield,
  hasConfirmedYield,
  type YieldEvidence,
} from "./yield-boundary.js";
import {
  isServerMoveFrozen,
  isServerMoveSnapshotFenced,
  isTerminalExitReplayPending,
} from "../server-move/freeze-state.js";
import { canReadBoundCommand } from "../terminals/remote-command-grant.js";
import {
  conditionsMet,
  getWait,
  insertWait,
  nextKeyGeneration,
  insertConditions,
  listConditions,
  updateWait,
  newInboxId,
  setCondition,
  type WaitRow,
} from "./store.js";
import {
  findEventSource,
  eventKeyNeedsApproval,
  validateEventKey,
  eventSourceHealth,
} from "./event-sources.js";
import { bindChatRequests, mayReadChatResult } from "./chat-requests.js";

type Access = Pick<AppDeps, "db" | "config" | "hub">;

const EXPLICIT_KEY = "@explicit";

function denied(): never {
  throw new ApiError(
    403,
    "invalid_request",
    "Missing, expired or unauthorized job reference.",
  );
}

export function inspectExplicitResults(
  db: DbQueryConnection,
  deps: Access,
  threadId: string,
  handles: ExplicitHandle[],
  allow?: (t: TerminalSessionRow) => void,
  deadline?: number,
): ExplicitInspection {
  const thread = getThread(db, threadId);

  if (
    !thread?.environmentId ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    isPrivateBotThread(db, threadId)
  )
    denied();
  const environment = getEnvironment(db, thread.environmentId);

  if (!environment) denied();
  const results: ExplicitResult[] = [];
  const pending: ExplicitHandle[] = [];
  const seen = new Set<string>();

  for (const handle of handles) {
    const key = JSON.stringify(handle);

    if (seen.has(key))
      throw new ApiError(
        400,
        "invalid_request",
        "A handle was supplied twice.",
      );
    seen.add(key);

    if (handle.kind === "terminal") {
      const job = getTerminalSession(db, {
        kind: "terminal",
        terminalId: handle.id,
      });

      if (!job || job.threadId !== threadId || !job.singleCommand) denied();
      const host = getHost(db, job.hostId);

      if (!host || host.destroyedAt !== null || host.phase !== "active")
        denied();

      if (
        job.hostId !== environment.hostId &&
        !canReadBoundCommand(deps, thread, environment.hostId, job)
      )
        denied();
      allow?.(job);

      if (job.status !== "exited" || job.exitedAt === null) {
        pending.push(handle);
        continue;
      }

      const outcome =
        job.closeReason === "user"
          ? "cancelled"
          : job.exitCode === null || job.closeReason !== "process-exit"
            ? "unknown"
            : job.exitCode === 0
              ? "succeeded"
              : "failed";

      results.push({
        handle,
        outcome,
        receivedAt: job.exitedAt,
        resultRef: "terminal:" + job.id,
        summary:
          (job.exitCode === null
            ? "Exit code unavailable."
            : "Exit code " + job.exitCode + ".") +
          " " +
          (job.closeReason ?? "Unknown reason"),
      });
      continue;
    }

    const row = db
      .select()
      .from(threadWaitResults)
      .where(
        and(
          eq(threadWaitResults.threadId, threadId),
          eq(threadWaitResults.handleKind, handle.kind),
          eq(threadWaitResults.correlationId, handle.id),
          eq(threadWaitResults.producerAttempt, handle.generation),
        ),
      )
      .get();

    if (!row) denied();

    if (handle.kind === "chat") {
      if (!mayReadChatResult(db, row, deps.config)) denied();
    } else {
      const source = row.eventKey && findEventSource(row.eventKey);

      if (
        !source ||
        !row.eventKey ||
        eventKeyNeedsApproval(row.eventKey) ||
        (!row.outcome &&
          row.expiresAt !== null &&
          row.expiresAt < (deadline ?? Date.now()))
      )
        denied();
      validateEventKey(db, row.eventKey);
    }

    if (!row.outcome) {
      pending.push(handle);
      continue;
    }

    if (!row.resultRef) denied();
    results.push({
      handle,
      outcome: row.outcome,
      resultRef: row.resultRef,
      receivedAt: row.receivedAt,
      summary: row.text.slice(0, 2000),
    });
  }

  return { results, pending };
}

export function getOpenExplicitWait(db: DbQueryConnection, threadId: string) {
  return db
    .select()
    .from(threadWaits)
    .where(
      and(
        eq(threadWaits.threadId, threadId),
        inArray(threadWaits.explicitPhase, ["yielding", "waiting", "claimed"]),
      ),
    )
    .get();
}

export function readExplicitWait(
  db: DbConnection,
  threadId: string,
  providerId: string,
): ExplicitWaitState {
  const result: ExplicitWaitState = {
    version: 1,
    enabled: canYield(db, providerId),
    current: null,
  };

  const claim = getExplicitClaim(db, threadId);

  const wait = claim
    ? getWait(db, claim.waitId)
    : getOpenExplicitWait(db, threadId);

  if (!wait?.deadline) return result;
  const conditions = listConditions(db, [wait.id]);
  result.current = {
    waitId: wait.id,
    generation: wait.generation,
    deadline: wait.deadline,
    ...(wait.explicitPhase === "closed" ? { cancelled: true } : {}),
    ...(wait.explicitWaitingOn &&
    wait.explicitPhase !== "closed" &&
    claim?.delivery !== "sent"
      ? { waitingOn: wait.explicitWaitingOn }
      : {}),
    phase:
      claim?.delivery === "sent"
        ? "uncertain"
        : claim
          ? "claimed"
          : wait.explicitPhase === "yielding"
            ? "yielding"
            : "waiting",
    nextStep: wait.resumeText ?? wait.forText,
    met: conditions.filter((c) => c.state === "met").length,
    total: conditions.length,
  };

  return result;
}

function response(body: object, success = true): ToolCallResponse {
  return {
    success,
    contentItems: [{ type: "inputText", text: JSON.stringify(body) }],
  };
}

function selection(
  db: DbQueryConnection,
  deps: Access,
  wait: WaitRow,
  kind: "automatic" | "owner",
  now: number,
  write: boolean,
): ExplicitWaitContext | null {
  const conditions = listConditions(db, [wait.id]);

  const handles = conditions.map((c) =>
    explicitHandleSchema.parse(JSON.parse(c.conditionKey)),
  );

  if (!handles.length || wait.deadline === null) return null;
  const deadline = wait.deadline;

  const { results } = inspectExplicitResults(
    db,
    deps,
    wait.threadId,
    handles,
    undefined,
    deadline,
  );

  const timely = results.filter((r) => r.receivedAt <= deadline);
  const byKey = new Map(timely.map((r) => [JSON.stringify(r.handle), r]));

  if (write)
    for (const c of conditions) {
      const r = byKey.get(c.conditionKey);

      if (r && c.state === "pending")
        setCondition(db, {
          waitId: wait.id,
          key: c.conditionKey,
          state: "met",
          now: r.receivedAt,
          result: JSON.stringify(r),
        });
    }

  const missing = handles.filter((h) => !byKey.has(JSON.stringify(h)));
  const ready = conditionsMet(wait.readiness, handles.length, timely.length);

  if (
    kind === "automatic" &&
    !ready &&
    (now <= deadline ||
      (missing.some((h) => h.kind === "terminal") &&
        isTerminalExitReplayPending(deps.db, now)))
  )
    return null;

  return {
    waitId: wait.id,
    generation: wait.generation,
    status: kind === "owner" ? "owner" : ready ? "ready" : "timedOut",
    nextStep: wait.resumeText ?? wait.forText,
    results: timely,
    missing,
  };
}

export function registerExplicitYield(
  db: DbTransaction,
  deps: Access,
  evidence: YieldEvidence,
  input: unknown,
  now = Date.now(),
): ToolCallResponse {
  const parsed = yieldInputSchema.safeParse(input);

  const reject = (reason: string) =>
    response({ kind: "rejected", reason }, false);

  if (!parsed.success) return reject("Invalid wait arguments.");
  const { turnId, threadId, callId } = evidence;
  const args = parsed.data;
  args.handles.sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)),
  );
  const hash = createHash("sha256").update(JSON.stringify(args)).digest("hex");
  let observed: ExplicitInspection;

  try {
    observed = inspectExplicitResults(
      db,
      deps,
      threadId,
      args.handles,
      undefined,
      args.deadline,
    );
  } catch (error) {
    if (error instanceof ApiError)
      return reject("Invalid or unauthorized handle.");
    throw error;
  }

  const prior = db
    .select()
    .from(threadWaits)
    .where(
      and(
        eq(threadWaits.threadId, threadId),
        eq(threadWaits.ownerTurnId, turnId),
        eq(threadWaits.yieldRequestKey, args.requestKey),
      ),
    )
    .get();

  if (prior)
    return prior.yieldInputHash === hash && prior.yieldResponse
      ? JSON.parse(prior.yieldResponse)
      : reject("Conflicting request key.");

  if (getOpenExplicitWait(db, threadId) || getExplicitClaim(db, threadId))
    return reject("A wait is already active.");

  if (
    db
      .select({ id: threadWaits.id })
      .from(threadWaits)
      .where(
        and(
          eq(threadWaits.threadId, threadId),
          eq(threadWaits.ownerTurnId, turnId),
          eq(threadWaits.yieldCallId, callId),
        ),
      )
      .get()
  )
    return reject("This tool call has already been used.");

  if (
    args.deadline <= now ||
    args.deadline >
      (lastOwnerTouchAt(db, threadId) ?? getThread(db, threadId)!.createdAt) +
        INBOX_AGENT_WAIT_CAP_MS
  )
    return reject("Deadline is out of range.");

  const inline = conditionsMet(
    args.mode,
    args.handles.length,
    observed.results.length,
  );

  const wait = insertWait(db, {
    threadId,
    key: EXPLICIT_KEY,
    generation: nextKeyGeneration(db, { threadId, key: EXPLICIT_KEY }),
    kind: "join",
    status: inline ? "closed" : "live",
    readiness: args.mode,
    createdBy: "agent",
    automationId: null,
    ownerAccepted: false,
    forText: args.nextStep.slice(0, INBOX_FOR_TEXT_MAX),
    resumeText: args.nextStep,
    marker: newInboxId("internal"),
    deadline: args.deadline,
    chainStartAt: now,
    nextCheckAt: null,
    checkIntervalMs: null,
    reminderAt: null,
    questionId: null,
    questionRevision: null,
    coversReceiptIds: [],
    proposalKind: null,
    afterWaitId: null,
    now,
  });

  insertConditions(
    db,
    wait.id,
    args.handles.map((handle) => ({
      key: JSON.stringify(handle),
      kind: "event",
      target: handle.kind + ":" + handle.id,
      label: handle.kind + " " + handle.id,
      afterSeq: null,
    })),
  );

  const answer = inline
    ? response({ kind: "ready", results: observed.results })
    : response({
        kind: "yielding",
        waitId: wait.id,
        generation: wait.generation,
        instruction: "End this turn now. Do not start any more work.",
      });

  updateWait(
    db,
    wait.id,
    {
      explicitPhase: inline ? "inline" : "yielding",
      ownerTurnId: turnId,
      yieldCallId: callId,
      yieldRequestKey: args.requestKey,
      yieldInputHash: hash,
      yieldEvidence: JSON.stringify(evidence),
      yieldResponse: JSON.stringify(answer),
      ...(inline ? { closedAt: now, closedReason: "ready" } : {}),
    },
    now,
  );
  selection(db, deps, wait, "automatic", now, true);

  if (!inline && args.handles.some((h) => h.kind === "terminal")) {
    afterCommit(() => syncRetainedExplicitWaitTerminals(deps));
  }

  return answer;
}

export function recordExplicitWaitDeferral(
  deps: Pick<AppDeps, "db" | "hub" | "logger">,
  args: {
    threadId: string;
    waitId: string;
    generation: number;
    waitingOn: QueuedMessageWaitingOn;
    sendAt: number | null;
    now?: number;
  },
): { previousWaitingOn: QueuedMessageWaitingOn | null; changed: boolean } {
  const wait = getWait(deps.db, args.waitId);

  if (
    !wait ||
    wait.threadId !== args.threadId ||
    wait.generation !== args.generation ||
    (wait.explicitPhase !== "waiting" && wait.explicitPhase !== "claimed")
  ) {
    return { previousWaitingOn: null, changed: false };
  }

  const previousWaitingOn = wait.explicitWaitingOn ?? null;

  if (isDeepStrictEqual(previousWaitingOn, args.waitingOn)) {
    return { previousWaitingOn, changed: false };
  }

  const now = args.now ?? Date.now();
  updateWait(deps.db, wait.id, { explicitWaitingOn: args.waitingOn }, now);
  deps.logger.info(
    {
      threadId: args.threadId,
      waitId: args.waitId,
      generation: args.generation,
      waitingOn: args.waitingOn,
      previousWaitingOn,
      ...(args.sendAt !== null ? { sendAt: args.sendAt } : {}),
    },
    "Explicit wait resume deferred",
  );
  deps.hub.notifyThread(
    args.threadId,
    ["work-changed"],
    audienceForThread(deps.db, args.threadId),
  );

  return { previousWaitingOn, changed: true };
}

export function clearExplicitWaitDeferral(
  deps: Pick<AppDeps, "db" | "hub">,
  args: { threadId: string; waitId: string; now?: number },
): boolean {
  const wait = getWait(deps.db, args.waitId);

  if (
    !wait ||
    wait.threadId !== args.threadId ||
    wait.explicitWaitingOn === null ||
    (wait.explicitPhase !== "waiting" && wait.explicitPhase !== "claimed")
  ) {
    return false;
  }

  updateWait(
    deps.db,
    wait.id,
    { explicitWaitingOn: null },
    args.now ?? Date.now(),
  );
  deps.hub.notifyThread(
    args.threadId,
    ["work-changed"],
    audienceForThread(deps.db, args.threadId),
  );

  return true;
}

export function listOpenExplicitWaitsHeldByPlugin(
  db: DbQueryConnection,
  pluginId?: string,
): WaitRow[] {
  return db
    .select()
    .from(threadWaits)
    .where(
      and(
        inArray(threadWaits.explicitPhase, ["waiting", "claimed"]),
        isNotNull(threadWaits.explicitWaitingOn),
      ),
    )
    .all()
    .filter(
      (row) =>
        row.explicitWaitingOn?.kind === "plugin" &&
        (pluginId === undefined || row.explicitWaitingOn.pluginId === pluginId),
    );
}

function close(
  db: DbQueryConnection,
  wait: WaitRow,
  reason: string,
  now: number,
) {
  updateWait(
    db,
    wait.id,
    {
      status: "closed",
      explicitPhase: "closed",
      closedAt: now,
      closedReason: reason,
      explicitWaitingOn: null,
      explicitDelivery:
        wait.explicitPhase === "claimed" &&
        wait.explicitDelivery?.delivery === "sent"
          ? wait.explicitDelivery
          : null,
    },
    now,
  );
}

function release(
  db: DbQueryConnection,
  wait: WaitRow,
  now: number,
  action: "stop" | "cancel" | { turnId: string },
) {
  db.update(threadOwnerInputs)
    .set({
      reservedWaitId: null,
      reservedGeneration: null,
      updatedAt: now,
      state:
        action === "stop" ? "waived" : action === "cancel" ? "owed" : "running",
      turnId: typeof action === "object" ? action.turnId : null,
    })
    .where(
      and(
        eq(threadOwnerInputs.threadId, wait.threadId),
        eq(threadOwnerInputs.reservedWaitId, wait.id),
        eq(threadOwnerInputs.reservedGeneration, wait.generation),
      ),
    )
    .run();
}

export function finishYield(
  db: DbQueryConnection,
  args: { threadId: string; turnId?: string; outcome: string; now: number },
  runningIds: string[],
): boolean {
  const wait = getOpenExplicitWait(db, args.threadId);

  if (wait?.explicitPhase !== "yielding") return false;

  if (
    args.outcome !== "completed" ||
    args.turnId !== wait.ownerTurnId ||
    !wait.yieldEvidence ||
    !hasConfirmedYield(db, JSON.parse(wait.yieldEvidence))
  ) {
    close(db, wait, "unconfirmed", args.now);

    return false;
  }

  updateWait(db, wait.id, { explicitPhase: "waiting" }, args.now);

  if (runningIds.length)
    db.update(threadOwnerInputs)
      .set({
        reservedWaitId: wait.id,
        reservedGeneration: wait.generation,
        state: "owed",
        turnId: null,
        updatedAt: args.now,
      })
      .where(inArray(threadOwnerInputs.id, runningIds))
      .run();

  return true;
}

type Target = { threadId: string; now: number };

export function cancelExplicitWaitForStop(
  db: DbQueryConnection,
  args: Target,
): void {
  const wait = getOpenExplicitWait(db, args.threadId);

  if (!wait) return;
  release(db, wait, args.now, "stop");
  close(db, wait, "stopped", args.now);
}

export function supersedeExplicitWaitForProviderTurnStart(
  db: DbQueryConnection,
  args: {
    threadId: string;
    turnId: string;
    now: number;
    allowAutomaticClaim?: boolean;
  },
): boolean {
  const wait = getOpenExplicitWait(db, args.threadId);

  if (!wait || wait.ownerTurnId === args.turnId) return false;

  const canSupersede =
    wait.explicitPhase === "waiting" ||
    (args.allowAutomaticClaim === true &&
      wait.explicitPhase === "claimed" &&
      wait.explicitDelivery?.kind === "automatic" &&
      wait.explicitDelivery.delivery === "unsent");

  if (!canSupersede) return false;

  updateWait(
    db,
    wait.id,
    {
      status: "closed",
      explicitPhase: "closed",
      closedAt: args.now,
      closedReason: "superseded",
      explicitDelivery: null,
      explicitWaitingOn: null,
    },
    args.now,
  );
  release(db, wait, args.now, { turnId: args.turnId });

  if (wait.ownerTurnId) {
    bindChatRequests(db, {
      threadId: args.threadId,
      turnId: args.turnId,
      predecessorTurnId: wait.ownerTurnId,
    });
  }

  return true;
}

export function cancelExplicitGeneration(
  db: DbQueryConnection,
  args: Target & { waitId: string; generation: number },
): boolean {
  const wait = getOpenExplicitWait(db, args.threadId);

  if (!wait || wait.id !== args.waitId || wait.generation !== args.generation)
    return false;
  close(db, wait, "cancelled", args.now);
  release(db, wait, args.now, "cancel");

  return true;
}

export function cancelExplicitWait(
  db: DbConnection,
  args: Target & { waitId: string; generation: number },
) {
  return db.transaction((tx) => cancelExplicitGeneration(tx, args), {
    behavior: "immediate",
  });
}

export function getExplicitClaim(db: DbQueryConnection, threadId: string) {
  const row = db
    .select()
    .from(threadWaits)
    .where(
      and(
        eq(threadWaits.threadId, threadId),
        isNotNull(threadWaits.explicitDelivery),
        inArray(threadWaits.explicitPhase, ["claimed", "closed"]),
      ),
    )
    .get();

  const claim = row?.explicitDelivery;

  return row?.dispatchRequestId && claim
    ? {
        waitId: row.id,
        generation: row.generation,
        requestId: row.dispatchRequestId as ClientTurnRequestId,
        kind: claim.kind,
        delivery: claim.delivery,
      }
    : null;
}

type Dispatch = Target & { deps: Access; kind: "automatic" | "owner" };

type Prepared =
  | { kind: "none" }
  | { kind: "blocked" }
  | {
      kind: "prepared";
      waitId: string;
      generation: number;
      requestId: ClientTurnRequestId | null;
      context: ExplicitWaitContext;
    };

export function prepareExplicitDispatch(
  db: DbQueryConnection,
  args: Dispatch,
): Prepared {
  const { threadId, kind, now, deps } = args;
  const wait = getOpenExplicitWait(db, threadId);
  const claim = getExplicitClaim(db, threadId);

  if (claim?.delivery === "sent") return { kind: "blocked" };

  if (!wait || wait.explicitPhase === "yielding") return { kind: "none" };

  if (
    !canYield(deps.db, "codex") ||
    getThread(db, threadId)?.providerId !== "codex" ||
    isServerMoveFrozen(deps.db) ||
    isServerMoveSnapshotFenced(deps.db)
  )
    return { kind: "blocked" };

  try {
    const selected = selection(db, deps, wait, kind, now, false);

    if (!selected) return { kind: "blocked" };
    const existing = claim?.kind === kind;

    if (claim && !existing && kind !== "owner") return { kind: "blocked" };

    return {
      kind: "prepared",
      waitId: wait.id,
      generation: wait.generation,
      context: existing ? wait.explicitDelivery!.context : selected,
      requestId: existing ? claim.requestId : null,
    };
  } catch (error) {
    if (error instanceof ApiError) return { kind: "blocked" };
    throw error;
  }
}

export function claimExplicitDispatch(
  db: DbQueryConnection,
  args: Dispatch & { prepared: Prepared; requestId: string },
): "append" | "reuse" | "stale" {
  const fresh = prepareExplicitDispatch(db, args);

  if (!isDeepStrictEqual(fresh, args.prepared)) return "stale";

  if (fresh.kind === "none" && args.kind === "owner") return "append";

  if (fresh.kind !== "prepared") return "stale";

  if (fresh.requestId)
    return fresh.requestId === args.requestId ? "reuse" : "stale";
  const wait = getWait(db, fresh.waitId);

  if (!wait) return "stale";
  selection(db, args.deps, wait, args.kind, args.now, true);

  const claimed = db
    .update(threadWaits)
    .set({
      explicitPhase: "claimed",
      dispatchRequestId: args.requestId,
      updatedAt: args.now,
      dispatchKey: wait.id + ":" + wait.generation + ":explicit",
      explicitWaitingOn: null,
      explicitDelivery: {
        kind: args.kind,
        delivery: "unsent",
        context: fresh.context,
      },
    })
    .where(
      and(
        eq(threadWaits.id, wait.id),
        eq(threadWaits.generation, wait.generation),
        inArray(
          threadWaits.explicitPhase,
          args.kind === "owner" ? ["waiting", "claimed"] : ["waiting"],
        ),
      ),
    )
    .run();

  return claimed.changes === 1 ? "append" : "stale";
}

export function fenceExplicitSend(
  db: DbQueryConnection,
  args: Target & { requestId: string; deps: Access },
): boolean {
  const wait = getOpenExplicitWait(db, args.threadId);

  if (
    wait?.explicitPhase !== "claimed" ||
    wait.dispatchRequestId !== args.requestId ||
    wait.explicitDelivery?.delivery !== "unsent"
  )
    return false;

  const fresh = prepareExplicitDispatch(db, {
    ...args,
    kind: wait.explicitDelivery.kind,
  });

  if (fresh.kind !== "prepared" || fresh.requestId !== args.requestId)
    return false;
  updateWait(
    db,
    wait.id,
    { explicitDelivery: { ...wait.explicitDelivery, delivery: "sent" } },
    args.now,
  );

  return true;
}

export function rejectExplicitDispatch(
  db: DbQueryConnection,
  args: Target & { requestId: string },
) {
  const claim = getExplicitClaim(db, args.threadId);

  if (!claim || claim.requestId !== args.requestId) return;
  const wait = getWait(db, claim.waitId);

  if (!wait) return;

  if (claim.kind === "owner")
    db.update(threadOwnerInputs)
      .set({ state: "owed", updatedAt: args.now })
      .where(
        and(
          eq(threadOwnerInputs.threadId, args.threadId),
          eq(threadOwnerInputs.requestId, args.requestId),
          eq(threadOwnerInputs.state, "running"),
        ),
      )
      .run();
  updateWait(
    db,
    claim.waitId,
    wait.explicitPhase === "closed"
      ? { explicitDelivery: null, explicitWaitingOn: null }
      : claim.kind === "owner"
        ? {
            explicitPhase: "waiting",
            explicitDelivery: null,
            explicitWaitingOn: null,
            dispatchRequestId: null,
            dispatchKey: null,
          }
        : {
            explicitDelivery: { ...wait.explicitDelivery!, delivery: "unsent" },
            explicitWaitingOn: null,
          },
    args.now,
  );
}

export function acceptExplicitDispatch(
  db: DbQueryConnection,
  args: Target & { requestId: string; turnId: string },
) {
  const claim = getExplicitClaim(db, args.threadId);

  if (!claim || claim.requestId !== args.requestId) return;
  const wait = getWait(db, claim.waitId);

  if (!wait) return;

  if (wait.explicitPhase === "closed") {
    updateWait(
      db,
      wait.id,
      { explicitDelivery: null, explicitWaitingOn: null },
      args.now,
    );

    return;
  }

  release(db, wait, args.now, { turnId: args.turnId });
  updateWait(
    db,
    wait.id,
    {
      explicitPhase: "accepted",
      status: "dispatched",
      explicitWaitingOn: null,
    },
    args.now,
  );

  return wait.ownerTurnId ?? undefined;
}

export function reconcileExplicitWait(
  db: DbConnection,
  deps: Access,
  threadId: string,
  now: number,
) {
  if (
    isServerMoveFrozen(db) ||
    isServerMoveSnapshotFenced(db) ||
    !canYield(db, "codex")
  )
    return false;

  let cancelled = false;

  const ready = db.transaction(
    (tx) => {
      const wait = getOpenExplicitWait(tx, threadId);

      if (!wait) return false;

      try {
        if (wait.explicitPhase === "claimed") {
          selection(tx, deps, wait, "owner", now, false);

          return wait.explicitDelivery?.delivery === "unsent";
        }

        const ready = selection(tx, deps, wait, "automatic", now, true);

        return wait.explicitPhase === "waiting" && ready !== null;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        cancelExplicitGeneration(tx, {
          threadId,
          waitId: wait.id,
          generation: wait.generation,
          now,
        });
        cancelled = true;

        return false;
      }
    },
    { behavior: "immediate" },
  );

  if (cancelled) {
    syncRetainedExplicitWaitTerminals({ db, hub: deps.hub });
  }

  return ready;
}

export function subscribeToEvent(
  db: DbConnection,
  threadId: string,
  args: { key: string; expiresAt: number },
  now: number,
): ExplicitHandle {
  return db.transaction(
    (tx) => {
      const { key, expiresAt } = args;
      validateEventKey(tx, key);
      const found = findEventSource(key);

      if (
        !found ||
        eventKeyNeedsApproval(key) ||
        expiresAt <= now ||
        expiresAt > now + INBOX_AGENT_WAIT_CAP_MS
      )
        denied();
      const { source, target } = found;
      const health = eventSourceHealth(source.family);

      if (
        health.consecutiveFailures ||
        health.proof?.ok === false ||
        health.targetProblems.has(target)
      )
        throw new ApiError(409, "invalid_request", "Source is unhealthy.");
      const thread = getThread(tx, threadId);

      if (!thread?.environmentId || thread.archivedAt !== null) denied();
      const hostId = getEnvironment(tx, thread.environmentId)?.hostId;

      if (source.family === "host-reconnect" && target !== hostId) denied();

      if (
        !source.poll &&
        ![
          "host-reconnect",
          "coordinator-version",
          "coordinator-commit",
          "web-commit",
        ].includes(source.family)
      )
        throw new ApiError(
          409,
          "invalid_request",
          "The source does not identify individual occurrences.",
        );
      const id = newInboxId("subscription");

      const reference =
        source.family === "host-reconnect"
          ? getLatestSessionForHost(tx, { hostId: target })?.id
          : null;

      tx.insert(threadWaitResults)
        .values({
          id,
          threadId,
          handleKind: "event",
          correlationId: id,
          producerAttempt: 1,
          producerRequestId: reference ?? null,
          eventKey: key,
          expiresAt,
          marker: "subscription/" + id,
          text: "",
          late: false,
          receivedAt: now,
        })
        .run();

      return { kind: "event" as const, id, generation: 1 };
    },
    { behavior: "immediate" },
  );
}

export function pendingSubscriptions(db: DbQueryConnection, now: number) {
  return db
    .select()
    .from(threadWaitResults)
    .where(
      and(
        eq(threadWaitResults.handleKind, "event"),
        isNull(threadWaitResults.outcome),
        gt(threadWaitResults.expiresAt, now),
      ),
    )
    .all();
}

export function observeEvent(
  db: DbConnection,
  key: string,
  result: string,
  now: number,
  occurrence?: string,
  consumer?: string,
) {
  const found = findEventSource(key);

  if (!found || eventKeyNeedsApproval(key)) return [];
  const health = eventSourceHealth(found.source.family);

  if (
    health.consecutiveFailures ||
    health.proof?.ok === false ||
    health.targetProblems.has(found.target)
  )
    return [];

  return db.transaction(
    (tx) => {
      const delivered = new Set<string>();

      for (const row of pendingSubscriptions(tx, now - 1)) {
        if (
          row.eventKey !== key ||
          row.receivedAt > now ||
          (consumer && row.threadId !== consumer)
        )
          continue;

        if (found.source.family === "host-reconnect") {
          const session = getLatestSessionForHost(tx, { hostId: found.target });

          if (
            !occurrence ||
            occurrence === row.producerRequestId ||
            session?.id !== occurrence ||
            session.status !== "active" ||
            session.createdAt < row.receivedAt
          )
            continue;
        }

        const changed = tx
          .update(threadWaitResults)
          .set({
            text: result.slice(0, 2000),
            outcome: "succeeded",
            receivedAt: now,
            resultRef: "event:" + row.id,
            producerRequestId: occurrence ?? row.id,
          })
          .where(
            and(
              eq(threadWaitResults.id, row.id),
              isNull(threadWaitResults.outcome),
            ),
          )
          .run();

        if (changed.changes) delivered.add(row.threadId);
      }

      return [...delivered];
    },
    { behavior: "immediate" },
  );
}

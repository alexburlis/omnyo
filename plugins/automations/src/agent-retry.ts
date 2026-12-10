import { z } from "zod";
import {
  closeAutomationRun,
  setAutomationRunThread,
  setAutomationRunTurnRequest,
  type AutomationRow,
  type AutomationRunRow,
  type Db,
} from "./data.js";
import type { AgentRunApi } from "./run.js";

const requestSchema = z.object({
  seq: z.number(),
  createdAt: z.number(),
  data: z.object({
    requestId: z.string(),
    retryOfRequestId: z.string().optional(),
  }),
});

const requestsSchema = z.array(requestSchema);

const turnCompletedSchema = z.object({
  seq: z.number(),
  data: z.object({
    status: z.enum(["completed", "failed", "interrupted"]),
    error: z.object({ message: z.string() }).optional(),
  }),
});

const turnCompletedEventsSchema = z.array(turnCompletedSchema);

export type IdleTurnOutcome =
  | { kind: "completed" }
  | { kind: "interrupted"; reason: string }
  | { kind: "failed"; error: string | null };

const threadSchema = z.object({
  deletedAt: z.number().nullable(),
  archivedAt: z.number().nullable(),
  status: z.enum([
    "pending",
    "idle",
    "active",
    "starting",
    "stopping",
    "error",
  ]),
});

const conflictSchema = z.object({
  status: z.literal(409),
  code: z.enum(["retry_already_queued", "no_failed_turn"]),
});

function requestChain(request: z.infer<typeof requestSchema>): string {
  return request.data.retryOfRequestId ?? request.data.requestId;
}

async function readRequest(
  api: AgentRunApi,
  threadId: string,
  order: "asc" | "desc",
): Promise<z.infer<typeof requestSchema> | null> {
  return (
    requestsSchema.parse(
      await api.sdk.threads.events.list({
        threadId,
        types: ["client/turn/requested"],
        order,
        limit: "1",
      }),
    )[0] ?? null
  );
}

export async function readIdleTurnOutcome(
  api: AgentRunApi,
  threadId: string,
): Promise<IdleTurnOutcome> {
  const [completedRaw, latestRequest] = await Promise.all([
    api.sdk.threads.events.list({
      threadId,
      types: ["turn/completed"],
      order: "desc",
      limit: "1",
    }),
    readRequest(api, threadId, "desc"),
  ]);

  const latestCompleted =
    turnCompletedEventsSchema.parse(completedRaw)[0] ?? null;

  if (
    latestRequest !== null &&
    (latestCompleted === null || latestCompleted.seq < latestRequest.seq)
  ) {
    return {
      kind: "interrupted",
      reason: "interrupted: the turn ended without completing",
    };
  }

  if (latestCompleted === null) {
    return { kind: "completed" };
  }

  switch (latestCompleted.data.status) {
    case "completed":
      return { kind: "completed" };
    case "interrupted":
      return {
        kind: "interrupted",
        reason: "interrupted: the turn was stopped before completing",
      };
    case "failed":
      return {
        kind: "failed",
        error: latestCompleted.data.error?.message ?? null,
      };
  }
}

export async function automationRunOwnsLatestRequest(
  api: AgentRunApi,
  run: AutomationRunRow,
): Promise<boolean> {
  if (run.turnRequestId === null || run.threadId === null) return true;
  const latest = await readRequest(api, run.threadId, "desc");

  return latest !== null && requestChain(latest) === run.turnRequestId;
}

export async function recoverAutomationAgentRun(
  api: AgentRunApi,
  db: Db,
  args: {
    automation: AutomationRow;
    run: AutomationRunRow;
    failedRun: AutomationRunRow;
  },
): Promise<void> {
  const threadId = args.failedRun.threadId;

  if (threadId === null)
    throw new Error("Automation retry has no original thread");
  setAutomationRunThread(db, { runId: args.run.id, threadId });
  let originalRequestId = args.failedRun.turnRequestId;

  if (originalRequestId === null) {
    const first = await readRequest(api, threadId, "asc");

    if (
      args.automation.targetThreadId !== null ||
      first === null ||
      first.createdAt < args.failedRun.startedAt ||
      args.failedRun.finishedAt === null ||
      first.createdAt > args.failedRun.finishedAt
    ) {
      throw new Error(
        "Cannot recover automation: its original turn request is unavailable",
      );
    }

    originalRequestId = requestChain(first);
    setAutomationRunTurnRequest(db, {
      runId: args.failedRun.id,
      turnRequestId: originalRequestId,
    });
  }

  setAutomationRunTurnRequest(db, {
    runId: args.run.id,
    turnRequestId: originalRequestId,
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const thread = threadSchema.parse(await api.sdk.threads.get({ threadId }));
    const latest = await readRequest(api, threadId, "desc");

    if (latest === null || requestChain(latest) !== originalRequestId) {
      closeAutomationRun(db, {
        runId: args.run.id,
        status: "skipped",
        skipReason:
          "superseded: the original thread has a different turn request",
        threadId,
        now: Date.now(),
      });

      return;
    }

    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      closeAutomationRun(db, {
        runId: args.run.id,
        status: "skipped",
        skipReason: "interrupted: the original retry thread is unavailable",
        threadId,
        now: Date.now(),
      });

      return;
    }

    if (thread.status === "idle") {
      const outcome = await readIdleTurnOutcome(api, threadId);

      switch (outcome.kind) {
        case "completed":
          closeAutomationRun(db, {
            runId: args.run.id,
            status: "succeeded",
            threadId,
            now: Date.now(),
          });
          break;
        case "interrupted":
          closeAutomationRun(db, {
            runId: args.run.id,
            status: "skipped",
            skipReason: outcome.reason,
            threadId,
            now: Date.now(),
          });
          break;
        case "failed":
          closeAutomationRun(db, {
            runId: args.run.id,
            status: "failed",
            error: outcome.error ?? "Turn failed",
            transientFailure: false,
            threadId,
            now: Date.now(),
          });
          break;
      }

      return;
    }

    if (thread.status !== "error") return;

    try {
      await api.sdk.threads.retry({
        threadId,
        turnRequestId: latest.data.requestId,
        reason: "Scheduled automation recovery",
      });

      return;
    } catch (error) {
      const conflict = conflictSchema.safeParse(error);

      if (!conflict.success) throw error;

      if (conflict.data.code === "retry_already_queued") return;

      if (attempt !== 0) throw error;
    }
  }
}

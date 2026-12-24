import {
  createTerminalSession,
  getEnvironment,
  readDaemonEventReceiptIndex,
  getSessionById,
  updateTerminalSession,
  type TerminalSessionRow,
} from "@omnyo/db";
import {
  turnScope,
  type ExplicitHandle,
  type ExplicitResult,
  type YieldInput,
  type ToolCallResponse,
} from "@omnyo/domain";
import {
  groupHostDaemonEvents,
  type HostDaemonEventEnvelope,
} from "@omnyo/host-daemon-contract";
import { expect } from "vitest";
import { internalAuthHeaders } from "../helpers/commands.js";
import type { InboxWorld, RunningTurn } from "./inbox-driver.js";
import {
  enableExplicitYield,
  type YieldEvidence,
} from "../../src/services/inbox/yield-boundary.js";
import { registerExplicitYield } from "../../src/services/inbox/explicit-dispatch.js";
import { getWait, updateWait } from "../../src/services/inbox/store.js";
import { refreshExplicitWaits } from "../../src/services/inbox/waits.js";

export function enableWaits(world: InboxWorld) {
  enableExplicitYield(world.harness.db, (tx, evidence, input) =>
    registerExplicitYield(tx, world.harness.deps, evidence, input),
  );
}

export function seedJob(world: InboxWorld, threadId: string) {
  const hostId = getEnvironment(world.harness.db, world.environmentId)!.hostId;

  return createTerminalSession(world.harness.db, {
    cols: 80,
    rows: 24,
    daemonSessionId: world.sessionId,
    environmentId: world.environmentId,
    hostId,
    initialCwd: "/tmp/explicit-test",
    title: "Job",
    singleCommand: true,
    status: "running",
    threadId,
  });
}

export async function finishJob(
  world: InboxWorld,
  job: TerminalSessionRow,
  exitCode: number | null = 0,
) {
  world.harness.deps.terminalSessions.handleDaemonTerminalMessage({
    hostId: job.hostId,
    sessionId: world.sessionId,
    message: {
      type: "terminal.exited",
      terminalId: job.id,
      closeReason: "process-exit",
      exitCode,
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await refreshExplicitWaits(world.harness.deps, job.threadId!);
}

type Answer =
  | { kind: "yielding"; waitId: string; generation: number }
  | { kind: "ready"; results: ExplicitResult[] }
  | { kind: "rejected"; reason: string };

export async function yieldFor(
  world: InboxWorld,
  turn: RunningTurn,
  handles: ExplicitHandle[],
  options: Partial<YieldInput> = {},
  beforeFinish?: () => Promise<void>,
): Promise<Answer> {
  const { harness, sessionId } = world;
  const session = getSessionById(harness.db, { sessionId })!;
  const providerThreadId = world.providerThreadIds.get(turn.threadId)!;
  const scope = turnScope(turn.turnId);
  const base = { threadId: turn.threadId, scope, providerThreadId };
  let index = readDaemonEventReceiptIndex(harness.db, session);
  const callId = "yield-" + (index + 1);

  const yieldOrigin = {
    version: 1,
    providerId: "codex",
    providerThreadId,
    providerTurnId: "native-" + turn.turnId,
    providerCallId: "native-" + callId,
  } as const;

  const args = {
    handles,
    mode: "all",
    nextStep: "Report results",
    deadline: Date.now() + 60_000,
    requestKey: callId,
    ...options,
  };

  const item = {
    type: "toolCall",
    id: callId,
    server: "omnyo",
    tool: "yieldUntil",
    arguments: args,
    yieldOrigin,
  } as const;

  async function send(...events: HostDaemonEventEnvelope["event"][]) {
    const reply = await harness.app.request("/internal/session/events", {
      method: "POST",
      headers: internalAuthHeaders(harness, { hostId: session.hostId }),
      body: JSON.stringify({
        sessionId,
        firstEventIndex: index + 1,
        eventGroups: groupHostDaemonEvents(
          events.map((event) => ({ threadId: turn.threadId, event })),
        ),
      }),
    });

    expect(reply.status).toBe(200);
    index += events.length;
  }

  await send({
    ...base,
    type: "item/started",
    item: { ...item, status: "pending" },
  });

  const response = await harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: session.hostId }),
    body: JSON.stringify({
      ...turn,
      sessionId,
      daemonInstanceId: session.instanceId,
      providerThreadId,
      callId,
      tool: item.tool,
      arguments: args,
      eventsThrough: index,
      yieldOrigin,
    }),
  });

  expect(response.status).toBe(200);
  const body = (await response.json()) as ToolCallResponse;
  const content = body.contentItems[0];

  if (content?.type !== "inputText") throw new Error("Missing wait response");
  const answer = JSON.parse(content.text) as Answer;
  await send({
    ...base,
    type: "item/completed",
    item: {
      ...item,
      status: body.success ? "completed" : "failed",
      result: content.text,
    },
  });

  if (answer.kind === "yielding" && beforeFinish) {
    await beforeFinish();
    index = readDaemonEventReceiptIndex(harness.db, session);
  }

  if (answer.kind === "yielding")
    await send({
      ...base,
      type: "turn/completed",
      status: "completed",
      providerCheckpointId: yieldOrigin.providerTurnId,
      yieldOrigin,
    });

  return answer;
}

export function seedSuspension(
  world: InboxWorld,
  threadId: string,
  { ready = true } = {},
) {
  enableWaits(world);
  const terminal = seedJob(world, threadId);
  const { db, deps } = world.harness;
  const providerThreadId = world.providerThreadIds.get(threadId)!;

  const evidence: YieldEvidence = {
    threadId,
    turnId: "fixture-turn",
    callId: "fixture-call",
    hostId: terminal.hostId,
    sessionId: world.sessionId,
    instanceId: "instance-1",
    sequence: 1,
    origin: {
      version: 1,
      providerId: "codex",
      providerThreadId,
      providerTurnId: "native-turn",
      providerCallId: "native-call",
    },
  };

  const reply = db.transaction(
    (tx) =>
      registerExplicitYield(tx, deps, evidence, {
        handles: [{ kind: "terminal", id: terminal.id }],
        mode: "all",
        nextStep: "Finish the report",
        requestKey: "fixture",
        deadline: Date.now() + 60_000,
      }),
    { behavior: "immediate" },
  );

  const item = reply.contentItems[0];

  if (!reply.success || item?.type !== "inputText")
    throw new Error("Could not register fixture");
  const { waitId } = JSON.parse(item.text);
  updateWait(db, waitId, { explicitPhase: "waiting" }, Date.now());

  if (ready)
    updateTerminalSession(db, {
      scope: { kind: "terminal", terminalId: terminal.id },
      update: {
        kind: "exit",
        exitCode: 0,
        closeReason: "process-exit",
        exitedAt: Date.now(),
      },
    });

  return getWait(db, waitId)!;
}

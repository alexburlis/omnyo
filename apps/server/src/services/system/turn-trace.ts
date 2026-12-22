import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import { getExperiments } from "@omnyo/db";
import type { ThreadEvent, ThreadEventTurnStatus } from "@omnyo/domain";
import {
  parseHostDaemonCommandResultForCommand,
  type HostDaemonCommand,
  type HostDaemonCommandResult,
  type HostDaemonRpcCommand,
  type TurnSubmitTrace,
} from "@omnyo/host-daemon-contract";
import { roundDurationMs } from "@omnyo/process-utils";
import type { AppDeps, ServerLogger } from "../../types.js";

const TURN_TRACE_OUTPUT_WAIT_MS = 120_000;

const FIRST_OUTPUT_EVENT_TYPES: ReadonlySet<ThreadEvent["type"]> = new Set([
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/plan/delta",
]);

type TurnTraceSpanName =
  | "send.received"
  | "dispatch.began"
  | "provision.requested"
  | "dispatch.finished"
  | "dispatch.checkpoint.done"
  | "runtimeConfig.started"
  | "runtimeConfig.workspaceRead"
  | "runtimeConfig.pluginConfig"
  | "runtimeConfig.env"
  | "runtimeConfig.built"
  | "command.sent"
  | "rpc.encode"
  | "rpc.encoded"
  | "rpc.sent"
  | "rpc.reply"
  | "thread.started"
  | "turn.accepted"
  | "send.responded"
  | "command.settled"
  | "firstOutput.batchReceived"
  | "firstOutput.committed"
  | "firstOutput.notified";

interface TurnTraceRpc {
  durationMs: number;
  ok: boolean;
  startMs: number;
  type: HostDaemonRpcCommand["type"];
}

interface TurnTrace {
  requestId: string | null;
  turnId: string | null;
  commandType: HostDaemonRpcCommand["type"] | null;
  commandFailed: boolean;
  dispatchFinished: boolean;
  turnStatus: ThreadEventTurnStatus | null;
  daemon: TurnSubmitTrace | null;
  startupMs?: HostDaemonCommandResult<"thread.start">["startupMs"];
  hostId: string | null;
  logged: boolean;
  logger: Pick<ServerLogger, "info">;
  outputTimer: ReturnType<typeof setTimeout> | null;
  rpcs: TurnTraceRpc[];
  spans: Map<TurnTraceSpanName, number>;
  startedAt: number;
  threadId: string;
}

interface TurnTraceEventBatch {
  committedAt: number;
  events: readonly { event: ThreadEvent; threadId: string }[];
  notifiedAt: number;
  receivedAt: number;
}

const currentTrace = new AsyncLocalStorage<TurnTrace>();

const tracesAwaitingOutput = new Map<string, TurnTrace>();

function isTurnTraceEnabled(deps: Pick<AppDeps, "config" | "db">): boolean {
  return (
    deps.config.performanceDiagnosticsAvailable &&
    getExperiments(deps.db).performanceDiagnostics
  );
}

function elapsedSince(trace: TurnTrace, at: number): number {
  return roundDurationMs(at - trace.startedAt);
}

function setSpan(trace: TurnTrace, name: TurnTraceSpanName, at: number): void {
  if (!trace.spans.has(name)) {
    trace.spans.set(name, elapsedSince(trace, at));
  }
}

function logTurnTrace(trace: TurnTrace, outcome: string): void {
  if (trace.logged) {
    return;
  }

  trace.logged = true;

  if (trace.outputTimer !== null) {
    clearTimeout(trace.outputTimer);
  }

  if (tracesAwaitingOutput.get(trace.threadId) === trace) {
    tracesAwaitingOutput.delete(trace.threadId);
  }

  const between = (from: TurnTraceSpanName, to: TurnTraceSpanName) => {
    const start = trace.spans.get(from);
    const end = trace.spans.get(to);

    return start === undefined || end === undefined || end < start
      ? null
      : roundDurationMs(end - start);
  };

  type SpanName = TurnSubmitTrace["spans"][number]["name"];

  const offsets = new Map<SpanName, number | undefined>();
  let firstEncode: number | undefined;
  let finalEncode: number | undefined;
  let finalSend: number | undefined;

  for (const { name, atMs } of trace.daemon?.spans ?? []) {
    offsets.set(name, offsets.has(name) ? undefined : atMs);

    if (name === "bridge.encode") {
      firstEncode ??= atMs;
      finalEncode = atMs;
      finalSend = undefined;
    } else if (name === "bridge.sent") {
      finalSend = atMs;
    }
  }

  const elapsed = (start: number | undefined, end: number | undefined) =>
    start === undefined || end === undefined || end < start
      ? null
      : roundDurationMs(end - start);

  const roundTrip = between("rpc.sent", "rpc.reply");
  const daemonEnd = offsets.get("handler.finished");

  trace.logger.info(
    {
      turnTrace: {
        requestId: trace.requestId,
        turnId: trace.turnId,
        threadId: trace.threadId,
        hostId: trace.hostId,
        commandType: trace.commandType,
        outcome,
        // INVARIANT: Coordinator intervals may overlap. Dispatch includes CLI and provider time.
        turnPhasesMs: {
          beforeDispatch: trace.spans.get("command.sent") ?? null,
          admission: between("command.sent", "rpc.encode"),
          serialization: between("rpc.encode", "rpc.encoded"),
          socketEnqueue: between("rpc.encoded", "rpc.sent"),
          rpcRoundTrip: roundTrip,

          outsideDaemonHandler: elapsed(daemonEnd, roundTrip ?? undefined),
          afterTurnStarted: elapsed(
            offsets.get("bridge.turnStarted"),
            daemonEnd,
          ),
          replyDelivery: between("rpc.reply", "command.settled"),
          daemonQueue: offsets.get("lanes.entered") ?? null,
          daemonPreparation: elapsed(offsets.get("lanes.entered"), firstEncode),
          bridgeBeforeRetry: elapsed(firstEncode, finalEncode),
          bridgeSubmit: elapsed(finalEncode, finalSend),
          bridgeReply: elapsed(finalSend, offsets.get("bridge.reply")),
          ...(trace.commandType === "thread.start" && {
            provisionToConfig: between(
              "provision.requested",
              "runtimeConfig.started",
            ),
            configToDispatch: between("runtimeConfig.built", "command.sent"),
            requestedToOutput: between(
              "provision.requested",
              "firstOutput.batchReceived",
            ),
            dispatchToThreadStarted: between("command.sent", "thread.started"),
            threadStartedToAccepted: between("thread.started", "turn.accepted"),
          }),
          acceptedToOutput: between(
            "turn.accepted",
            "firstOutput.batchReceived",
          ),
          runtimeConfig: between(
            "runtimeConfig.started",
            "runtimeConfig.built",
          ),
          dispatchToOutput: between(
            "command.sent",
            "firstOutput.batchReceived",
          ),
          commitOutput: between(
            "firstOutput.batchReceived",
            "firstOutput.committed",
          ),
          notifyOutput: between(
            "firstOutput.committed",
            "firstOutput.notified",
          ),
        },
        spans: Object.fromEntries(trace.spans),
        rpcs: trace.rpcs,
        daemon: trace.daemon,
        ...(trace.startupMs && { startupMs: trace.startupMs }),
      },
    },
    "Turn trace",
  );
}

function logWhenComplete(trace: TurnTrace): void {
  if (!trace.dispatchFinished || !trace.spans.has("command.settled")) return;

  if (trace.commandFailed) logTurnTrace(trace, "command-failed");
  else if (trace.spans.has("firstOutput.notified"))
    logTurnTrace(trace, "output");
  else if (trace.turnStatus === "completed")
    logTurnTrace(trace, "completed-without-output");
  else if (trace.turnStatus !== null)
    logTurnTrace(trace, `${trace.turnStatus}-without-output`);
}

export async function runWithTurnTrace<T>(
  deps: Pick<AppDeps, "config" | "db" | "logger">,
  args: { threadId: string; source?: "thread-start"; requestId?: string },
  work: () => Promise<T>,
): Promise<T> {
  const active = currentTrace.getStore();

  if (
    (active?.threadId === args.threadId &&
      !active.logged &&
      ((active.commandType === null && !active.dispatchFinished) ||
        active.requestId === args.requestId)) ||
    !isTurnTraceEnabled(deps)
  )
    return work();

  const isStartDispatch = args.source === "thread-start";

  const trace: TurnTrace = {
    requestId: null,
    turnId: null,
    commandType: null,
    commandFailed: false,
    dispatchFinished: false,
    turnStatus: null,
    daemon: null,
    hostId: null,
    logged: false,
    logger: deps.logger,
    outputTimer: null,
    rpcs: [],
    spans: new Map(),
    startedAt: performance.now(),
    threadId: args.threadId,
  };

  setSpan(
    trace,
    isStartDispatch ? "dispatch.began" : "send.received",
    trace.startedAt,
  );

  try {
    return await currentTrace.run(trace, work);
  } finally {
    trace.dispatchFinished = true;
    setSpan(
      trace,
      isStartDispatch ? "dispatch.finished" : "send.responded",
      performance.now(),
    );

    if (trace.commandType !== null) logWhenComplete(trace);
    else if (!isStartDispatch) logTurnTrace(trace, "not-sent");
  }
}

export function noteTurnTraceProvisioning(
  threadId: string,
  requestId: string,
): void {
  const trace = currentTrace.getStore();

  if (
    trace?.threadId !== threadId ||
    trace.commandType !== null ||
    trace.requestId !== null
  )
    return;
  trace.requestId = requestId;
  setSpan(trace, "provision.requested", performance.now());
}

export function markTurnTraceSpan(name: TurnTraceSpanName): void {
  const trace = currentTrace.getStore();

  if (trace !== undefined) {
    setSpan(trace, name, performance.now());
  }
}

export async function traceTurnRpc<T>(
  type: HostDaemonRpcCommand["type"],
  call: () => Promise<T>,
): Promise<T> {
  const trace = currentTrace.getStore();

  if (trace === undefined) {
    return call();
  }

  const startedAt = performance.now();
  let ok = false;

  try {
    const result = await call();
    ok = true;

    return result;
  } finally {
    trace.rpcs.push({
      type,
      startMs: elapsedSince(trace, startedAt),
      durationMs: roundDurationMs(performance.now() - startedAt),
      ok,
    });
  }
}

export function turnTransportObserver(command: HostDaemonRpcCommand) {
  const trace = currentTrace.getStore();

  if (
    !trace ||
    (command.type !== "turn.submit" && command.type !== "thread.start") ||
    trace.requestId !== command.requestId
  )
    return undefined;

  return (span: "rpc.encode" | "rpc.encoded" | "rpc.sent" | "rpc.reply") =>
    setSpan(trace, span, performance.now());
}

export function noteTurnTraceCommandSent(args: {
  command: HostDaemonCommand;
  hostId: string;
}): void {
  const trace = currentTrace.getStore();

  if (
    trace === undefined ||
    trace.logged ||
    trace.commandType !== null ||
    (args.command.type !== "turn.submit" &&
      args.command.type !== "thread.start") ||
    args.command.threadId !== trace.threadId
  ) {
    return;
  }

  trace.requestId = args.command.requestId;
  trace.commandType = args.command.type;
  trace.hostId = args.hostId;
  setSpan(trace, "command.sent", performance.now());
  const previous = tracesAwaitingOutput.get(trace.threadId);

  if (previous !== undefined) {
    logTurnTrace(previous, "superseded");
  }

  tracesAwaitingOutput.set(trace.threadId, trace);
  trace.outputTimer = setTimeout(
    () => logTurnTrace(trace, "no-output"),
    TURN_TRACE_OUTPUT_WAIT_MS,
  );
  trace.outputTimer.unref?.();
}

export function noteTurnTraceCommandSettled(args: {
  command: HostDaemonCommand;
  result: unknown;
}): void {
  const trace = currentTrace.getStore();

  const { command } = args;

  if (
    trace === undefined ||
    (command.type !== "turn.submit" && command.type !== "thread.start") ||
    trace.commandType !== command.type ||
    trace.requestId !== command.requestId
  )
    return;

  setSpan(trace, "command.settled", performance.now());
  const result = parseHostDaemonCommandResultForCommand(command, args.result);
  trace.daemon = result.trace ?? null;

  if ("startupMs" in result) trace.startupMs = result.startupMs;
  logWhenComplete(trace);
}

export function noteTurnTraceCommandFailed(command: HostDaemonCommand): void {
  const trace = currentTrace.getStore();

  if (
    trace === undefined ||
    (command.type !== "turn.submit" && command.type !== "thread.start") ||
    trace.commandType !== command.type ||
    trace.requestId !== command.requestId
  )
    return;

  trace.commandFailed = true;
  setSpan(trace, "command.settled", performance.now());
  logWhenComplete(trace);
}

export function observeTurnTraceEventBatch(batch: TurnTraceEventBatch): void {
  if (tracesAwaitingOutput.size === 0) {
    return;
  }

  for (const { event, threadId } of batch.events) {
    const trace = tracesAwaitingOutput.get(threadId);

    if (trace === undefined || trace.spans.has("firstOutput.notified")) {
      continue;
    }

    if (
      trace.commandType === "thread.start" &&
      event.type === "thread/started"
    ) {
      setSpan(trace, "thread.started", batch.receivedAt);
      continue;
    }

    if (
      event.scope.kind !== "turn" ||
      ("parentToolCallId" in event && event.parentToolCallId)
    )
      continue;

    if (event.type === "turn/input/accepted") {
      if (event.clientRequestId === trace.requestId) {
        trace.turnId = event.scope.turnId;
        setSpan(trace, "turn.accepted", batch.receivedAt);
      }

      continue;
    }

    if (trace.turnId !== event.scope.turnId) continue;

    if (FIRST_OUTPUT_EVENT_TYPES.has(event.type)) {
      setSpan(trace, "firstOutput.batchReceived", batch.receivedAt);
      setSpan(trace, "firstOutput.committed", batch.committedAt);
      setSpan(trace, "firstOutput.notified", batch.notifiedAt);
      logWhenComplete(trace);
    } else if (event.type === "turn/completed") {
      trace.turnStatus = event.status;
      logWhenComplete(trace);
    }
  }
}

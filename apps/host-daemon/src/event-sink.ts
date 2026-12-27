import type { ThreadEvent } from "@omnyo/domain";
import type {
  HostDaemonEventBatchResponse,
  HostDaemonEventEnvelope,
  HostDaemonRejectedEvent,
} from "@omnyo/host-daemon-contract";
import { normalizeCaughtError, runtimeErrorLogFields } from "./error-utils.js";
import type { HostDaemonLogger } from "./logger.js";
import { ServerResponseError } from "./server-client.js";
import {
  waitForUpdateCheckpoint,
  type PendingDeliveryEvent,
} from "./update-delivery-checkpoint.js";

const DEFAULT_DEBOUNCE_MS = 20;

const INITIAL_RETRY_DELAY_MS = 1_000;

const MAX_RETRY_DELAY_MS = 30_000;

const QUEUE_DEPTH_WARN_THRESHOLD = 512;

const QUEUE_DEPTH_WARN_MIN_AGE_MS = 5_000;

const QUEUE_AGE_WARN_THRESHOLD_MS = 30_000;

const MAX_EVENTS_PER_POST = 100;

const SLOW_UPLOAD_WARN_THRESHOLD_MS = 1_000;

const SLOW_UPLOAD_WARN_INTERVAL_MS = 60_000;

const MAX_COALESCED_DELTA_CHARS = 65_536;

type CoalescibleTextDeltaEvent = Extract<
  ThreadEvent,
  {
    type:
      | "item/agentMessage/delta"
      | "item/commandExecution/outputDelta"
      | "item/reasoning/textDelta"
      | "item/reasoning/summaryTextDelta"
      | "item/fileChange/outputDelta"
      | "item/plan/delta";
  }
>;

function isCoalescibleTextDelta(
  event: ThreadEvent,
): event is CoalescibleTextDeltaEvent {
  return (
    event.type === "item/agentMessage/delta" ||
    event.type === "item/commandExecution/outputDelta" ||
    event.type === "item/reasoning/textDelta" ||
    event.type === "item/reasoning/summaryTextDelta" ||
    event.type === "item/fileChange/outputDelta" ||
    event.type === "item/plan/delta"
  );
}

function sameScope(
  left: ThreadEvent["scope"],
  right: ThreadEvent["scope"],
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }

  if (left.kind === "turn" && right.kind === "turn") {
    return left.turnId === right.turnId;
  }

  return true;
}

function tryCoalesceTailEvent(
  tail: ThreadEvent,
  next: ThreadEvent,
): ThreadEvent | null {
  if (
    tail.type === "provider/rateLimits/updated" &&
    next.type === "provider/rateLimits/updated" &&
    tail.providerThreadId === next.providerThreadId &&
    sameScope(tail.scope, next.scope)
  ) {
    return next;
  }

  if (
    isCoalescibleTextDelta(tail) &&
    isCoalescibleTextDelta(next) &&
    tail.type === next.type &&
    !(next.type === "item/commandExecution/outputDelta" && next.reset) &&
    tail.itemId === next.itemId &&
    tail.providerThreadId === next.providerThreadId &&
    tail.parentToolCallId === next.parentToolCallId &&
    sameScope(tail.scope, next.scope) &&
    tail.delta.length + next.delta.length <= MAX_COALESCED_DELTA_CHARS
  ) {
    return {
      ...tail,
      delta: tail.delta + next.delta,
    };
  }

  return null;
}

export interface EventSinkInput {
  event: ThreadEvent;
  threadId: string;
}

export interface EventPostResult {
  acceptedEvents: HostDaemonEventBatchResponse["acceptedEvents"];
  rejectedEvents: HostDaemonEventBatchResponse["rejectedEvents"];
  duplicateEvents?: HostDaemonEventBatchResponse["duplicateEvents"];
  serverTiming?: string;
}

export interface EventPostBatch {
  events: HostDaemonEventEnvelope[];
  firstEventIndex: number;
  sourceInstanceId?: string;
}

export interface CreateEventSinkOptions {
  instanceId: string;
  initialEvents?: readonly PendingDeliveryEvent[];
  onAcknowledged?: (events: readonly PendingDeliveryEvent[]) => Promise<void>;
  onRejected?: (
    events: readonly PendingDeliveryEvent[],
  ) => Promise<readonly PendingDeliveryEvent[]>;
  isSessionOpen: () => boolean;
  logger: Pick<HostDaemonLogger, "debug" | "error" | "warn">;
  now?: () => number;
  postEvents: (
    batch: EventPostBatch,
    signal?: AbortSignal,
  ) => Promise<EventPostResult>;
}

export interface EventSink {
  emit(event: EventSinkInput): void;
  flush(): Promise<void>;
  markThrough(): number;
  pendingEvents(): PendingDeliveryEvent[];
  pauseForUpdate(signal: AbortSignal): Promise<void>;
  resume(): void;
  listUndeliveredThreadIds(): string[];
  dispose(): Promise<void>;
}

interface RejectedEventSummary {
  eventIndex: number;
  reason: HostDaemonRejectedEvent["reason"];
  threadId: string;
}

export class EventSinkDisposedError extends Error {
  constructor() {
    super("Cannot emit to disposed event sink");
    this.name = "EventSinkDisposedError";
  }
}

function isWaitingForApprovalItemEvent(event: ThreadEvent): boolean {
  if (event.type !== "item/started" && event.type !== "item/completed") {
    return false;
  }

  if (
    event.item.type !== "commandExecution" &&
    event.item.type !== "fileChange"
  ) {
    return false;
  }

  return event.item.approvalStatus === "waiting_for_approval";
}

function shouldFlushThreadEventImmediately(event: ThreadEvent): boolean {
  if (event.type === "turn/started" || event.type === "item/completed") {
    return true;
  }

  if (
    event.type === "turn/completed" ||
    event.type === "system/error" ||
    event.type === "system/thread/interrupted"
  ) {
    return true;
  }

  if (event.type === "provider/error") {
    return event.willRetry !== true;
  }

  return isWaitingForApprovalItemEvent(event);
}

function isPermanentPostRejection(error: Error): boolean {
  return (
    error instanceof ServerResponseError &&
    !error.retryable &&
    (error.code === "invalid_request" || error.status === 413)
  );
}

function summarizeRejectedEvents(
  events: readonly HostDaemonRejectedEvent[],
): RejectedEventSummary[] {
  return events.map((event) => ({
    eventIndex: event.eventIndex,
    reason: event.reason,
    threadId: event.threadId,
  }));
}

function parseEventServerTiming(header: string | undefined) {
  if (header === undefined || header.length > 512) return null;

  let eventLock: number | undefined;
  let eventTx: number | undefined;
  let eventAfter: number | undefined;

  for (const metric of header.split(",")) {
    const match =
      /^\s*(event_lock|event_tx|event_after);dur=(\d+(?:\.\d+)?)\s*$/.exec(
        metric,
      );

    if (match === null) return null;
    const duration = Number(match[2]);

    if (!Number.isFinite(duration) || duration > 30_000) return null;

    switch (match[1]) {
      case "event_lock":
        if (eventLock !== undefined) return null;
        eventLock = duration;
        break;
      case "event_tx":
        if (eventTx !== undefined) return null;
        eventTx = duration;
        break;
      case "event_after":
        if (eventAfter !== undefined) return null;
        eventAfter = duration;
        break;
    }
  }

  return eventLock === undefined ||
    eventTx === undefined ||
    eventAfter === undefined
    ? null
    : { event_lock: eventLock, event_tx: eventTx, event_after: eventAfter };
}

type SinkDeliveryState =
  | { kind: "idle" }
  | {
      kind: "scheduled";
      timer: ReturnType<typeof setTimeout>;
      delayMs: number;
    }
  | { kind: "flushing"; promise: Promise<void>; abort: AbortController }
  | { kind: "pausing"; promise: Promise<void> }
  | { kind: "paused" }
  | { kind: "resuming"; promise: Promise<void> }
  | { kind: "disposed" };

export function createEventSink(options: CreateEventSinkOptions): EventSink {
  const now = options.now ?? (() => Date.now());

  const queue: PendingDeliveryEvent[] = (options.initialEvents ?? []).map(
    (event) => ({ ...event }),
  );

  const enqueuedAt = new WeakMap<PendingDeliveryEvent, number>();

  let lastEventIndex = queue.reduce(
    (last, event) =>
      event.instanceId === options.instanceId
        ? Math.max(last, event.index)
        : last,
    0,
  );

  let deliverableCount = queue.reduce(
    (count, entry) => count + (entry.blockedReason === null ? 1 : 0),
    0,
  );

  let state: SinkDeliveryState = { kind: "idle" };

  let sealedThrough = lastEventIndex;
  let backedUpSinceMs: number | null = deliverableCount === 0 ? null : now();
  let backpressureLogged = false;
  let retryDelayMs = INITIAL_RETRY_DELAY_MS;
  let nextSlowUploadWarningAt = -Infinity;

  function clearQueuePressureAndBackoffIfCaughtUp(): void {
    if (deliverableCount > 0) {
      return;
    }

    backedUpSinceMs = null;
    backpressureLogged = false;
    retryDelayMs = INITIAL_RETRY_DELAY_MS;
  }

  function maybeLogQueuePressure(): void {
    if (backpressureLogged || backedUpSinceMs === null) {
      return;
    }

    const queueDepth = queue.length;
    const queueAgeMs = now() - backedUpSinceMs;

    if (
      queueAgeMs < QUEUE_AGE_WARN_THRESHOLD_MS &&
      (queueDepth < QUEUE_DEPTH_WARN_THRESHOLD ||
        queueAgeMs < QUEUE_DEPTH_WARN_MIN_AGE_MS)
    ) {
      return;
    }

    backpressureLogged = true;
    options.logger.warn(
      {
        queueDepth,
        queueAgeMs,
        oldestEventAgeMs:
          queue[0] === undefined || !enqueuedAt.has(queue[0])
            ? null
            : Math.max(0, now() - enqueuedAt.get(queue[0])!),
      },
      "Daemon event queue is backing up; delivery may be stalled",
    );
  }

  function clearScheduledFlush(): void {
    if (state.kind !== "scheduled") {
      return;
    }

    clearTimeout(state.timer);
    state = { kind: "idle" };
  }

  function scheduleFlush(delayMs: number): void {
    if (deliverableCount === 0) {
      return;
    }

    if (state.kind === "scheduled") {
      if (delayMs > 0 || retryDelayMs > INITIAL_RETRY_DELAY_MS) {
        return;
      }

      clearScheduledFlush();
    }

    if (state.kind !== "idle") {
      return;
    }

    const timer = setTimeout(() => {
      if (state.kind !== "scheduled" || state.timer !== timer) {
        return;
      }

      state = { kind: "idle" };
      void flush().catch((error) => {
        options.logger.error(
          runtimeErrorLogFields(normalizeCaughtError(error)),
          "Daemon event delivery failed",
        );
      });
    }, delayMs);

    state = { kind: "scheduled", timer, delayMs };
  }

  async function retainRejected(
    entries: readonly PendingDeliveryEvent[],
    reason: NonNullable<PendingDeliveryEvent["blockedReason"]>,
  ): Promise<number> {
    const rejected = entries.map((entry) => ({
      ...entry,
      blockedReason: reason,
    }));

    const retained = (await options.onRejected?.(rejected)) ?? [];

    const retainedKeys = new Set(
      retained.map((entry) => JSON.stringify([entry.instanceId, entry.index])),
    );

    const dropped: PendingDeliveryEvent[] = [];

    for (const entry of entries) {
      if (retainedKeys.has(JSON.stringify([entry.instanceId, entry.index]))) {
        if (entry.blockedReason === null) {
          deliverableCount = Math.max(0, deliverableCount - 1);
        }

        entry.blockedReason = reason;
      } else {
        dropped.push(entry);
      }
    }

    await acknowledge(dropped);
    clearQueuePressureAndBackoffIfCaughtUp();

    return entries.length - dropped.length;
  }

  async function acknowledge(
    entries: readonly PendingDeliveryEvent[],
  ): Promise<void> {
    if (entries.length === 0) return;
    await options.onAcknowledged?.(entries);
    const acknowledged = new Set(entries);

    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const entry = queue[index];

      if (entry !== undefined && acknowledged.has(entry)) {
        if (entry.blockedReason === null) {
          deliverableCount = Math.max(0, deliverableCount - 1);
        }

        queue.splice(index, 1);
      }
    }

    clearQueuePressureAndBackoffIfCaughtUp();
  }

  async function deliverBatch(
    batch: readonly PendingDeliveryEvent[],
    abortSignal: AbortSignal,
  ): Promise<number> {
    const [first] = batch;

    if (first === undefined) return 0;
    let response: EventPostResult;
    const startedAt = performance.now();
    const firstEnqueuedAt = enqueuedAt.get(first);

    const oldestEventAgeMs =
      firstEnqueuedAt === undefined
        ? undefined
        : Math.max(0, now() - firstEnqueuedAt);

    try {
      response = await options.postEvents(
        {
          events: batch.map((entry) => entry.envelope),
          firstEventIndex: first.index,
          ...(first.instanceId === options.instanceId
            ? {}
            : { sourceInstanceId: first.instanceId }),
        },
        abortSignal,
      );
    } catch (error) {
      const normalized = normalizeCaughtError(error);

      if (!isPermanentPostRejection(normalized)) {
        options.logger.error(
          {
            ...runtimeErrorLogFields(normalized),
            batchSize: batch.length,
            elapsedMs: Math.max(0, performance.now() - startedAt),
          },
          "Failed to post daemon events; keeping events queued for retry",
        );

        return 0;
      }

      if (batch.length === 1) {
        const retained = await retainRejected(batch, "invalid_request");
        options.logger.error(
          {
            ...runtimeErrorLogFields(normalized),
            eventType: first.envelope.event.type,
            threadId: first.envelope.threadId,
          },
          retained === 0
            ? "Dropped a daemon event the server will never accept"
            : "Retained a checkpointed daemon event the server rejected",
        );

        return 1;
      }

      const midpoint = Math.floor(batch.length / 2);

      const processed = await deliverBatch(
        batch.slice(0, midpoint),
        abortSignal,
      );

      if (processed < midpoint || abortSignal.aborted) return processed;

      return (
        midpoint + (await deliverBatch(batch.slice(midpoint), abortSignal))
      );
    }

    const postedAt = performance.now();
    const httpMs = postedAt - startedAt;

    const rejectedIndexes = new Set(
      response.rejectedEvents.map((entry) => entry.eventIndex),
    );

    if (response.rejectedEvents.length > 0) {
      const rejected = batch.filter((_, index) => rejectedIndexes.has(index));

      const retained = await retainRejected(
        rejected,
        "thread_not_owned_by_host",
      );

      options.logger.warn(
        {
          rejectedEvents: summarizeRejectedEvents(response.rejectedEvents),
          retainedCheckpointEvents: retained,
          droppedOrdinaryEvents: rejected.length - retained,
        },
        "Server rejected daemon events",
      );
    }

    await acknowledge(batch.filter((_, index) => !rejectedIndexes.has(index)));

    const acknowledgedAt = performance.now();
    const localAckMs = acknowledgedAt - postedAt;

    if (
      acknowledgedAt >= nextSlowUploadWarningAt &&
      ((oldestEventAgeMs !== undefined &&
        oldestEventAgeMs >= SLOW_UPLOAD_WARN_THRESHOLD_MS) ||
        httpMs >= SLOW_UPLOAD_WARN_THRESHOLD_MS ||
        localAckMs >= SLOW_UPLOAD_WARN_THRESHOLD_MS)
    ) {
      nextSlowUploadWarningAt = acknowledgedAt + SLOW_UPLOAD_WARN_INTERVAL_MS;
      const phases = parseEventServerTiming(response.serverTiming);
      options.logger.warn(
        {
          batchSize: batch.length,
          ...(oldestEventAgeMs === undefined ? {} : { oldestEventAgeMs }),
          httpMs,
          localAckMs,
          ...(phases === null ? {} : { phases }),
        },
        "Slow daemon event upload",
      );
    }

    return batch.length;
  }

  async function drainQueue(abort: AbortController): Promise<void> {
    while (
      state.kind === "flushing" &&
      state.abort === abort &&
      !abort.signal.aborted &&
      options.isSessionOpen()
    ) {
      const firstIndex = queue.findIndex(
        (entry) => entry.blockedReason === null,
      );

      if (firstIndex === -1) return;

      const first = queue[firstIndex]!;
      const batch: PendingDeliveryEvent[] = [];

      for (let index = firstIndex; index < queue.length; index += 1) {
        const entry = queue[index]!;

        if (
          entry.blockedReason !== null ||
          entry.instanceId !== first.instanceId ||
          entry.index !== first.index + batch.length ||
          batch.length === MAX_EVENTS_PER_POST
        ) {
          break;
        }

        batch.push(entry);
      }

      if (first.instanceId === options.instanceId) {
        sealedThrough = Math.max(sealedThrough, first.index + batch.length - 1);
      }

      const processed = await deliverBatch(batch, abort.signal);

      clearQueuePressureAndBackoffIfCaughtUp();

      if (processed < batch.length) return;
    }
  }

  async function runFlushCycle(abort: AbortController): Promise<void> {
    try {
      await drainQueue(abort);
    } finally {
      if (state.kind !== "disposed") {
        if (state.kind === "pausing") {
          state = { kind: "paused" };
        } else {
          const resumeNow = state.kind === "resuming";
          state = { kind: "idle" };

          if (deliverableCount > 0 && options.isSessionOpen()) {
            if (resumeNow) {
              scheduleFlush(0);
            } else {
              const delayMs = Math.floor(
                retryDelayMs * (0.5 + Math.random() * 0.5),
              );

              retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
              scheduleFlush(delayMs);
            }
          }
        }
      }
    }
  }

  async function flush(): Promise<void> {
    clearScheduledFlush();

    switch (state.kind) {
      case "disposed":
      case "paused":
      case "pausing":
      case "resuming":
      case "scheduled":
        return;
      case "flushing":
        await state.promise;

        return;
      case "idle":
        break;
    }

    const abort = new AbortController();

    const flushingState: Extract<SinkDeliveryState, { kind: "flushing" }> = {
      kind: "flushing",
      promise: Promise.resolve(),
      abort,
    };

    state = flushingState;
    const promise = runFlushCycle(abort);
    flushingState.promise = promise;
    await promise;
  }

  function orderTurnStart(start: PendingDeliveryEvent): void {
    const { threadId, event } = start.envelope;

    if (event.type !== "turn/started" || event.scope.kind !== "turn") return;

    const slots = [start];
    const limit = Math.max(0, queue.length - MAX_EVENTS_PER_POST);

    for (let i = queue.length - 2; i >= limit; i--) {
      const entry = queue[i]!;

      if (
        entry.instanceId !== options.instanceId ||
        entry.index <= sealedThrough
      )
        break;

      if (entry.envelope.threadId !== threadId) continue;

      const prior = entry.envelope.event;

      if (!sameScope(prior.scope, event.scope)) break;

      if (prior.type === "turn/started") return;

      if (prior.type !== "item/started" && !isCoalescibleTextDelta(prior))
        break;

      if (prior.providerThreadId !== event.providerThreadId) break;
      slots.push(entry);
    }

    for (let i = 1; i < slots.length; i++) {
      slots[i - 1]!.envelope = slots[i]!.envelope;
    }

    slots[slots.length - 1]!.envelope = { threadId, event };
  }

  function coalesceQueuedEvent(input: EventSinkInput): boolean {
    const command = input.event.type === "item/commandExecution/outputDelta";

    const limit = Math.max(
      0,
      queue.length - (command ? MAX_EVENTS_PER_POST : 1),
    );

    for (let i = queue.length - 1; i >= limit; i--) {
      const entry = queue[i]!;

      if (
        entry.index <= sealedThrough ||
        entry.blockedReason !== null ||
        entry.instanceId !== options.instanceId
      )
        return false;

      const { threadId, event } = entry.envelope;

      if (threadId !== input.threadId) {
        if (event.type !== "item/commandExecution/outputDelta" || event.reset)
          return false;
        continue;
      }

      const merged = tryCoalesceTailEvent(event, input.event);

      if (merged === null) return false;
      entry.envelope = { threadId, event: merged };

      return true;
    }

    return false;
  }

  return {
    emit(input): void {
      if (state.kind === "disposed") {
        throw new EventSinkDisposedError();
      }

      if (backedUpSinceMs === null) {
        backedUpSinceMs = now();
      }

      const immediate = shouldFlushThreadEventImmediately(input.event);

      if (!immediate && coalesceQueuedEvent(input)) {
        scheduleFlush(DEFAULT_DEBOUNCE_MS);

        return;
      }

      lastEventIndex += 1;

      const pending: PendingDeliveryEvent = {
        envelope: { threadId: input.threadId, event: input.event },
        instanceId: options.instanceId,
        index: lastEventIndex,
        blockedReason: null,
      };

      enqueuedAt.set(pending, now());
      queue.push(pending);

      if (input.event.type === "turn/started") orderTurnStart(pending);
      deliverableCount += 1;
      maybeLogQueuePressure();
      scheduleFlush(immediate ? 0 : DEFAULT_DEBOUNCE_MS);
    },
    flush,
    markThrough(): number {
      sealedThrough = lastEventIndex;

      if (state.kind !== "disposed" && deliverableCount > 0) {
        void flush().catch((error) => {
          options.logger.error(
            runtimeErrorLogFields(normalizeCaughtError(error)),
            "Daemon event delivery failed",
          );
        });
      }

      return lastEventIndex;
    },
    pendingEvents(): PendingDeliveryEvent[] {
      sealedThrough = lastEventIndex;

      return queue.map((entry) => ({
        ...entry,
        envelope: { ...entry.envelope },
      }));
    },
    async pauseForUpdate(signal): Promise<void> {
      switch (state.kind) {
        case "disposed":
        case "paused":
          return;
        case "scheduled":
          clearScheduledFlush();
          state = { kind: "paused" };

          return;
        case "idle":
          state = { kind: "paused" };

          return;
        case "pausing":
          await waitForUpdateCheckpoint(state.promise, signal);

          return;
        case "flushing": {
          state.abort.abort();
          const inFlight = state.promise;
          state = { kind: "pausing", promise: inFlight };
          await waitForUpdateCheckpoint(inFlight, signal);

          return;
        }

        case "resuming": {
          const inFlight = state.promise;
          state = { kind: "pausing", promise: inFlight };
          await waitForUpdateCheckpoint(inFlight, signal);

          return;
        }
      }
    },
    resume(): void {
      switch (state.kind) {
        case "disposed":
        case "idle":
        case "scheduled":
        case "flushing":
        case "resuming":
          return;
        case "pausing":
          state = { kind: "resuming", promise: state.promise };

          return;
        case "paused":
          state = { kind: "idle" };
          scheduleFlush(0);

          return;
      }
    },
    listUndeliveredThreadIds(): string[] {
      return [...new Set(queue.map((entry) => entry.envelope.threadId))];
    },
    async dispose(): Promise<void> {
      if (state.kind === "disposed") {
        return;
      }

      const previous = state;
      state = { kind: "disposed" };

      if (previous.kind === "scheduled") {
        clearTimeout(previous.timer);
      } else if (previous.kind === "flushing") {
        previous.abort.abort();
        await previous.promise.catch(() => undefined);
      } else if (previous.kind === "pausing" || previous.kind === "resuming") {
        await previous.promise.catch(() => undefined);
      }

      queue.length = 0;
      deliverableCount = 0;
    },
  };
}

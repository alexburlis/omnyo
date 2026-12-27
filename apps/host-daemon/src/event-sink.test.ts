import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadScope, turnScope } from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEventSink,
  type CreateEventSinkOptions,
  type EventPostBatch,
  type EventPostResult,
  type EventSink,
  type EventSinkInput,
} from "./event-sink.js";
import { ServerResponseError } from "./server-client.js";
import {
  UpdateDeliveryCheckpoint,
  type PendingDeliveryEvent,
} from "./update-delivery-checkpoint.js";

function permanentRejection(bodyMessage: string): ServerResponseError {
  return new ServerResponseError({
    action: "post events",
    bodyMessage,
    code: "invalid_request",
    retryable: false,
    status: 409,
    statusText: "Conflict",
  });
}

function createLogger(): CreateEventSinkOptions["logger"] {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
}

function acceptingPostEvents() {
  return vi.fn<CreateEventSinkOptions["postEvents"]>(async ({ events }) => ({
    acceptedEvents: events.map((event, eventIndex) => ({
      eventIndex,
      sequence: eventIndex + 1,
      threadId: event.threadId,
    })),
    rejectedEvents: [],
  }));
}

function systemErrorEvent(threadId: string) {
  return {
    type: "system/error",
    threadId,
    scope: threadScope(),
    message: "boom",
  } as const;
}

describe("slow successful event uploads", () => {
  const timing = "event_lock;dur=1.5,event_tx;dur=2,event_after;dur=3";
  let monotonic: number;
  let wall: number;
  let httpMs: number;
  let localAckMs: number;
  let headerReads: number;
  let serverTiming: string | undefined;
  let logger: ReturnType<typeof createLogger>;
  let sink: EventSink;

  beforeEach(() => {
    monotonic = 0;
    wall = 0;
    httpMs = 5;
    localAckMs = 2;
    headerReads = 0;
    serverTiming = timing;
    logger = createLogger();
    vi.spyOn(performance, "now").mockImplementation(() => monotonic);
  });

  afterEach(async () => {
    await sink?.dispose();
    vi.restoreAllMocks();
  });

  function makeSink(options: Partial<CreateEventSinkOptions> = {}): EventSink {
    sink = createEventSink({
      instanceId: "current",
      isSessionOpen: () => true,
      logger,
      now: () => wall,
      postEvents: async () => {
        monotonic += httpMs;

        return {
          acceptedEvents: [],
          rejectedEvents: [],
          get serverTiming() {
            headerReads += 1;

            return serverTiming;
          },
        };
      },
      onAcknowledged: async () => {
        monotonic += localAckMs;
      },
      ...options,
    });

    return sink;
  }

  function emit(): void {
    sink.emit({
      threadId: "thr_private",
      event: systemErrorEvent("thr_private"),
    });
  }

  it("keeps fast traffic quiet without reading timing metadata", async () => {
    makeSink();
    emit();
    await sink.flush();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(headerReads).toBe(0);
  });

  it("logs only approved durations and batch count after a slow successful post", async () => {
    httpMs = 1_000;
    makeSink();
    emit();
    emit();
    await sink.flush();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      {
        batchSize: 2,
        oldestEventAgeMs: 0,
        httpMs: 1_000,
        localAckMs: 2,
        phases: { event_lock: 1.5, event_tx: 2, event_after: 3 },
      },
      "Slow daemon event upload",
    );
    expect(sink.pendingEvents()).toEqual([]);
    expect(headerReads).toBe(1);
  });

  it.each(["queue", "acknowledgment"])(
    "admits a %s-only delay",
    async (phase) => {
      makeSink();
      emit();

      if (phase === "queue") wall = 1_000;
      else localAckMs = 1_000;
      await sink.flush();
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        {
          batchSize: 1,
          oldestEventAgeMs: phase === "queue" ? 1_000 : 0,
          httpMs: 5,
          localAckMs: phase === "queue" ? 2 : 1_000,
          phases: { event_lock: 1.5, event_tx: 2, event_after: 3 },
        },
        "Slow daemon event upload",
      );
    },
  );

  it("omits age for checkpoint-restored events", async () => {
    httpMs = 1_000;
    makeSink({
      initialEvents: [
        {
          instanceId: "old",
          index: 1,
          blockedReason: null,
          envelope: { threadId: "thr_old", event: systemErrorEvent("thr_old") },
        },
      ],
    });
    await sink.flush();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      {
        batchSize: 1,
        httpMs: 1_000,
        localAckMs: 2,
        phases: { event_lock: 1.5, event_tx: 2, event_after: 3 },
      },
      "Slow daemon event upload",
    );
  });

  it("clamps a backward wall-clock step without changing monotonic durations", async () => {
    httpMs = 1_000;
    wall = 100;
    makeSink();
    emit();
    wall = -100;
    await sink.flush();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        oldestEventAgeMs: 0,
        httpMs: 1_000,
        localAckMs: 2,
      }),
      "Slow daemon event upload",
    );
  });

  it("uses a monotonic sixty-second cooldown before reading the next header", async () => {
    makeSink();
    emit();
    wall = 1_000;
    await sink.flush();

    for (let index = 0; index < 100; index += 1) {
      emit();
      wall += 1_000;
      await sink.flush();
    }

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(headerReads).toBe(1);
    monotonic = 60_007;
    emit();
    wall += 1_000;
    await sink.flush();
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(headerReads).toBe(2);
  });

  it.each([
    undefined,
    "",
    "bad",
    "event_lock;dur=1,event_tx;dur=2",
    `${timing},event_lock;dur=4`,
    `${timing},other;dur=4`,
    timing.replace("dur=1.5", "dur=-1"),
    timing.replace("dur=1.5", "dur=Infinity"),
    timing.replace("dur=1.5", "dur=30001"),
    timing.replace("dur=1.5", "dur=1e3"),
    "x".repeat(513),
  ])(
    "keeps successful delivery and total timings with invalid phases: %s",
    async (header) => {
      httpMs = 1_000;
      serverTiming = header;
      makeSink();
      emit();
      await sink.flush();
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        {
          batchSize: 1,
          oldestEventAgeMs: 0,
          httpMs: 1_000,
          localAckMs: 2,
        },
        "Slow daemon event upload",
      );
      expect(sink.pendingEvents()).toEqual([]);
    },
  );

  it("does not warn before acknowledgment succeeds", async () => {
    httpMs = 1_000;
    makeSink({
      onAcknowledged: async () => {
        throw new Error("checkpoint failed");
      },
    });
    emit();
    await expect(sink.flush()).rejects.toThrow("checkpoint failed");
    expect(logger.warn).not.toHaveBeenCalled();
    expect(headerReads).toBe(0);
    expect(sink.pendingEvents()).toHaveLength(1);
  });
});

describe("turn starts in the unsent event queue", () => {
  function text(
    threadId: string,
    delta: string,
    turnId = "one",
  ): EventSinkInput {
    return {
      threadId,
      event: {
        type: "item/agentMessage/delta",
        threadId,
        providerThreadId: "provider",
        scope: turnScope(turnId),
        itemId: "msg",
        delta,
      },
    };
  }

  const start: EventSinkInput = {
    threadId: "chat",
    event: {
      type: "turn/started",
      threadId: "chat",
      providerThreadId: "provider",
      scope: turnScope("one"),
    },
  };

  it("batches interleaved command output per chat without folding across a reset or checkpoint", async () => {
    const postEvents = acceptingPostEvents();

    const sink = createEventSink({
      instanceId: "current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    function output(
      threadId: string,
      delta: string,
      reset = false,
    ): EventSinkInput {
      return {
        threadId,
        event: {
          type: "item/commandExecution/outputDelta",
          threadId,
          providerThreadId: "provider",
          scope: turnScope("one"),
          itemId: "shell",
          delta,
          reset,
        },
      };
    }

    for (let n = 0; n < 64; n++) {
      sink.emit(output("first", "a"));
      sink.emit(output("second", "b"));
    }

    sink.emit(output("second", "replacement", true));
    sink.emit(output("second", "!"));
    expect(sink.markThrough()).toBe(3);
    sink.emit(output("second", "later"));
    await sink.flush();
    expect(postEvents.mock.calls.flatMap(([batch]) => batch.events)).toEqual([
      output("first", "a".repeat(64)),
      output("second", "b".repeat(64)),
      output("second", "replacement!", true),
      output("second", "later"),
    ]);
    await sink.dispose();
  });

  it("places the real start before early text without moving another chat", async () => {
    const postEvents = acceptingPostEvents();

    const sink = createEventSink({
      instanceId: "current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    const first = text("chat", "one");
    const other = text("other", "unrelated");
    const second = text("chat", "two");
    sink.emit(first);
    sink.emit(other);
    sink.emit(second);
    sink.emit(start);
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(postEvents.mock.calls[0]?.[0]).toEqual({
      firstEventIndex: 1,
      events: [
        start,
        other,
        {
          ...first,
          event: { ...first.event, delta: "onetwo" },
        },
      ],
    });
    await sink.dispose();
  });

  it("keeps new text separate from a delivery whose acknowledgment was lost", async () => {
    const postEvents = acceptingPostEvents();
    postEvents.mockRejectedValueOnce(new Error("lost acknowledgment"));

    const sink = createEventSink({
      instanceId: "current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    const first = text("chat", "one");
    const second = text("chat", "two");
    sink.emit(first);
    await sink.flush();
    sink.emit(second);
    await sink.flush();
    expect(postEvents.mock.calls.map(([batch]) => batch)).toEqual([
      { firstEventIndex: 1, events: [first] },
      { firstEventIndex: 1, events: [first, second] },
    ]);
    await sink.dispose();
  });

  it.each([
    "checkpoint",
    "watermark",
    "retry",
    "different turn",
    "duplicate start",
  ])("preserves the original indices across a %s", async (barrier) => {
    const postEvents = acceptingPostEvents();
    let online = false;

    const sink = createEventSink({
      instanceId: "current",
      isSessionOpen: () => online,
      logger: createLogger(),
      postEvents,
    });

    const first = text(
      "chat",
      "one",
      barrier === "different turn" ? "two" : "one",
    );

    if (barrier === "duplicate start") sink.emit(start);
    sink.emit(first);

    if (barrier === "checkpoint") sink.pendingEvents();

    if (barrier === "watermark") {
      sink.markThrough();
      await sink.flush();
    }

    if (barrier === "retry") {
      online = true;
      postEvents.mockRejectedValueOnce(new Error("lost acknowledgment"));
      await sink.flush();
    }

    sink.emit(start);
    online = true;
    await sink.flush();
    expect(postEvents.mock.calls.at(-1)?.[0].events).toEqual(
      barrier === "duplicate start" ? [start, first, start] : [first, start],
    );
    await sink.dispose();
  });
});

describe("event sink", () => {
  it("drains successfully skipped diffs without requiring allocated sequences", async () => {
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async () => ({
        acceptedEvents: [],
        rejectedEvents: [],
      }),
    );

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({
      threadId: "thr_1",
      event: {
        type: "turn/diff/updated",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        diff: "discarded snapshot",
      },
    });
    await sink.flush();
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [{ threadId: "thr_1", event: systemErrorEvent("thr_1") }],
        firstEventIndex: 2,
      },
      expect.any(AbortSignal),
    );
  });

  it("holds events while the session is closed, reports their threads, and delivers them once it reopens", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_1", "thr_2"]);

    sessionOpen = true;
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(postEvents).toHaveBeenCalledWith(
      {
        events: [
          { threadId: "thr_1", event: systemErrorEvent("thr_1") },
          { threadId: "thr_2", event: systemErrorEvent("thr_2") },
          { threadId: "thr_1", event: systemErrorEvent("thr_1") },
        ],
        firstEventIndex: 1,
      },
      expect.any(AbortSignal),
    );
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
  });

  it("delivers a backed-up queue in bounded posts, in order", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    for (let index = 0; index < 250; index += 1) {
      sink.emit({
        threadId: `thr_${index}`,
        event: systemErrorEvent(`thr_${index}`),
      });
    }

    sessionOpen = true;
    await sink.flush();

    expect(postEvents.mock.calls.map(([batch]) => batch.events.length)).toEqual(
      [100, 100, 50],
    );
    expect(
      postEvents.mock.calls.flatMap(([{ events }]) =>
        events.map((entry) => entry.threadId),
      ),
    ).toEqual(Array.from({ length: 250 }, (_, index) => `thr_${index}`));
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
  });

  it.each([
    { status: 400, code: "invalid_request", oversizedEvent: false },
    { status: 400, code: "invalid_request", oversizedEvent: true },
    { status: 413, code: null, oversizedEvent: false },
    { status: 413, code: null, oversizedEvent: true },
  ])(
    "drains size-rejected batches in order (status=$status, oversizedEvent=$oversizedEvent)",
    async ({ status, code, oversizedEvent }) => {
      let sessionOpen = false;
      const logger = createLogger();
      const delivered: EventSinkInput[] = [];

      const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
        async ({ events }) => {
          if (Buffer.byteLength(JSON.stringify(events)) > 1_024) {
            throw new ServerResponseError({
              action: "post events",
              bodyMessage: null,
              code,
              retryable: false,
              status,
              statusText: status === 413 ? "Content Too Large" : "Bad Request",
            });
          }

          delivered.push(...events);

          return { acceptedEvents: [], rejectedEvents: [] };
        },
      );

      const sink = createEventSink({
        instanceId: "instance-current",
        isSessionOpen: () => sessionOpen,
        logger,
        postEvents,
      });

      const queued = ["first", "middle", "last"].map((message) => ({
        threadId: "thr_delivery",
        event: {
          ...systemErrorEvent("thr_delivery"),
          message: message.padEnd(640, "."),
        },
      }));

      try {
        if (oversizedEvent) {
          sink.emit({
            threadId: "thr_delivery",
            event: {
              ...systemErrorEvent("thr_delivery"),
              message: "oversized".repeat(256),
            },
          });
        }

        for (const envelope of queued) {
          sink.emit(envelope);
        }

        sessionOpen = true;
        await sink.flush();
        await sink.flush();

        expect(delivered).toEqual(queued);
        expect(sink.listUndeliveredThreadIds()).toEqual([]);
        expect(logger.error).toHaveBeenCalledTimes(oversizedEvent ? 1 : 0);
      } finally {
        await sink.dispose();
      }
    },
  );

  it("keeps events queued after a post failure and redelivers them on the next flush", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementation(async ({ events }) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await expect(sink.flush()).resolves.toBeUndefined();

    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [{ threadId: "thr_1", event: systemErrorEvent("thr_1") }],
        firstEventIndex: 1,
      },
      expect.any(AbortSignal),
    );
  });

  it("drops ordinary rejected events without retrying them", async () => {
    const logger = createLogger();

    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async () => ({
        acceptedEvents: [],
        rejectedEvents: [
          {
            eventIndex: 0,
            reason: "thread_not_owned_by_host",
            threadId: "thr_1",
          },
        ],
      }),
    );

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger,
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await expect(sink.flush()).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(sink.pendingEvents()).toEqual([]);

    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
  });

  it("warns once when a large queue remains undelivered", () => {
    const logger = createLogger();
    let now = 0;

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => false,
      logger,
      now: () => now,
      postEvents: acceptingPostEvents(),
    });

    for (let index = 0; index < 511; index += 1) {
      sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    }

    expect(logger.warn).not.toHaveBeenCalled();

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    expect(logger.warn).not.toHaveBeenCalled();

    now = 5_000;
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        queueAgeMs: 5_000,
        oldestEventAgeMs: 5_000,
        queueDepth: 513,
      }),
      expect.any(String),
    );
  });

  it("warns when even a small queue is stalled for thirty seconds", () => {
    const logger = createLogger();
    let now = 0;

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => false,
      logger,
      now: () => now,
      postEvents: acceptingPostEvents(),
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    now = 30_000;
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        queueAgeMs: 30_000,
        oldestEventAgeMs: 30_000,
        queueDepth: 2,
      }),
      expect.any(String),
    );
  });

  it("drops an ordinary permanently rejected event without retrying it forever", async () => {
    const logger = createLogger();

    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async ({ events }) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection(
            "Cannot append provider/unhandled for turn auto-compact-1 before turn/started is stored",
          );
        }

        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger,
      postEvents,
    });

    sink.emit({
      threadId: "thr_poison",
      event: systemErrorEvent("thr_poison"),
    });
    await sink.flush();

    postEvents.mockClear();
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(sink.pendingEvents()).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(Object),
      "Dropped a daemon event the server will never accept",
    );
  });

  it("delivers events queued behind a permanently rejected event", async () => {
    const delivered: string[] = [];

    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async ({ events }) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection(
            "Cannot append provider/unhandled for turn auto-compact-1 before turn/started is stored",
          );
        }

        delivered.push(...events.map((event) => event.threadId));

        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );

    let sessionOpen = false;

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({
      threadId: "thr_poison",
      event: systemErrorEvent("thr_poison"),
    });
    sink.emit({ threadId: "thr_a", event: systemErrorEvent("thr_a") });
    sink.emit({ threadId: "thr_b", event: systemErrorEvent("thr_b") });
    sink.emit({ threadId: "thr_a", event: systemErrorEvent("thr_a") });

    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();

    sessionOpen = true;
    await sink.flush();

    expect(delivered).toEqual(["thr_a", "thr_b", "thr_a"]);

    postEvents.mockClear();
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
  });

  it("keeps retrying a batch that fails for a retryable reason", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(
        new ServerResponseError({
          action: "post events",
          bodyMessage: "database is locked",
          code: "internal_error",
          retryable: true,
          status: 500,
          statusText: "Internal Server Error",
        }),
      )
      .mockImplementation(async ({ events }) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [{ threadId: "thr_1", event: systemErrorEvent("thr_1") }],
        firstEventIndex: 1,
      },
      expect.any(AbortSignal),
    );
  });

  it("keeps events queued when the session, not the batch, is rejected", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(
        new ServerResponseError({
          action: "post events",
          bodyMessage: "Session is not active",
          code: "inactive_session",
          retryable: false,
          status: 401,
          statusText: "Unauthorized",
        }),
      )
      .mockImplementation(async ({ events }) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(1);

    await sink.flush();
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [
          { threadId: "thr_1", event: systemErrorEvent("thr_1") },
          { threadId: "thr_2", event: systemErrorEvent("thr_2") },
        ],
        firstEventIndex: 1,
      },
      expect.any(AbortSignal),
    );
  });

  it("never throws from emit regardless of how many events queue up", () => {
    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => false,
      logger: createLogger(),
      postEvents: acceptingPostEvents(),
    });

    expect(() => {
      for (let index = 0; index < 1000; index += 1) {
        sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
      }
    }).not.toThrow();
  });
});

describe("event sink automatic retries", () => {
  let postEvents: ReturnType<typeof acceptingPostEvents>;
  let sink: EventSink;
  let sessionOpen: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    sessionOpen = true;
    postEvents = acceptingPostEvents();
    sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("delivers a completion queued during a failed upload without new activity", async () => {
    const request = createDeferredPromise<EventPostResult>();
    postEvents.mockImplementationOnce(() => request.promise);
    const flush = sink.flush();

    const completion = {
      type: "turn/completed",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      status: "completed",
    } as const;

    sink.emit({ threadId: "thr_1", event: completion });
    request.reject(new TypeError("fetch failed"));
    await flush;

    await vi.advanceTimersByTimeAsync(1000);
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [
          { threadId: "thr_1", event: systemErrorEvent("thr_1") },
          { threadId: "thr_1", event: completion },
        ],
        firstEventIndex: 1,
      },
      expect.any(AbortSignal),
    );
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off repeated failures up to a capped interval despite urgent arrivals", async () => {
    postEvents.mockRejectedValue(new Error("offline"));
    await sink.flush();
    let attempts = 1;

    for (const delay of [750, 1500, 3000, 6000, 12000, 22500, 22500]) {
      sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(postEvents).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(postEvents).toHaveBeenCalledTimes(++attempts);
    }
  });

  it("stops retrying while disconnected and resumes on a session-open flush", async () => {
    postEvents.mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    sessionOpen = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    sessionOpen = true;
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(2);
  });

  it("cancels a scheduled retry when disposed", async () => {
    postEvents.mockRejectedValue(new Error("offline"));
    await sink.flush();
    await sink.dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resets backoff after the queue drains successfully", async () => {
    postEvents
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    await vi.advanceTimersByTimeAsync(2250);
    expect(postEvents).toHaveBeenCalledTimes(3);
    postEvents.mockRejectedValueOnce(new Error("offline again"));
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await sink.flush();
    await vi.advanceTimersByTimeAsync(750);
    expect(postEvents).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps retries serialized when more events and flushes arrive during an upload", async () => {
    const request = createDeferredPromise<EventPostResult>();
    postEvents
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => request.promise);
    await sink.flush();
    await vi.advanceTimersByTimeAsync(750);
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    const flush = sink.flush();
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(2);
    request.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await flush;
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [{ threadId: "thr_2", event: systemErrorEvent("thr_2") }],
        firstEventIndex: 2,
      },
      expect.any(AbortSignal),
    );
  });

  it("sends at once when a reply marks its events during a retry backoff", async () => {
    postEvents.mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await vi.advanceTimersByTimeAsync(0);
    expect(postEvents).toHaveBeenCalledTimes(1);

    const eventsThrough = sink.markThrough();
    await vi.advanceTimersByTimeAsync(0);

    expect(eventsThrough).toBe(2);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith(
      {
        events: [
          { threadId: "thr_1", event: systemErrorEvent("thr_1") },
          { threadId: "thr_2", event: systemErrorEvent("thr_2") },
        ],
        firstEventIndex: 1,
      },
      expect.any(AbortSignal),
    );
  });
});

describe("event sink indexes", () => {
  it("keeps each event's index when it splits a rejected batch", async () => {
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async ({ events }) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection("poison");
        }

        return { acceptedEvents: [], rejectedEvents: [] };
      },
    );

    const sink = createEventSink({
      instanceId: "instance-current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    for (const threadId of ["thr_1", "thr_2", "thr_poison", "thr_4"]) {
      sink.emit({ threadId, event: systemErrorEvent(threadId) });
    }

    await sink.flush();

    expect(
      postEvents.mock.calls.map(([batch]) => [
        batch.firstEventIndex,
        batch.events.map((event) => event.threadId),
      ]),
    ).toEqual([
      [1, ["thr_1", "thr_2", "thr_poison", "thr_4"]],
      [1, ["thr_1", "thr_2"]],
      [3, ["thr_poison", "thr_4"]],
      [3, ["thr_poison"]],
      [4, ["thr_4"]],
    ]);
    expect(sink.markThrough()).toBe(4);
  });
});

describe("event sink retained delivery", () => {
  it("aborts an in-flight delivery before snapshot and resumes its original index", async () => {
    const started = createDeferredPromise<void>();
    let attempt = 0;

    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async ({ events }, signal) => {
        attempt += 1;

        if (attempt === 1) {
          started.resolve();
          await new Promise<void>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        }

        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );

    const sink = createEventSink({
      instanceId: "current",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    const flushing = sink.flush();
    await started.promise;
    await sink.pauseForUpdate(new AbortController().signal);
    await flushing;
    expect(sink.pendingEvents()).toMatchObject([
      { instanceId: "current", index: 1, blockedReason: null },
    ]);
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
    sink.resume();
    await sink.flush();
    expect(postEvents.mock.calls.map(([batch]) => batch)).toEqual([
      {
        firstEventIndex: 1,
        events: [{ threadId: "thr_1", event: systemErrorEvent("thr_1") }],
      },
      {
        firstEventIndex: 1,
        events: [{ threadId: "thr_1", event: systemErrorEvent("thr_1") }],
      },
    ]);
    expect(sink.pendingEvents()).toEqual([]);
    await sink.dispose();
  });

  it("replays contiguous original ranges before fresh process indexes and keeps blocked bytes", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();

    const envelope = {
      threadId: "thr_old",
      event: systemErrorEvent("thr_old"),
    };

    const sink = createEventSink({
      instanceId: "current",
      initialEvents: [
        { instanceId: "old", index: 8, envelope, blockedReason: null },
        {
          instanceId: "old",
          index: 9,
          envelope,
          blockedReason: "invalid_request",
        },
        { instanceId: "old", index: 10, envelope, blockedReason: null },
        { instanceId: "older", index: 4, envelope, blockedReason: null },
      ],
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_new", event: systemErrorEvent("thr_new") });
    expect(sink.markThrough()).toBe(1);
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_old", "thr_new"]);
    await sink.flush();
    sessionOpen = true;
    await sink.flush();
    expect(
      postEvents.mock.calls.map(([batch]) => [
        batch.sourceInstanceId,
        batch.firstEventIndex,
        batch.events.length,
      ]),
    ).toEqual([
      ["old", 8, 1],
      ["old", 10, 1],
      ["older", 4, 1],
      [undefined, 1, 1],
    ]);
    expect(sink.pendingEvents()).toEqual([
      {
        instanceId: "old",
        index: 9,
        envelope,
        blockedReason: "invalid_request",
      },
    ]);
    expect(sink.markThrough()).toBe(1);
    await sink.dispose();
  });

  it("retains rejected checkpoint members and drops ordinary rejections", async () => {
    const root = await mkdtemp(join(tmpdir(), "omnyo-event-sink-checkpoint-"));
    let sink: EventSink | undefined;

    try {
      const retained: PendingDeliveryEvent = {
        instanceId: "old",
        index: 1,
        envelope: { threadId: "thr_old", event: systemErrorEvent("thr_old") },
        blockedReason: null,
      };

      const checkpoint = new UpdateDeliveryCheckpoint(root, "host-1");
      await checkpoint.capture({
        events: [retained],
        interrupts: [],
        signal: new AbortController().signal,
      });
      const logger = createLogger();

      const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
        async () => {
          throw permanentRejection("rejected");
        },
      );

      sink = createEventSink({
        instanceId: "current",
        initialEvents: checkpoint.events,
        isSessionOpen: () => true,
        logger,
        postEvents,
        onRejected: (events) => checkpoint.recordRejectedEvents(events),
        onAcknowledged: (events) => checkpoint.acknowledgeEvents(events),
      });
      sink.emit({
        threadId: "thr_ordinary",
        event: systemErrorEvent("thr_ordinary"),
      });
      await sink.flush();
      expect(sink.pendingEvents()).toEqual([
        { ...retained, blockedReason: "invalid_request" },
      ]);
      const restored = new UpdateDeliveryCheckpoint(root, "host-1");
      await restored.load();
      expect(restored.events).toEqual(sink.pendingEvents());
      expect(logger.error).toHaveBeenCalledWith(
        expect.any(Object),
        "Retained a checkpointed daemon event the server rejected",
      );
      expect(logger.error).toHaveBeenCalledWith(
        expect.any(Object),
        "Dropped a daemon event the server will never accept",
      );
      await sink.flush();
      expect(postEvents).toHaveBeenCalledTimes(2);
    } finally {
      await sink?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stops before a later index when rejection retention cannot be saved", async () => {
    const rejected = vi.fn<NonNullable<CreateEventSinkOptions["onRejected"]>>(
      async () => {
        throw new Error("checkpoint write failed");
      },
    );

    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async ({ events }) => {
        if (events.some((event) => event.threadId === "thr_bad"))
          throw permanentRejection("rejected");

        return { acceptedEvents: [], rejectedEvents: [] };
      },
    );

    const sink = createEventSink({
      instanceId: "current",
      initialEvents: [
        {
          instanceId: "old",
          index: 1,
          envelope: { threadId: "thr_bad", event: systemErrorEvent("thr_bad") },
          blockedReason: null,
        },
        {
          instanceId: "old",
          index: 2,
          envelope: {
            threadId: "thr_good",
            event: systemErrorEvent("thr_good"),
          },
          blockedReason: null,
        },
      ],
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
      onRejected: rejected,
    });

    await expect(sink.flush()).rejects.toThrow("checkpoint write failed");
    expect(
      postEvents.mock.calls.map(([batch]) => batch.firstEventIndex),
    ).toEqual([1, 1]);
    expect(sink.pendingEvents()).toMatchObject([
      { index: 1, blockedReason: null },
      { index: 2, blockedReason: null },
    ]);
    await sink.dispose();
  });

  it("aborts an in-flight upload on dispose and keeps resume() a no-op afterward", async () => {
    vi.useFakeTimers();

    try {
      let abortedObserved = false;

      const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
        (_batch, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener(
              "abort",
              () => {
                abortedObserved = true;
                reject(new Error("aborted"));
              },
              { once: true },
            );
          }),
      );

      const sink = createEventSink({
        instanceId: "current",
        isSessionOpen: () => true,
        logger: createLogger(),
        postEvents,
      });

      sink.emit({
        threadId: "thr_1",
        event: systemErrorEvent("thr_1"),
      });

      const flushPromise = sink.flush();
      expect(postEvents).toHaveBeenCalledTimes(1);

      await sink.dispose();
      await flushPromise;
      expect(abortedObserved).toBe(true);

      sink.resume();
      vi.advanceTimersByTime(60_000);
      expect(postEvents).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets backpressure logging when deliverable events drain even if blocked checkpoints remain", async () => {
    vi.useFakeTimers();

    try {
      let currentNow = 0;
      const logger = createLogger();

      const sink = createEventSink({
        instanceId: "current",
        initialEvents: [
          {
            instanceId: "old",
            index: 1,
            envelope: {
              threadId: "thr_blocked",
              event: systemErrorEvent("thr_blocked"),
            },
            blockedReason: "invalid_request",
          },
        ],
        isSessionOpen: () => true,
        logger,
        now: () => currentNow,
        postEvents: async () => ({ acceptedEvents: [], rejectedEvents: [] }),
      });

      currentNow = 10_000;
      sink.emit({
        threadId: "thr_live",
        event: systemErrorEvent("thr_live"),
      });
      await sink.flush();

      currentNow = 70_000;
      sink.emit({
        threadId: "thr_live_2",
        event: systemErrorEvent("thr_live_2"),
      });

      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.anything(),
        "Daemon event queue is backing up; delivery may be stalled",
      );

      currentNow = 130_000;
      sink.emit({
        threadId: "thr_live_3",
        event: systemErrorEvent("thr_live_3"),
      });

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ queueDepth: 3 }),
        "Daemon event queue is backing up; delivery may be stalled",
      );

      await sink.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces consecutive queued deltas and rate-limit snapshots while keeping indices contiguous", async () => {
    const posted: EventPostBatch[] = [];

    const sink = createEventSink({
      instanceId: "inst-coalesce",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents: async (batch) => {
        posted.push(batch);

        return {
          acceptedEvents: batch.events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    });

    sink.emit({
      threadId: "thr_c1",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_c1",
        providerThreadId: "prov-1",
        scope: { kind: "turn", turnId: "t1" },
        itemId: "msg-1",
        delta: "hel",
      },
    });
    sink.emit({
      threadId: "thr_c1",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_c1",
        providerThreadId: "prov-1",
        scope: { kind: "turn", turnId: "t1" },
        itemId: "msg-1",
        delta: "lo",
      },
    });
    sink.emit({
      threadId: "thr_c1",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_c1",
        providerThreadId: "prov-1",
        scope: { kind: "turn", turnId: "t1" },
        itemId: "msg-2",
        delta: "!",
      },
    });
    sink.emit({
      threadId: "thr_c1",
      event: {
        type: "provider/rateLimits/updated",
        threadId: "thr_c1",
        providerThreadId: "prov-1",
        scope: { kind: "thread" },
        rateLimits: {
          providerId: "codex",
          status: "allowed",
          kind: "subscription-window",
          windows: [],
          reachedReason: null,
          overageStatus: null,
          overageReason: null,
        },
      },
    });
    sink.emit({
      threadId: "thr_c1",
      event: {
        type: "provider/rateLimits/updated",
        threadId: "thr_c1",
        providerThreadId: "prov-1",
        scope: { kind: "thread" },
        rateLimits: {
          providerId: "codex",
          status: "warning",
          kind: "subscription-window",
          windows: [],
          reachedReason: null,
          overageStatus: null,
          overageReason: null,
        },
      },
    });

    expect(sink.markThrough()).toBe(3);
    await sink.flush();

    expect(posted).toHaveLength(1);
    expect(posted[0]?.events).toHaveLength(3);
    expect(posted[0]?.events[0]?.event).toMatchObject({
      type: "item/agentMessage/delta",
      itemId: "msg-1",
      delta: "hello",
    });
    expect(posted[0]?.events[1]?.event).toMatchObject({
      type: "item/agentMessage/delta",
      itemId: "msg-2",
      delta: "!",
    });
    expect(posted[0]?.events[2]?.event).toMatchObject({
      type: "provider/rateLimits/updated",
      rateLimits: { status: "warning" },
    });

    await sink.dispose();
  });

  it("coalesces interleaved agentMessage, reasoning, and command deltas across threads without crossing same-thread boundaries", async () => {
    const posted: Array<{
      events: ReadonlyArray<{ threadId: string; event: unknown }>;
    }> = [];

    const sink = createEventSink({
      instanceId: "inst-cross-thread",
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents: async (batch) => {
        posted.push(batch);

        return {
          acceptedEvents: batch.events.map((e, i) => ({
            eventIndex: i,
            sequence: i + 1,
            threadId: e.threadId,
          })),
          rejectedEvents: [],
        };
      },
    });

    const scope = { kind: "turn" as const, turnId: "t1" };
    sink.emit({
      threadId: "thr_a",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_a",
        providerThreadId: "p-a",
        scope,
        itemId: "m-a",
        delta: "hel",
      },
    });
    sink.emit({
      threadId: "thr_b",
      event: {
        type: "item/reasoning/textDelta",
        threadId: "thr_b",
        providerThreadId: "p-b",
        scope,
        itemId: "r-b",
        delta: "thi",
      },
    });
    sink.emit({
      threadId: "thr_c",
      event: {
        type: "item/commandExecution/outputDelta",
        threadId: "thr_c",
        providerThreadId: "p-c",
        scope,
        itemId: "c-c",
        delta: "out",
      },
    });
    sink.emit({
      threadId: "thr_a",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_a",
        providerThreadId: "p-a",
        scope,
        itemId: "m-a",
        delta: "lo",
      },
    });
    sink.emit({
      threadId: "thr_b",
      event: {
        type: "item/reasoning/textDelta",
        threadId: "thr_b",
        providerThreadId: "p-b",
        scope,
        itemId: "r-b",
        delta: "nk",
      },
    });
    sink.emit({
      threadId: "thr_c",
      event: {
        type: "item/commandExecution/outputDelta",
        threadId: "thr_c",
        providerThreadId: "p-c",
        scope,
        itemId: "c-c",
        delta: "put",
      },
    });

    sink.emit({
      threadId: "thr_a",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_a",
        providerThreadId: "p-a",
        scope,
        itemId: "m-a2",
        delta: "x",
      },
    });
    sink.emit({
      threadId: "thr_a",
      event: {
        type: "item/agentMessage/delta",
        threadId: "thr_a",
        providerThreadId: "p-a",
        scope,
        itemId: "m-a",
        delta: "!",
      },
    });

    await sink.flush();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.events).toHaveLength(5);
    expect(posted[0]?.events[0]?.event).toMatchObject({
      type: "item/agentMessage/delta",
      itemId: "m-a",
      delta: "hello",
    });
    expect(posted[0]?.events[1]?.event).toMatchObject({
      type: "item/reasoning/textDelta",
      itemId: "r-b",
      delta: "think",
    });
    expect(posted[0]?.events[2]?.event).toMatchObject({
      type: "item/commandExecution/outputDelta",
      itemId: "c-c",
      delta: "output",
    });
    expect(posted[0]?.events[3]?.event).toMatchObject({
      itemId: "m-a2",
      delta: "x",
    });
    expect(posted[0]?.events[4]?.event).toMatchObject({
      itemId: "m-a",
      delta: "!",
    });

    await sink.dispose();
  });
});

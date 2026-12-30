import { randomUUID } from "node:crypto";
import { z } from "zod";
import { captureProcessError } from "@omnyo/process-utils/error-reporting";
import type { Worker } from "node:worker_threads";
import {
  findThreadSearchMatches,
  getLatestThreadSequence,
  getThread,
  getThreadHistoryEpoch,
  type DbConnection,
  type ThreadSearchMatches,
} from "@omnyo/db";
import { ApiError } from "../../errors.js";
import {
  buildThreadTimelineWithProfile,
  resolveConversationHistorySequenceStart,
  buildThreadConversationOutlineProjectionKey,
  threadTimelineBuildIdentity,
  threadConversationPageIdentity,
  type BuildThreadTimelineOptions,
  type BuildTimelineTurnSummaryDetailsOptions,
} from "./timeline.js";
import type {
  TimelineWorkerCommand,
  TimelineWorkerRequest,
  TimelineWorkerResult,
  OutlineWorkerResult,
  OutlineBuildOptions,
  TurnDetailsWorkerResult,
  EventsBuildOptions,
  EventsWorkerResult,
  ConversationBuildOptions,
  MessageBuildOptions,
} from "./timeline-worker-contract.js";
import { timelineProjectionDiagnosticSchema } from "./timeline-projection-diagnostics.js";

import {
  ensureHistoryCache,
  historyCacheWriteSchema,
  persistHistoryCache,
  closeHistoryCacheWriter,
  startTimelineWorker,
} from "./history-cache-writer.js";
import { TIMELINE_SELECTION_MEMO_MAX_ENTRIES } from "./timeline-selection-memo.js";
import { historyRedactionLimitError } from "./thread-history-redaction.js";
import {
  shapeConversationOutlineResponse,
  shapeThreadConversationPageResponse,
  shapeThreadEventListResponse,
  shapeThreadMessageResponse,
  shapeTimelinePageResponse,
  shapeTimelineTurnDetailsResponse,
} from "./timeline-response-shaping.js";

type BuildResult =
  | TimelineWorkerResult
  | OutlineWorkerResult
  | TurnDetailsWorkerResult
  | EventsWorkerResult
  | ThreadSearchMatches;

type Priority = "foreground" | "background";

type LaneName = "foreground" | "secondary";

interface Subscriber {
  resolve: (result: BuildResult) => void;
  reject: (error: Error) => void;
  dispose: () => void;
}

interface Job {
  queuedAt: number;
  startedAt: number | null;
  awaitCachePersist: boolean;
  key: string;
  baseKey: string;
  lane: LaneName;
  request: TimelineWorkerRequest;
  subscribers: Set<Subscriber>;
}

type WorkerSlotState =
  | { kind: "cold" }
  | { kind: "warm-ready"; worker: Worker }
  | {
      kind: "warm-idle";
      worker: Worker;
      idleTimer: ReturnType<typeof setTimeout>;
    }
  | {
      kind: "busy";
      worker: Worker;
      active: Job;
      activeTimer: ReturnType<typeof setTimeout>;
    }
  | { kind: "retiring"; promise: Promise<number> }
  | { kind: "closed" };

interface WorkerSlot {
  histories: Map<string, NodeJS.Timeout>;
  lane: LaneName;
  state: WorkerSlotState;
}

interface Lane {
  slots: WorkerSlot[];
  queue: Job[];
}

interface PageBuilder {
  build(args: BuildArgs): Promise<BuildResult>;
  search(args: FindThreadSearchMatchesArgs): Promise<BuildResult>;
  invalidate(threadId: string): void;
  close(): Promise<void>;
}

interface FindThreadSearchMatchesArgs {
  query: string;
  limitPerGroup: number;
  ownerUserId?: string;
  signal?: AbortSignal;
}

interface BuildThreadOutlineArgs {
  kind: "outline";
  threadId: string;
  options: OutlineBuildOptions;
  signal?: AbortSignal;
  priority?: Priority;
  awaitCachePersist?: boolean;
}

interface BuildTurnDetailsArgs {
  kind: "turn-details";
  threadId: string;
  options: BuildTimelineTurnSummaryDetailsOptions;
  signal?: AbortSignal;
  priority?: Priority;
}

interface BuildEventsArgs {
  kind: "events";
  threadId: string;
  options: EventsBuildOptions;
  signal?: AbortSignal;
  priority?: Priority;
}

interface BuildConversationArgs {
  kind: "conversation";
  threadId: string;
  options: ConversationBuildOptions;
  signal?: AbortSignal;
  priority?: Priority;
}

interface BuildMessageArgs {
  kind: "message";
  threadId: string;
  options: MessageBuildOptions;
  signal?: AbortSignal;
  priority?: Priority;
}

type BuildArgs =
  | (BuildThreadTimelinePageArgs & { kind: "timeline" })
  | BuildThreadOutlineArgs
  | BuildTurnDetailsArgs
  | BuildEventsArgs
  | BuildConversationArgs
  | BuildMessageArgs;

interface BuildThreadTimelinePageArgs {
  threadId: string;
  options: BuildThreadTimelineOptions;
  signal?: AbortSignal;
  priority?: Priority;
  awaitCachePersist?: boolean;
}

const builders = new WeakMap<DbConnection, PageBuilder>();

const MAX_QUEUED_JOBS = 32;

const IDLE_MS = 15_000;

const ACTIVE_JOB_MS = 60_000;

const trustedResultObject = <T>() =>
  z.custom<T>((value) => typeof value === "object" && value !== null);

const trustedTimelineWorkerResultEnvelopeSchema =
  z.custom<TimelineWorkerResult>(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      "response" in value &&
      typeof (value as { response?: unknown }).response === "object" &&
      (value as { response?: unknown }).response !== null &&
      "profile" in value &&
      typeof (value as { profile?: unknown }).profile === "object" &&
      (value as { profile?: unknown }).profile !== null &&
      "historyEpoch" in value &&
      typeof (value as { historyEpoch?: unknown }).historyEpoch === "string" &&
      "threadIdentity" in value &&
      typeof (value as { threadIdentity?: unknown }).threadIdentity ===
        "string" &&
      "fromCache" in value &&
      typeof (value as { fromCache?: unknown }).fromCache === "boolean",
  );

/**
 * Validates the envelope and cache metadata of messages from the trusted
 * in-process timeline worker without recursively re-validating every row.
 * Persisted SQLite cache hits remain fully validated via timelineWorkerResultSchema.
 */
const timelineWorkerEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("result"),
    id: z.string(),
    result: trustedTimelineWorkerResultEnvelopeSchema,
    cacheWrite: historyCacheWriteSchema.optional(),
    cacheTouches: z.array(z.string()).max(1024),
  }),
  z.object({
    type: z.literal("outline-result"),
    id: z.string(),
    result: trustedResultObject<OutlineWorkerResult>(),
    cacheWrite: historyCacheWriteSchema.optional(),
    cacheTouches: z.array(z.string()).max(1024),
  }),
  z.object({
    type: z.literal("search-result"),
    id: z.string(),
    result: trustedResultObject<ThreadSearchMatches>(),
  }),
  z.object({
    type: z.literal("turn-details-result"),
    id: z.string(),
    result: trustedResultObject<TurnDetailsWorkerResult>(),
  }),
  z.object({
    type: z.literal("events-result"),
    id: z.string(),
    result: trustedResultObject<EventsWorkerResult>(),
  }),
  z.object({
    type: z.literal("conversation-result"),
    id: z.string(),
    result: trustedResultObject<TurnDetailsWorkerResult>(),
  }),
  z.object({
    type: z.literal("message-result"),
    id: z.string(),
    result: trustedResultObject<TurnDetailsWorkerResult>(),
  }),
  z.object({
    type: z.literal("error"),
    id: z.string(),
    status: z.union([
      z.literal(400),
      z.literal(404),
      z.literal(413),
      z.literal(503),
    ]),
    code: z.string().optional(),
    message: z.string().optional(),
    projectionFailure: z
      .object({
        diagnostic: timelineProjectionDiagnosticSchema,
        stack: z.string().max(32768).optional(),
      })
      .optional(),
  }),
]);

function unavailable(): ApiError {
  return new ApiError(
    503,
    "timeline_unavailable",
    "Chat could not load. Try again.",
    true,
  );
}

function searchUnavailable(): ApiError {
  return new ApiError(
    503,
    "search_unavailable",
    "Search could not finish. Try again.",
    true,
  );
}

function requestThreadId(request: TimelineWorkerRequest): string | null {
  return request.kind === "search" ? null : request.threadId;
}

function workerError(
  status: 400 | 404 | 413 | 503,
  message?: string,
  code?: string,
): ApiError {
  if (status === 400)
    return new ApiError(
      400,
      "invalid_request",
      message ??
        "Timeline pagination cursor is no longer available; reload the latest page",
    );

  if (status === 404)
    return new ApiError(
      404,
      code ?? "not_found",
      message ?? "Chat is unavailable",
    );

  if (status === 413)
    return new ApiError(
      413,
      "timeline_too_large",
      "This chat page is too large to load",
    );

  return unavailable();
}

function createPageBuilder(db: DbConnection): PageBuilder {
  const jobs = new Map<string, Job>();

  const lane = (name: LaneName, capacity: number): Lane => ({
    slots: Array.from({ length: capacity }, () => ({
      lane: name,
      histories: new Map(),
      state: { kind: "cold" },
    })),
    queue: [],
  });

  const lanes: Record<LaneName, Lane> = {
    foreground: lane("foreground", 1),
    secondary: lane("secondary", 1),
  };

  const readers = [...lanes.foreground.slots, ...lanes.secondary.slots];

  let closed = false;

  function releaseHistory(owner: WorkerSlot, threadId: string) {
    const timer = owner.histories.get(threadId);

    if (timer === undefined) return;
    clearTimeout(timer);
    owner.histories.delete(threadId);

    if (
      owner.state.kind === "warm-ready" ||
      owner.state.kind === "warm-idle" ||
      owner.state.kind === "busy"
    ) {
      owner.state.worker.postMessage({
        kind: "release-history",
        threadId,
      } satisfies TimelineWorkerCommand);
    }
  }

  function retainHistory(owner: WorkerSlot, threadId: string) {
    for (const other of readers)
      if (other !== owner) releaseHistory(other, threadId);

    const previous = owner.histories.get(threadId);
    owner.histories.delete(threadId);

    const timer =
      previous?.refresh() ??
      setTimeout(() => releaseHistory(owner, threadId), IDLE_MS).unref();

    owner.histories.set(threadId, timer);

    if (owner.histories.size > TIMELINE_SELECTION_MEMO_MAX_ENTRIES)
      releaseHistory(owner, owner.histories.keys().next().value!);
  }

  function activeSlot(job: Job) {
    return lanes[job.lane].slots.find(
      (slot) => slot.state.kind === "busy" && slot.state.active === job,
    );
  }

  function slotHasWorker(slot: WorkerSlot, worker: Worker): boolean {
    return (
      (slot.state.kind === "warm-ready" ||
        slot.state.kind === "warm-idle" ||
        slot.state.kind === "busy") &&
      slot.state.worker === worker
    );
  }

  function slotActiveRequest(slot: WorkerSlot, threadId: string): boolean {
    return (
      slot.state.kind === "busy" &&
      requestThreadId(slot.state.active.request) === threadId
    );
  }

  function finish(job: Job, result: BuildResult | Error) {
    jobs.delete(job.key);

    if (
      !(result instanceof Error) &&
      "profile" in result &&
      job.startedAt !== null
    )
      result.profile.workerQueueWaitMs = Math.max(
        0,
        Math.round(job.startedAt - job.queuedAt),
      );

    for (const subscriber of job.subscribers) {
      subscriber.dispose();

      if (result instanceof Error) subscriber.reject(result);
      else subscriber.resolve(result);
    }

    job.subscribers.clear();
  }

  function retire(owner: WorkerSlot) {
    const interrupted = owner.state.kind === "busy";
    let worker: Worker | null = null;

    switch (owner.state.kind) {
      case "cold":
        break;
      case "warm-ready":
        worker = owner.state.worker;
        break;
      case "warm-idle":
        clearTimeout(owner.state.idleTimer);
        worker = owner.state.worker;
        break;
      case "busy":
        clearTimeout(owner.state.activeTimer);
        worker = owner.state.worker;
        break;
      case "retiring":
      case "closed":
        return;
    }

    for (const timer of owner.histories.values()) clearTimeout(timer);
    owner.histories.clear();
    const promise = worker?.terminate() ?? Promise.resolve(0);
    owner.state = { kind: "retiring", promise };
    void promise.finally(() => {
      if (owner.state.kind === "retiring" && owner.state.promise === promise) {
        owner.state = closed ? { kind: "closed" } : { kind: "cold" };
      }

      if (!closed) {
        drain(lanes[owner.lane], interrupted ? owner : undefined);
      }
    });
  }

  function fail(owner: WorkerSlot) {
    const active = owner.state.kind === "busy" ? owner.state.active : null;
    retire(owner);

    if (active !== null) finish(active, unavailable());
  }

  function available(slot: WorkerSlot) {
    return (
      slot.state.kind === "warm-idle" ||
      slot.state.kind === "warm-ready" ||
      slot.state.kind === "cold"
    );
  }

  function idle(owner: WorkerSlot) {
    if (owner.state.kind !== "warm-ready") return;
    const { worker } = owner.state;
    worker.unref();
    const idleTimer = setTimeout(() => retire(owner), IDLE_MS);
    idleTimer.unref();
    owner.state = { kind: "warm-idle", worker, idleTimer };
  }

  function drain(queue: Lane, replacement?: WorkerSlot) {
    if (closed) return;

    while (queue.queue.length > 0) {
      const free =
        replacement ??
        queue.slots.find(
          (slot) =>
            slot.state.kind === "warm-ready" || slot.state.kind === "warm-idle",
        ) ??
        queue.slots.find(available);

      replacement = undefined;

      if (free === undefined) break;

      const next = queue.queue.findIndex((job) => {
        const threadId = requestThreadId(job.request);

        return (
          threadId === null ||
          queue.slots.every((slot) => !slotActiveRequest(slot, threadId))
        );
      });

      if (next < 0) break;
      const job = queue.queue.splice(next, 1)[0]!;
      const { request } = job;

      const preferred =
        request.kind === "timeline"
          ? readers.find(
              (slot) => slot.histories.has(request.threadId) && available(slot),
            )
          : undefined;

      if (preferred !== undefined && preferred.lane !== free.lane) {
        idle(free);
        const other = lanes[preferred.lane];
        other.slots[other.slots.indexOf(preferred)] = free;
        queue.slots[queue.slots.indexOf(free)] = preferred;
        free.lane = preferred.lane;
        preferred.lane = job.lane;
      }

      dispatch(preferred ?? free, job);
    }

    for (const owner of queue.slots) idle(owner);
  }

  function dispatch(owner: WorkerSlot, job: Job) {
    if (owner.state.kind === "warm-idle") {
      clearTimeout(owner.state.idleTimer);
      owner.state = { kind: "warm-ready", worker: owner.state.worker };
    }

    job.startedAt = performance.now();
    let worker: Worker;

    if (owner.state.kind === "warm-ready") {
      worker = owner.state.worker;
    } else {
      try {
        worker = startTimelineWorker(db.$client.name, "read");
      } catch {
        finish(job, unavailable());
        retire(owner);

        return;
      }

      owner.state = { kind: "warm-ready", worker };
      worker.on("error", () => {
        if (slotHasWorker(owner, worker)) fail(owner);
      });
      worker.on("exit", () => {
        if (slotHasWorker(owner, worker)) fail(owner);
      });
      worker.on("message", async (message) => {
        if (!slotHasWorker(owner, worker)) return;
        const parsed = timelineWorkerEnvelopeSchema.safeParse(message);
        const current = owner.state.kind === "busy" ? owner.state.active : null;

        if (
          !parsed.success ||
          current === null ||
          parsed.data.id !== current.request.id
        ) {
          fail(owner);

          return;
        }

        try {
          const cacheWrite =
            parsed.data.type === "result" ||
            parsed.data.type === "outline-result"
              ? parsed.data.cacheWrite
              : undefined;

          const cacheTouches =
            parsed.data.type === "result" ||
            parsed.data.type === "outline-result"
              ? parsed.data.cacheTouches
              : undefined;

          const cacheAdmissions =
            cacheWrite === undefined
              ? []
              : current.awaitCachePersist
                ? await persistHistoryCache(db, cacheWrite)
                : (() => {
                    void persistHistoryCache(db, cacheWrite).catch(() => {});

                    return [];
                  })();

          if (
            owner.state.kind !== "busy" ||
            owner.state.worker !== worker ||
            owner.state.active !== current
          )
            return;

          clearTimeout(owner.state.activeTimer);
          owner.state = { kind: "warm-ready", worker };

          if (
            parsed.data.type === "error" &&
            parsed.data.projectionFailure !== undefined
          ) {
            const error = new Error(
              "Timeline projection is missing turn/started",
            );

            if (parsed.data.projectionFailure.stack !== undefined)
              error.stack = parsed.data.projectionFailure.stack;
            captureProcessError(error, {
              level: "error",
              stage: "request",
              diagnostic: parsed.data.projectionFailure.diagnostic,
            });
          }

          finish(
            current,
            parsed.data.type === "error"
              ? current.request.kind === "events" && parsed.data.status === 413
                ? historyRedactionLimitError()
                : workerError(
                    parsed.data.status,
                    current.request.kind === "turn-details" ||
                      current.request.kind === "message" ||
                      current.request.kind === "conversation"
                      ? parsed.data.message
                      : undefined,
                    current.request.kind === "message"
                      ? parsed.data.code
                      : undefined,
                  )
              : parsed.data.type === "search-result"
                ? parsed.data.result
                : {
                    ...parsed.data.result,
                    cacheAdmissions,
                    cacheTouches,
                  },
          );
          drain(lanes[owner.lane]);
        } catch {
          if (
            owner.state.kind === "busy" &&
            owner.state.worker === worker &&
            owner.state.active === current
          )
            fail(owner);
        }
      });
    }

    const activeTimer = setTimeout(() => {
      if (
        owner.state.kind === "busy" &&
        owner.state.worker === worker &&
        owner.state.active === job
      )
        fail(owner);
    }, ACTIVE_JOB_MS);

    activeTimer.unref();
    worker.ref();
    owner.state = { kind: "busy", worker, active: job, activeTimer };

    try {
      if (job.request.kind === "timeline")
        retainHistory(owner, job.request.threadId);
      worker.postMessage(job.request);
    } catch {
      fail(owner);
    }
  }

  function cancel(job: Job, subscriber: Subscriber) {
    if (!job.subscribers.delete(subscriber)) return;
    subscriber.dispose();
    subscriber.reject(new DOMException("Loading canceled", "AbortError"));

    if (job.subscribers.size > 0) return;
    jobs.delete(job.key);
    const queue = lanes[job.lane];
    const owner = activeSlot(job);

    if (owner !== undefined) {
      if (job.request.kind === "search") return;
      retire(owner);
    } else {
      queue.queue = queue.queue.filter((queued) => queued !== job);
    }
  }

  function subscribe(job: Job, signal?: AbortSignal): Promise<BuildResult> {
    return new Promise<BuildResult>((resolve, reject) => {
      const abort = () => cancel(job, subscriber);

      const subscriber: Subscriber = {
        resolve,
        reject,
        dispose: () => signal?.removeEventListener("abort", abort),
      };

      job.subscribers.add(subscriber);
      signal?.addEventListener("abort", abort, { once: true });

      if (signal?.aborted) abort();
      else drain(lanes[job.lane]);
    });
  }

  return {
    invalidate(threadId) {
      for (const reader of readers) releaseHistory(reader, threadId);

      for (const job of [...jobs.values()]) {
        if (
          job.request.kind === "events" ||
          requestThreadId(job.request) !== threadId
        )
          continue;
        const queue = lanes[job.lane];
        const owner = activeSlot(job);

        if (owner !== undefined) {
          retire(owner);
        } else queue.queue = queue.queue.filter((queued) => queued !== job);
        finish(job, unavailable());
      }
    },
    build(args) {
      if (closed) return Promise.reject(unavailable());

      if (args.signal?.aborted)
        return Promise.reject(
          new DOMException("Loading canceled", "AbortError"),
        );
      const thread = getThread(db, args.threadId);

      if (thread === null || thread.deletedAt !== null)
        return Promise.reject(workerError(404));

      const identity =
        args.kind === "timeline"
          ? threadTimelineBuildIdentity(db, thread, args.options)
          : args.kind === "outline"
            ? buildThreadConversationOutlineProjectionKey(
                thread,
                0,
                args.options,
              )
            : null;

      const baseKey =
        args.kind === "conversation"
          ? JSON.stringify([
              args.kind,
              threadConversationPageIdentity(db, thread, args.options),
              args.options.afterSeq,
              args.options.limit,
            ])
          : JSON.stringify([
              args.kind,
              args.threadId,
              identity,
              getThreadHistoryEpoch(db, args.threadId),
              { ...args.options, maxSeq: undefined },
            ]);

      const key = `${baseKey}|${getLatestThreadSequence(db, { threadId: args.threadId })}`;
      const priority = args.priority ?? "foreground";

      const targetLane: LaneName =
        priority === "background" ? "secondary" : "foreground";

      const awaitCachePersist =
        "awaitCachePersist" in args ? (args.awaitCachePersist ?? true) : true;

      let job =
        jobs.get(key) ??
        [...jobs.values()].find(
          (candidate) =>
            candidate.baseKey === baseKey &&
            activeSlot(candidate) === undefined,
        );

      if (job === undefined) {
        if (lanes[targetLane].queue.length >= MAX_QUEUED_JOBS)
          return Promise.reject(unavailable());
        job = {
          key,
          baseKey,
          lane: targetLane,
          awaitCachePersist,
          request:
            args.kind === "timeline"
              ? {
                  kind: "timeline",
                  id: randomUUID(),
                  threadId: args.threadId,
                  options: args.options,
                }
              : args.kind === "outline"
                ? {
                    kind: "outline",
                    id: randomUUID(),
                    threadId: args.threadId,
                    options: args.options,
                  }
                : args.kind === "turn-details"
                  ? {
                      kind: "turn-details",
                      id: randomUUID(),
                      threadId: args.threadId,
                      options: args.options,
                    }
                  : args.kind === "conversation"
                    ? {
                        kind: "conversation",
                        id: randomUUID(),
                        threadId: args.threadId,
                        options: args.options,
                      }
                    : args.kind === "message"
                      ? {
                          kind: "message",
                          id: randomUUID(),
                          threadId: args.threadId,
                          options: args.options,
                        }
                      : {
                          kind: "events",
                          id: randomUUID(),
                          threadId: args.threadId,
                          options: args.options,
                        },
          subscribers: new Set(),
          queuedAt: performance.now(),
          startedAt: null,
        };
        jobs.set(key, job);
        lanes[targetLane].queue.push(job);
      } else {
        if (awaitCachePersist) job.awaitCachePersist = true;

        if (
          targetLane === "foreground" &&
          job.lane === "secondary" &&
          activeSlot(job) === undefined
        ) {
          if (lanes.foreground.queue.length >= MAX_QUEUED_JOBS)
            return Promise.reject(unavailable());

          lanes.secondary.queue = lanes.secondary.queue.filter(
            (queued) => queued !== job,
          );
          job.lane = "foreground";
          lanes.foreground.queue.unshift(job);
        }
      }

      return subscribe(job, args.signal);
    },
    search(args) {
      if (closed) return Promise.reject(unavailable());

      if (args.signal?.aborted)
        return Promise.reject(
          new DOMException("Loading canceled", "AbortError"),
        );

      const key = JSON.stringify([
        "search",
        args.query,
        args.limitPerGroup,
        args.ownerUserId ?? null,
      ]);

      let job = jobs.get(key);

      if (job === undefined) {
        if (lanes.secondary.queue.length >= MAX_QUEUED_JOBS)
          return Promise.reject(unavailable());
        job = {
          key,
          baseKey: key,
          lane: "secondary",
          awaitCachePersist: true,
          request: {
            kind: "search",
            id: randomUUID(),
            query: args.query,
            limitPerGroup: args.limitPerGroup,
            ownerUserId: args.ownerUserId,
          },
          subscribers: new Set(),
          queuedAt: performance.now(),
          startedAt: null,
        };
        jobs.set(key, job);
        lanes.secondary.queue.push(job);
      }

      return subscribe(job, args.signal);
    },
    async close() {
      closed = true;

      for (const job of [...jobs.values()]) finish(job, unavailable());

      for (const queue of Object.values(lanes)) {
        queue.queue = [];

        for (const owner of queue.slots) {
          retire(owner);
        }
      }

      await Promise.all(
        Object.values(lanes).flatMap((queue) =>
          queue.slots.map((owner) =>
            owner.state.kind === "retiring" ? owner.state.promise : null,
          ),
        ),
      );
    },
  };
}

export async function buildThreadTimelinePage(
  db: DbConnection,
  args: BuildThreadTimelinePageArgs,
): Promise<TimelineWorkerResult> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory) {
    return db.transaction(() => {
      const thread = getThread(db, args.threadId);

      if (thread === null || thread.deletedAt !== null) throw workerError(404);

      const options = {
        ...args.options,
        maxSeq:
          args.options.page.kind === "latest"
            ? getLatestThreadSequence(db, { threadId: thread.id })
            : args.options.maxSeq,
      };

      const { completedRootProjections: _projections, ...timeline } =
        buildThreadTimelineWithProfile(db, thread, options);

      const response = shapeTimelinePageResponse(
        db,
        thread.id,
        timeline.response,
        options,
      );

      return {
        ...timeline,
        response,
        completedRootRecords: [],
        threadIdentity: threadTimelineBuildIdentity(db, thread, options),
        historyEpoch: getThreadHistoryEpoch(db, thread.id),
        workerThreadId: null,
        fromCache: false,
      };
    });
  }

  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  await ensureHistoryCache(db);
  const result = await builder.build({ ...args, kind: "timeline" });

  if (!("response" in result)) throw unavailable();

  return result;
}

export async function buildThreadConversationOutlinePage(
  db: DbConnection,
  args: Omit<BuildThreadOutlineArgs, "kind">,
): Promise<OutlineWorkerResult> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory) {
    const thread = getThread(db, args.threadId);

    if (thread === null || thread.deletedAt !== null) throw workerError(404);

    const options = {
      ...args.options,
      maxSeq: getLatestThreadSequence(db, { threadId: thread.id }),
    };

    const { response: sanitized } = shapeConversationOutlineResponse(
      db,
      thread,
      options,
    );

    return {
      body: JSON.stringify(sanitized),
      maxSeq: options.maxSeq,
      historySequenceStart: resolveConversationHistorySequenceStart(
        db,
        thread,
        options,
      ),
      historyEpoch: getThreadHistoryEpoch(db, thread.id),
      threadIdentity: buildThreadConversationOutlineProjectionKey(
        thread,
        0,
        options,
      ),
      workerThreadId: null,
    };
  }

  await ensureHistoryCache(db);
  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  const result = await builder.build({ ...args, kind: "outline" });

  if (!("historySequenceStart" in result)) throw unavailable();

  return result;
}

export async function loadTimelineTurnSummaryDetails(
  db: DbConnection,
  args: {
    threadId: string;
    options: BuildTimelineTurnSummaryDetailsOptions;
    signal?: AbortSignal;
  },
): Promise<TurnDetailsWorkerResult> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory) {
    const thread = getThread(db, args.threadId);

    if (thread === null || thread.deletedAt !== null) throw workerError(404);

    return {
      body: JSON.stringify(
        shapeTimelineTurnDetailsResponse(db, thread, args.options),
      ),
    };
  }

  await ensureHistoryCache(db);
  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  const result = await builder.build({ ...args, kind: "turn-details" });

  if (!("body" in result)) throw unavailable();

  return result;
}

export async function loadThreadEventListBody(
  db: DbConnection,
  args: {
    threadId: string;
    options: EventsBuildOptions;
    signal?: AbortSignal;
  },
): Promise<EventsWorkerResult> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory)
    return {
      body: JSON.stringify(
        shapeThreadEventListResponse(db, args.threadId, args.options),
      ),
    };

  await ensureHistoryCache(db);
  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  const result = await builder.build({
    ...args,
    kind: "events",
    priority: "background",
  });

  if (!("body" in result)) throw unavailable();

  return result;
}

export async function loadThreadConversationBody(
  db: DbConnection,
  args: {
    threadId: string;
    options: ConversationBuildOptions;
    signal?: AbortSignal;
  },
): Promise<TurnDetailsWorkerResult> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory) {
    const thread = getThread(db, args.threadId);

    if (thread === null || thread.deletedAt !== null) throw workerError(404);

    return {
      body: JSON.stringify(
        shapeThreadConversationPageResponse(db, thread, args.options),
      ),
    };
  }

  await ensureHistoryCache(db);
  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  const result = await builder.build({ ...args, kind: "conversation" });

  if (!("body" in result)) throw unavailable();

  return result;
}

export async function loadThreadMessageBody(
  db: DbConnection,
  args: {
    threadId: string;
    options: MessageBuildOptions;
    signal?: AbortSignal;
  },
): Promise<TurnDetailsWorkerResult> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory) {
    const thread = getThread(db, args.threadId);

    if (thread === null || thread.deletedAt !== null) throw workerError(404);

    return {
      body: JSON.stringify(
        shapeThreadMessageResponse(db, thread, args.options),
      ),
    };
  }

  await ensureHistoryCache(db);
  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  const result = await builder.build({ ...args, kind: "message" });

  if (!("body" in result)) throw unavailable();

  return result;
}

export async function findThreadSearchMatchesInWorker(
  db: DbConnection,
  args: FindThreadSearchMatchesArgs,
): Promise<ThreadSearchMatches> {
  if (args.signal?.aborted)
    throw new DOMException("Loading canceled", "AbortError");

  if (db.$client.memory)
    return findThreadSearchMatches(db, {
      query: args.query,
      limitPerGroup: args.limitPerGroup,
      ownerUserId: args.ownerUserId,
    });

  await ensureHistoryCache(db);
  let builder = builders.get(db);

  if (builder === undefined) {
    builder = createPageBuilder(db);
    builders.set(db, builder);
  }

  const result = await builder.search(args).catch((error: unknown) => {
    throw error instanceof ApiError && error.status === 503
      ? searchUnavailable()
      : error;
  });

  if (!("active" in result)) throw searchUnavailable();

  return result;
}

export async function closeThreadTimelinePageBuilders(
  db: DbConnection,
): Promise<void> {
  const builder = builders.get(db);
  builders.delete(db);
  await builder?.close();
  await closeHistoryCacheWriter(db);
}

export function invalidateThreadHistoryBuilders(
  db: DbConnection,
  threadId: string,
): void {
  builders.get(db)?.invalidate(threadId);
}

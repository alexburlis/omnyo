import { parentPort, threadId, workerData } from "node:worker_threads";
import { z } from "zod";
import {
  createConnection,
  findThreadSearchMatches,
  getLatestThreadSequence,
  getThread,
  getThreadHistoryState,
} from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { forgetTimelineOrderingContexts } from "./timeline-context-order.js";
import { timelineProjectionDiagnostic } from "./timeline-projection-diagnostics.js";
import {
  buildThreadTimelineWithProfile,
  threadTimelineBuildIdentity,
  buildThreadConversationOutlineProjectionKey,
  resolveConversationHistorySequenceStart,
} from "./timeline.js";
import { timelineWorkerRequestSchema } from "./timeline-worker-contract.js";
import {
  shapeConversationOutlineResponse,
  shapeThreadConversationPageResponse,
  shapeThreadEventListResponse,
  shapeThreadMessageResponse,
  shapeTimelinePageResponse,
  shapeTimelineTurnDetailsResponse,
} from "./timeline-response-shaping.js";

const port = parentPort;

if (port === null) throw new Error("Timeline worker requires a parent");

const data = z.object({ databasePath: z.string() }).parse(workerData);

const queries: { sql: string; durationMs: number; cpuDurationMs: number }[] =
  [];

const db = createConnection(data.databasePath, {
  readonly: true,
  cacheSizeKiB: 16384,
  mmapSizeBytes: 0,
  slowQueryThresholdMs: 250,
  slowQueryLogger: {
    info: (fields) => {
      if (fields.operation !== "transaction")
        queries.push({
          sql: fields.sql,
          durationMs: fields.durationMs,
          cpuDurationMs: fields.cpuDurationMs,
        });
      queries.sort((left, right) => right.durationMs - left.durationMs);

      if (queries.length > 8) queries.length = 8;
    },
  },
});

port.on("message", (message: unknown) => {
  const parsed = timelineWorkerRequestSchema.safeParse(message);

  if (!parsed.success) {
    port.postMessage({ type: "error", id: "invalid", status: 503 });

    return;
  }

  const request = parsed.data;

  if (request.kind === "release-history") {
    forgetTimelineOrderingContexts(db, request.threadId);

    return;
  }

  queries.length = 0;

  if (request.kind === "search") {
    try {
      port.postMessage({
        type: "search-result",
        id: request.id,
        result: findThreadSearchMatches(db, {
          query: request.query,
          limitPerGroup: request.limitPerGroup,
          ownerUserId: request.ownerUserId,
        }),
      });
    } catch {
      port.postMessage({ type: "error", id: request.id, status: 503 });
    }

    return;
  }

  try {
    const reply = db.transaction(() => {
      const thread = getThread(db, request.threadId);

      if (thread === null || thread.deletedAt !== null)
        throw new ApiError(404, "not_found", "Chat is unavailable");

      if (request.kind === "events")
        return {
          type: "events-result",
          id: request.id,
          result: {
            body: JSON.stringify(
              shapeThreadEventListResponse(db, thread.id, request.options),
            ),
            queries: [...queries],
          },
        };

      if (request.kind === "turn-details")
        return {
          type: "turn-details-result",
          id: request.id,
          result: {
            body: JSON.stringify(
              shapeTimelineTurnDetailsResponse(db, thread, request.options),
            ),
            queries: [...queries],
          },
        };

      if (request.kind === "conversation")
        return {
          type: "conversation-result",
          id: request.id,
          result: {
            body: JSON.stringify(
              shapeThreadConversationPageResponse(db, thread, request.options),
            ),
            queries: [...queries],
          },
        };

      if (request.kind === "message")
        return {
          type: "message-result",
          id: request.id,
          result: {
            body: JSON.stringify(
              shapeThreadMessageResponse(db, thread, request.options),
            ),
            queries: [...queries],
          },
        };

      const state = getThreadHistoryState(db, thread.id);
      const latest = getLatestThreadSequence(db, { threadId: thread.id });

      if (request.kind === "outline") {
        const options = {
          ...request.options,
          maxSeq: latest,
        };

        const identity = buildThreadConversationOutlineProjectionKey(
          thread,
          0,
          options,
        );

        const { response } = shapeConversationOutlineResponse(
          db,
          thread,
          options,
        );

        return {
          type: "outline-result",
          id: request.id,
          result: {
            body: JSON.stringify(response),
            maxSeq: latest,
            historySequenceStart: resolveConversationHistorySequenceStart(
              db,
              thread,
              options,
            ),
            historyEpoch: state.epoch,
            threadIdentity: identity,
            workerThreadId: threadId,
            queries: [...queries],
          },
        };
      }

      const options = {
        ...request.options,
        maxSeq:
          request.options.page.kind === "latest"
            ? latest
            : request.options.maxSeq,
      };

      const identity = threadTimelineBuildIdentity(db, thread, options);
      const timeline = buildThreadTimelineWithProfile(db, thread, options);

      const response = shapeTimelinePageResponse(
        db,
        thread.id,
        timeline.response,
        options,
      );

      return {
        type: "result",
        id: request.id,
        result: {
          ...timeline,
          response,
          threadIdentity: identity,
          historyEpoch: state.epoch,
          workerThreadId: threadId,
          queries: [...queries],
          fromCache: false,
        },
      };
    });

    port.postMessage(reply);
  } catch (error) {
    const diagnostic = timelineProjectionDiagnostic(error);

    const status =
      error instanceof ApiError &&
      (error.status === 400 || error.status === 404 || error.status === 413)
        ? error.status
        : 503;

    port.postMessage({
      type: "error",
      id: request.id,
      status,
      ...(diagnostic === undefined
        ? {}
        : {
            projectionFailure: {
              diagnostic,
              stack:
                error instanceof Error
                  ? error.stack?.slice(0, 32768)
                  : undefined,
            },
          }),
      ...((status === 400 || status === 404) && error instanceof ApiError
        ? { code: error.body.code, message: error.message }
        : {}),
    });
  }
});

port.on("close", () => {
  db.$client.close();
});

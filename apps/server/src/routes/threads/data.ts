import { listSharedThreadAttachments } from "../../services/threads/shared-thread-attachments.js";
import {
  buildThreadTimelinePage,
  buildThreadConversationOutlinePage,
  invalidateThreadHistoryBuilders,
  loadThreadConversationBody,
  loadThreadEventListBody,
  loadThreadMessageBody,
  loadTimelineTurnSummaryDetails,
} from "../../services/threads/timeline-page-builder.js";
import { resolveTimelineImageDimensions } from "../../services/threads/timeline-image-dimensions.js";
import { shapeThreadEventListResponse } from "../../services/threads/timeline-response-shaping.js";
import {
  purgeHistoryCacheThread,
  touchHistoryCache,
} from "../../services/threads/history-cache-writer.js";
import { TIMELINE_PROJECTION_FORMAT_VERSION } from "../../services/threads/timeline-root-cache.js";
import { randomUUID } from "node:crypto";
import { clearTimelineOrderingContextCache } from "../../services/threads/timeline-context-order.js";
import {
  getAppSettings,
  getThreadPluginMetadata,
  patchThreadPluginMetadata,
  getLatestThreadSequence,
  getThreadHistoryEpoch,
  getThreadHistoryState,
  listQueuedThreadMessages,
} from "@omnyo/db";
import type { Hono } from "hono";
import {
  DEFAULT_COMPLETED_TURN_DISPLAY,
  PROMPT_HISTORY_ENTRY_LIMIT,
  threadEventTypeSchema,
  type AppSettings,
  type CompletedTurnDisplay,
  type Thread,
  type ThreadChangeKind,
  type ThreadEventType,
} from "@omnyo/domain";
import {
  publicApiRoutes,
  THREAD_EVENT_LIST_PAGE_SIZE,
  typedRoutes,
  type PublicApiSchema,
  type ThreadTimelineQuery,
} from "@omnyo/server-contract";
import type { ServerMaintenance } from "../../services/maintenance/server-maintenance.js";
import type { AppDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import {
  assertHostAllowedForCaller,
  getRequestPrincipal,
} from "../../request-context.js";
import { PLUGIN_RPC_CALLER_HEADER } from "../../services/plugins/plugin-rpc-caller.js";
import { requestInboxActor } from "../inbox.js";
import { releasePluginThreadWorkspace } from "../../services/threads/plugin-workspace-release.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import { callHostRetryableOnlineRpc } from "../../services/hosts/online-rpc.js";
import type { HostDaemonOnlineRpcResult } from "@omnyo/host-daemon-contract";
import { requireThreadStorageTarget } from "../../services/threads/thread-storage.js";
import { toThreadQueuedMessage } from "../../services/threads/thread-queued-messages.js";
import {
  isCompactionOfferEnabled,
  withCompactionOffer,
} from "../../services/threads/compaction-offer.js";
import {
  getAutoCompactionState,
  withAutoCompactionAt,
} from "../../services/threads/auto-compaction.js";
import { readThreadContextWindowUsage } from "../../services/threads/context-window-usage.js";
import {
  readAutoCompactionMetadata,
  writeAutoCompactionMetadata,
} from "../../services/threads/maintenance-run.js";
import {
  buildThreadConversationOutlineProjectionKey,
  resolveConversationHistorySequenceStart,
  getThreadTimelineSnapshot,
  buildSharedThreadConversationPage,
  threadTimelineBuildIdentity,
  type BuildThreadTimelineOptions,
  THREAD_TIMELINE_DEFAULT_SEGMENT_LIMIT,
  THREAD_TIMELINE_SEGMENT_LIMIT_MAX,
} from "../../services/threads/timeline.js";
import type {
  ThreadTimelinePageKind,
  ThreadTimelinePageRequest,
} from "../../services/threads/timeline-pagination.js";
import { createSlowThreadTimelineBuildLogger } from "../../services/threads/timeline-build-log.js";
import { createThreadTimelineCache } from "../../services/threads/timeline-cache.js";
import { createTimelineLatestRowsCache } from "../../services/threads/timeline-latest-rows-cache.js";
import { DEFAULT_MAX_INLINE_OUTPUT_CHARS } from "../../services/threads/timeline-output-truncation.js";
import { computeTimelineRowDelta } from "@omnyo/server-contract";
import {
  findThreadEvent,
  getLastThreadOutput,
  readBoundThreadOutput,
} from "../../services/threads/thread-data.js";
import {
  redactThreadHistory,
  redactThreadHistoryEvent,
} from "../../services/threads/thread-history-redaction.js";
import { listReadableThreadPromptHistory } from "../../services/threads/shared-prompt-history.js";
import { tryResolveExistingThreadExecutionPlan } from "../../services/threads/thread-execution-plan.js";
import {
  parseBoundedPositiveOptionalInteger,
  parseInteger,
  parseOptionalInteger,
} from "../../services/lib/validation.js";
import { resolveProviderPlanCommand } from "../../services/providers/provider-plan-command.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN,
  parseFileListLimit,
  parsePathKindInclusion,
} from "../route-helpers.js";
import { toThreadResponseFromThread } from "../../services/threads/thread-runtime-display.js";

const THREAD_WAIT_MAX_MS = 60_000;

const THREAD_STORAGE_FILES_CACHE_TTL_MS = 5_000;

const THREAD_STORAGE_FILES_CACHE_MAX_ENTRIES = 64;

interface ThreadStorageFilesPayload {
  files: HostDaemonOnlineRpcResult<"host.list_files">["files"];
  truncated: boolean;
  storageRootPath: string;
}

function createThreadStorageFilesCache<TValue>() {
  const settled = new Map<
    string,
    { threadId: string; value: TValue; expiresAt: number }
  >();

  const pending = new Map<string, Promise<TValue>>();

  function start(
    key: string,
    threadId: string,
    load: () => Promise<TValue>,
  ): Promise<TValue> {
    const flight = load()
      .then((value) => {
        if (pending.get(key) === flight) {
          settled.delete(key);

          while (settled.size >= THREAD_STORAGE_FILES_CACHE_MAX_ENTRIES) {
            const oldest = settled.keys().next();

            if (oldest.done) break;
            settled.delete(oldest.value);
          }

          settled.set(key, {
            threadId,
            value,
            expiresAt: Date.now() + THREAD_STORAGE_FILES_CACHE_TTL_MS,
          });
        }

        return value;
      })
      .finally(() => {
        if (pending.get(key) === flight) {
          pending.delete(key);
        }
      });

    pending.set(key, flight);

    return flight;
  }

  return {
    getOrLoad(
      key: string,
      threadId: string,
      load: () => Promise<TValue>,
    ): Promise<TValue> {
      const entry = settled.get(key);

      if (entry !== undefined) {
        settled.delete(key);
        settled.set(key, entry);

        if (entry.expiresAt > Date.now()) {
          return Promise.resolve(entry.value);
        }

        if (!pending.has(key)) {
          void start(key, threadId, load).catch(() => undefined);
        }

        return Promise.resolve(entry.value);
      }

      const inFlight = pending.get(key);

      if (inFlight !== undefined) {
        return inFlight;
      }

      return start(key, threadId, load);
    },
    invalidateThread(threadId: string): void {
      for (const [key, entry] of settled) {
        if (entry.threadId === threadId) {
          settled.delete(key);
        }
      }
    },
  };
}

function resolveThreadProviderDisplayName(
  deps: Pick<AppDeps, "providerRegistry">,
  providerId: string,
): string | undefined {
  return deps.providerRegistry.get(providerId)?.info.displayName;
}

function resolveThreadCompletedTurnDisplay(
  deps: Pick<AppDeps, "providerRegistry">,
  settings: AppSettings,
  providerId: string,
): CompletedTurnDisplay {
  return (
    settings.providerCompletedTurnDisplay[providerId] ??
    deps.providerRegistry.get(providerId)?.info.completedTurnDisplay ??
    DEFAULT_COMPLETED_TURN_DISPLAY
  );
}

function parseThreadEventTypes(
  value: string | undefined,
): ThreadEventType[] | undefined {
  if (value === undefined) return undefined;

  return value.split(",").map((type) => {
    const parsed = threadEventTypeSchema.safeParse(type);

    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "Invalid event type");
    }

    return parsed.data;
  });
}

function parseThreadTimelineSegmentLimit(
  defaultLimit: number,
  rawLimit: string | undefined,
): number {
  const limit = parseOptionalInteger(rawLimit, "segmentLimit") ?? defaultLimit;

  if (limit <= 0) {
    throw new ApiError(
      400,
      "invalid_request",
      "segmentLimit must be a positive integer",
    );
  }

  if (limit > THREAD_TIMELINE_SEGMENT_LIMIT_MAX) {
    throw new ApiError(
      400,
      "invalid_request",
      `segmentLimit must be less than or equal to ${THREAD_TIMELINE_SEGMENT_LIMIT_MAX}`,
    );
  }

  return limit;
}

function parseThreadTimelinePage(
  query: ThreadTimelineQuery,
): ThreadTimelinePageRequest {
  const hasBeforeAnchorSeq = query.beforeAnchorSeq !== undefined;
  const kind: ThreadTimelinePageKind = hasBeforeAnchorSeq ? "older" : "latest";

  const segmentLimit = parseThreadTimelineSegmentLimit(
    THREAD_TIMELINE_DEFAULT_SEGMENT_LIMIT,
    query.segmentLimit,
  );

  if (kind === "latest") {
    return {
      kind,
      segmentLimit,
    };
  }

  if (
    query.beforeAnchorSeq === undefined ||
    query.beforeAnchorId === undefined
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "beforeAnchorSeq and beforeAnchorId must be provided together",
    );
  }

  return {
    beforeCursor: {
      anchorSeq: parseInteger(query.beforeAnchorSeq, "beforeAnchorSeq"),
      anchorId: query.beforeAnchorId,
    },
    kind,
    segmentLimit,
  };
}

export function registerThreadDataRoutes(
  app: Hono,
  deps: AppDeps,
  maintenance: Pick<ServerMaintenance, "getRuntimeId">,
): void {
  const { get, patch, put, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.threads;
  const timelineCache = createThreadTimelineCache();
  const timelineLatestRowsCache = createTimelineLatestRowsCache();

  const storageFilesCache =
    createThreadStorageFilesCache<ThreadStorageFilesPayload>();

  const timelineDeltaFloorByThreadId = new Map<string, number>();
  deps.hub.onChangedMessage((message) => {
    if (message.entity !== "thread") {
      return;
    }

    if (message.changes.includes("thread-deleted")) {
      invalidateThreadHistoryBuilders(deps.db, message.id);
      void purgeHistoryCacheThread(deps.db, message.id).catch((error) =>
        deps.logger.error(
          { error, threadId: message.id },
          "History cache deletion failed",
        ),
      );
      timelineDeltaFloorByThreadId.delete(message.id);
      timelineCache.invalidateThread(message.id);
      timelineLatestRowsCache.invalidateThread(message.id);
      storageFilesCache.invalidateThread(message.id);

      return;
    }

    const rewritten = message.changes.includes("history-rewritten");

    if (!rewritten && !message.changes.includes("history-compacted")) {
      return;
    }

    if (rewritten) {
      clearTimelineOrderingContextCache(deps.db);
    }

    invalidateThreadHistoryBuilders(deps.db, message.id);

    if (rewritten)
      void purgeHistoryCacheThread(deps.db, message.id).catch((error) =>
        deps.logger.error(
          { error, threadId: message.id },
          "History cache invalidation failed",
        ),
      );

    timelineCache.invalidateThread(message.id);
    timelineLatestRowsCache.invalidateThread(message.id);
    timelineDeltaFloorByThreadId.set(
      message.id,
      getLatestThreadSequence(deps.db, { threadId: message.id }),
    );
  });

  const slowTimelineBuildLogger = createSlowThreadTimelineBuildLogger({
    logger: deps.logger,
  });

  const touchReadHistory = (
    threadId: string,
    keys: readonly string[] | undefined,
  ) => {
    if (keys === undefined || keys.length === 0) return;
    void touchHistoryCache(deps.db, keys, threadId).catch((error) =>
      deps.logger.warn(
        { error, threadId },
        "History cache access update failed",
      ),
    );
  };

  const resolveConversationRowsOptions = (thread: Thread) => {
    const providerDisplayName = resolveThreadProviderDisplayName(
      deps,
      thread.providerId,
    );

    const settings = getAppSettings(deps.db);

    return {
      completedTurnDisplay: resolveThreadCompletedTurnDisplay(
        deps,
        settings,
        thread.providerId,
      ),
      includeClearedContextHistory: settings.keepHistoryAfterContextClear,
      maxSeq: getLatestThreadSequence(deps.db, { threadId: thread.id }),
      ...(providerDisplayName === undefined ? {} : { providerDisplayName }),
    };
  };

  get(routes.pluginMetadata.get, (context, query) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const { metadata, corrupt } = getThreadPluginMetadata(
      deps.db,
      thread.id,
      query.pluginId,
    );

    if (corrupt) {
      deps.logger.warn(
        `Ignoring corrupt plugin metadata for thread ${thread.id}, plugin ${query.pluginId}`,
      );
    }

    return context.json(metadata);
  });

  patch(routes.pluginMetadata.update, (context, payload) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const result = patchThreadPluginMetadata(deps.db, {
      threadId: thread.id,
      pluginId: payload.pluginId,
      set: payload.set ?? {},
      remove: payload.remove ?? [],
    });

    if (!result.ok) {
      throw new ApiError(
        413,
        "invalid_request",
        "pluginMetadata exceeds 256 KiB",
      );
    }

    if (result.replacedCorrupt) {
      deps.logger.warn(
        `Replaced corrupt plugin metadata for thread ${thread.id}, plugin ${payload.pluginId}`,
      );
    }

    return context.json(result.metadata);
  });

  get(routes.context, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const now = Date.now();

    const { sequenceStart, usage } = readThreadContextWindowUsage(
      deps.db,
      thread.id,
    );

    return context.json({
      usage:
        usage === null
          ? null
          : withAutoCompactionAt(deps, {
              thread,
              usage: withCompactionOffer(deps.db, {
                enabled: isCompactionOfferEnabled(deps, thread.providerId),
                sequenceStart,
                threadId: thread.id,
                usage,
              }),
              sequenceStart,
              now,
            }),
      autoCompaction: getAutoCompactionState(deps, thread, now),
    });
  });

  put(routes.updateAutoCompaction, (context, payload) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    deps.db.transaction(
      (tx) => {
        writeAutoCompactionMetadata(tx, thread.id, {
          ...readAutoCompactionMetadata(tx, thread.id),
          disabled: !payload.enabled,
        });
      },
      { behavior: "immediate" },
    );

    return context.json({ enabled: payload.enabled });
  });

  get(routes.timeline, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    let thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      ownerUserId,
    );

    const runtimeId =
      query.runtimeIdentity === "server-v1"
        ? maintenance.getRuntimeId()
        : undefined;

    const page = parseThreadTimelinePage(query);
    const includeNestedRows = query.includeNestedRows === "true";
    const deferContent = query.deferContent === "true";
    const summaryOnly = query.summaryOnly === "true";
    const eventBudget = deps.config.featureFlags.timelineWindowEventBudget;

    const resolveOptions = (current: Thread): BuildThreadTimelineOptions => {
      const settings = getAppSettings(deps.db);

      return {
        compactionOfferEnabled: isCompactionOfferEnabled(
          deps,
          current.providerId,
        ),
        completedTurnDisplay: resolveThreadCompletedTurnDisplay(
          deps,
          settings,
          current.providerId,
        ),
        deferContent,
        eventBudget,
        includeClearedContextHistory: settings.keepHistoryAfterContextClear,
        includeDiagnosticOperations: settings.showDiagnosticEvents,
        includeNestedRows,
        maxInlineOutputChars: DEFAULT_MAX_INLINE_OUTPUT_CHARS,
        page,
        summaryOnly,
        providerDisplayName: resolveThreadProviderDisplayName(
          deps,
          current.providerId,
        ),
        planCommand: resolveProviderPlanCommand(
          deps.providerRegistry,
          current.providerId,
        ),
      };
    };

    const paramsFor = (
      current: Thread,
      options: BuildThreadTimelineOptions,
      snapshot: ReturnType<typeof getThreadTimelineSnapshot>,
    ) => {
      const identity = threadTimelineBuildIdentity(
        deps.db,
        { ...current, status: snapshot.status },
        options,
      );

      const pageKey =
        page.kind === "older"
          ? `older:${page.segmentLimit}:${page.beforeCursor.anchorSeq}:${page.beforeCursor.anchorId}`
          : `latest:${page.segmentLimit}`;

      return `${TIMELINE_PROJECTION_FORMAT_VERSION}:${options.eventBudget}:${snapshot.historyEpoch}:${identity}:${pageKey}:${getThreadHistoryState(deps.db, current.id).rewriteEpoch}`;
    };

    const deltaParamsFor = (
      current: Thread,
      options: BuildThreadTimelineOptions,
      snapshot: ReturnType<typeof getThreadTimelineSnapshot>,
    ) => {
      const identity = threadTimelineBuildIdentity(
        deps.db,
        { ...current, status: "*" as Thread["status"] },
        options,
      );

      const pageKey =
        page.kind === "older"
          ? `older:${page.segmentLimit}:${page.beforeCursor.anchorSeq}:${page.beforeCursor.anchorId}`
          : `latest:${page.segmentLimit}`;

      return `${TIMELINE_PROJECTION_FORMAT_VERSION}:${options.eventBudget}:${snapshot.historyEpoch}:${identity}:${pageKey}:${getThreadHistoryState(deps.db, current.id).rewriteEpoch}`;
    };

    let selected:
      | {
          response: Awaited<
            ReturnType<typeof buildThreadTimelinePage>
          >["response"];
          paramsKey: string;
          deltaParamsKey: string;
        }
      | undefined;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      thread = requirePublicThread(deps.db, thread.id, ownerUserId);
      const options = resolveOptions(thread);
      const snapshot = getThreadTimelineSnapshot(deps.db, thread, options);
      const paramsKey = paramsFor(thread, options, snapshot);
      const deltaParamsKey = deltaParamsFor(thread, options, snapshot);

      const cached = timelineCache.get(
        thread.id,
        `${snapshot.maxSeq}|${paramsKey}`,
      );

      if (cached !== undefined) {
        selected = { response: cached, paramsKey, deltaParamsKey };
        break;
      }

      const built = await buildThreadTimelinePage(deps.db, {
        threadId: thread.id,
        options,
        signal: context.req.raw.signal,
        priority: query.priority === "background" ? "background" : "foreground",
        awaitCachePersist: false,
      });

      touchReadHistory(thread.id, built.cacheTouches);

      const current = () => {
        if (context.req.raw.signal.aborted)
          throw new DOMException("Loading canceled", "AbortError");
        const fresh = requirePublicThread(deps.db, thread.id, ownerUserId);

        return (
          built.historyEpoch === getThreadHistoryEpoch(deps.db, thread.id) &&
          built.threadIdentity ===
            threadTimelineBuildIdentity(
              deps.db,
              fresh,
              resolveOptions(fresh),
            ) &&
          (built.expiresAt === null || built.expiresAt > Date.now())
        );
      };

      if (!current()) continue;

      if (!built.fromCache)
        slowTimelineBuildLogger.log({
          profile: built.profile,
          threadId: thread.id,
        });

      if (
        !built.fromCache &&
        built.queries !== undefined &&
        built.queries.length > 0
      )
        deps.logger.info(
          { threadId: thread.id, queries: built.queries },
          "Slow timeline worker SQL",
        );

      if (!current()) continue;
      selected = {
        response: timelineCache.getOrBuild(
          thread.id,
          `${built.response.maxSeq}|${paramsKey}`,
          () => built.response,
          paramsKey,
          built.expiresAt,
        ),
        paramsKey,
        deltaParamsKey,
      };
      break;
    }

    if (selected === undefined)
      throw new ApiError(
        409,
        "timeline_changed",
        "Chat changed while loading. Try again.",
        true,
      );

    const { response: full, deltaParamsKey } = selected;

    const afterSequence = parseOptionalInteger(
      query.afterSequence,
      "afterSequence",
    );

    const deltaFloor = timelineDeltaFloorByThreadId.get(thread.id);
    const appendMode = query.deltaFormat === "assistant-text-append-v1";

    const snapshotKey = appendMode
      ? `${deltaParamsKey}:assistant-text-append-v1`
      : deltaParamsKey;

    const previous =
      afterSequence === undefined ||
      (runtimeId !== undefined && query.afterRuntimeId !== runtimeId) ||
      (appendMode && query.afterRevision === undefined) ||
      (deltaFloor !== undefined && afterSequence <= deltaFloor)
        ? undefined
        : timelineLatestRowsCache.get(
            thread.id,
            snapshotKey,
            afterSequence,
            appendMode ? query.afterRevision : undefined,
          );

    const unchangedSnapshot =
      previous !== undefined &&
      previous.rows === full.rows &&
      previous.maxSeq === full.maxSeq &&
      (!appendMode || previous.revision !== undefined);

    const delta =
      previous === undefined
        ? undefined
        : computeTimelineRowDelta(
            previous.rows,
            full.rows,
            appendMode && previous.revision !== undefined
              ? { baseRevision: previous.revision }
              : undefined,
          );

    const revision = unchangedSnapshot
      ? previous.revision
      : appendMode
        ? randomUUID()
        : undefined;

    if (!unchangedSnapshot) {
      const snapshot = { maxSeq: full.maxSeq, rows: full.rows, revision };
      timelineLatestRowsCache.set(thread.id, snapshotKey, snapshot);
    }

    const scheduled =
      full.contextWindowUsage === undefined
        ? full
        : {
            ...full,
            contextWindowUsage: withAutoCompactionAt(deps, {
              thread,
              usage: full.contextWindowUsage,
              sequenceStart: full.contextBoundarySeq ?? 0,
              now: Date.now(),
            }),
          };

    const response =
      delta === undefined ? scheduled : { ...scheduled, rows: [], delta };

    const versioned = appendMode ? { ...response, revision } : response;

    const imageRows =
      delta === undefined
        ? full.rows
        : delta.assistantTextAppends === undefined ||
            delta.assistantTextAppends.length === 0
          ? delta.upsertRows
          : (() => {
              const candidateIds = new Set(
                delta.assistantTextAppends
                  .filter(
                    (append) =>
                      append.appendText.includes("/") ||
                      append.appendText.includes(")"),
                  )
                  .map((append) => append.rowId),
              );

              if (candidateIds.size === 0) {
                return delta.upsertRows;
              }

              const upsertIds = new Set(delta.upsertRows.map((row) => row.id));

              const extra = full.rows.filter(
                (row) =>
                  candidateIds.has(row.id) &&
                  !upsertIds.has(row.id) &&
                  row.kind === "conversation" &&
                  row.text.includes("/api/v1/"),
              );

              return extra.length === 0
                ? delta.upsertRows
                : [...delta.upsertRows, ...extra];
            })();

    const imageDimensions =
      imageRows.length === 0
        ? undefined
        : await resolveTimelineImageDimensions({
            db: deps.db,
            dataDir: deps.config.dataDir,
            thread,
            ownerUserId,
            rows: imageRows,
          });

    const payload =
      runtimeId === undefined ? versioned : { ...versioned, runtimeId };

    return context.json(
      imageDimensions === undefined ? payload : { ...payload, imageDimensions },
    );
  });

  get(routes.conversation, async (context, query) => {
    const principal = getRequestPrincipal(context);
    const access = { principal, action: "view" as const };

    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      access,
    );

    const options = resolveConversationRowsOptions(thread);
    const afterSeq = parseOptionalInteger(query.afterSeq, "afterSeq") ?? 0;
    const throughSeq = parseOptionalInteger(query.throughSeq, "throughSeq");

    if (throughSeq !== undefined && throughSeq < afterSeq) {
      throw new ApiError(
        400,
        "invalid_request",
        "throughSeq cannot precede afterSeq",
      );
    }

    if (thread.ownerUserId !== principal.userId) {
      const response = buildSharedThreadConversationPage(deps.db, thread, {
        ...options,
        maxSeq: Math.min(options.maxSeq, throughSeq ?? options.maxSeq),
        afterSeq,
        limit: parseBoundedPositiveOptionalInteger({
          defaultValue: 20,
          max: 100,
          name: "limit",
          value: query.limit,
        }),
      });

      requirePublicThread(deps.db, thread.id, access);

      return context.json(response);
    }

    const built = await loadThreadConversationBody(deps.db, {
      threadId: thread.id,
      signal: context.req.raw.signal,
      options: {
        ...options,
        maxSeq: Math.min(options.maxSeq, throughSeq ?? options.maxSeq),
        afterSeq,
        limit: parseBoundedPositiveOptionalInteger({
          defaultValue: 20,
          max: 100,
          name: "limit",
          value: query.limit,
        }),
      },
    });

    requirePublicThread(deps.db, thread.id, access);

    return context.body(built.body, 200, {
      "Content-Type": "application/json; charset=UTF-8",
    });
  });

  get(routes.conversationOutline, async (context, query) => {
    const id = context.req.param("id");
    const ownerUserId = getRequestPrincipal(context).userId;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const thread = requirePublicThread(deps.db, id, ownerUserId);

      const options = {
        ...resolveConversationRowsOptions(thread),
        role: query.role,
      };

      const built = await buildThreadConversationOutlinePage(deps.db, {
        threadId: thread.id,
        options,
        signal: context.req.raw.signal,
        awaitCachePersist: false,
      });

      touchReadHistory(thread.id, built.cacheTouches);

      if (context.req.raw.signal.aborted)
        throw new DOMException("Loading canceled", "AbortError");
      const fresh = requirePublicThread(deps.db, id, ownerUserId);
      const freshOptions = resolveConversationRowsOptions(fresh);

      if (
        built.maxSeq > freshOptions.maxSeq ||
        built.historyEpoch !== getThreadHistoryEpoch(deps.db, id) ||
        built.historySequenceStart !==
          resolveConversationHistorySequenceStart(
            deps.db,
            fresh,
            freshOptions,
          ) ||
        built.threadIdentity !==
          buildThreadConversationOutlineProjectionKey(fresh, 0, freshOptions)
      )
        continue;

      if (built.queries !== undefined && built.queries.length > 0)
        deps.logger.info(
          { threadId: id, queries: built.queries },
          "Slow outline worker SQL",
        );

      requirePublicThread(
        deps.db,
        context.req.param("id"),
        getRequestPrincipal(context).userId,
      );

      return context.body(built.body, 200, {
        "Content-Type": "application/json; charset=UTF-8",
      });
    }

    throw new ApiError(
      409,
      "timeline_changed",
      "Chat changed while loading. Try again.",
      true,
    );
  });

  get(routes.message, async (context, query) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const seq = context.req.param("seq");

    if (!/^\d+$/.test(seq)) {
      throw new ApiError(
        400,
        "invalid_request",
        "Message seq must be a non-negative integer",
      );
    }

    const built = await loadThreadMessageBody(deps.db, {
      threadId: thread.id,
      signal: context.req.raw.signal,
      options: {
        ...resolveConversationRowsOptions(thread),
        seq: parseInteger(seq, "seq"),
        before: parseOptionalInteger(query.before, "before") ?? 0,
        after: parseOptionalInteger(query.after, "after") ?? 0,
      },
    });

    requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.body(built.body, 200, {
      "Content-Type": "application/json; charset=UTF-8",
    });
  });

  get(routes.timelineTurnSummaryDetails, async (context, query) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const settings = getAppSettings(deps.db);

    const built = await loadTimelineTurnSummaryDetails(deps.db, {
      threadId: thread.id,
      signal: context.req.raw.signal,
      options: {
        beforeCursor: query.beforeCursor,
        deferContent: query.deferContent === "true",
        itemId: query.itemId ?? null,
        completedTurnDisplay: resolveThreadCompletedTurnDisplay(
          deps,
          settings,
          thread.providerId,
        ),
        includeDiagnosticOperations: settings.showDiagnosticEvents,
        providerDisplayName: resolveThreadProviderDisplayName(
          deps,
          thread.providerId,
        ),
        turnId: query.turnId,
        sourceSeqStart: parseInteger(query.sourceSeqStart, "sourceSeqStart"),
        sourceSeqEnd: parseInteger(query.sourceSeqEnd, "sourceSeqEnd"),
      },
    });

    if (built.queries !== undefined && built.queries.length > 0)
      deps.logger.info(
        { threadId: thread.id, queries: built.queries },
        "Slow turn summary worker SQL",
      );

    requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.body(built.body, 200, {
      "Content-Type": "application/json; charset=UTF-8",
    });
  });

  get(routes.output, (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, ownerUserId);

    return context.json(
      redactThreadHistory(
        deps.db,
        threadId,
        query.includeTurnRequestSequence === "1"
          ? deps.db.transaction((tx) => readBoundThreadOutput(tx, threadId))
          : { output: getLastThreadOutput(deps.db, threadId) },
      ),
    );
  });

  post(routes.releaseWorkspace, (context, payload) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, getRequestPrincipal(context).userId);
    const actor = requestInboxActor(context);

    if (
      !context.req.header(PLUGIN_RPC_CALLER_HEADER) ||
      actor.kind !== "plugin"
    )
      throw new ApiError(
        403,
        "plugin_required",
        "A verified plugin caller is required to release a workspace.",
      );

    return context.json(
      releasePluginThreadWorkspace(deps, {
        ...payload,
        pluginId: actor.pluginId,
        threadId,
      }),
    );
  });

  get(routes.queuedMessages, (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, ownerUserId);

    return context.json(
      redactThreadHistory(
        deps.db,
        threadId,
        listQueuedThreadMessages(deps.db, threadId, {
          includeClaimed: true,
        }).map(toThreadQueuedMessage),
      ),
    );
  });

  get(routes.promptHistory, (context, query) => {
    const principal = getRequestPrincipal(context);
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, { principal, action: "view" });

    const limit = parseBoundedPositiveOptionalInteger({
      defaultValue: PROMPT_HISTORY_ENTRY_LIMIT,
      max: PROMPT_HISTORY_ENTRY_LIMIT,
      name: "limit",
      value: query.limit,
    });

    return context.json(
      redactThreadHistory(
        deps.db,
        threadId,
        listReadableThreadPromptHistory(deps, {
          threadId,
          limit,
          principal,
        }),
      ),
    );
  });

  get(routes.events, async (context, query) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, getRequestPrincipal(context).userId);

    const options = {
      afterSeq: parseOptionalInteger(query.afterSeq, "afterSeq"),
      beforeSeq: parseOptionalInteger(query.beforeSeq, "beforeSeq"),
      limit: parseBoundedPositiveOptionalInteger({
        defaultValue: THREAD_EVENT_LIST_PAGE_SIZE,
        max: THREAD_EVENT_LIST_PAGE_SIZE,
        name: "limit",
        value: query.limit,
      }),
      order: query.order,
      types: parseThreadEventTypes(query.types),
    };

    if (options.limit === 1)
      return context.json(
        shapeThreadEventListResponse(deps.db, threadId, options),
      );

    const built = await loadThreadEventListBody(deps.db, {
      threadId,
      options,
      signal: context.req.raw.signal,
    });

    requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.body(built.body, 200, {
      "Content-Type": "application/json; charset=UTF-8",
    });
  });

  get(routes.eventWait, async (context, query) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, getRequestPrincipal(context).userId);

    const afterSeq = parseOptionalInteger(query.afterSeq, "afterSeq");

    const waitMs = Math.min(
      parseOptionalInteger(query.waitMs, "waitMs") ?? 30_000,
      THREAD_WAIT_MAX_MS,
    );

    const parsedEventType = threadEventTypeSchema.safeParse(query.type);

    if (!parsedEventType.success) {
      throw new ApiError(400, "invalid_request", "Invalid event type");
    }

    const eventType = parsedEventType.data;

    const findMatch = () =>
      findThreadEvent(deps.db, { threadId, type: eventType, afterSeq });

    const deadline = Date.now() + waitMs;
    let match = findMatch();

    while (!match) {
      const remaining = deadline - Date.now();

      if (remaining <= 0) break;
      const waiter = deps.hub.registerThreadEventWaiter(threadId, remaining);
      match = findMatch();

      if (match) {
        waiter.cancel();
        break;
      }

      await waiter.promise;
      requirePublicThread(
        deps.db,
        threadId,
        getRequestPrincipal(context).userId,
      );
      match = findMatch();
    }

    requirePublicThread(deps.db, threadId, getRequestPrincipal(context).userId);

    if (!match) {
      return new Response(null, { status: 204 });
    }

    return context.json(
      redactThreadHistory(deps.db, threadId, redactThreadHistoryEvent(match)),
    );
  });

  get(routes.statusWait, async (context, query) => {
    const threadId = context.req.param("id");
    const ownerUserId = getRequestPrincipal(context).userId;

    const deadline =
      Date.now() +
      Math.min(parseInteger(query.waitMs, "waitMs"), THREAD_WAIT_MAX_MS);

    let changes: readonly ThreadChangeKind[] | null = null;

    while (true) {
      const remaining = Math.max(0, deadline - Date.now());
      const waiter = deps.hub.registerThreadEventWaiter(threadId, remaining);

      try {
        const thread = requirePublicThread(deps.db, threadId, ownerUserId);

        if (
          thread.status !== query.notStatus ||
          changes?.includes("queue-changed")
        ) {
          return context.json(toThreadResponseFromThread(deps, { thread }));
        }

        if (remaining === 0) {
          return new Response(null, { status: 204 });
        }

        changes = await waiter.promise;
      } finally {
        waiter.cancel();
      }
    }
  });

  get(routes.defaultExecutionOptions, async (context) => {
    const threadId = context.req.param("id");
    requirePublicThread(deps.db, threadId, getRequestPrincipal(context).userId);

    return context.json(
      (
        await tryResolveExistingThreadExecutionPlan(deps, {
          executionSource: "client/turn/requested",
          input: {},
          threadId,
        })
      )?.resolvedExecution ?? null,
    );
  });

  get(routes.attachments, (context) => {
    context.header("cache-control", "private, no-store");

    return context.json({
      attachments: listSharedThreadAttachments(
        deps.db,
        getRequestPrincipal(context),
        context.req.param("id"),
      ),
    });
  });

  get(routes.storageFiles, async (context, query) => {
    const threadId = context.req.param("id");

    const target = await requireThreadStorageTarget(
      deps,
      threadId,
      getRequestPrincipal(context).userId,
    );

    assertHostAllowedForCaller(
      context,
      target.hostId,
      "list thread storage files",
    );

    const limit = parseFileListLimit(query.limit);

    const cacheKey = JSON.stringify([
      target.hostId,
      target.storagePath,
      query.query ?? "",
      limit,
    ]);

    const payload = await storageFilesCache.getOrLoad(
      cacheKey,
      threadId,
      async () => {
        try {
          const result = await callHostRetryableOnlineRpc(deps, {
            hostId: target.hostId,
            timeoutMs: COMMAND_TIMEOUT_MS,
            command: {
              type: "host.list_files",
              followRootSymlink: false,
              path: target.storagePath,
              ...(query.query ? { query: query.query } : {}),
              limit,
              includeHidden: THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN,
              respectGitIgnore: false,
              excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
            },
          });

          return {
            files: result.files,
            truncated: result.truncated,
            storageRootPath: target.storagePath,
          };
        } catch (error) {
          if (error instanceof ApiError && error.body.code === "ENOENT") {
            return {
              files: [],
              truncated: false,
              storageRootPath: target.storagePath,
            };
          }

          throw error;
        }
      },
    );

    return context.json(payload);
  });

  get(routes.storageLocation, async (context) => {
    const target = await requireThreadStorageTarget(
      deps,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.json({
      hostId: target.hostId,
      storageRootPath: target.storagePath,
    });
  });

  get(routes.storagePaths, async (context, query) => {
    const target = await requireThreadStorageTarget(
      deps,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    assertHostAllowedForCaller(
      context,
      target.hostId,
      "list thread storage paths",
    );

    const limit = parseFileListLimit(query.limit);

    const inclusion = parsePathKindInclusion({
      includeFiles: query.includeFiles,
      includeDirectories: query.includeDirectories,
    });

    try {
      const result = await callHostRetryableOnlineRpc(deps, {
        hostId: target.hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.list_paths",
          path: target.storagePath,
          ...(query.query ? { query: query.query } : {}),
          limit,
          includeFiles: inclusion.includeFiles,
          includeDirectories: inclusion.includeDirectories,
          includeHidden: THREAD_STORAGE_PATH_LIST_INCLUDE_HIDDEN,
          respectGitIgnore: false,
          excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
        },
      });

      return context.json({
        paths: result.paths,
        truncated: result.truncated,
        storageRootPath: target.storagePath,
      });
    } catch (error) {
      if (error instanceof ApiError && error.body.code === "ENOENT") {
        return context.json({
          paths: [],
          truncated: false,
          storageRootPath: target.storagePath,
        });
      }

      throw error;
    }
  });
}

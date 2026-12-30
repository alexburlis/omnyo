import { getLatestThreadSequence } from "@omnyo/db";
import { createHash } from "node:crypto";
import { redactThreadHistory } from "./thread-history-redaction.js";
import { withTimelineProjectionDiagnostics } from "./timeline-projection-diagnostics.js";
import {
  collectCompletedRootProjections,
  loadCompletedRootProjection,
  type CompletedRootProjection,
  type TimelineRootCacheContext,
} from "./timeline-root-cache.js";
import {
  projectConversationOutlineIncrementally,
  type ConversationOutlineSelection,
  type ConversationOutlineSequenceRange,
} from "./conversation-outline-cache.js";
import { paginateTimelineContents } from "./timeline-content-pagination.js";
import {
  deferSettledTimelineContent,
  timelineRowItemId,
} from "./timeline-deferred-content.js";
import { previewTimelineRowOutputs } from "./timeline-output-preview.js";
import {
  getTimelineGroupingContext,
  orderTimelineRowsUsingContext,
  type TimelineGroupingContext,
} from "./timeline-context-order.js";
import {
  bindTimelineCursor,
  readTimelineContentCursor,
  usesBoundedTimelineWindow,
  resolveTimelineSnapshot,
  timelineSnapshotKey,
  type TimelineContentCursor,
} from "./timeline-snapshot.js";
import {
  buildProviderUnhandledDetail,
  buildThreadTimelineFromEvents,
  createThreadTimelineProjectionCheckpoint,
  appendThreadTimelineProjectionCheckpoint,
  materializeThreadTimelineProjectionCheckpoint,
  THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
  buildThreadTimelineTurnDetailsFromEvents,
  compactThreadTimelineSummaryEvents,
  MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION,
  isHumanThreadInput,
  type AcceptedClientRequestContext,
  type ThreadEventWithMeta,
} from "@omnyo/thread-view";
import {
  CLAUDE_GOAL_EXTENSION_KIND,
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  THREAD_PROVIDER_COMMANDS_STATE_KIND,
  THREAD_SESSION_OPTIONS_STATE_KIND,
  THREAD_SESSION_OPTION_SELECTIONS_STATE_KIND,
} from "@omnyo/domain";
import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import type {
  ClientTurnRequestId,
  CompletedTurnDisplay,
  ProviderComposerCommand,
  PromptTextMention,
  Thread,
  ThreadEvent,
  ThreadEventItemType,
} from "@omnyo/domain";
import type {
  ThreadConversationResponse,
  ThreadConversationOutlineResponse,
  ThreadConversationOutlineItem,
  TimelineConversationAttachments,
  ThreadConversationOutlineAttachmentSummary,
  ThreadMessageResponse,
  TimelineConversationRow,
  TimelineRow,
  TimelineOutputPreview,
  ThreadTimelineResponse,
  TimelineTurnSummaryDetailsResponse,
} from "@omnyo/server-contract";
import {
  findStoredTimelineWindowByteBudgetFloor,
  findTimelineWindowBudgetFloorSequence,
  hydrateRetainedEventOutputRows,
  hydrateRetainedEventOutputRowsWithinDataByteLimit,
  getEnvironment,
  getThreadHistoryState,
  getLatestCompletedThreadContextClearSequence,
  listContextWindowUsageRows,
  isTimelineCursorSequencePresent,
  listStoredConversationOutlineEventRows,
  listStoredRootConversationOutlineEventRows,
  getStoredConversationOutlineProjectionState,
  listStoredClientTurnRequestIdsInRange,
  listStoredEventRows,
  listStoredEventRowsInSequenceRange,
  listTimelineInterruptionRows,
  listStoredClientTurnRequestRowsByKeys,
  listStoredEventRowsByParentToolCallIds,
  listItemEventSpansByItems,
  hasOtherStoredTimelineItemsInRange,
  listStoredBufferedTextDeltaRowsByItems,
  findStoredItemTurnIdInRange,
  getStoredItemTreeSequenceRange,
  listStoredItemLifecycleRowsByItems,
  listLatestBackgroundTaskStateRowsByItemIds,
  listLatestTimelineHeadStateEventRows,
  listLatestOpenBackgroundTaskStateRowsForThread,
  listStoredTimelineWindowEventRows,
  listStoredTimelineTurnEventRows,
  listStoredTimelineThreadWindowEventRows,
  listTimelineRootWindowTurnIds,
  listTodoSnapshotEventRowsForThread,
  listStoredDelegatingItemRowsByItemIds,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  listStoredTurnStartedRowsByTurnIdsUpToSequence,
  listTimelineWindowHintsDescending,
  scopedItemRefKey,
} from "@omnyo/db";
import type {
  DbConnection,
  InlineOutputCharLimit,
  ScopedItemRef,
  StoredEventRow,
} from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { roundDurationMs } from "@omnyo/process-utils";
import { runEventLoopWorkSync } from "../system/event-loop-work.js";
import { parseStoredEvent } from "./thread-data.js";
import { withCompactionOffer } from "./compaction-offer.js";
import {
  decodeStoredEventRowCached,
  STORED_EVENT_DECODE_CACHE_MAX_ENTRIES,
} from "./stored-event-decode-cache.js";
import {
  selectTimelineWindowStart,
  forgetLatestTimelineSelections,
  lookupLatestTimelineSelection,
  rememberLatestTimelineSelection,
  rememberLatestTimelineProjection,
  TIMELINE_SELECTION_EVENT_DATA_BYTE_LIMIT,
  type LatestTimelineSelectionMemoArgs,
  type LatestTimelineProjectionMemo,
  type StandardTimelineEventRowSelection,
  type ThreadTimelineEventSelectionStrategy,
  type TimelineBudgetFloor,
} from "./timeline-selection-memo.js";
import {
  paginateTimelineRows,
  type ThreadTimelinePageKind,
  type ThreadTimelinePageRequest,
} from "./timeline-pagination.js";
import { DEFAULT_MAX_INLINE_OUTPUT_CHARS } from "./timeline-output-truncation.js";

interface TimelineTurnSummarySelection {
  sourceSeqEnd: number;
  sourceSeqStart: number;
  turnId: string;
}

function resolveThreadWorkspaceRoot(
  db: DbConnection,
  thread: Thread,
): string | null {
  if (thread.environmentId === null) {
    return null;
  }

  return getEnvironment(db, thread.environmentId)?.path ?? null;
}

interface PartitionAcceptedInputRowsByRequestedTurnArgs {
  acceptedInputRows: readonly StoredEventRow[];
  turnId: string;
}

interface PartitionAcceptedInputRowsByRequestedTurnResult {
  acceptedClientRequestIdsForOtherTurns: ReadonlySet<ClientTurnRequestId>;
  requestedTurnRows: StoredEventRow[];
}

interface FilterExactEventRowsForRequestedTurnArgs {
  acceptedClientRequestIdsForOtherTurns: ReadonlySet<ClientTurnRequestId>;
  delegatedTurnIds: readonly string[];
  exactEventRows: readonly StoredEventRow[];
  turnId: string;
}

export interface BuildThreadTimelineOptions {
  cacheCompletedRoots?: boolean;
  compactionOfferEnabled: boolean;
  completedTurnDisplay: CompletedTurnDisplay;
  deferContent?: boolean;
  eventBudget: number;
  responseByteBudget?: number;
  includeClearedContextHistory: boolean;
  includeDiagnosticOperations: boolean;
  includeNestedRows?: boolean;
  maxInlineOutputChars: InlineOutputCharLimit;
  maxSeq?: number;
  page: ThreadTimelinePageRequest;
  summaryOnly?: boolean;
  providerDisplayName?: string;
  planCommand?: ProviderComposerCommand | null;
}

export interface BuildTimelineTurnSummaryDetailsOptions extends TimelineTurnSummarySelection {
  beforeCursor?: string;
  deferContent: boolean;
  itemId: string | null;
  completedTurnDisplay: CompletedTurnDisplay;
  includeDiagnosticOperations: boolean;
  providerDisplayName?: string;
}

export const THREAD_TIMELINE_DEFAULT_SEGMENT_LIMIT = 20;

const MAX_EMPTY_TIMELINE_WINDOWS = 8;

export const THREAD_TIMELINE_SEGMENT_LIMIT_MAX = 100;

export const THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT =
  TIMELINE_SELECTION_EVENT_DATA_BYTE_LIMIT;

export const TIMELINE_TURN_DETAILS_PAGE_LEAF_LIMIT = 200;

export const TIMELINE_TURN_DETAILS_PAGE_BYTE_LIMIT = 1024 * 1024;

type ThreadTimelineBuildProfileStage =
  | "event-query"
  | "selection-memo-lookup"
  | "group-context-query"
  | "group-context-turns"
  | "group-context-requests"
  | "group-context-head"
  | "ordering-context-query"
  | "accepted-client-request-context-query"
  | "event-json-decode"
  | "summary-compaction"
  | "context-window-query"
  | "context-window-json-decode"
  | "thread-view-projection"
  | "pagination-segmentation";

interface ThreadTimelineBuildProfileStageTiming {
  durationMs: number;
  stage: ThreadTimelineBuildProfileStage;
}

export interface ThreadTimelineBuildProfile {
  workerQueueWaitMs?: number;
  compactedEventCount: number;
  contextWindowEventDataBytes: number;
  contextWindowEventRowCount: number;
  decodedEventCount: number;
  eventDataBytes: number;
  eventRowCount: number;
  pageKind: ThreadTimelinePageKind;
  projectedRowCount: number;
  responseRowCount: number;
  returnedSegmentCount: number;
  segmentLimit: number;
  selectionStrategy: ThreadTimelineEventSelectionStrategy;
  stageTimings: ThreadTimelineBuildProfileStageTiming[];
  totalDurationMs: number;
}

export interface BuildThreadTimelineInternalResult {
  completedRootProjections: CompletedRootProjection[];
  expiresAt: number | null;
  profile: ThreadTimelineBuildProfile;
  response: ThreadTimelineResponse;
}

export function timelineSurfaceKey(
  thread: Thread,
  options: BuildThreadTimelineOptions,
  workspaceRoot: string | null,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        options.includeClearedContextHistory,
        options.includeDiagnosticOperations,
        options.includeNestedRows ?? false,
        options.deferContent ?? false,
        options.maxInlineOutputChars,
        options.summaryOnly ?? false,
        thread.providerId,
        options.providerDisplayName ?? null,
        options.planCommand ?? null,
        thread.title ?? thread.titleFallback ?? "",
        workspaceRoot,
        options.completedTurnDisplay,
        options.compactionOfferEnabled,
      ]),
    )
    .digest("hex");
}

export function threadTimelineBuildIdentity(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadTimelineOptions,
): string {
  return JSON.stringify([
    thread.id,
    thread.projectId,
    thread.environmentId,
    thread.status,
    thread.visibility,
    thread.deletedAt,
    timelineSurfaceKey(thread, options, resolveThreadWorkspaceRoot(db, thread)),
  ]);
}

export function getThreadTimelineSnapshot(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadTimelineOptions,
) {
  return resolveTimelineSnapshot(
    db,
    thread,
    options.page,
    timelineSurfaceKey(thread, options, resolveThreadWorkspaceRoot(db, thread)),
    options.maxSeq,
  );
}

function filterReusedRootRows(
  rows: StoredEventRow[],
  cache: TimelineRootCacheContext | null,
  decode: StoredEventDecoder,
): StoredEventRow[] {
  if (cache === null || cache.reused.size === 0) return rows;

  const turnIds = new Set(
    [...cache.reused.values()].flatMap((entry) => entry.turnIds),
  );

  const requestIds = new Set(
    [...cache.reused.values()].flatMap((entry) => entry.requestIds),
  );

  return rows.filter((row) => {
    if (row.turnId !== null && turnIds.has(row.turnId)) return false;

    if (row.type !== "client/turn/requested") return true;
    const event = decode(row);

    return (
      event.type !== "client/turn/requested" || !requestIds.has(event.requestId)
    );
  });
}

function mergeRootProjectionRows(
  rows: readonly TimelineRow[],
  cache: TimelineRootCacheContext | null,
): TimelineRow[] {
  const result = [...rows];

  if (cache === null) return result;

  for (const entry of [...cache.reused.values()].sort(
    (a, b) => a.sourceSeqStart - b.sourceSeqStart,
  )) {
    let position = 0;

    for (const row of entry.rows) {
      while (
        position < result.length &&
        result[position]!.sourceSeqStart < row.sourceSeqStart
      )
        position += 1;
      result.splice(position, 0, row);
      position += 1;
    }
  }

  return result;
}

function earliestTimelineRetentionDeadline(
  events: readonly ThreadEventWithMeta[],
  cache: TimelineRootCacheContext | null,
  startedAt: number,
): number | null {
  let deadline = Infinity;

  for (const { event } of events) {
    if (event.type !== "item/completed") continue;
    const item = event.item;

    const truncation =
      item.type === "commandExecution"
        ? item.truncation?.aggregatedOutput
        : item.type === "toolCall"
          ? item.truncation?.result
          : undefined;

    if (truncation !== undefined && truncation.truncatedAt > startedAt)
      deadline = Math.min(deadline, truncation.truncatedAt);
  }

  for (const entry of cache?.reused.values() ?? [])
    if (entry.expiresAt !== null)
      deadline = Math.min(deadline, entry.expiresAt);

  return deadline === Infinity ? null : deadline;
}

interface ThreadTimelineBuildProfileAccumulator {
  compactedEventCount: number;
  contextWindowEventDataBytes: number;
  contextWindowEventRowCount: number;
  decodedEventCount: number;
  eventDataBytes: number;
  eventRowCount: number;
  projectedRowCount: number;
  responseRowCount: number;
  returnedSegmentCount: number;
  selectionStrategy: ThreadTimelineEventSelectionStrategy;
  stageTimings: ThreadTimelineBuildProfileStageTiming[];
}

interface TimelineWindowRowsArgs {
  rows: readonly StoredEventRow[];
  threadId: string;
}

interface TimelineWindowParentedRowsArgs extends TimelineWindowRowsArgs {
  deferDiagnosticPayloads?: boolean;
  excludeDiagnosticEvents: boolean;
  maxInlineOutputChars: InlineOutputCharLimit;
  sequenceBounds: {
    beforeSequence: number | undefined;
    sequenceStart: number;
  } | null;
}

interface TimelineWindowParentedRowsResult {
  rows: StoredEventRow[];
}

interface SelectClientRequestContextRowsArgs {
  beforeSequence?: number;
  rows: readonly StoredEventRow[];
  threadId: string;
}

interface SelectedClientRequestContextRows {
  acceptedRows: StoredEventRow[];
  rejectedRows: StoredEventRow[];
}

function withRowMeta(
  row: StoredEventRow,
  event: ThreadEvent,
): ThreadEventWithMeta {
  return {
    event,
    meta: {
      id: row.id,
      seq: row.sequence,
      createdAt: row.createdAt,
    },
  };
}

export function toThreadEventWithMeta(
  row: StoredEventRow,
): ThreadEventWithMeta {
  return withRowMeta(row, parseStoredEvent(row));
}

function retainedOutputPreviewsByCallId(
  events: readonly ThreadEventWithMeta[],
  availablePreview: Extract<
    TimelineOutputPreview["experimental_fullOutputAvailability"],
    "available" | "detail-limit"
  >,
  now: number,
): ReadonlyMap<string, TimelineOutputPreview> {
  const previews = new Map<string, TimelineOutputPreview>();

  for (const { event } of events) {
    if (event.type !== "item/completed") {
      continue;
    }

    const item = event.item;

    if (item.type !== "commandExecution" && item.type !== "toolCall") {
      continue;
    }

    const truncation =
      item.type === "commandExecution"
        ? item.truncation?.aggregatedOutput
        : item.truncation?.result;

    if (truncation !== undefined) {
      previews.set(item.id, {
        experimental_fullOutputAvailability:
          truncation.truncatedAt > now ? availablePreview : "retention-expired",
        totalChars: truncation.originalLength,
      });
    } else {
      previews.delete(item.id);
    }
  }

  return previews;
}

export function applyRetainedOutputPreviews(
  rows: readonly TimelineRow[],
  events: readonly ThreadEventWithMeta[],
  availablePreview: Extract<
    TimelineOutputPreview["experimental_fullOutputAvailability"],
    "available" | "detail-limit"
  >,
): TimelineRow[] {
  const previews = retainedOutputPreviewsByCallId(
    events,
    availablePreview,
    Date.now(),
  );

  if (previews.size === 0) {
    return [...rows];
  }

  const applyToRows = (nestedRows: readonly TimelineRow[]): TimelineRow[] => {
    const nextRows = nestedRows.map((row): TimelineRow => {
      if (row.kind === "turn") {
        if (row.children === null) {
          return row;
        }

        const originalChildren = row.children;
        const children = applyToRows(originalChildren);

        const changed = children.some(
          (child, index) => child !== originalChildren[index],
        );

        return changed ? { ...row, children } : row;
      }

      if (row.kind !== "work") {
        return row;
      }

      if (row.workKind === "delegation") {
        const originalChildRows = row.childRows;

        if (originalChildRows === null) {
          return row;
        }

        const childRows = applyToRows(originalChildRows);

        const changed = childRows.some(
          (child, index) => child !== originalChildRows[index],
        );

        return changed ? { ...row, childRows } : row;
      }

      if (row.workKind !== "command" && row.workKind !== "tool") {
        return row;
      }

      const outputPreview = previews.get(row.callId);

      return outputPreview === undefined ? row : { ...row, outputPreview };
    });

    return nextRows;
  };

  return applyToRows(rows);
}

type StoredEventDecoder = (row: StoredEventRow) => ThreadEvent;

function parseAcceptedInputClientRequestId(
  row: StoredEventRow,
  decode: StoredEventDecoder = parseStoredEvent,
): ClientTurnRequestId {
  const event = decode(row);

  switch (event.type) {
    case "turn/input/accepted":
      return event.clientRequestId;
    default:
      throw new Error(`Expected turn/input/accepted row ${row.id}`);
  }
}

function parseRejectedClientRequestId(
  row: StoredEventRow,
  decode: StoredEventDecoder = parseStoredEvent,
): ClientTurnRequestId {
  const event = decode(row);

  if (event.type !== "client/turn/rejected") {
    throw new Error(`Expected client/turn/rejected row ${row.id}`);
  }

  return event.requestId;
}

function tryReadClientTurnRequestedRequestId(
  row: StoredEventRow,
  decode: StoredEventDecoder = parseStoredEvent,
): ClientTurnRequestId | null {
  if (row.type !== "client/turn/requested") {
    return null;
  }

  const event = decode(row);

  if (event.type !== "client/turn/requested") {
    return null;
  }

  return event.requestId;
}

function tryReadSteerClientTurnRequestedRequestId(
  row: StoredEventRow,
): ClientTurnRequestId | null {
  if (row.type !== "client/turn/requested") {
    return null;
  }

  const event = parseStoredEvent(row);

  if (event.type !== "client/turn/requested") {
    return null;
  }

  switch (event.target.kind) {
    case "auto":
    case "steer":
      return event.target.expectedTurnId === null ? null : event.requestId;
    case "new-turn":
    case "thread-start":
      return null;
  }
}

function collectSteerClientRequestIdsNeedingContext(
  rows: readonly StoredEventRow[],
): ClientTurnRequestId[] {
  const terminalClientRequestIds = new Set<ClientTurnRequestId>();
  const clientRequestIds = new Set<ClientTurnRequestId>();

  for (const row of rows) {
    if (row.type === "turn/input/accepted") {
      const clientRequestId = parseAcceptedInputClientRequestId(row);
      terminalClientRequestIds.add(clientRequestId);
      clientRequestIds.delete(clientRequestId);
      continue;
    }

    if (row.type === "client/turn/rejected") {
      const clientRequestId = parseRejectedClientRequestId(row);
      terminalClientRequestIds.add(clientRequestId);
      clientRequestIds.delete(clientRequestId);
      continue;
    }

    const clientRequestId = tryReadSteerClientTurnRequestedRequestId(row);

    if (
      clientRequestId === null ||
      terminalClientRequestIds.has(clientRequestId)
    ) {
      continue;
    }

    clientRequestIds.add(clientRequestId);
  }

  return [...clientRequestIds];
}

function mergeStoredEventRowsById(
  rows: readonly StoredEventRow[],
): StoredEventRow[] {
  const rowsById = new Map<string, StoredEventRow>();

  for (const row of rows) {
    rowsById.set(row.id, row);
  }

  return [...rowsById.values()].sort(
    (left, right) => left.sequence - right.sequence,
  );
}

function getStoredEventParentToolCallId(
  row: StoredEventRow,
): string | undefined {
  return row.parentToolCallId !== null && row.parentToolCallId.length > 0
    ? row.parentToolCallId
    : undefined;
}

function isStoredDelegatingItemRow(row: StoredEventRow): boolean {
  return (
    (row.itemKind === "toolCall" || row.itemKind === "delegation") &&
    row.itemId !== null
  );
}

function collectStoredDelegatingItemIds(
  rows: readonly StoredEventRow[],
): string[] {
  const itemIds = new Set<string>();

  for (const row of rows) {
    if (!isStoredDelegatingItemRow(row) || row.itemId === null) {
      continue;
    }

    itemIds.add(row.itemId);
  }

  return [...itemIds];
}

function collectStoredParentToolCallIds(
  rows: readonly StoredEventRow[],
): string[] {
  const parentToolCallIds = new Set<string>();

  for (const row of rows) {
    const parentToolCallId = getStoredEventParentToolCallId(row);

    if (parentToolCallId) {
      parentToolCallIds.add(parentToolCallId);
    }
  }

  return [...parentToolCallIds];
}

function ensureTimelineWindowParentedRows(
  db: DbConnection,
  args: TimelineWindowParentedRowsArgs,
): TimelineWindowParentedRowsResult {
  let rows = [...args.rows];
  const rowIds = new Set(rows.map((row) => row.id));
  const visibleToolCallIds = new Set(collectStoredDelegatingItemIds(rows));
  const fetchedChildToolCallIds = new Set<string>();

  while (true) {
    const toolCallIdsToFetch = [...visibleToolCallIds].filter(
      (toolCallId) => !fetchedChildToolCallIds.has(toolCallId),
    );

    if (toolCallIdsToFetch.length === 0) {
      break;
    }

    for (const toolCallId of toolCallIdsToFetch) {
      fetchedChildToolCallIds.add(toolCallId);
    }

    const childSequenceBounds = args.sequenceBounds;

    const childRows = listStoredEventRowsByParentToolCallIds(db, {
      deferDiagnosticPayloads: args.deferDiagnosticPayloads,
      excludedSequences: rows.map((row) => row.sequence),
      beforeSequence: childSequenceBounds?.beforeSequence,
      excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
      excludeDiagnosticEvents: args.excludeDiagnosticEvents,
      maxInlineOutputChars: args.maxInlineOutputChars,
      parentToolCallIds: toolCallIdsToFetch,
      sequenceStart: childSequenceBounds?.sequenceStart,
      threadId: args.threadId,
    });

    const newChildRows = childRows.filter((row) => !rowIds.has(row.id));

    if (newChildRows.length === 0) {
      continue;
    }

    for (const row of newChildRows) {
      rowIds.add(row.id);

      if (isStoredDelegatingItemRow(row) && row.itemId !== null) {
        visibleToolCallIds.add(row.itemId);
      }
    }

    rows = mergeStoredEventRowsById([...rows, ...newChildRows]);
  }

  const missingParentToolCallIds = collectStoredParentToolCallIds(rows).filter(
    (parentToolCallId) => !visibleToolCallIds.has(parentToolCallId),
  );

  const parentRows = listStoredDelegatingItemRowsByItemIds(db, {
    itemIds: missingParentToolCallIds,
    maxInlineOutputChars: args.maxInlineOutputChars,
    threadId: args.threadId,
  });

  const newParentRows = parentRows.filter((row) => !rowIds.has(row.id));

  return {
    rows:
      newParentRows.length > 0
        ? mergeStoredEventRowsById([...newParentRows, ...rows])
        : rows,
  };
}

function ensureTimelineAncestorRows(
  db: DbConnection,
  args: {
    maxInlineOutputChars: InlineOutputCharLimit;
    rows: StoredEventRow[];
    threadId: string;
  },
): StoredEventRow[] {
  let rows = args.rows;
  const requestedItemIds = new Set<string>();

  for (;;) {
    const presentItemIds = new Set(collectStoredDelegatingItemIds(rows));

    const missingItemIds = collectStoredParentToolCallIds(rows).filter(
      (itemId) => !presentItemIds.has(itemId) && !requestedItemIds.has(itemId),
    );

    if (missingItemIds.length === 0) {
      return rows;
    }

    for (const itemId of missingItemIds) {
      requestedItemIds.add(itemId);
    }

    rows = mergeStoredEventRowsById([
      ...listStoredDelegatingItemRowsByItemIds(db, {
        itemIds: missingItemIds,
        maxInlineOutputChars: args.maxInlineOutputChars,
        threadId: args.threadId,
      }),
      ...rows,
    ]);
  }
}

function minSequenceOfClientRequests(
  rows: readonly StoredEventRow[],
  clientRequestIds: ReadonlySet<ClientTurnRequestId>,
): number {
  let minSequence = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    if (row.type !== "client/turn/requested") {
      continue;
    }

    const requestId = tryReadClientTurnRequestedRequestId(row);

    if (requestId !== null && clientRequestIds.has(requestId)) {
      minSequence = Math.min(minSequence, row.sequence);
    }
  }

  return Number.isFinite(minSequence) ? minSequence : 0;
}

function selectClientRequestContextRows(
  db: DbConnection,
  args: SelectClientRequestContextRowsArgs,
): SelectedClientRequestContextRows {
  const clientRequestIds = collectSteerClientRequestIdsNeedingContext(
    args.rows,
  );

  if (clientRequestIds.length === 0) {
    return { acceptedRows: [], rejectedRows: [] };
  }

  const afterSequence = minSequenceOfClientRequests(
    args.rows,
    new Set(clientRequestIds),
  );

  return {
    acceptedRows: listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
      afterSequence,
      beforeSequence: args.beforeSequence,
      clientRequestIds,
      threadId: args.threadId,
    }),
    rejectedRows: listStoredTurnRejectedRowsByClientRequestIds(db, {
      afterSequence,
      beforeSequence: args.beforeSequence,
      clientRequestIds,
      threadId: args.threadId,
    }),
  };
}

function partitionAcceptedInputRowsByRequestedTurn(
  args: PartitionAcceptedInputRowsByRequestedTurnArgs,
): PartitionAcceptedInputRowsByRequestedTurnResult {
  const acceptedClientRequestIdsForOtherTurns = new Set<ClientTurnRequestId>();
  const requestedTurnRows: StoredEventRow[] = [];

  for (const row of args.acceptedInputRows) {
    if (row.scopeKind !== "turn" || row.turnId === null) {
      throw new Error(`Expected turn-scoped turn/input/accepted row ${row.id}`);
    }

    const clientRequestId = parseAcceptedInputClientRequestId(row);

    if (row.turnId === args.turnId) {
      requestedTurnRows.push(row);
      continue;
    }

    acceptedClientRequestIdsForOtherTurns.add(clientRequestId);
  }

  return {
    acceptedClientRequestIdsForOtherTurns,
    requestedTurnRows,
  };
}

const CROSS_TURN_TOOL_ITEM_KINDS: ReadonlySet<ThreadEventItemType> = new Set([
  "commandExecution",
  "toolCall",
  "webSearch",
  "webFetch",
  "imageView",
  "fileRead",
  "search",
  "planSteps",
  "delegation",
  "extension",
]);

function filterExactEventRowsForRequestedTurn(
  args: FilterExactEventRowsForRequestedTurnArgs,
): StoredEventRow[] {
  const rows: StoredEventRow[] = [];
  const openToolCallIds = new Set<string>();
  const delegatingItemIds = new Set<string>();
  const delegatedTurnIds = new Set(args.delegatedTurnIds);

  for (const row of args.exactEventRows) {
    const parentToolCallId = getStoredEventParentToolCallId(row);

    if (
      row.type === "turn/started" &&
      row.turnId !== null &&
      parentToolCallId !== undefined &&
      delegatingItemIds.has(parentToolCallId)
    ) {
      delegatedTurnIds.add(row.turnId);
    }

    if (
      row.scopeKind === "turn" &&
      row.turnId !== args.turnId &&
      (row.turnId === null || !delegatedTurnIds.has(row.turnId))
    ) {
      const continuesOpenToolCall =
        row.itemId !== null &&
        row.type.startsWith("item/") &&
        openToolCallIds.has(row.itemId);

      if (!continuesOpenToolCall) {
        continue;
      }
    } else if (
      row.type === "item/started" &&
      row.itemId !== null &&
      row.itemKind !== null &&
      CROSS_TURN_TOOL_ITEM_KINDS.has(row.itemKind)
    ) {
      openToolCallIds.add(row.itemId);
    }

    if (row.type === "item/completed" && row.itemId !== null) {
      openToolCallIds.delete(row.itemId);
    }

    const requestId = tryReadClientTurnRequestedRequestId(row);

    if (
      requestId !== null &&
      args.acceptedClientRequestIdsForOtherTurns.has(requestId)
    ) {
      continue;
    }

    if (isStoredDelegatingItemRow(row) && row.itemId !== null) {
      delegatingItemIds.add(row.itemId);
    }

    rows.push(row);
  }

  return rows;
}

function collectTurnIdsMissingStartedRows(
  rows: readonly StoredEventRow[],
): string[] {
  const startedTurnIds = new Set<string>();
  const turnScopedIds = new Set<string>();

  for (const row of rows) {
    if (row.scopeKind !== "turn" || row.turnId === null) {
      continue;
    }

    if (row.type === "turn/started") {
      startedTurnIds.add(row.turnId);
      continue;
    }

    turnScopedIds.add(row.turnId);
  }

  return [...turnScopedIds].filter((turnId) => !startedTurnIds.has(turnId));
}

function maxStoredEventSequence(rows: readonly StoredEventRow[]): number {
  return rows.reduce(
    (maxSequence, row) => Math.max(maxSequence, row.sequence),
    0,
  );
}

function ensureTimelineWindowTurnStartedRows(
  db: DbConnection,
  args: TimelineWindowRowsArgs,
): StoredEventRow[] {
  const missingTurnIds = collectTurnIdsMissingStartedRows(args.rows);

  if (missingTurnIds.length === 0) {
    return [...args.rows];
  }

  const turnStartedRows = listStoredTurnStartedRowsByTurnIdsUpToSequence(db, {
    threadId: args.threadId,
    sequenceCutoff: maxStoredEventSequence(args.rows),
    turnIds: missingTurnIds,
  });

  if (turnStartedRows.length === 0) {
    return [...args.rows];
  }

  return mergeStoredEventRowsById([...turnStartedRows, ...args.rows]);
}

function storedEventRowItemRef(row: StoredEventRow): ScopedItemRef {
  return {
    itemId: row.itemId ?? "",
    scopeKind: row.scopeKind,
    turnId: row.turnId,
  };
}

interface SequenceWindowItemRowsArgs extends TimelineWindowRowsArgs {
  beforeSequence: number | undefined;
  maxInlineOutputChars: InlineOutputCharLimit;
  sequenceStart: number;
  maxSequence?: number;
}

function rowIdentifiesBufferedTextItem(row: StoredEventRow): boolean {
  if (row.type === "item/started") {
    return (
      row.itemKind === "agentMessage" ||
      row.itemKind === "plan" ||
      row.itemKind === "reasoning"
    );
  }

  return (
    row.type === "item/agentMessage/delta" ||
    row.type === "item/plan/delta" ||
    row.type === "item/reasoning/summaryTextDelta" ||
    row.type === "item/reasoning/textDelta"
  );
}

function ensureSequenceWindowWholeItemRows(
  db: DbConnection,
  args: SequenceWindowItemRowsArgs,
): StoredEventRow[] {
  const windowItems = new Map<string, ScopedItemRef>();

  for (const row of args.rows) {
    if (
      row.itemId !== null &&
      row.itemKind !== "backgroundTask" &&
      row.sequence >= args.sequenceStart
    ) {
      const ref = storedEventRowItemRef(row);
      windowItems.set(scopedItemRefKey(ref), ref);
    }
  }

  if (windowItems.size === 0) {
    return [...args.rows];
  }

  const spans = listItemEventSpansByItems(db, {
    items: [...windowItems.values()],
    threadId: args.threadId,
    atOrBeforeSequence: args.maxSequence,
  });

  const itemKeysOwnedByNewerWindow = new Set<string>();
  const itemsStartingBeforeWindow = new Map<string, ScopedItemRef>();

  for (const span of spans) {
    const key = scopedItemRefKey(span);

    if (
      args.beforeSequence !== undefined &&
      span.maxSequence >= args.beforeSequence
    ) {
      itemKeysOwnedByNewerWindow.add(key);
      continue;
    }

    if (span.minSequence < args.sequenceStart) {
      itemsStartingBeforeWindow.set(key, {
        itemId: span.itemId,
        scopeKind: span.scopeKind,
        turnId: span.turnId,
      });
    }
  }

  const rows = args.rows.filter(
    (row) =>
      row.itemId === null ||
      !itemKeysOwnedByNewerWindow.has(
        scopedItemRefKey(storedEventRowItemRef(row)),
      ),
  );

  if (itemsStartingBeforeWindow.size === 0) {
    return rows;
  }

  const backfillRows = listStoredItemLifecycleRowsByItems(db, {
    items: [...itemsStartingBeforeWindow.values()],
    maxInlineOutputChars: args.maxInlineOutputChars,
    threadId: args.threadId,
  }).filter((row) => row.sequence < args.sequenceStart);

  const completedItemKeys = new Set<string>();

  for (const row of [...rows, ...backfillRows]) {
    if (row.type === "item/completed" && row.itemId !== null) {
      completedItemKeys.add(scopedItemRefKey(storedEventRowItemRef(row)));
    }
  }

  const bufferedTextItems = new Map<string, ScopedItemRef>();

  for (const row of [...backfillRows, ...rows]) {
    if (row.itemId === null || !rowIdentifiesBufferedTextItem(row)) {
      continue;
    }

    const ref = storedEventRowItemRef(row);
    const key = scopedItemRefKey(ref);

    if (!completedItemKeys.has(key) && itemsStartingBeforeWindow.has(key)) {
      bufferedTextItems.set(key, ref);
    }
  }

  const bufferedTextRows = listStoredBufferedTextDeltaRowsByItems(db, {
    beforeSequence: args.sequenceStart,
    items: [...bufferedTextItems.values()],
    threadId: args.threadId,
  });

  const prefixRows = [...backfillRows, ...bufferedTextRows];

  return prefixRows.length === 0
    ? rows
    : mergeStoredEventRowsById([...prefixRows, ...rows]);
}

function ensureTimelineWindowBackgroundTaskStateRows(
  db: DbConnection,
  args: TimelineWindowRowsArgs & { beforeSequence?: number },
): StoredEventRow[] {
  const itemIds = new Set<string>();

  for (const row of args.rows) {
    if (
      (row.itemKind === "backgroundTask" || row.itemKind === "delegation") &&
      row.itemId !== null
    ) {
      itemIds.add(row.itemId);
    }
  }

  if (itemIds.size === 0) {
    return [...args.rows];
  }

  const stateRows = listLatestBackgroundTaskStateRowsByItemIds(db, {
    threadId: args.threadId,
    itemIds: [...itemIds],
    beforeSequence: args.beforeSequence,
  });

  if (stateRows.length === 0) {
    return [...args.rows];
  }

  return mergeStoredEventRowsById([...args.rows, ...stateRows]);
}

function ensureLatestTimelineOpenBackgroundTaskStateRows(
  db: DbConnection,
  args: TimelineWindowRowsArgs & { beforeSequence: number },
): StoredEventRow[] {
  const stateRows = listLatestOpenBackgroundTaskStateRowsForThread(db, {
    threadId: args.threadId,
    beforeSequence: args.beforeSequence,
  });

  if (stateRows.length === 0) {
    return [...args.rows];
  }

  return mergeStoredEventRowsById([...args.rows, ...stateRows]);
}

const TIMELINE_HEAD_STATE_EXTENSION_KINDS = [
  CLAUDE_GOAL_EXTENSION_KIND,
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  THREAD_PROVIDER_COMMANDS_STATE_KIND,
  THREAD_SESSION_OPTIONS_STATE_KIND,
  THREAD_SESSION_OPTION_SELECTIONS_STATE_KIND,
] as const;

function listLatestTimelineHeadStateRows(
  db: DbConnection,
  threadId: string,
  beforeSequence: number,
): StoredEventRow[] {
  return mergeStoredEventRowsById([
    ...listLatestTimelineHeadStateEventRows(db, {
      threadId,
      beforeSequence,
      kinds: TIMELINE_HEAD_STATE_EXTENSION_KINDS,
    }),
    ...listTodoSnapshotEventRowsForThread(db, { threadId, beforeSequence }),
  ]);
}

interface TimelineWindowQuery {
  db: DbConnection;
  thread: Thread;
  page: ThreadTimelinePageRequest;
  eventBudget: number;
  maxInlineOutputChars: InlineOutputCharLimit;
  epochSequenceStart: number;
  excludeDiagnosticEvents: boolean;
  maxSeq: number;
  contentCursor?: TimelineContentCursor;
  knownBudgetFloor: TimelineBudgetFloor | null;
  knownGroupingContext?: TimelineGroupingContext;
  profile: ThreadTimelineBuildProfileAccumulator;
  allowBoundedWindow?: boolean;
  rootCache?: TimelineRootCacheContext | null;
}

function extractAcceptedTurnId(
  row: StoredEventRow,
  decode: StoredEventDecoder,
  groupingContext: { acceptedTurnIds: ReadonlyMap<string, string> },
): string | undefined {
  if (row.type !== "client/turn/requested") {
    return undefined;
  }

  const requestId = tryReadClientTurnRequestedRequestId(row, decode);

  return requestId === null
    ? undefined
    : groupingContext.acceptedTurnIds.get(requestId);
}

function selectStandardTimelineEventRows(
  query: TimelineWindowQuery,
): StandardTimelineEventRowSelection {
  const {
    db,
    thread,
    page,
    eventBudget,
    maxInlineOutputChars,
    epochSequenceStart,
    excludeDiagnosticEvents,
    maxSeq,
    contentCursor,
    knownBudgetFloor,
    profile,
    allowBoundedWindow = true,
    rootCache = null,
  } = query;

  const decode: StoredEventDecoder = (row) =>
    decodeStoredEventRowCached(db, row);

  const beforeSequence =
    contentCursor?.beforeSequence ??
    (page.kind === "older" ? page.beforeCursor.anchorSeq : maxSeq + 1);

  const hints = listTimelineWindowHintsDescending(db, {
    threadId: thread.id,
    sequenceStart: epochSequenceStart,
    beforeSequence,
    limit: page.segmentLimit + 1,
  });

  if (
    page.kind === "older" &&
    page.beforeCursor.anchorSeq !== epochSequenceStart &&
    !isTimelineCursorSequencePresent(db, {
      threadId: thread.id,
      sequence: page.beforeCursor.anchorSeq,
    })
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "Timeline pagination cursor is no longer available",
    );
  }

  const eventFloor =
    knownBudgetFloor === null
      ? findTimelineWindowBudgetFloorSequence(db, {
          threadId: thread.id,
          sequenceStart: epochSequenceStart,
          beforeSequence,
          eventBudget,
          excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
          excludeDiagnosticEvents,
        })
      : knownBudgetFloor.sequence;

  const hintedSequenceStartBeforeByteBudget =
    contentCursor !== undefined && page.kind === "older"
      ? page.beforeCursor.anchorSeq
      : selectTimelineWindowStart(
          hints,
          eventFloor,
          page.segmentLimit,
          epochSequenceStart,
        );

  const byteBudgetSequenceStart = Math.max(
    eventFloor ?? epochSequenceStart,
    hintedSequenceStartBeforeByteBudget,
  );

  const dataFloor =
    knownBudgetFloor === null
      ? findStoredTimelineWindowByteBudgetFloor(db, {
          threadId: thread.id,
          sequenceStart: byteBudgetSequenceStart,
          beforeSequence,
          excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
          excludeDiagnosticEvents,
          maxInlineOutputChars,
          maxDataBytes: THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
        })
      : null;

  const budgetFloor =
    dataFloor === null || dataFloor.kind === "fits"
      ? eventFloor
      : Math.max(eventFloor ?? epochSequenceStart, dataFloor.sequenceStart);

  let hintedSequenceStart =
    contentCursor !== undefined && page.kind === "older"
      ? page.beforeCursor.anchorSeq
      : selectTimelineWindowStart(
          hints,
          budgetFloor,
          page.segmentLimit,
          epochSequenceStart,
        );

  let forceHasOlderRows = false;

  const groupingContext =
    query.knownGroupingContext ??
    measureThreadTimelineStage(profile, "ordering-context-query", () =>
      getTimelineGroupingContext(db, {
        threadId: thread.id,
        sequenceStart: epochSequenceStart,
        maxSeq,
      }),
    );

  let boundRowsToSequenceWindow =
    allowBoundedWindow &&
    (page.kind === "older"
      ? usesBoundedTimelineWindow(page)
      : budgetFloor !== undefined && budgetFloor > hintedSequenceStart);

  if (
    allowBoundedWindow &&
    page.kind === "latest" &&
    budgetFloor !== undefined &&
    !boundRowsToSequenceWindow
  ) {
    const requestRow = listStoredEventRows(db, {
      threadId: thread.id,
      afterSequence: hintedSequenceStart - 1,
      beforeSequence: hintedSequenceStart + 1,
      types: ["client/turn/requested"],
    })[0];

    const request = requestRow === undefined ? undefined : decode(requestRow);

    const turnId =
      request?.type === "client/turn/requested"
        ? (groupingContext.acceptedTurnIds.get(request.requestId) ??
          (request.target.kind === "auto" || request.target.kind === "steer"
            ? (request.target.expectedTurnId ?? undefined)
            : undefined))
        : undefined;

    const lifecycleRows = listStoredTimelineTurnEventRows(db, {
      threadId: thread.id,
      sequenceStart: epochSequenceStart,
      beforeSequence: maxSeq + 1,
      turnIds: turnId === undefined ? [] : [turnId],
      types: ["turn/started", "turn/completed"],
      maxInlineOutputChars,
    });

    const startedBeforeFloor = lifecycleRows.some(
      (row) =>
        row.type === "turn/started" &&
        row.parentToolCallId === null &&
        row.sequence < budgetFloor,
    );

    const completedRow = lifecycleRows.find(
      (row) => row.type === "turn/completed" && row.turnId === turnId,
    );

    if (startedBeforeFloor && completedRow === undefined) {
      boundRowsToSequenceWindow = true;
    } else if (startedBeforeFloor && completedRow !== undefined) {
      const nextHint = hints
        .filter((hint) => hint.sequence > completedRow.sequence)
        .sort((left, right) => left.sequence - right.sequence)[0];

      if (nextHint !== undefined) {
        hintedSequenceStart = nextHint.sequence;
        forceHasOlderRows = true;
        boundRowsToSequenceWindow = budgetFloor > hintedSequenceStart;
      }
    }
  }

  const sequenceStart =
    boundRowsToSequenceWindow && contentCursor === undefined
      ? Math.max(hintedSequenceStart, budgetFloor ?? epochSequenceStart)
      : hintedSequenceStart;

  const deferDiagnosticPayloads = !excludeDiagnosticEvents;

  const windowArgs = {
    threadId: thread.id,
    deferDiagnosticPayloads,
    sequenceStart,
    beforeSequence,
    excludeDiagnosticEvents,
    excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
    maxInlineOutputChars,
  };

  let rows = boundRowsToSequenceWindow
    ? listStoredTimelineWindowEventRows(db, windowArgs)
    : listStoredTimelineThreadWindowEventRows(db, windowArgs);

  if (
    boundRowsToSequenceWindow &&
    rows.length > 0 &&
    rows.every(
      (row) => row.itemId !== null && rowIdentifiesBufferedTextItem(row),
    ) &&
    new Set(rows.map((row) => scopedItemRefKey(storedEventRowItemRef(row))))
      .size === 1 &&
    !hasOtherStoredTimelineItemsInRange(db, {
      threadId: thread.id,
      sequenceStart: hintedSequenceStart,
      beforeSequence: sequenceStart,
      item: storedEventRowItemRef(rows[0]!),
    })
  ) {
    return selectStandardTimelineEventRows({
      ...query,
      knownBudgetFloor: { sequence: budgetFloor },
      knownGroupingContext: groupingContext,
      allowBoundedWindow: false,
    });
  }

  const initialTurnIds = boundRowsToSequenceWindow
    ? []
    : [
        ...listTimelineRootWindowTurnIds(db, windowArgs),
        ...rows.flatMap((row) => {
          const turnId = extractAcceptedTurnId(row, decode, groupingContext);

          return turnId === undefined ? [] : [turnId];
        }),
      ];

  const fetchedTurns = new Set<string>();
  const unstartedTurnIds = new Set<string>();
  const completedRootTurnIds = new Set<string>();
  let trimWindowStart: number | null = null;
  rows = measureThreadTimelineStage(profile, "group-context-turns", () => {
    let selectedRows = rows;

    for (;;) {
      const previousRowCount = selectedRows.length;

      const requestedTurnIds = [
        ...new Set([
          ...initialTurnIds,
          ...selectedRows.flatMap((row) =>
            row.turnId === null ? [] : [row.turnId],
          ),
          ...(boundRowsToSequenceWindow
            ? selectedRows.flatMap((row) => {
                const turnId = extractAcceptedTurnId(
                  row,
                  decode,
                  groupingContext,
                );

                return turnId === undefined ? [] : [turnId];
              })
            : []),
        ]),
      ].filter((turnId) => !fetchedTurns.has(turnId));

      if (!boundRowsToSequenceWindow && requestedTurnIds.length === 0) break;

      for (const turnId of requestedTurnIds) fetchedTurns.add(turnId);

      const turnIds = requestedTurnIds.filter(
        (turnId) =>
          rootCache === null ||
          loadCompletedRootProjection(db, rootCache, turnId, maxSeq) === null,
      );

      const lifecycleRows = boundRowsToSequenceWindow
        ? listStoredTimelineTurnEventRows(db, {
            ...windowArgs,
            sequenceStart: epochSequenceStart,
            beforeSequence: maxSeq + 1,
            turnIds,
            types: ["turn/started", "turn/completed"],
          })
        : [];

      if (boundRowsToSequenceWindow) {
        const startedTurnIds = new Set(
          lifecycleRows.flatMap((row) =>
            row.type === "turn/started" && row.turnId !== null
              ? [row.turnId]
              : [],
          ),
        );

        for (const turnId of turnIds) {
          if (!startedTurnIds.has(turnId)) unstartedTurnIds.add(turnId);
        }

        selectedRows = selectedRows.filter(
          (row) => row.turnId === null || !unstartedTurnIds.has(row.turnId),
        );
      }

      const completedTurns = new Set(
        boundRowsToSequenceWindow
          ? lifecycleRows.flatMap((row) =>
              row.type === "turn/completed" && row.turnId !== null
                ? [row.turnId]
                : [],
            )
          : turnIds,
      );

      for (const row of lifecycleRows) {
        if (
          row.type === "turn/started" &&
          row.turnId !== null &&
          row.parentToolCallId === null &&
          completedTurns.has(row.turnId)
        ) {
          completedRootTurnIds.add(row.turnId);
        }
      }

      if (boundRowsToSequenceWindow && completedRootTurnIds.size > 0) {
        if (budgetFloor !== undefined) {
          let candidateTrim: number | null = null;
          let canTrimAll = true;

          for (const turnId of completedRootTurnIds) {
            const startedRow = lifecycleRows.find(
              (row) =>
                row.type === "turn/started" &&
                row.turnId === turnId &&
                row.parentToolCallId === null,
            );

            const completedRow = lifecycleRows.find(
              (row) => row.type === "turn/completed" && row.turnId === turnId,
            );

            const hasNewer =
              completedRow !== undefined &&
              completedRow.sequence + 1 < beforeSequence &&
              (selectedRows.some(
                (row) => row.sequence > completedRow.sequence,
              ) ||
                hints.some((hint) => hint.sequence > completedRow.sequence));

            if (
              startedRow === undefined ||
              startedRow.sequence >= budgetFloor ||
              completedRow === undefined ||
              !hasNewer
            ) {
              canTrimAll = false;
              break;
            }

            const nextStart = completedRow.sequence + 1;

            if (candidateTrim === null || nextStart > candidateTrim) {
              candidateTrim = nextStart;
            }
          }

          if (
            canTrimAll &&
            candidateTrim !== null &&
            candidateTrim > sequenceStart
          ) {
            trimWindowStart = candidateTrim;
          }
        }

        return selectedRows;
      }

      selectedRows = mergeStoredEventRowsById([
        ...selectedRows,
        ...lifecycleRows,
        ...listStoredTimelineTurnEventRows(db, {
          ...windowArgs,
          excludedSequences: selectedRows.map((row) => row.sequence),
          sequenceStart: epochSequenceStart,
          beforeSequence: maxSeq + 1,
          turnIds: [...completedTurns],
        }),
      ]);

      if (boundRowsToSequenceWindow)
        selectedRows = ensureSequenceWindowWholeItemRows(db, {
          ...windowArgs,
          maxSequence: maxSeq,
          rows: selectedRows,
        });
      selectedRows = ensureTimelineWindowParentedRows(db, {
        deferDiagnosticPayloads,
        threadId: thread.id,
        rows: selectedRows,
        maxInlineOutputChars,
        excludeDiagnosticEvents,
        sequenceBounds: {
          sequenceStart:
            boundRowsToSequenceWindow && completedRootTurnIds.size === 0
              ? sequenceStart
              : epochSequenceStart,
          beforeSequence:
            boundRowsToSequenceWindow && completedRootTurnIds.size === 0
              ? beforeSequence
              : maxSeq + 1,
        },
      }).rows.filter(
        (row) =>
          row.sequence <= maxSeq &&
          (row.turnId === null || !unstartedTurnIds.has(row.turnId)),
      );

      if (turnIds.length === 0 && selectedRows.length === previousRowCount)
        break;
    }

    selectedRows = ensureTimelineWindowBackgroundTaskStateRows(db, {
      threadId: thread.id,
      rows: selectedRows,
      beforeSequence: maxSeq + 1,
    }).filter((row) => row.sequence <= maxSeq);

    if (page.kind === "latest")
      selectedRows = ensureLatestTimelineOpenBackgroundTaskStateRows(db, {
        threadId: thread.id,
        rows: selectedRows,
        beforeSequence: maxSeq + 1,
      }).filter((row) => row.sequence <= maxSeq);

    return selectedRows;
  });

  if (boundRowsToSequenceWindow && completedRootTurnIds.size > 0) {
    if (trimWindowStart !== null) {
      return selectStandardTimelineEventRows({
        ...query,
        knownBudgetFloor: {
          sequence: Math.max(
            budgetFloor ?? epochSequenceStart,
            trimWindowStart,
          ),
        },
        knownGroupingContext: groupingContext,
        allowBoundedWindow: true,
      });
    }

    return selectStandardTimelineEventRows({
      ...query,
      knownBudgetFloor: { sequence: budgetFloor },
      knownGroupingContext: groupingContext,
      allowBoundedWindow: false,
    });
  }

  const contextStart = rows.reduce(
    (start, row) => Math.min(start, row.sequence),
    sequenceStart,
  );

  const contextEnd = rows.reduce(
    (end, row) => Math.max(end, row.sequence),
    beforeSequence - 1,
  );

  const contextRows = measureThreadTimelineStage(
    profile,
    "group-context-requests",
    () =>
      listStoredEventRows(db, {
        threadId: thread.id,
        afterSequence: contextStart - 1,
        beforeSequence: contextEnd + 1,
        types: [
          "client/turn/requested",
          "client/turn/rejected",
          "turn/input/accepted",
          "turn/started",
          "turn/completed",
          "system/thread/interrupted",
        ],
      }),
  );

  const existingRequests = new Set(
    [...contextRows, ...rows].flatMap((row) =>
      row.type === "client/turn/requested"
        ? [tryReadClientTurnRequestedRequestId(row, decode)]
        : [],
    ),
  );

  const requestKeys = rows
    .filter((row) => row.type === "turn/input/accepted")
    .filter(
      (row) =>
        !existingRequests.has(parseAcceptedInputClientRequestId(row, decode)),
    )
    .map((row) => ({
      beforeSequence: row.sequence,
      threadId: thread.id,
      requestId: parseAcceptedInputClientRequestId(row, decode),
    }));

  const requestedRows = listStoredClientTurnRequestRowsByKeys(db, {
    keys: requestKeys,
  }).filter((row) => row.sequence <= maxSeq);

  const requestContext = [...contextRows, ...requestedRows, ...rows];

  const terminalRequestIds = new Set(
    requestContext.flatMap((row) =>
      row.type === "turn/input/accepted"
        ? [parseAcceptedInputClientRequestId(row, decode)]
        : row.type === "client/turn/rejected"
          ? [parseRejectedClientRequestId(row, decode)]
          : [],
    ),
  );

  const unresolvedRequests = requestContext.flatMap((row) => {
    if (row.type !== "client/turn/requested") return [];
    const id = tryReadClientTurnRequestedRequestId(row, decode);

    return id === null || terminalRequestIds.has(id) ? [] : [id];
  });

  const terminalContext =
    unresolvedRequests.length === 0
      ? []
      : [
          ...listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
            threadId: thread.id,
            afterSequence: contextStart - 1,
            clientRequestIds: unresolvedRequests,
          }),
          ...listStoredTurnRejectedRowsByClientRequestIds(db, {
            threadId: thread.id,
            afterSequence: contextStart - 1,
            clientRequestIds: unresolvedRequests,
          }),
        ].filter((row) => row.sequence <= maxSeq);

  const interruptionRows = listTimelineInterruptionRows(db, {
    threadId: thread.id,
    sequenceStart: epochSequenceStart,
    maxSeq,
  });

  const visibleSequences = new Set(
    [...contextRows, ...rows].map((row) => row.sequence),
  );

  const ownedSequenceStart = sequenceStart;

  const hasOlder =
    forceHasOlderRows ||
    (ownedSequenceStart > epochSequenceStart &&
      findTimelineWindowBudgetFloorSequence(db, {
        threadId: thread.id,
        sequenceStart: epochSequenceStart,
        beforeSequence: ownedSequenceStart,
        eventBudget: 0,
        excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
        excludeDiagnosticEvents,
      }) !== undefined);

  return {
    hints,
    selection: {
      boundRowsToSequenceWindow,
      fetchedTurnIds: new Set(
        [...fetchedTurns].filter((turnId) => !unstartedTurnIds.has(turnId)),
      ),
      headStateRows:
        page.kind === "latest"
          ? measureThreadTimelineStage(profile, "group-context-head", () =>
              listLatestTimelineHeadStateRows(db, thread.id, maxSeq + 1).filter(
                (row) =>
                  row.sequence <= maxSeq && !visibleSequences.has(row.sequence),
              ),
            )
          : [],
      contextOnlyInterruptionSequences: new Set(
        interruptionRows
          .filter((row) => !visibleSequences.has(row.sequence))
          .map((row) => row.sequence),
      ),
      orderingBoundarySequence: groupingContext.orderingBoundarySequence,
      ownedSequenceStart,
      ownedSequenceEnd: beforeSequence,
      knownHasOlderSegments: hasOlder ? true : null,
      paginationPage:
        contentCursor === undefined ? page : { ...page, segmentLimit: 1 },
      responsePageKind: page.kind,
      reusedRootTurnIds:
        rootCache === null ? undefined : [...rootCache.reused.keys()],
      rows: filterReusedRootRows(
        ensureTimelineWindowTurnStartedRows(db, {
          threadId: thread.id,
          rows: mergeStoredEventRowsById([
            ...interruptionRows,
            ...terminalContext,
            ...contextRows,
            ...requestedRows,
            ...rows,
          ]),
        }),
        rootCache,
        decode,
      ),
      strategy:
        !hasOlder && page.kind === "latest" ? "full" : "standard-window",
    },
  };
}

function byteLengthOfStoredEventRows(rows: readonly StoredEventRow[]): number {
  let byteLength = 0;

  for (const row of rows) {
    byteLength += Buffer.byteLength(row.data, "utf8");
  }

  return byteLength;
}

function summarizeTimelineWindow(
  rows: readonly StoredEventRow[],
  previous?: LatestTimelineProjectionMemo["window"],
): LatestTimelineProjectionMemo["window"] {
  if (previous && rows.length === 0) return previous;

  let bytes = previous?.bytes ?? 0;
  let completedItems = previous?.completedItems ?? 0;
  let terminalTurns = previous?.terminalTurns ?? 0;
  const deferredDiagnostics = new Set(previous?.deferredDiagnostics);

  for (const row of rows) {
    bytes += Buffer.byteLength(row.data, "utf8");

    if (row.type === "item/completed") completedItems++;

    if (row.type === "turn/completed") terminalTurns++;

    if (row.diagnosticPayloadDeferred === 1)
      deferredDiagnostics.add(row.sequence);
  }

  return { bytes, completedItems, terminalTurns, deferredDiagnostics };
}

function createThreadTimelineBuildProfileAccumulator(): ThreadTimelineBuildProfileAccumulator {
  return {
    compactedEventCount: 0,
    contextWindowEventDataBytes: 0,
    contextWindowEventRowCount: 0,
    decodedEventCount: 0,
    eventDataBytes: 0,
    eventRowCount: 0,
    projectedRowCount: 0,
    responseRowCount: 0,
    returnedSegmentCount: 0,
    selectionStrategy: "full",
    stageTimings: [],
  };
}

function measureThreadTimelineStage<TResult>(
  profile: ThreadTimelineBuildProfileAccumulator,
  stage: ThreadTimelineBuildProfileStage,
  fn: () => TResult,
): TResult {
  const startTime = performance.now();
  const nestedStart = profile.stageTimings.length;
  const result = fn();

  const nestedDuration = profile.stageTimings
    .slice(nestedStart)
    .reduce((sum, timing) => sum + timing.durationMs, 0);

  profile.stageTimings.push({
    durationMs: performance.now() - startTime - nestedDuration,
    stage,
  });

  return result;
}

function completeThreadTimelineBuildProfile(
  accumulator: ThreadTimelineBuildProfileAccumulator,
  options: BuildThreadTimelineOptions,
): ThreadTimelineBuildProfile {
  return {
    compactedEventCount: accumulator.compactedEventCount,
    contextWindowEventDataBytes: accumulator.contextWindowEventDataBytes,
    contextWindowEventRowCount: accumulator.contextWindowEventRowCount,
    decodedEventCount: accumulator.decodedEventCount,
    eventDataBytes: accumulator.eventDataBytes,
    eventRowCount: accumulator.eventRowCount,
    pageKind: options.page.kind,
    projectedRowCount: accumulator.projectedRowCount,
    responseRowCount: accumulator.responseRowCount,
    returnedSegmentCount: accumulator.returnedSegmentCount,
    segmentLimit: options.page.segmentLimit,
    selectionStrategy: accumulator.selectionStrategy,
    stageTimings: accumulator.stageTimings,
    totalDurationMs: roundDurationMs(
      accumulator.stageTimings.reduce(
        (total, timing) => total + timing.durationMs,
        0,
      ),
    ),
  };
}

interface TimelineWindowRetry {
  previous?: {
    rows: StoredEventRow[];
    raw: ThreadEventWithMeta[];
    compacted: ThreadEventWithMeta[];
  };
}

function buildThreadTimelineInternal(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadTimelineOptions,
  retry: TimelineWindowRetry,
): BuildThreadTimelineInternalResult {
  const startedAt = Date.now();
  const workspaceRoot = resolveThreadWorkspaceRoot(db, thread);

  const snapshot = resolveTimelineSnapshot(
    db,
    thread,
    options.page,
    timelineSurfaceKey(thread, options, workspaceRoot),
    options.maxSeq,
  );

  const rootCache: TimelineRootCacheContext | null =
    options.cacheCompletedRoots === true &&
    options.summaryOnly !== true &&
    options.maxInlineOutputChars !== null &&
    !options.includeDiagnosticOperations
      ? {
          identity: JSON.stringify([
            thread.id,
            snapshot.historyEpoch,
            snapshot.surface,
          ]),
          reused: new Map(),
          expandedBytes: 0,
          threadId: thread.id,
          status: snapshot.status,
          maxSeq: snapshot.maxSeq,
          includeDiagnosticOperations: options.includeDiagnosticOperations,
        }
      : null;

  const contentCursor = readTimelineContentCursor(options.page);
  const profile = createThreadTimelineBuildProfileAccumulator();
  const includeNestedRows = options.includeNestedRows ?? false;
  const includeDiagnosticOperations = options.includeDiagnosticOperations;

  const contextBoundarySeq = getLatestCompletedThreadContextClearSequence(db, {
    atOrBeforeSequence: snapshot.maxSeq,
    threadId: thread.id,
  });

  const historySequenceStart = options.includeClearedContextHistory
    ? 0
    : (contextBoundarySeq ?? 0);

  const selectRows = (knownBudgetFloor: TimelineBudgetFloor | null) =>
    selectStandardTimelineEventRows({
      db,
      thread,
      page: options.page,
      eventBudget: options.eventBudget,
      maxInlineOutputChars: options.maxInlineOutputChars,
      epochSequenceStart: historySequenceStart,
      excludeDiagnosticEvents: !includeDiagnosticOperations,
      maxSeq: snapshot.maxSeq,
      contentCursor,
      knownBudgetFloor,
      profile,
      allowBoundedWindow: true,
      rootCache,
    });

  const maxInlineOutputChars = options.maxInlineOutputChars;

  if (thread.status !== "active") {
    forgetLatestTimelineSelections(db, thread.id);
  }

  const memoArgs: LatestTimelineSelectionMemoArgs | null =
    options.page.kind === "latest" &&
    contentCursor === undefined &&
    maxInlineOutputChars !== null &&
    !includeDiagnosticOperations &&
    thread.status === "active"
      ? {
          rootCacheIdentity: rootCache?.identity,
          epochSequenceStart: historySequenceStart,
          eventBudget: options.eventBudget,
          excludeDiagnosticEvents: !includeDiagnosticOperations,
          maxInlineOutputChars,
          maxSeq: snapshot.maxSeq,
          page: options.page,
          threadId: thread.id,
        }
      : null;

  const selected = measureThreadTimelineStage(profile, "event-query", () => {
    if (memoArgs === null) {
      return { selection: selectRows(null).selection, lookup: null };
    }

    const lookup = measureThreadTimelineStage(
      profile,
      "selection-memo-lookup",
      () => lookupLatestTimelineSelection(db, memoArgs),
    );

    if (lookup.selection !== null) {
      const restored =
        rootCache === null ||
        (lookup.selection.reusedRootTurnIds ?? []).every(
          (turnId) =>
            loadCompletedRootProjection(
              db,
              rootCache,
              turnId,
              snapshot.maxSeq,
            ) !== null,
        );

      if (restored) return { selection: lookup.selection, lookup };
      rootCache?.reused.clear();

      if (rootCache !== null) rootCache.expandedBytes = 0;
      lookup.selection = null;
      lookup.projection = null;
      lookup.appendedRows = null;
    }

    const result = selectRows(lookup.budgetFloor);
    rememberLatestTimelineSelection(db, memoArgs, lookup, result);

    return { selection: result.selection, lookup };
  });

  const storedEventSelection = selected.selection;

  const eventSelection =
    options.maxInlineOutputChars === null
      ? {
          ...storedEventSelection,
          rows: hydrateRetainedEventOutputRows(db, storedEventSelection.rows),
        }
      : storedEventSelection;

  const rawEventRows = eventSelection.rows;
  const lookup = selected.lookup;
  const previousProjection = lookup?.projection;

  const windowSummary =
    previousProjection && lookup?.appendedRows
      ? summarizeTimelineWindow(lookup.appendedRows, previousProjection.window)
      : summarizeTimelineWindow(rawEventRows);

  profile.eventDataBytes = windowSummary.bytes;
  profile.eventRowCount = rawEventRows.length;
  profile.selectionStrategy = eventSelection.strategy;
  profile.eventRowCount += eventSelection.headStateRows.length;
  profile.eventDataBytes += byteLengthOfStoredEventRows(
    eventSelection.headStateRows,
  );

  const contextWindowUsageRows = measureThreadTimelineStage(
    profile,
    "context-window-query",
    () =>
      listContextWindowUsageRows(db, {
        sequenceStart: contextBoundarySeq ?? 0,
        beforeSequence: snapshot.maxSeq + 1,
        threadId: thread.id,
      }),
  );

  profile.contextWindowEventDataBytes = byteLengthOfStoredEventRows(
    contextWindowUsageRows,
  );
  profile.contextWindowEventRowCount = contextWindowUsageRows.length;

  const commonProjectionOptions = {
    completedTurnDisplay: options.completedTurnDisplay,
    includeDiagnosticOperations,
    isLatestPage: options.page.kind === "latest",
    providerDisplayName: options.providerDisplayName,
    planCommand: options.planCommand,
    threadStatus: snapshot.status,
    threadName: thread.title ?? thread.titleFallback ?? "",
    workspaceRoot,
  };

  const contextWindowEvents = measureThreadTimelineStage(
    profile,
    "context-window-json-decode",
    () =>
      contextWindowUsageRows.map((row) =>
        withRowMeta(row, decodeStoredEventRowCached(db, row)),
      ),
  );

  const acceptedClientRequestContext: AcceptedClientRequestContext = {
    acceptedClientRequestEvents: [],
    rejectedClientRequestEvents: [],
  };

  const projectionOptions = {
    ...commonProjectionOptions,
    includeNestedRows,
    providerId: thread.providerId,
  };

  const projectionKey = JSON.stringify([
    snapshot.surface,
    snapshot.status,
    options.planCommand ?? null,
    thread.providerId,
    eventSelection.orderingBoundarySequence,
    eventSelection.headStateRows.map((row) => [row.id, row.data]),
  ]);

  const decodeProjectionRows = (rows: readonly StoredEventRow[]) => {
    const events = measureThreadTimelineStage(
      profile,
      "event-json-decode",
      () =>
        rows.map((row) =>
          withRowMeta(row, decodeStoredEventRowCached(db, row)),
        ),
    );

    profile.decodedEventCount += events.length;

    return events;
  };

  let timeline: ReturnType<typeof buildThreadTimelineFromEvents> | undefined;
  let projection: LatestTimelineProjectionMemo | null = null;
  let outputPreviewEvents: ThreadEventWithMeta[] = [];

  if (
    previousProjection !== undefined &&
    previousProjection !== null &&
    previousProjection.key === projectionKey &&
    lookup !== null &&
    lookup.appendedRows !== null
  ) {
    const appendedEvents = decodeProjectionRows(lookup.appendedRows);

    const agentMessageDeltaCount =
      previousProjection.agentMessageDeltaCount +
      appendedEvents.filter(
        ({ event }) => event.type === "item/agentMessage/delta",
      ).length;

    const crossedSummaryCompactionThreshold =
      previousProjection.agentMessageDeltaCount <
        MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION &&
      agentMessageDeltaCount >= MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION;

    if (
      !crossedSummaryCompactionThreshold &&
      appendThreadTimelineProjectionCheckpoint(
        previousProjection.checkpoint,
        appendedEvents,
      )
    ) {
      profile.compactedEventCount = appendedEvents.length;
      timeline = measureThreadTimelineStage(
        profile,
        "thread-view-projection",
        () =>
          withTimelineProjectionDiagnostics(db, () =>
            materializeThreadTimelineProjectionCheckpoint(
              previousProjection.checkpoint,
              contextWindowEvents,
            ),
          ),
      );
      projection = {
        ...previousProjection,
        window: windowSummary,
        agentMessageDeltaCount,
        maxSeq: snapshot.maxSeq,
      };
      outputPreviewEvents = previousProjection.checkpoint.events;
    }
  }

  if (timeline === undefined) {
    const previous = retry.previous;

    const sameRows =
      previous !== undefined &&
      previous.rows.length === rawEventRows.length &&
      rawEventRows.every(
        (row, i) =>
          row.id === previous.rows[i]!.id &&
          row.data === previous.rows[i]!.data,
      );

    const decodedRawEvents = sameRows
      ? previous.raw
      : decodeProjectionRows(rawEventRows);

    const headStateEvents = decodeProjectionRows(eventSelection.headStateRows);

    const decodedEvents = sameRows
      ? previous.compacted
      : measureThreadTimelineStage(profile, "summary-compaction", () =>
          compactThreadTimelineSummaryEvents(decodedRawEvents),
        );

    retry.previous =
      eventSelection.knownHasOlderSegments &&
      profile.eventDataBytes <= THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT &&
      rawEventRows.length <= STORED_EVENT_DECODE_CACHE_MAX_ENTRIES
        ? {
            rows: rawEventRows,
            raw: decodedRawEvents,
            compacted: decodedEvents,
          }
        : undefined;

    profile.compactedEventCount = decodedEvents.length;

    const args = {
      acceptedClientRequestContext,
      contextWindowEvents,
      headStateEvents,
      events: decodedEvents,
      options: projectionOptions,
    };

    const built = measureThreadTimelineStage(
      profile,
      "thread-view-projection",
      () => {
        if (memoArgs === null) {
          return {
            timeline: withTimelineProjectionDiagnostics(db, () =>
              buildThreadTimelineFromEvents(args),
            ),
            projection: null,
          };
        }

        const checkpoint = createThreadTimelineProjectionCheckpoint(args);

        const nextProjection: LatestTimelineProjectionMemo = {
          window: windowSummary,
          agentMessageDeltaCount: decodedRawEvents.filter(
            ({ event }) => event.type === "item/agentMessage/delta",
          ).length,
          checkpoint,
          key: projectionKey,
          maxSeq: snapshot.maxSeq,
        };

        return {
          timeline: withTimelineProjectionDiagnostics(db, () =>
            materializeThreadTimelineProjectionCheckpoint(
              checkpoint,
              contextWindowEvents,
            ),
          ),
          projection: nextProjection,
        };
      },
    );

    timeline = built.timeline;
    projection = built.projection;
    outputPreviewEvents = decodedRawEvents;
  }

  if (memoArgs !== null && projection !== null) {
    rememberLatestTimelineProjection(db, memoArgs, projection);
  }

  const previewEvents =
    windowSummary.completedItems === 0 ? [] : outputPreviewEvents;

  const projectedTimelineRows = applyRetainedOutputPreviews(
    orderTimelineRowsUsingContext(
      mergeRootProjectionRows(timeline.rows, rootCache).filter(
        (row) =>
          !(
            row.kind === "system" &&
            row.systemKind === "operation" &&
            row.operationKind === "thread-interrupted" &&
            eventSelection.contextOnlyInterruptionSequences.has(
              row.sourceSeqStart,
            )
          ),
      ),
      eventSelection.orderingBoundarySequence,
    ),
    previewEvents,
    "available",
  );

  const expiresAt = earliestTimelineRetentionDeadline(
    previewEvents,
    rootCache,
    startedAt,
  );

  const { deferredDiagnostics } = windowSummary;

  const readDiagnosticDetail = (sequence: number): string | null => {
    const stored = listStoredEventRowsInSequenceRange(db, {
      threadId: thread.id,
      afterSequence: sequence - 1,
      throughSequence: sequence,
      limit: 1,
      maxInlineOutputChars: null,
    })[0];

    if (stored === undefined) return null;
    profile.eventDataBytes += Buffer.byteLength(stored.data);
    const event = parseStoredEvent(stored);

    return event.type === "provider/unhandled"
      ? buildProviderUnhandledDetail(event)
      : null;
  };

  const isDeferredDiagnostic = (row: TimelineRow): boolean =>
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "provider-unhandled" &&
    deferredDiagnostics.has(row.sourceSeqStart);

  const mapTimelineRowTree = (
    rows: readonly TimelineRow[],
    mapRow: (row: TimelineRow) => TimelineRow,
  ): TimelineRow[] => {
    let changed = false;

    const mapped = rows.map((row) => {
      let updated: TimelineRow;

      if (row.kind === "turn" && row.children !== null) {
        const children = mapTimelineRowTree(row.children, mapRow);
        updated = children === row.children ? row : { ...row, children };
      } else if (
        row.kind === "work" &&
        row.workKind === "delegation" &&
        row.childRows !== null
      ) {
        const childRows = mapTimelineRowTree(row.childRows, mapRow);
        updated = childRows === row.childRows ? row : { ...row, childRows };
      } else {
        updated = mapRow(row);
      }

      if (updated !== row) changed = true;

      return updated;
    });

    return changed ? mapped : (rows as TimelineRow[]);
  };

  const settledTimelineRows =
    (options.deferContent ?? false)
      ? deferSettledTimelineContent(projectedTimelineRows)
      : projectedTimelineRows;

  const pageableTimelineRows =
    deferredDiagnostics.size === 0
      ? settledTimelineRows
      : mapTimelineRowTree(settledTimelineRows, (row) => {
          if (row.kind !== "system" || !isDeferredDiagnostic(row)) return row;
          let detail: string | null | undefined;

          return {
            ...row,
            get detail() {
              if (detail === undefined) {
                detail = readDiagnosticDetail(row.sourceSeqStart);
              }

              return detail;
            },
          };
        });

  const completedRootProjections =
    rootCache === null || windowSummary.terminalTurns === 0
      ? []
      : collectCompletedRootProjections(
          db,
          rootCache,
          pageableTimelineRows,
          outputPreviewEvents,
          eventSelection.fetchedTurnIds,
          expiresAt,
          timeline,
        );

  profile.projectedRowCount = projectedTimelineRows.length;

  const paginatedTimeline = measureThreadTimelineStage(
    profile,
    "pagination-segmentation",
    () =>
      paginateTimelineRows({
        boundRowsToSequenceWindow: eventSelection.boundRowsToSequenceWindow,
        contentCursor,
        deferLeafByteMeasurement: deferredDiagnostics.size > 0,
        maxLeaves: Math.max(1, options.eventBudget),
        maxBytes:
          options.responseByteBudget ?? THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
        ownedSequenceStart: eventSelection.ownedSequenceStart,
        ownedSequenceEnd: eventSelection.ownedSequenceEnd,
        knownHasOlderSegments: eventSelection.knownHasOlderSegments,
        page: eventSelection.paginationPage,
        rows: pageableTimelineRows,
      }),
  );

  profile.responseRowCount = paginatedTimeline.rows.length;
  profile.returnedSegmentCount = paginatedTimeline.returnedSegmentCount;

  const materializeDiagnostics = (rows: TimelineRow[]) =>
    deferredDiagnostics.size === 0
      ? rows
      : mapTimelineRowTree(rows, (row) =>
          isDeferredDiagnostic(row) ? { ...row } : row,
        );

  const response: ThreadTimelineResponse = {
    maxSeq: snapshot.maxSeq,
    rows: options.summaryOnly
      ? []
      : materializeDiagnostics(paginatedTimeline.rows),
    contextBoundarySeq,
    completedTurnDisplay: options.completedTurnDisplay,
    activePromptMode:
      options.page.kind === "latest" ? timeline.activePromptMode : null,
    activeThinking:
      options.page.kind === "latest" ? timeline.activeThinking : null,
    activeWorkflows:
      options.page.kind === "latest" ? timeline.activeWorkflows : [],
    activeBackgroundCommands:
      options.page.kind === "latest" ? timeline.activeBackgroundCommands : [],
    pendingTodos: timeline.pendingTodos,
    goal: timeline.goal,
    providerCommands: timeline.providerCommands,
    sessionOptions: timeline.sessionOptions,
    modelFallback:
      options.page.kind === "latest" ? timeline.modelFallback : null,
    contextWindowUsage:
      options.page.kind === "latest" && timeline.contextWindowUsage
        ? withCompactionOffer(db, {
            enabled: options.compactionOfferEnabled,
            sequenceStart: contextBoundarySeq ?? 0,
            threadId: thread.id,
            usage: timeline.contextWindowUsage,
          })
        : undefined,
    timelinePage: {
      kind: eventSelection.responsePageKind,
      segmentLimit: options.page.segmentLimit,
      returnedSegmentCount: paginatedTimeline.returnedSegmentCount,
      hasOlderRows: paginatedTimeline.hasOlderRows,
      olderCursor: bindTimelineCursor(
        paginatedTimeline.olderCursor,
        snapshot,
        paginatedTimeline.contentCursor,
        eventSelection.boundRowsToSequenceWindow,
      ),
      historySnapshot: timelineSnapshotKey(snapshot),
      olderRowsSourceSeqEnd: paginatedTimeline.olderRowsSourceSeqEnd,
      olderRowUpdates:
        options.summaryOnly || paginatedTimeline.olderRowUpdates === undefined
          ? undefined
          : materializeDiagnostics(paginatedTimeline.olderRowUpdates),
      contentPage: paginatedTimeline.contentPage,
    },
  };

  return {
    completedRootProjections,
    expiresAt,
    response,
    profile: completeThreadTimelineBuildProfile(profile, options),
  };
}

export function buildThreadTimelineWithProfile(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadTimelineOptions,
): BuildThreadTimelineInternalResult {
  return runEventLoopWorkSync(`timeline-build ${thread.id}`, () =>
    db.transaction(() => {
      const retry: TimelineWindowRetry = {};
      const result = buildThreadTimelineInternal(db, thread, options, retry);

      if (options.summaryOnly) return result;

      for (
        let skipped = 0;
        skipped < MAX_EMPTY_TIMELINE_WINDOWS;
        skipped += 1
      ) {
        const cursor = result.response.timelinePage.olderCursor;

        if (result.response.rows.length > 0 || cursor === null) break;

        const older = buildThreadTimelineInternal(
          db,
          thread,
          {
            ...options,
            page: {
              kind: "older",
              beforeCursor: cursor,
              segmentLimit: options.page.segmentLimit,
            },
          },
          retry,
        );

        result.completedRootProjections.push(...older.completedRootProjections);

        if (older.expiresAt !== null)
          result.expiresAt = Math.min(
            result.expiresAt ?? Infinity,
            older.expiresAt,
          );
        result.response.rows = older.response.rows;
        result.response.timelinePage = {
          ...older.response.timelinePage,
          kind: options.page.kind,
        };
        result.profile.eventRowCount += older.profile.eventRowCount;
        result.profile.eventDataBytes += older.profile.eventDataBytes;
        result.profile.decodedEventCount += older.profile.decodedEventCount;
        result.profile.compactedEventCount += older.profile.compactedEventCount;
        result.profile.contextWindowEventRowCount +=
          older.profile.contextWindowEventRowCount;
        result.profile.contextWindowEventDataBytes +=
          older.profile.contextWindowEventDataBytes;
        result.profile.projectedRowCount += older.profile.projectedRowCount;
        result.profile.responseRowCount = older.profile.responseRowCount;
        result.profile.returnedSegmentCount =
          older.profile.returnedSegmentCount;
        result.profile.stageTimings.push(...older.profile.stageTimings);
        result.profile.totalDurationMs = roundDurationMs(
          result.profile.totalDurationMs + older.profile.totalDurationMs,
        );
      }

      return result;
    }),
  );
}

interface BuildThreadConversationOutlineOptions {
  completedTurnDisplay: CompletedTurnDisplay;
  includeClearedContextHistory: boolean;
  maxSeq: number;
  providerDisplayName?: string;
}

const CONVERSATION_OUTLINE_PREVIEW_MAX_LENGTH = 200;

const CONVERSATION_OUTLINE_PROJECTION_VERSION = 5;

function toConversationOutlinePreview(
  row: TimelineConversationRow,
): Pick<ThreadConversationOutlineItem, "preview" | "mentions"> {
  const { text } = row;
  let prefixLength = CONVERSATION_OUTLINE_PREVIEW_MAX_LENGTH * 2;

  while (true) {
    const prefix =
      prefixLength >= text.length ? text : sliceUtf16Head(text, prefixLength);

    const trimmed = prefix.trimStart();
    const normalized = trimmed.replace(/\s+/g, " ").trimEnd();

    if (
      normalized.length >= CONVERSATION_OUTLINE_PREVIEW_MAX_LENGTH ||
      prefixLength >= text.length
    ) {
      const preview = sliceUtf16Head(
        normalized,
        CONVERSATION_OUTLINE_PREVIEW_MAX_LENGTH,
      ).trimEnd();

      if (row.role !== "user" || row.mentions.length === 0) {
        return { preview };
      }

      const leading = prefix.length - trimmed.length;
      const mentions: PromptTextMention[] = [];

      const normalizedOffset = (offset: number) =>
        trimmed.slice(0, offset - leading).replace(/\s+/g, " ").length;

      for (const mention of row.mentions) {
        if (mention.start < leading || mention.end > prefix.length) continue;
        const start = normalizedOffset(mention.start);
        const end = normalizedOffset(mention.end);

        if (start < end && end <= preview.length) {
          mentions.push({ ...mention, start, end });
        }
      }

      return mentions.length === 0 ? { preview } : { preview, mentions };
    }

    prefixLength *= 2;
  }
}

function toConversationOutlineAttachmentSummary(
  attachments: TimelineConversationAttachments | null,
): ThreadConversationOutlineAttachmentSummary | null {
  if (!attachments) {
    return null;
  }

  const imageCount = attachments.webImages + attachments.localImages;
  const fileCount = attachments.localFiles;

  if (imageCount === 0 && fileCount === 0) {
    return null;
  }

  return { imageCount, fileCount };
}

interface BuildThreadConversationRowsOptions extends BuildThreadConversationOutlineOptions {
  includeNestedRows: boolean;
}

function collectConversationRows(
  rows: readonly TimelineRow[],
  conversationRows: TimelineConversationRow[],
): void {
  for (const row of rows) {
    if (row.kind === "conversation") {
      conversationRows.push(row);
    } else if (row.kind === "turn" && row.children !== null) {
      collectConversationRows(row.children, conversationRows);
    }
  }
}

export function resolveConversationHistorySequenceStart(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
): number {
  if (options.includeClearedContextHistory) return 0;

  return (
    getLatestCompletedThreadContextClearSequence(db, {
      atOrBeforeSequence: options.maxSeq,
      threadId: thread.id,
    }) ?? 0
  );
}

function buildThreadConversationRows(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationRowsOptions,
): TimelineConversationRow[] {
  return runEventLoopWorkSync(`conversation-rows ${thread.id}`, () => {
    const rawEventRows = listStoredConversationOutlineEventRows(db, {
      beforeSequence: options.maxSeq + 1,
      sequenceStart: resolveConversationHistorySequenceStart(
        db,
        thread,
        options,
      ),
      threadId: thread.id,
    });

    const decodedRawEvents = rawEventRows.map((row) =>
      withRowMeta(row, decodeStoredEventRowCached(db, row)),
    );

    const decodedEvents = compactThreadTimelineSummaryEvents(decodedRawEvents);

    const clientRequestContextRows = selectClientRequestContextRows(db, {
      beforeSequence: options.maxSeq + 1,
      rows: rawEventRows,
      threadId: thread.id,
    });

    const acceptedClientRequestContext: AcceptedClientRequestContext = {
      acceptedClientRequestEvents: clientRequestContextRows.acceptedRows.map(
        (row) => withRowMeta(row, decodeStoredEventRowCached(db, row)),
      ),
      rejectedClientRequestEvents: clientRequestContextRows.rejectedRows.map(
        (row) => withRowMeta(row, decodeStoredEventRowCached(db, row)),
      ),
    };

    const timeline = withTimelineProjectionDiagnostics(db, () =>
      buildThreadTimelineFromEvents({
        acceptedClientRequestContext,
        contextWindowEvents: [],
        events: decodedEvents,
        options: {
          completedTurnDisplay: options.completedTurnDisplay,
          includeNestedRows: options.includeNestedRows,
          includeDiagnosticOperations: false,
          isLatestPage: true,
          providerDisplayName: options.providerDisplayName,
          providerId: thread.providerId,
          threadName: thread.title ?? thread.titleFallback ?? "",
          threadStatus: thread.status,
          workspaceRoot: resolveThreadWorkspaceRoot(db, thread),
        },
      }),
    );

    const conversationRows: TimelineConversationRow[] = [];
    collectConversationRows(timeline.rows, conversationRows);

    return conversationRows;
  });
}

function selectThreadConversationOutline(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
  sequenceStart: number,
  precedingAgentMessageDeltaCount: number,
  rootProjection: { summaryCompactionEnabled: boolean } | null,
  ranges?: ConversationOutlineSequenceRange[],
): ConversationOutlineSelection {
  const selectRows =
    rootProjection === null
      ? listStoredConversationOutlineEventRows
      : listStoredRootConversationOutlineEventRows;

  const rawEventRows = (
    ranges === undefined
      ? selectRows(db, {
          beforeSequence: options.maxSeq + 1,
          sequenceStart,
          threadId: thread.id,
        })
      : ranges.flatMap((range) =>
          selectRows(db, {
            beforeSequence: Math.min(range.end, options.maxSeq + 1),
            sequenceStart: range.start,
            threadId: thread.id,
          }),
        )
  )
    .sort((left, right) => left.sequence - right.sequence)
    .filter(
      (row, index, rows) =>
        index === 0 || row.sequence !== rows[index - 1]!.sequence,
    );

  const decodedRawEvents = rawEventRows.map((row) =>
    toThreadEventWithMeta(row),
  );

  const decodedEvents = compactThreadTimelineSummaryEvents(
    decodedRawEvents,
    rootProjection === null
      ? precedingAgentMessageDeltaCount
      : rootProjection.summaryCompactionEnabled
        ? MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION
        : 0,
  );

  const clientRequestContextRows = selectClientRequestContextRows(db, {
    beforeSequence: options.maxSeq + 1,
    rows: rawEventRows,
    threadId: thread.id,
  });

  const acceptedClientRequestContext: AcceptedClientRequestContext = {
    acceptedClientRequestEvents: clientRequestContextRows.acceptedRows.map(
      (row) => toThreadEventWithMeta(row),
    ),
    rejectedClientRequestEvents: clientRequestContextRows.rejectedRows.map(
      (row) => toThreadEventWithMeta(row),
    ),
  };

  let checkpoint: ReturnType<
    typeof createThreadTimelineProjectionCheckpoint
  > | null = null;

  const resolveCheckpoint = () => {
    checkpoint ??= createThreadTimelineProjectionCheckpoint({
      acceptedClientRequestContext,
      contextWindowEvents: [],
      events: decodedEvents,
      options: {
        completedTurnDisplay: options.completedTurnDisplay,
        includeNestedRows: false,
        includeDiagnosticOperations: false,
        isLatestPage: true,
        providerDisplayName: options.providerDisplayName,
        providerId: thread.providerId,
        threadName: thread.title ?? thread.titleFallback ?? "",
        threadStatus: thread.status,
        workspaceRoot: resolveThreadWorkspaceRoot(db, thread),
      },
    });

    return checkpoint;
  };

  return {
    events: decodedRawEvents,
    delegationTurnLinks: () => {
      const state = resolveCheckpoint().projection.state;

      const links = [...state.delegationParentToolCallIdsByTurnId].map(
        ([turnId, callId]) => ({
          turnId,
          parentTurnId: state.delegationTurnIdsByCallId.get(callId),
        }),
      );

      for (const message of state.messages) {
        if (
          message.scope.kind !== "turn" ||
          !("parentToolCallId" in message) ||
          !message.parentToolCallId
        )
          continue;
        links.push({
          turnId: message.scope.turnId,
          parentTurnId: state.delegationTurnIdsByCallId.get(
            message.parentToolCallId,
          ),
        });
      }

      return links.flatMap(({ turnId, parentTurnId }) =>
        parentTurnId === undefined ? [] : [{ turnId, parentTurnId }],
      );
    },
    pendingDelegationLinks: () =>
      [
        ...resolveCheckpoint().projection.state
          .pendingDelegationTurnLinksByProviderThreadId,
      ].flatMap(([providerThreadId, links]) =>
        links.map(({ callId }) => ({ providerThreadId, callId })),
      ),
    project: () => {
      const timeline = withTimelineProjectionDiagnostics(db, () =>
        materializeThreadTimelineProjectionCheckpoint(resolveCheckpoint(), []),
      );

      const items: ReturnType<ConversationOutlineSelection["project"]> = [];

      for (const row of timeline.rows) {
        if (row.kind !== "conversation") continue;

        if (row.role === "user" && !isHumanThreadInput(row)) continue;

        items.push({
          turnId: row.turnId,
          sourceSeqStart: row.sourceSeqStart,
          sourceSeqEnd: row.sourceSeqEnd,
          item: {
            id: row.id,
            role: row.role,
            ...toConversationOutlinePreview(row),
            attachmentSummary: toConversationOutlineAttachmentSummary(
              row.attachments,
            ),
          },
        });
      }

      return items;
    },
  };
}

function sharedThreadConversationRows(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
): TimelineConversationRow[] {
  const visibleOptions = {
    ...options,
    completedTurnDisplay: "flat" as const,
    includeClearedContextHistory: false,
  };

  const sourceEvents = new Map(
    listStoredRootConversationOutlineEventRows(db, {
      threadId: thread.id,
      sequenceStart: resolveConversationHistorySequenceStart(
        db,
        thread,
        visibleOptions,
      ),
      beforeSequence: options.maxSeq + 1,
    }).map((row) => [row.sequence, row]),
  );

  return buildThreadConversationRows(db, thread, {
    ...visibleOptions,
    includeNestedRows: false,
  }).filter((row) => {
    const source = sourceEvents.get(row.messageSeq);

    if (row.role === "user")
      return (
        source?.type === "client/turn/requested" &&
        isHumanThreadInput(row) &&
        row.turnRequest.status === "accepted"
      );

    return (
      row.status === "completed" &&
      source?.type === "item/completed" &&
      source.itemKind === "agentMessage"
    );
  });
}

export function readSharedThreadConversationRows(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
) {
  return redactThreadHistory(
    db,
    thread.id,
    sharedThreadConversationRows(db, thread, options).map((row) => ({
      seq: row.messageSeq,
      role: row.role,
      text: row.text,
      createdAt: row.createdAt,
    })),
  );
}

export function sharedThreadCommentAnchorExists(
  db: DbConnection,
  thread: Thread,
  anchor: string,
): boolean {
  if (!/^seq:(0|[1-9]\d*)$/.test(anchor)) return false;
  const seq = Number(anchor.slice(4));

  if (!Number.isSafeInteger(seq)) return false;

  return readSharedThreadConversationRows(db, thread, {
    completedTurnDisplay: "flat",
    includeClearedContextHistory: false,
    maxSeq: getLatestThreadSequence(db, { threadId: thread.id }),
  }).some((row) => row.seq === seq);
}

export function buildSharedThreadConversationPage(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions & {
    afterSeq: number;
    limit: number;
  },
): ThreadConversationResponse {
  const rows = readSharedThreadConversationRows(db, thread, options)
    .filter((row) => row.seq > options.afterSeq && row.seq <= options.maxSeq)
    .sort((left, right) => left.seq - right.seq);

  const selected = rows.slice(0, options.limit);
  const hasMore = rows.length > selected.length;

  return redactThreadHistory(db, thread.id, {
    rows: selected.map((row) => ({
      seq: row.seq,
      role: row.role,
      text: row.text,
    })),
    hasMore,
    nextAfterSeq: hasMore ? (selected.at(-1)?.seq ?? null) : null,
    maxSeq: options.maxSeq,
  });
}

export function sharedThreadAttachmentPaths(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
): Set<string> {
  return new Set(
    sharedThreadConversationRows(db, thread, options)
      .filter((row) => row.role === "user")
      .flatMap((row) => [
        ...(row.attachments?.localImagePaths ?? []),
        ...(row.attachments?.localFilePaths ?? []),
      ]),
  );
}

const CONTINUATION_IDLE_MS = 5_000;

const MAX_CONTINUATION_ROWS = 4096;

const MAX_CONTINUATION_TEXT_CHARS = 1_000_000;

type ConversationPageRow = Pick<
  TimelineConversationRow,
  "messageSeq" | "role" | "text"
>;

const conversationContinuations = new WeakMap<
  DbConnection,
  {
    key: string;
    offset: number;
    rows: ConversationPageRow[];
    expiry: NodeJS.Timeout;
  }
>();

export function threadConversationPageIdentity(
  db: DbConnection,
  thread: Thread & { ownerUserId: string },
  options: BuildThreadConversationOutlineOptions,
): string {
  return JSON.stringify([
    thread.id,
    thread.ownerUserId,
    thread.environmentId,
    resolveThreadWorkspaceRoot(db, thread),
    getThreadHistoryState(db, thread.id),
    buildThreadConversationOutlineProjectionKey(
      thread,
      options.maxSeq,
      options,
    ),
  ]);
}

export function buildThreadConversationPage(
  db: DbConnection,
  thread: Thread & { ownerUserId: string },
  options: BuildThreadConversationOutlineOptions & {
    afterSeq: number;
    limit: number;
  },
): ThreadConversationResponse {
  const key =
    db.$client.readonly && db.$client.inTransaction
      ? threadConversationPageIdentity(db, thread, options)
      : null;

  const previous = conversationContinuations.get(db);

  if (previous) {
    clearTimeout(previous.expiry);
    conversationContinuations.delete(db);
  }

  const resumed =
    previous?.key === key &&
    previous.rows[previous.offset - 1]?.messageSeq === options.afterSeq &&
    previous.rows[previous.offset]!.messageSeq > options.afterSeq
      ? previous
      : undefined;

  const rows =
    resumed?.rows ??
    buildThreadConversationRows(db, thread, {
      ...options,
      includeNestedRows: true,
    })
      .filter(
        (row) =>
          row.messageSeq > options.afterSeq && row.messageSeq <= options.maxSeq,
      )
      .sort((left, right) => left.messageSeq - right.messageSeq);

  const start = resumed?.offset ?? 0;
  const offset = start + options.limit;
  const selected = rows.slice(start, offset);
  const hasMore = offset < rows.length;

  if (hasMore && key !== null) {
    const compact =
      resumed?.rows ??
      (rows.length <= MAX_CONTINUATION_ROWS &&
      rows.reduce((size, row) => size + row.text.length, key.length) <=
        MAX_CONTINUATION_TEXT_CHARS
        ? rows.map(({ messageSeq, role, text }) => ({ messageSeq, role, text }))
        : null);

    if (compact !== null) {
      const expiry = setTimeout(
        () => conversationContinuations.delete(db),
        CONTINUATION_IDLE_MS,
      );

      expiry.unref();
      conversationContinuations.set(db, { key, offset, rows: compact, expiry });
    }
  }

  return {
    rows: selected.map((row) => ({
      seq: row.messageSeq,
      role: row.role,
      text: row.text,
    })),
    hasMore,
    nextAfterSeq: hasMore ? (selected.at(-1)?.messageSeq ?? null) : null,
    maxSeq: options.maxSeq,
  };
}

interface GetThreadMessageOptions extends BuildThreadConversationOutlineOptions {
  seq: number;
  before: number;
  after: number;
}

export function getThreadMessage(
  db: DbConnection,
  thread: Thread,
  options: GetThreadMessageOptions,
): ThreadMessageResponse {
  const rows = buildThreadConversationRows(db, thread, {
    ...options,
    includeNestedRows: true,
  });

  const index = rows.findIndex((row) => row.messageSeq === options.seq);
  const message = rows[index];

  if (message === undefined) {
    throw new ApiError(
      404,
      "message_not_found",
      `Thread ${thread.id} has no message ${options.seq}; an edit may have removed it or a context clear hidden it`,
    );
  }

  return {
    message,
    before: rows.slice(Math.max(0, index - options.before), index),
    after: rows.slice(index + 1, index + 1 + options.after),
  };
}

export function buildThreadConversationOutlineProjectionKey(
  thread: Thread,
  outlineSequence: number,
  options: BuildThreadConversationOutlineOptions,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        CONVERSATION_OUTLINE_PROJECTION_VERSION,
        outlineSequence,
        thread.providerId,
        options.providerDisplayName ?? null,
        thread.status,
        thread.title,
        thread.titleFallback,
        options.completedTurnDisplay,
        options.includeClearedContextHistory,
      ]),
    )
    .digest("hex");
}

export function buildConversationOutlineCheckpointKey(
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
): string {
  return JSON.stringify([
    CONVERSATION_OUTLINE_PROJECTION_VERSION,
    thread.providerId,
    options.providerDisplayName ?? null,
    options.completedTurnDisplay,
    options.includeClearedContextHistory,
  ]);
}

export function loadThreadConversationOutline(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
): ThreadConversationOutlineResponse {
  return runEventLoopWorkSync(`conversation-outline ${thread.id}`, () => {
    const historySequenceStart = resolveConversationHistorySequenceStart(
      db,
      thread,
      options,
    );

    const { orderingBoundarySequence } = getTimelineGroupingContext(db, {
      maxSeq: options.maxSeq,
      sequenceStart: historySequenceStart,
      threadId: thread.id,
    });

    return {
      items: projectConversationOutlineIncrementally({
        db,
        threadId: thread.id,
        key: buildConversationOutlineCheckpointKey(thread, options),
        threadStatus: thread.status,
        maxSeq: options.maxSeq,
        historySequenceStart,
        orderingBoundarySequence,
        resolveProjectionState: (classificationSequenceStart, previous) => {
          const state = getStoredConversationOutlineProjectionState(db, {
            threadId: thread.id,
            sequenceStart: historySequenceStart,
            classificationSequenceStart,
            summaryCompactionDeltaThreshold:
              MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION,
          });

          return {
            includeNestedEvents:
              orderingBoundarySequence !== null ||
              previous?.includeNestedEvents === true ||
              state.includeNestedEvents,
            summaryCompactionEnabled: state.summaryCompactionEnabled,
          };
        },
        select: (
          sequenceStart,
          precedingAgentMessageDeltaCount,
          state,
          ranges,
        ) =>
          selectThreadConversationOutline(
            db,
            thread,
            options,
            sequenceStart,
            precedingAgentMessageDeltaCount,
            state.includeNestedEvents
              ? null
              : { summaryCompactionEnabled: state.summaryCompactionEnabled },
            ranges,
          ),
      }),
      maxSeq: options.maxSeq,
    };
  });
}

function collectTimelineItemRows(
  rows: readonly TimelineRow[],
  itemId: string,
  matches: Map<string, TimelineRow>,
): void {
  for (const row of rows) {
    if (timelineRowItemId(row) === itemId) {
      if (!matches.has(row.id)) {
        matches.set(row.id, row);
      }

      continue;
    }

    const nested =
      row.kind === "turn"
        ? row.children
        : row.kind === "work" && row.workKind === "delegation"
          ? row.childRows
          : null;

    if (nested !== null) {
      collectTimelineItemRows(nested, itemId, matches);
    }
  }
}

function scopeTimelineTurnDetailsRows(
  rows: TimelineRow[],
  options: BuildTimelineTurnSummaryDetailsOptions,
): TimelineRow[] | null {
  const shorten = (nested: TimelineRow[]) =>
    previewTimelineRowOutputs(
      options.deferContent ? deferSettledTimelineContent(nested) : nested,
    );

  if (options.itemId === null) {
    return shorten(rows);
  }

  const matches = new Map<string, TimelineRow>();
  collectTimelineItemRows(rows, options.itemId, matches);
  const matched = [...matches.values()];

  const delegation = matched.find(
    (row) => row.kind === "work" && row.workKind === "delegation",
  );

  if (
    delegation?.kind === "work" &&
    delegation.workKind === "delegation" &&
    delegation.childRows !== null
  ) {
    return [{ ...delegation, childRows: shorten(delegation.childRows) }];
  }

  return matched.length === 0 ? null : matched;
}

interface TimelineTurnDetailsReadRange {
  leafItemId?: string;
  delegatedTurnIds: readonly string[];
  sequenceEnd: number;
  sequenceStart: number;
}

function listTimelineDelegatedTurnChain(
  db: DbConnection,
  thread: Thread,
  options: BuildTimelineTurnSummaryDetailsOptions,
  itemTurnId: string,
): string[] | null {
  const chain = new Set<string>();
  let turnId = itemTurnId;

  while (turnId !== options.turnId) {
    if (chain.has(turnId)) {
      return null;
    }

    chain.add(turnId);

    const [started] = listStoredTurnStartedRowsByTurnIdsUpToSequence(db, {
      sequenceCutoff: options.sourceSeqEnd,
      threadId: thread.id,
      turnIds: [turnId],
    });

    const parentToolCallId =
      started === undefined
        ? undefined
        : getStoredEventParentToolCallId(started);

    if (started === undefined || parentToolCallId === undefined) {
      return null;
    }

    const parentTurnId = findStoredItemTurnIdInRange(db, {
      itemId: parentToolCallId,
      sequenceEnd: started.sequence,
      sequenceStart: options.sourceSeqStart,
      threadId: thread.id,
    });

    if (parentTurnId === null) {
      return null;
    }

    turnId = parentTurnId;
  }

  return [...chain];
}

function findTimelineTurnDetailsItemRange(
  db: DbConnection,
  thread: Thread,
  options: BuildTimelineTurnSummaryDetailsOptions & { itemId: string },
): TimelineTurnDetailsReadRange | null {
  let delegatedTurnIds: string[] = [];

  let range = getStoredItemTreeSequenceRange(db, {
    itemId: options.itemId,
    threadId: thread.id,
    turnId: options.turnId,
  });

  if (range === null) {
    const itemTurnId = findStoredItemTurnIdInRange(db, {
      itemId: options.itemId,
      sequenceEnd: options.sourceSeqEnd,
      sequenceStart: options.sourceSeqStart,
      threadId: thread.id,
    });

    if (itemTurnId === null) return null;

    const chain = listTimelineDelegatedTurnChain(
      db,
      thread,
      options,
      itemTurnId,
    );

    if (chain === null) return null;

    delegatedTurnIds = chain;
    range = getStoredItemTreeSequenceRange(db, {
      itemId: options.itemId,
      threadId: thread.id,
      turnId: itemTurnId,
    });

    if (range === null) return null;
  }

  const canContinueAcrossTurns =
    !range.settled &&
    range.startedKind !== null &&
    CROSS_TURN_TOOL_ITEM_KINDS.has(range.startedKind);

  return {
    delegatedTurnIds,
    leafItemId: range.hasDescendants ? undefined : options.itemId,
    sequenceEnd: canContinueAcrossTurns
      ? Math.max(range.last, options.sourceSeqEnd)
      : range.last,
    sequenceStart: range.first,
  };
}

function resolveTimelineTurnDetailsReadRange(
  db: DbConnection,
  thread: Thread,
  options: BuildTimelineTurnSummaryDetailsOptions,
): TimelineTurnDetailsReadRange {
  return (
    (options.itemId === null
      ? null
      : findTimelineTurnDetailsItemRange(db, thread, {
          ...options,
          itemId: options.itemId,
        })) ?? {
      delegatedTurnIds: [],
      sequenceEnd: options.sourceSeqEnd,
      sequenceStart: options.sourceSeqStart,
    }
  );
}

export function buildTimelineTurnSummaryDetails(
  db: DbConnection,
  thread: Thread,
  options: BuildTimelineTurnSummaryDetailsOptions,
): TimelineTurnSummaryDetailsResponse {
  return db.transaction(() =>
    buildTimelineTurnSummaryDetailsPage(db, thread, options),
  );
}

function buildTimelineTurnSummaryDetailsPage(
  db: DbConnection,
  thread: Thread,
  options: BuildTimelineTurnSummaryDetailsOptions,
): TimelineTurnSummaryDetailsResponse {
  if (options.sourceSeqStart > options.sourceSeqEnd) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceSeqStart must be less than or equal to sourceSeqEnd",
    );
  }

  const detailsPage: ThreadTimelinePageRequest =
    options.beforeCursor === undefined
      ? { kind: "latest", segmentLimit: 1 }
      : {
          kind: "older",
          segmentLimit: 1,
          beforeCursor: {
            anchorId: options.beforeCursor,
            anchorSeq: Math.max(1, options.sourceSeqStart),
          },
        };

  const snapshot = resolveTimelineSnapshot(
    db,
    thread,
    detailsPage,
    JSON.stringify([
      "turn-details",
      options.turnId,
      options.itemId,
      options.deferContent,
      options.sourceSeqStart,
      options.sourceSeqEnd,
      options.includeDiagnosticOperations,
      options.providerDisplayName ?? null,
      thread.title ?? thread.titleFallback ?? "",
      resolveThreadWorkspaceRoot(db, thread),
      options.completedTurnDisplay,
    ]),
  );

  const readRange = resolveTimelineTurnDetailsReadRange(db, thread, options);
  const contentCursor = readTimelineContentCursor(detailsPage);
  const includeDiagnosticOperations = options.includeDiagnosticOperations;

  const detailsWindow = {
    leafItemId: readRange.leafItemId,
    beforeSequence: Math.min(readRange.sequenceEnd, snapshot.maxSeq) + 1,
    excludeDiagnosticEvents: !includeDiagnosticOperations,
    excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
    sequenceStart: readRange.sequenceStart,
    threadId: thread.id,
  };

  const fullDetailsFloor = findStoredTimelineWindowByteBudgetFloor(db, {
    ...detailsWindow,
    maxDataBytes: THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
    maxInlineOutputChars: null,
  });

  let detailsInlineOutputLimit: InlineOutputCharLimit = null;

  if (fullDetailsFloor.kind !== "fits") {
    detailsInlineOutputLimit = DEFAULT_MAX_INLINE_OUTPUT_CHARS;
  }

  const exactEventRows = listStoredTimelineWindowEventRows(db, {
    ...detailsWindow,
    maxInlineOutputChars: detailsInlineOutputLimit,
  });

  const clientRequestIds = listStoredClientTurnRequestIdsInRange(db, {
    threadId: thread.id,
    seqStart: readRange.sequenceStart,
    seqEnd: detailsWindow.beforeSequence - 1,
  });

  const exactAcceptedInputRows = exactEventRows.filter(
    (row) => row.type === "turn/input/accepted",
  );

  const futureAcceptedInputRows =
    listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
      threadId: thread.id,
      afterSequence: detailsWindow.beforeSequence - 1,
      clientRequestIds,
    }).filter((row) => row.sequence <= snapshot.maxSeq);

  const acceptedInputRowsByTurn = partitionAcceptedInputRowsByRequestedTurn({
    acceptedInputRows: [...exactAcceptedInputRows, ...futureAcceptedInputRows],
    turnId: options.turnId,
  });

  const exactEventRowsForRequestedTurn = filterExactEventRowsForRequestedTurn({
    acceptedClientRequestIdsForOtherTurns:
      acceptedInputRowsByTurn.acceptedClientRequestIdsForOtherTurns,
    delegatedTurnIds: readRange.delegatedTurnIds,
    exactEventRows,
    turnId: options.turnId,
  });

  const eventRows = mergeStoredEventRowsById([
    ...exactEventRowsForRequestedTurn,
    ...acceptedInputRowsByTurn.requestedTurnRows,
  ]);

  const hasCurrentStartedRow = eventRows.some(
    (row) => row.type === "turn/started" && row.turnId === options.turnId,
  );

  const contextSequenceCutoff = eventRows.reduce(
    (maxSequence, row) => Math.max(maxSequence, row.sequence),
    detailsWindow.beforeSequence - 1,
  );

  const requestedTurnStartedRows = hasCurrentStartedRow
    ? []
    : listStoredTurnStartedRowsByTurnIdsUpToSequence(db, {
        threadId: thread.id,
        sequenceCutoff: contextSequenceCutoff,
        turnIds: [options.turnId],
      });

  if (!hasCurrentStartedRow && requestedTurnStartedRows.length === 0) {
    throw new ApiError(
      400,
      "invalid_request",
      `Timeline turn summary details range ${options.sourceSeqStart}-${options.sourceSeqEnd} cannot resolve turn/started for ${options.turnId}`,
    );
  }

  const turnContextRows = mergeStoredEventRowsById([
    ...requestedTurnStartedRows,
    ...eventRows,
  ]);

  const turnLifecycleRows = listStoredEventRows(db, {
    threadId: thread.id,
    afterSequence:
      turnContextRows.reduce(
        (minSequence, row) => Math.min(minSequence, row.sequence),
        readRange.sequenceStart,
      ) - 1,
    beforeSequence: contextSequenceCutoff + 1,
    types: ["turn/started", "turn/completed"],
  });

  const wholeItemEventRows = ensureSequenceWindowWholeItemRows(db, {
    beforeSequence: detailsWindow.beforeSequence,
    maxInlineOutputChars: detailsInlineOutputLimit,
    rows: mergeStoredEventRowsById([...turnContextRows, ...turnLifecycleRows]),
    sequenceStart: detailsWindow.sequenceStart,
    threadId: thread.id,
  });

  const parentedRows = ensureTimelineWindowParentedRows(db, {
    excludeDiagnosticEvents: !includeDiagnosticOperations,
    maxInlineOutputChars: detailsInlineOutputLimit,
    sequenceBounds: {
      beforeSequence: snapshot.maxSeq + 1,
      sequenceStart: detailsWindow.sequenceStart,
    },
    threadId: thread.id,
    rows: wholeItemEventRows,
  }).rows;

  const eventRowsWithParentedChildren =
    options.itemId === null
      ? parentedRows
      : ensureTimelineAncestorRows(db, {
          maxInlineOutputChars: detailsInlineOutputLimit,
          rows: parentedRows,
          threadId: thread.id,
        });

  const eventRowsWithTurnStarts = ensureTimelineWindowTurnStartedRows(db, {
    threadId: thread.id,
    rows: eventRowsWithParentedChildren,
  });

  const eventRowsWithBackgroundTaskState =
    ensureTimelineWindowBackgroundTaskStateRows(db, {
      threadId: thread.id,
      rows: eventRowsWithTurnStarts,
      beforeSequence: snapshot.maxSeq + 1,
    });

  const hydratedEventRows =
    detailsInlineOutputLimit === null
      ? hydrateRetainedEventOutputRowsWithinDataByteLimit(
          db,
          eventRowsWithBackgroundTaskState,
          THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
        )
      : eventRowsWithBackgroundTaskState;

  const projectionEventRows =
    byteLengthOfStoredEventRows(hydratedEventRows) <=
    THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT
      ? hydratedEventRows
      : eventRowsWithBackgroundTaskState;

  const projectionEvents = projectionEventRows
    .filter((row) => row.sequence <= snapshot.maxSeq)
    .map((row) => toThreadEventWithMeta(row));

  const children = withTimelineProjectionDiagnostics(db, () =>
    buildThreadTimelineTurnDetailsFromEvents({
      events: projectionEvents,
      options: {
        completedTurnDisplay: options.completedTurnDisplay,
        includeDiagnosticOperations,
        sourceSeqStart: Math.min(
          options.sourceSeqStart,
          readRange.sequenceStart,
        ),
        turnId: options.turnId,
        providerDisplayName: options.providerDisplayName,
        threadStatus: snapshot.status,
        threadName: thread.title ?? thread.titleFallback ?? "",
        workspaceRoot: resolveThreadWorkspaceRoot(db, thread),
      },
    }),
  );

  if (children.kind !== "missing-match") {
    const scopedRows = scopeTimelineTurnDetailsRows(
      applyRetainedOutputPreviews(
        children.rows,
        projectionEvents,
        "detail-limit",
      ),
      options,
    );

    if (scopedRows === null) {
      throw new ApiError(
        400,
        "invalid_request",
        `Timeline turn summary details range ${options.sourceSeqStart}-${options.sourceSeqEnd} does not include item ${options.itemId}`,
      );
    }

    const contents = paginateTimelineContents(
      scopedRows,
      contentCursor?.beforeLeaf,
      TIMELINE_TURN_DETAILS_PAGE_LEAF_LIMIT,
      TIMELINE_TURN_DETAILS_PAGE_BYTE_LIMIT,
    );

    const cursor =
      contents.start === 0
        ? null
        : bindTimelineCursor(
            {
              anchorId: options.turnId,
              anchorSeq: Math.max(1, options.sourceSeqStart),
            },
            snapshot,
            { beforeLeaf: contents.start, beforeSequence: snapshot.maxSeq + 1 },
          );

    return {
      rows: contents.rows,
      olderCursor: cursor?.anchorId ?? null,
      historySnapshot: timelineSnapshotKey(snapshot),
    };
  }

  throw new ApiError(
    400,
    "invalid_request",
    `Timeline turn summary details range ${options.sourceSeqStart}-${options.sourceSeqEnd} does not include turn ${options.turnId}`,
  );
}

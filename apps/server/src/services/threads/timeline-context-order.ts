import type { TimelineRow } from "@omnyo/server-contract";
import { ThreadHistoryCacheRegistry } from "./thread-history-cache-registry.js";
import {
  isExternalUserBoundaryForTurn,
  type ExternalUserBoundaryMessage,
  type ExternalUserBoundaryTurnSpan,
} from "@omnyo/thread-view";
import {
  getFirstParentedTimelineBoundarySequence,
  getThreadHistoryEpoch,
  getTimelineGroupingContextChangesInRange,
  listTimelineOrderingContext,
  type DbConnection,
} from "@omnyo/db";

export interface TimelineGroupingContext {
  orderingBoundarySequence: number | null;
  acceptedTurnIds: ReadonlyMap<string, string>;
}

interface TimelineGroupingContextArgs {
  maxSeq: number;
  sequenceStart: number;
  threadId: string;
}

interface TimelineOrderingContext {
  acceptedTurnIds: ReadonlyMap<string, string>;
  boundarySequence: number | null;
  boundaryScanThroughSequence: number;
}

interface TimelineGroupingContextEntry {
  threadId: string;
  orderingContext: TimelineOrderingContext;
  context: TimelineGroupingContext;
  parentedBoundary: number | null;
  generation: string;
  maxSeq: number;
}

const GROUPING_CONTEXT_KEY_LIMIT = 128;

const GROUPING_CONTEXT_ENTRIES_PER_KEY = 4;

const GROUPING_CONTEXT_REUSE_SEQUENCE_SPAN = 1024;

const orderingContexts = new ThreadHistoryCacheRegistry<
  Map<string, TimelineGroupingContextEntry[]>
>(() => new Map());

export function clearTimelineOrderingContextCache(db: DbConnection): void {
  orderingContexts.delete(db);
}

export function forgetTimelineOrderingContexts(
  db: DbConnection,
  threadId: string,
): void {
  const cache = orderingContexts.get(db);

  if (cache === undefined) return;

  for (const [key, entries] of cache) {
    if (entries[0]?.threadId === threadId) cache.delete(key);
  }
}

function nearestEntry(
  entries: readonly TimelineGroupingContextEntry[],
  maxSeq: number,
  side: "above" | "below",
): TimelineGroupingContextEntry | undefined {
  let nearest: TimelineGroupingContextEntry | undefined;

  for (const entry of entries) {
    const onSide =
      side === "above" ? entry.maxSeq > maxSeq : entry.maxSeq < maxSeq;

    if (
      onSide &&
      Math.abs(entry.maxSeq - maxSeq) <= GROUPING_CONTEXT_REUSE_SEQUENCE_SPAN &&
      (nearest === undefined ||
        Math.abs(entry.maxSeq - maxSeq) < Math.abs(nearest.maxSeq - maxSeq))
    ) {
      nearest = entry;
    }
  }

  return nearest;
}

function findReusableEntry(
  db: DbConnection,
  args: TimelineGroupingContextArgs,
  entries: readonly TimelineGroupingContextEntry[],
):
  | {
      entry: TimelineGroupingContextEntry;
      orderingChanged: boolean;
      parentedChanged: boolean;
    }
  | undefined {
  const exact = entries.find((entry) => entry.maxSeq === args.maxSeq);

  if (exact !== undefined) {
    return { entry: exact, orderingChanged: false, parentedChanged: false };
  }

  for (const side of ["below", "above"] as const) {
    const entry = nearestEntry(entries, args.maxSeq, side);

    if (entry === undefined) continue;

    const changes = getTimelineGroupingContextChangesInRange(db, {
      afterSequence: Math.min(entry.maxSeq, args.maxSeq),
      threadId: args.threadId,
      throughSequence: Math.max(entry.maxSeq, args.maxSeq),
    });

    if (changes.ordering) {
      if (
        side === "below" &&
        !changes.parented &&
        !changes.turnStarted &&
        entry.parentedBoundary !== null
      ) {
        return { entry, orderingChanged: true, parentedChanged: false };
      }

      continue;
    }

    if (!changes.parented && side === "below") entry.maxSeq = args.maxSeq;

    return {
      entry,
      orderingChanged: false,
      parentedChanged: changes.parented,
    };
  }

  return undefined;
}

export function getTimelineGroupingContext(
  db: DbConnection,
  args: TimelineGroupingContextArgs,
): TimelineGroupingContext {
  const cache = orderingContexts.getOrCreate(db);

  const key = JSON.stringify([args.threadId, args.sequenceStart]);
  const generation = getThreadHistoryEpoch(db, args.threadId);

  const entries = (cache.get(key) ?? []).filter(
    (entry) => entry.generation === generation,
  );

  cache.delete(key);
  const reusable = findReusableEntry(db, args, entries);

  if (
    reusable !== undefined &&
    !reusable.orderingChanged &&
    !reusable.parentedChanged
  ) {
    cache.set(key, [
      reusable.entry,
      ...entries.filter((entry) => entry !== reusable.entry),
    ]);

    return reusable.entry.context;
  }

  const orderingContext =
    reusable !== undefined && !reusable.orderingChanged
      ? reusable.entry.orderingContext
      : computeTimelineOrderingContext(db, args);

  const parentedBoundary =
    reusable !== undefined && !reusable.parentedChanged
      ? reusable.entry.parentedBoundary
      : getFirstParentedTimelineBoundarySequence(db, args);

  const context: TimelineGroupingContext = {
    acceptedTurnIds: orderingContext.acceptedTurnIds,
    orderingBoundarySequence:
      parentedBoundary !== null &&
      parentedBoundary <= orderingContext.boundaryScanThroughSequence
        ? parentedBoundary
        : (orderingContext.boundarySequence ?? parentedBoundary),
  };

  cache.set(key, [
    {
      threadId: args.threadId,
      context,
      orderingContext,
      parentedBoundary,
      generation,
      maxSeq: args.maxSeq,
    },
    ...entries.slice(0, GROUPING_CONTEXT_ENTRIES_PER_KEY - 1),
  ]);

  if (cache.size > GROUPING_CONTEXT_KEY_LIMIT) {
    cache.delete(cache.keys().next().value!);
  }

  return context;
}

function computeTimelineOrderingContext(
  db: DbConnection,
  args: TimelineGroupingContextArgs,
): TimelineOrderingContext {
  const context = listTimelineOrderingContext(db, args);
  const spans = new Map<string, ExternalUserBoundaryTurnSpan>();
  const accepted = new Map<string, { sequence: number; turnId: string }>();

  for (const row of context) {
    if (row.turnId === null) continue;

    if (row.type === "turn/input/accepted" && row.clientRequestId !== null) {
      accepted.set(row.clientRequestId, {
        sequence: row.sequence,
        turnId: row.turnId,
      });
    }

    if (
      row.type === "turn/started" &&
      row.parentToolCallId === null &&
      !spans.has(row.turnId)
    ) {
      spans.set(row.turnId, {
        completionSequence: null,
        sequenceStart: row.sequence,
        turnId: row.turnId,
      });
    }

    const span = spans.get(row.turnId);

    if (
      span !== undefined &&
      row.type === "turn/completed" &&
      span.completionSequence === null
    ) {
      span.completionSequence = row.sequence;
    }
  }

  const requests = context.filter(
    (row) => row.type === "client/turn/requested" && row.requestId !== null,
  );

  for (const row of requests) {
    const acceptance = accepted.get(row.requestId!);

    const span =
      acceptance === undefined ? undefined : spans.get(acceptance.turnId);

    if (span !== undefined) {
      span.sequenceStart = Math.min(span.sequenceStart, row.sequence);
    }
  }

  let boundary: number | null = null;
  let boundaryScanThroughSequence = -Infinity;

  const orderedSpans = [...spans.values()].sort(
    (left, right) => left.sequenceStart - right.sequenceStart,
  );

  let nextSpan = 0;
  let longest: ExternalUserBoundaryTurnSpan | null = null;
  let secondLongest: ExternalUserBoundaryTurnSpan | null = null;

  const spanEnd = (span: ExternalUserBoundaryTurnSpan | null): number =>
    span === null ? -Infinity : (span.completionSequence ?? Infinity);

  for (const row of requests) {
    if (row.hasVisibleUserInput !== 1) continue;
    const acceptance = accepted.get(row.requestId!);

    const steered =
      acceptance !== undefined &&
      row.expectedTurnId !== null &&
      acceptance.turnId === row.expectedTurnId;

    const message: ExternalUserBoundaryMessage = {
      sequence: steered ? acceptance.sequence : row.sequence,
      turnId: acceptance?.turnId ?? row.expectedTurnId,
    };

    boundaryScanThroughSequence = Math.max(
      boundaryScanThroughSequence,
      message.sequence,
    );

    while (
      nextSpan < orderedSpans.length &&
      orderedSpans[nextSpan]!.sequenceStart < message.sequence
    ) {
      const span = orderedSpans[nextSpan]!;

      if (spanEnd(span) > spanEnd(longest)) {
        secondLongest = longest;
        longest = span;
      } else if (spanEnd(span) > spanEnd(secondLongest)) {
        secondLongest = span;
      }

      nextSpan += 1;
    }

    const candidate =
      longest !== null && longest.turnId === message.turnId
        ? secondLongest
        : longest;

    if (
      candidate !== null &&
      isExternalUserBoundaryForTurn(candidate, message)
    ) {
      boundary = message.sequence;
      break;
    }
  }

  return {
    boundarySequence: boundary,
    boundaryScanThroughSequence,
    acceptedTurnIds: new Map(
      [...accepted].map(([requestId, entry]) => [requestId, entry.turnId]),
    ),
  };
}

export function orderTimelineRowsUsingContext(
  rows: readonly TimelineRow[],
  boundary: number | null,
): TimelineRow[] {
  if (boundary === null) return [...rows];
  const index = rows.findIndex((row) => row.sourceSeqStart >= boundary);

  if (index < 0) return [...rows];

  return [
    ...rows.slice(0, index),
    ...rows
      .slice(index)
      .sort(
        (left, right) =>
          left.sourceSeqStart - right.sourceSeqStart ||
          left.sourceSeqEnd - right.sourceSeqEnd,
      ),
  ];
}

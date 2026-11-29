import {
  getEnvironment,
  listStoredConversationOutlineEventRows,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  type DbConnection,
} from "@omnyo/db";
import type {
  ClientTurnRequestId,
  CompletedTurnDisplay,
  PromptTextMention,
  Thread,
} from "@omnyo/domain";
import type {
  ThreadConversationOutlineAttachmentSummary,
  ThreadConversationOutlineItem,
  ThreadConversationOutlineResponse,
  TimelineConversationAttachments,
  TimelineConversationRow,
} from "@omnyo/server-contract";
import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import {
  buildThreadTimelineFromEvents,
  compactThreadTimelineSummaryEvents,
  isHumanThreadInput,
  type AcceptedClientRequestContext,
} from "@omnyo/thread-view";
import { decodeStoredEventRowCached } from "../../src/services/threads/stored-event-decode-cache.js";
import { resolveConversationHistorySequenceStart } from "../../src/services/threads/timeline.js";

const CONVERSATION_OUTLINE_PREVIEW_MAX_LENGTH = 200;

export interface BuildThreadConversationOutlineOptions {
  completedTurnDisplay: CompletedTurnDisplay;
  includeClearedContextHistory: boolean;
  maxSeq: number;
  providerDisplayName?: string;
}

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

export function buildThreadConversationOutline(
  db: DbConnection,
  thread: Thread,
  options: BuildThreadConversationOutlineOptions,
): ThreadConversationOutlineResponse {
  const sequenceStart = resolveConversationHistorySequenceStart(
    db,
    thread,
    options,
  );

  const rawEventRows = listStoredConversationOutlineEventRows(db, {
    beforeSequence: options.maxSeq + 1,
    sequenceStart,
    threadId: thread.id,
  });

  const toEventWithMeta = (row: (typeof rawEventRows)[number]) => ({
    event: decodeStoredEventRowCached(db, row),
    meta: {
      id: row.id,
      seq: row.sequence,
      createdAt: row.createdAt,
    },
  });

  const decodedRawEvents = rawEventRows.map(toEventWithMeta);

  const decodedEvents = compactThreadTimelineSummaryEvents(decodedRawEvents);

  const clientRequestIds: ClientTurnRequestId[] = [];
  const seenClientRequestIds = new Set<ClientTurnRequestId>();

  for (const event of decodedRawEvents) {
    if (
      event.event.type === "client/turn/requested" &&
      !seenClientRequestIds.has(event.event.requestId)
    ) {
      seenClientRequestIds.add(event.event.requestId);
      clientRequestIds.push(event.event.requestId);
    }
  }

  const minClientRequestSequence = rawEventRows.reduce(
    (min, row) =>
      row.type === "client/turn/requested" ? Math.min(min, row.sequence) : min,
    Number.POSITIVE_INFINITY,
  );

  const afterSequence = Number.isFinite(minClientRequestSequence)
    ? minClientRequestSequence
    : sequenceStart;

  const acceptedClientRequestContext: AcceptedClientRequestContext = {
    acceptedClientRequestEvents:
      clientRequestIds.length === 0
        ? []
        : listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
            afterSequence,
            beforeSequence: options.maxSeq + 1,
            clientRequestIds,
            threadId: thread.id,
          }).map(toEventWithMeta),
    rejectedClientRequestEvents:
      clientRequestIds.length === 0
        ? []
        : listStoredTurnRejectedRowsByClientRequestIds(db, {
            afterSequence,
            beforeSequence: options.maxSeq + 1,
            clientRequestIds,
            threadId: thread.id,
          }).map(toEventWithMeta),
  };

  const timeline = buildThreadTimelineFromEvents({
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
      workspaceRoot:
        thread.environmentId === null
          ? null
          : (getEnvironment(db, thread.environmentId)?.path ?? null),
    },
  });

  const items: ThreadConversationOutlineItem[] = [];

  for (const row of timeline.rows) {
    if (row.kind !== "conversation") continue;

    if (row.role === "user" && !isHumanThreadInput(row)) continue;

    items.push({
      id: row.id,
      role: row.role,
      ...toConversationOutlinePreview(row),
      attachmentSummary: toConversationOutlineAttachmentSummary(
        row.attachments,
      ),
    });
  }

  return {
    items,
    maxSeq: options.maxSeq,
  };
}

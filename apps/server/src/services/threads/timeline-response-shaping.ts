import type { DbConnection } from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import type {
  ThreadConversationOutlineResponse,
  ThreadConversationResponse,
  ThreadMessageResponse,
  ThreadTimelineResponse,
  TimelineTurnSummaryDetailsResponse,
} from "@omnyo/server-contract";
import { listThreadEventRows } from "./thread-data.js";
import {
  redactThreadHistory,
  redactThreadHistoryEvent,
} from "./thread-history-redaction.js";
import {
  buildThreadConversationPage,
  buildTimelineTurnSummaryDetails,
  getThreadMessage,
  loadThreadConversationOutline,
  type BuildThreadTimelineOptions,
  type BuildTimelineTurnSummaryDetailsOptions,
} from "./timeline.js";
import { previewTimelineResponseOutputs } from "./timeline-output-preview.js";
import { truncateTimelineResponseOutputs } from "./timeline-output-truncation.js";
import type {
  ConversationBuildOptions,
  EventsBuildOptions,
  MessageBuildOptions,
  OutlineBuildOptions,
} from "./timeline-worker-contract.js";

const WITHHOLD_INVALID_JSON = { invalidJsonText: "withhold" } as const;

export function shapeThreadEventListResponse(
  db: DbConnection,
  threadId: string,
  options: EventsBuildOptions,
) {
  return redactThreadHistory(
    db,
    threadId,
    listThreadEventRows(db, { threadId, ...options }).map(
      redactThreadHistoryEvent,
    ),
    WITHHOLD_INVALID_JSON,
  );
}

export function shapeTimelineTurnDetailsResponse(
  db: DbConnection,
  thread: Thread,
  options: BuildTimelineTurnSummaryDetailsOptions,
): TimelineTurnSummaryDetailsResponse {
  return redactThreadHistory(
    db,
    thread.id,
    buildTimelineTurnSummaryDetails(db, thread, options),
    WITHHOLD_INVALID_JSON,
  );
}

export function shapeTimelinePageResponse(
  db: DbConnection,
  threadId: string,
  response: ThreadTimelineResponse,
  options: Pick<
    BuildThreadTimelineOptions,
    "includeNestedRows" | "maxInlineOutputChars"
  >,
): ThreadTimelineResponse {
  const truncated =
    options.maxInlineOutputChars === null
      ? response
      : truncateTimelineResponseOutputs(response, options.maxInlineOutputChars);

  return redactThreadHistory(
    db,
    threadId,
    options.includeNestedRows
      ? truncated
      : previewTimelineResponseOutputs(truncated),
    WITHHOLD_INVALID_JSON,
  );
}

export function shapeConversationOutlineResponse(
  db: DbConnection,
  thread: Thread,
  options: OutlineBuildOptions,
): {
  sanitized: ThreadConversationOutlineResponse;
  response: ThreadConversationOutlineResponse;
} {
  const outline = loadThreadConversationOutline(db, thread, options);

  const sanitized = redactThreadHistory(
    db,
    thread.id,
    outline,
    WITHHOLD_INVALID_JSON,
  );

  const response: ThreadConversationOutlineResponse = {
    ...sanitized,
    items:
      options.role === undefined
        ? sanitized.items
        : sanitized.items.filter((item) => item.role === options.role),
  };

  return { sanitized, response };
}

export function shapeThreadConversationPageResponse(
  db: DbConnection,
  thread: Thread & { ownerUserId: string },
  options: ConversationBuildOptions,
): ThreadConversationResponse {
  return redactThreadHistory(
    db,
    thread.id,
    buildThreadConversationPage(db, thread, options),
    WITHHOLD_INVALID_JSON,
  );
}

export function shapeThreadMessageResponse(
  db: DbConnection,
  thread: Thread,
  options: MessageBuildOptions,
): ThreadMessageResponse {
  return redactThreadHistory(
    db,
    thread.id,
    getThreadMessage(db, thread, options),
    WITHHOLD_INVALID_JSON,
  );
}

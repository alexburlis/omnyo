import {
  getLastStoredTurnRequestEvent,
  getLatestCompletedThreadContextClearSequence,
  getLatestStoredRateLimitsEvent,
  getLatestStoredThreadEventOfTypes,
  getThread,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  type DbQueryConnection,
  type StoredThreadEventDataRow,
} from "@omnyo/db";
import {
  describeInterruptionFailure,
  describeProviderErrorCategory,
  FAILURE_ERROR_CODES,
  isGenericFailureReason,
  normalizeErrorCodeToken,
  providerErrorInfoSchema,
  providerRateLimitStateSchema,
  resolveProviderFailureCode,
  threadEventTurnStatusSchema,
  systemThreadInterruptedEventDataSchema,
  systemErrorEventDataSchema,
  type ClientTurnRequestId,
  type ProviderErrorCategory,
  type ProviderErrorInfo,
  type ProviderRateLimitState,
  type Thread,
  type TurnRequestEventData,
} from "@omnyo/domain";
import type { PluginTurnFailedEvent } from "@omnyo/plugin-sdk";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { latestContextCompactionSequence } from "./maintenance-run.js";
import { parseStoredTurnRequestEvent } from "./thread-events.js";

const providerErrorDataSchema = z.object({
  message: z.string(),
  detail: z.string().nullish(),
  willRetry: z.boolean().optional(),
  errorInfo: providerErrorInfoSchema.optional(),
});

const rateLimitsDataSchema = z.object({
  rateLimits: providerRateLimitStateSchema,
});

const rejectedReasonDataSchema = z.object({
  reason: z.string(),
});

const PROVIDER_PROCESS_EXITED_CODE = "provider_process_exited";

const PROVIDER_PROCESS_EXITED_ERROR_INFO: ProviderErrorInfo = {
  category: "connection-failed",
  providerCode: PROVIDER_PROCESS_EXITED_CODE,
  httpStatusCode: null,
};

const TRANSIENT_COMMAND_ERROR_CODES = new Set([
  "host_unavailable",
  "command_timeout",
  "daemon_disconnected",
  PROVIDER_PROCESS_EXITED_CODE,
  "connection_failed",
  "rpc_disconnected",
  "transport_closed",
  "server_restarted",
]);

function transientCommandErrorInfo(
  commandFailureData: { code?: string; commandErrorCode?: string } | undefined,
): ProviderErrorInfo | null {
  const code = commandFailureData?.commandErrorCode ?? commandFailureData?.code;

  if (code === undefined || !TRANSIENT_COMMAND_ERROR_CODES.has(code)) {
    return null;
  }

  return {
    category: "connection-failed",
    providerCode: code,
    httpStatusCode: null,
  };
}

function parseRowData(row: Pick<StoredThreadEventDataRow, "data">): unknown {
  try {
    return JSON.parse(row.data);
  } catch {
    return null;
  }
}

const terminalFailureDataSchema = z.object({
  status: threadEventTurnStatusSchema,
  error: z.object({ message: z.string() }).nullish(),
});

const rejectedFailureDataSchema = z.object({
  requestId: z.string(),
  message: z.string(),
});

export interface FailedTurnRecord {
  request: TurnRequestEventData;
  requestSequence: number;
}

export interface ResolvedTurnFailure {
  message: string;
  code: string;
  category?: ProviderErrorCategory;
  providerCode?: string | null;
  httpStatusCode?: number | null;
}

function describeCommandErrorCode(code: string | undefined): string | null {
  switch (code) {
    case "command_timeout":
      return "The host command timed out.";
    case "host_unavailable":
      return "The machine host is unavailable.";
    case "provider_bridge_unavailable":
      return "The provider bridge is unavailable.";
    case "credential_rejected":
      return "Provider credentials were rejected.";
    case "missing_executable":
      return "Provider CLI executable was not found.";
    case "provider_cli_unsupported_version":
      return "Installed provider CLI version is unsupported.";
    case "turn_start_unconfirmed":
      return "Turn start could not be confirmed by the provider.";
    case "steer_unconfirmed":
      return "Follow-up steer could not be confirmed by the provider.";
    case "competing_turn":
      return "Another turn is already active on this thread.";
    case "stale_turn":
      return "The target turn is no longer active.";
    case "unknown_environment":
      return "Thread workspace environment was not found.";
    case "unknown_thread_runtime":
      return "Provider runtime session was not found.";
    default:
      return null;
  }
}

export function loadFailedTurn(
  db: DbQueryConnection,
  threadId: string,
): FailedTurnRecord | null {
  const row = getLastStoredTurnRequestEvent(db, threadId);

  if (row === null) return null;

  try {
    return {
      request: parseStoredTurnRequestEvent(row),
      requestSequence: row.sequence,
    };
  } catch {
    return null;
  }
}

function latestInterruption(
  db: DbQueryConnection,
  threadId: string,
  afterSequence: number,
) {
  const row = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["system/thread/interrupted"],
    afterSequence,
  });

  if (row === null) return null;

  return {
    sequence: row.sequence,
    data: systemThreadInterruptedEventDataSchema.safeParse(parseRowData(row))
      .data,
  };
}

export function isUnexpectedTurnInterruption(
  db: DbQueryConnection,
  threadId: string,
  turnId: string | null,
  afterSequence: number,
): boolean {
  if (turnId === null) return false;

  const terminal = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["turn/completed"],
    afterSequence,
  });

  if (
    terminal?.turnId !== turnId ||
    terminalFailureDataSchema.safeParse(parseRowData(terminal)).data?.status !==
      "interrupted"
  )
    return false;

  const marker = latestInterruption(db, threadId, afterSequence);

  if (marker === null) return true;
  const reason = marker.data?.reason;

  return reason === "host-daemon-restarted" || reason === "provider-turn-idle";
}

export function loadFailedTurnErrorMessage(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const failed = loadFailedTurn(db, threadId);

  if (failed === null && getLastStoredTurnRequestEvent(db, threadId) !== null) {
    return null;
  }

  const afterSequence = failed?.requestSequence ?? 0;

  const terminal = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["turn/completed", "client/turn/rejected"],
    afterSequence,
  });

  if (terminal?.type === "turn/completed") {
    const data = terminalFailureDataSchema.safeParse(
      parseRowData(terminal),
    ).data;

    if (data === undefined || data.status !== "failed") return null;

    if (data.error?.message && data.error.message !== "Provider error")
      return data.error.message;
  } else if (terminal?.type === "client/turn/rejected") {
    const data = rejectedFailureDataSchema.safeParse(
      parseRowData(terminal),
    ).data;

    return data?.requestId === failed?.request.requestId
      ? (data?.message ?? null)
      : null;
  }

  const error = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["provider/error", "system/error"],
    afterSequence,
  });

  if (error === null) return null;
  const data = providerErrorDataSchema.safeParse(parseRowData(error)).data;

  return data?.detail?.trim() || data?.message || null;
}

export function retryChain(request: TurnRequestEventData): {
  attemptNumber: number;
  originalRequestId: ClientTurnRequestId;
} {
  return {
    attemptNumber: request.retryAttempt ?? 1,
    originalRequestId: request.retryOfRequestId ?? request.requestId,
  };
}

export function wasFailedTurnInputAccepted(
  db: DbQueryConnection,
  args: { threadId: string; failed: FailedTurnRecord },
): boolean {
  return (
    listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
      threadId: args.threadId,
      clientRequestIds: [args.failed.request.requestId],
      afterSequence: args.failed.requestSequence,
    }).length > 0
  );
}

export const CODEX_RELAY_IMAGE_OVERFLOW = "codex_relay_image_overflow";

const relayBodyLimit =
  /omnyo relay: tunnel client aborted: request body (?:size|buffer) limit exceeded\b/iu;

export const COMPACTION_RETRY_FAILURE =
  "Codex compaction did not finish. Retry to compact again.";

export function compactionRetryFailure(reason: string | null): string {
  if (
    reason &&
    (relayBodyLimit.test(reason) ||
      reason.includes(
        "Request exceeds Connect limit. Restore a direct connection or reduce the request.",
      ))
  )
    return "The compaction request exceeded the relay’s size limit. Choose Handoff to new chat in the model picker or retry over a direct connection.";

  return COMPACTION_RETRY_FAILURE;
}

function relayOverflowInfo(
  db: DbQueryConnection,
  threadId: string,
  failed: FailedTurnRecord,
  row: StoredThreadEventDataRow,
  error: z.infer<typeof providerErrorDataSchema>,
): (ProviderErrorInfo & { providerCode: string }) | null {
  const turnId = row.turnId;

  if (turnId === null || error.willRetry === true) return null;

  if (
    error.errorInfo &&
    ![
      "unknown",
      "connection-failed",
      "stream-disconnected",
      "too-many-failed-attempts",
      "internal",
      "bad-request",
    ].includes(error.errorInfo.category)
  )
    return null;
  const detail = error.detail ?? error.message;
  const status = error.errorInfo?.httpStatusCode;

  if (status != null && status !== 413 && status !== 502) return null;

  const generic =
    detail.trim() ===
    "stream disconnected before completion: error sending request";

  if (!generic && !relayBodyLimit.test(detail)) return null;

  const accepted = listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
    threadId,
    clientRequestIds: [failed.request.requestId],
    afterSequence: failed.requestSequence,
  }).find((event) => event.turnId === turnId);

  if (!accepted || getThread(db, threadId)?.providerId !== "codex") return null;

  let httpStatusCode = status ?? null;

  if (generic) {
    const previous = db.get<{ data: string }>(sql`
      SELECT data FROM events INDEXED BY events_thread_type_sequence_idx
      WHERE thread_id = ${threadId} AND type = 'provider/error' AND turn_id = ${turnId}
        AND sequence > ${accepted.sequence} AND sequence < ${row.sequence}
      ORDER BY sequence DESC LIMIT 1
    `);

    if (!previous) return null;

    const reconnect = providerErrorDataSchema.safeParse(
      parseRowData(previous),
    ).data;

    if (
      reconnect?.willRetry !== true ||
      !relayBodyLimit.test(reconnect.detail ?? reconnect.message)
    )
      return null;
    httpStatusCode = reconnect.errorInfo?.httpStatusCode ?? null;

    if (httpStatusCode !== 502 && httpStatusCode !== 413) return null;
  }

  const cleared =
    getLatestCompletedThreadContextClearSequence(db, { threadId }) ?? 0;

  const boundary =
    latestContextCompactionSequence(db, { threadId, afterSequence: cleared }) ??
    cleared;

  const image = db.get(sql`
    SELECT 1 FROM events WHERE thread_id = ${threadId}
      AND sequence > ${boundary} AND sequence < ${row.sequence}
      AND parent_tool_call_id IS NULL
      AND ((type = 'item/completed' AND item_kind = 'imageView') OR
        (type = 'client/turn/requested' AND EXISTS (
          SELECT 1 FROM json_each(events.data, '$.input') WHERE json_extract(value, '$.type') IN ('image','localImage')
        )))
    LIMIT 1
  `);

  return {
    category: "bad-request",
    providerCode: image
      ? CODEX_RELAY_IMAGE_OVERFLOW
      : "codex_relay_request_too_large",
    httpStatusCode,
  };
}

function doorRejectionErrorInfo(
  db: DbQueryConnection,
  args: { threadId: string; failed: FailedTurnRecord },
): ProviderErrorInfo | null {
  const row = listStoredTurnRejectedRowsByClientRequestIds(db, {
    threadId: args.threadId,
    clientRequestIds: [args.failed.request.requestId],
    afterSequence: args.failed.requestSequence,
  })[0];

  if (row === undefined) return null;

  const reason = rejectedReasonDataSchema.safeParse(parseRowData(row)).data
    ?.reason;

  switch (reason) {
    case "rate_limited":
      return {
        category: "rate-limit",
        providerCode: null,
        httpStatusCode: null,
      };
    case "auth_required":
      return {
        category: "unauthorized",
        providerCode: null,
        httpStatusCode: null,
      };
    case PROVIDER_PROCESS_EXITED_CODE:
      return transientCommandErrorInfo({ code: PROVIDER_PROCESS_EXITED_CODE });
    default:
      return null;
  }
}

function loadFailedTurnSystemErrorRow(
  db: DbQueryConnection,
  args: { threadId: string; failed: FailedTurnRecord },
): StoredThreadEventDataRow | null {
  const { request, requestSequence } = args.failed;

  return getLatestStoredThreadEventOfTypes(db, {
    threadId: args.threadId,
    types: ["system/error"],
    afterSequence: requestSequence,
    systemErrorRequest: {
      requestId: request.requestId,
      targetTurnId:
        "expectedTurnId" in request.target
          ? request.target.expectedTurnId
          : null,
      legacyCodes: [
        "thread_command_failed",
        PROVIDER_PROCESS_EXITED_CODE,
        FAILURE_ERROR_CODES.providerTurnStartDeadline,
        FAILURE_ERROR_CODES.threadProvisioningFailed,
      ],
    },
  });
}

export function loadFailedTurnSystemError(
  db: DbQueryConnection,
  args: { threadId: string; failed: FailedTurnRecord },
) {
  const row = loadFailedTurnSystemErrorRow(db, args);

  return parseStoredSystemError(row);
}

export function parseStoredSystemError(row: StoredThreadEventDataRow | null) {
  return row === null
    ? undefined
    : systemErrorEventDataSchema.safeParse(parseRowData(row)).data;
}

export function resolveFailedTurnDetails(
  db: DbQueryConnection,
  threadId: string,
  _options?: { turnId?: string | null },
): ResolvedTurnFailure | null {
  const lastRequestRow = getLastStoredTurnRequestEvent(db, threadId);
  const failed = loadFailedTurn(db, threadId);

  const afterSequence =
    failed?.requestSequence ?? lastRequestRow?.sequence ?? 0;

  const terminal = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["turn/completed", "client/turn/rejected"],
    afterSequence,
  });

  const providerError = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["provider/error"],
    afterSequence,
  });

  const systemErrorRow =
    (failed !== null
      ? loadFailedTurnSystemErrorRow(db, { threadId, failed })
      : null) ??
    getLatestStoredThreadEventOfTypes(db, {
      threadId,
      types: ["system/error"],
      afterSequence,
    });

  const interruptionRow = latestInterruption(db, threadId, afterSequence);

  const systemError = parseStoredSystemError(systemErrorRow);

  const providerData =
    providerError === null
      ? undefined
      : providerErrorDataSchema.safeParse(parseRowData(providerError)).data;

  const interruption = interruptionRow?.data;

  const terminalFailure =
    terminal?.type === "turn/completed"
      ? terminalFailureDataSchema.safeParse(parseRowData(terminal)).data
      : undefined;

  const rejectedFailure =
    terminal?.type === "client/turn/rejected"
      ? rejectedFailureDataSchema.safeParse(parseRowData(terminal)).data
      : undefined;

  if (
    systemError?.code === FAILURE_ERROR_CODES.providerTurnStartDeadline &&
    (systemErrorRow?.sequence ?? 0) >= (providerError?.sequence ?? 0)
  ) {
    return {
      message: systemError.message,
      code: FAILURE_ERROR_CODES.providerTurnStartDeadline,
    };
  }

  if (
    interruption !== undefined &&
    (interruption.reason === "host-daemon-restarted" ||
      interruption.reason === "provider-turn-idle" ||
      interruption.cause === "host-connection-lost") &&
    ((terminal?.type === "turn/completed" &&
      terminalFailure?.status === "interrupted") ||
      ((interruptionRow?.sequence ?? 0) >= (terminal?.sequence ?? 0) &&
        (interruptionRow?.sequence ?? 0) >= (providerError?.sequence ?? 0)))
  ) {
    return describeInterruptionFailure(
      interruption.cause ?? interruption.reason,
    );
  }

  if (
    terminal?.type === "client/turn/rejected" &&
    rejectedFailure !== undefined &&
    (failed === null || rejectedFailure.requestId === failed.request.requestId)
  ) {
    const doorReason = rejectedReasonDataSchema.safeParse(
      parseRowData(terminal),
    ).data?.reason;

    const doorInfo =
      failed === null ? null : doorRejectionErrorInfo(db, { threadId, failed });

    const code =
      normalizeErrorCodeToken(doorReason) ??
      resolveProviderFailureCode(doorInfo) ??
      "turn_rejected";

    return {
      message: !isGenericFailureReason(rejectedFailure.message)
        ? rejectedFailure.message
        : (describeCommandErrorCode(doorReason) ??
          "Turn request was rejected by the host."),
      code,
      ...(doorInfo
        ? {
            category: doorInfo.category,
            providerCode: doorInfo.providerCode,
            httpStatusCode: doorInfo.httpStatusCode,
          }
        : {}),
    };
  }

  const overflow =
    failed &&
    providerError &&
    providerData &&
    relayOverflowInfo(db, threadId, failed, providerError, providerData);

  if (overflow)
    return {
      message: "The Codex request exceeded the relay’s size limit.",
      code: overflow.providerCode,
      ...overflow,
    };

  const providerText =
    providerData?.detail?.trim() || providerData?.message?.trim() || null;

  const terminalText =
    terminalFailure?.status === "failed"
      ? terminalFailure.error?.message?.trim() || null
      : null;

  const systemDetail = systemError?.detail?.trim() || null;
  const systemMessage = systemError?.message?.trim() || null;

  const errorInfo =
    providerData?.errorInfo ??
    systemError?.errorInfo ??
    (systemError?.code === PROVIDER_PROCESS_EXITED_CODE
      ? PROVIDER_PROCESS_EXITED_ERROR_INFO
      : null);

  let message: string | null = null;

  if (
    providerData?.willRetry !== true &&
    providerText !== null &&
    !isGenericFailureReason(providerText)
  ) {
    message = providerText;
  } else if (terminalText !== null && !isGenericFailureReason(terminalText)) {
    message = terminalText;
  } else if (providerText !== null && !isGenericFailureReason(providerText)) {
    message = providerText;
  } else if (systemDetail !== null && !isGenericFailureReason(systemDetail)) {
    message =
      systemMessage !== null &&
      !isGenericFailureReason(systemMessage) &&
      systemMessage !== systemDetail &&
      !systemDetail.includes(systemMessage)
        ? `${systemMessage}: ${systemDetail}`
        : systemDetail;
  } else if (systemMessage !== null && !isGenericFailureReason(systemMessage)) {
    message = systemMessage;
  } else if (errorInfo !== null) {
    message = describeProviderErrorCategory(
      errorInfo.category,
      errorInfo.httpStatusCode,
    );
  } else if (systemError?.commandErrorCode !== undefined) {
    message =
      describeCommandErrorCode(systemError.commandErrorCode) ?? systemMessage;
  } else if (terminalFailure?.status === "interrupted") {
    message = describeInterruptionFailure(
      interruption?.cause ?? interruption?.reason,
    ).message;
  }

  const commandCodeToken =
    systemError?.commandErrorCode !== undefined &&
    systemError.commandErrorCode !== FAILURE_ERROR_CODES.threadCommandFailed
      ? normalizeErrorCodeToken(systemError.commandErrorCode)
      : null;

  const code =
    commandCodeToken ??
    resolveProviderFailureCode(errorInfo) ??
    normalizeErrorCodeToken(systemError?.code) ??
    (providerError !== null ? "provider_error" : null) ??
    (terminalFailure?.status === "interrupted"
      ? describeInterruptionFailure(interruption?.cause ?? interruption?.reason)
          .code
      : null) ??
    (terminalFailure?.status === "failed"
      ? FAILURE_ERROR_CODES.turnFailedUnknown
      : null);

  if (message === null && code === null) {
    return null;
  }

  return {
    message: message ?? "The turn failed without reporting an error.",
    code: code ?? FAILURE_ERROR_CODES.turnFailedUnknown,
    ...(errorInfo !== null
      ? {
          category: errorInfo.category,
          providerCode: errorInfo.providerCode,
          httpStatusCode: errorInfo.httpStatusCode,
        }
      : {}),
  };
}

function hostInterruptionErrorInfo(
  db: DbQueryConnection,
  args: { threadId: string; failed: FailedTurnRecord },
): ProviderErrorInfo | null {
  const interruption = latestInterruption(
    db,
    args.threadId,
    args.failed.requestSequence,
  )?.data;

  if (interruption?.reason !== "host-daemon-restarted") return null;

  return {
    category: "connection-failed",
    providerCode: interruption.cause ?? interruption.reason,
    httpStatusCode: null,
  };
}

export function buildTurnFailedEvent(
  db: DbQueryConnection,
  threadId: string,
  record?: FailedTurnRecord,
): PluginTurnFailedEvent | null {
  const thread = getThread(db, threadId);

  if (!thread || thread.deletedAt !== null || thread.archivedAt !== null) {
    return null;
  }

  const failed = record ?? loadFailedTurn(db, threadId);

  if (failed === null) return null;

  const providerError = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["provider/error"],
    afterSequence: failed.requestSequence,
  });

  const commandFailureData = loadFailedTurnSystemError(db, {
    threadId,
    failed,
  });

  const error =
    providerError === null
      ? undefined
      : providerErrorDataSchema.safeParse(parseRowData(providerError)).data;

  const providerErrorInfo =
    (providerError &&
      error &&
      relayOverflowInfo(db, threadId, failed, providerError, error)) ??
    error?.errorInfo;

  return {
    threadId,
    requestId: failed.request.requestId,
    turnId: providerError?.turnId ?? null,
    errorInfo:
      providerErrorInfo ??
      commandFailureData?.errorInfo ??
      doorRejectionErrorInfo(db, { threadId, failed }) ??
      transientCommandErrorInfo(commandFailureData) ??
      hostInterruptionErrorInfo(db, { threadId, failed }),
    inputAccepted: wasFailedTurnInputAccepted(db, { threadId, failed }),
    rateLimits: commandFailureData?.rateLimits ?? latestRateLimits(db, thread),
    attemptNumber: retryChain(failed.request).attemptNumber,
  };
}

function latestRateLimits(
  db: DbQueryConnection,
  thread: Thread,
): ProviderRateLimitState | null {
  const row = getLatestStoredRateLimitsEvent(db, {
    threadId: thread.id,
  });

  if (row === null) return null;

  return (
    rateLimitsDataSchema.safeParse(parseRowData(row)).data?.rateLimits ?? null
  );
}

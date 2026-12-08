import type {
  ProviderErrorCategory,
  ProviderErrorInfo,
} from "./provider-failure.js";
import type { SystemThreadInterruptedReason } from "./system-message.js";

export type ThreadInterruptionFailureReason =
  | SystemThreadInterruptedReason
  | "host-connection-lost";

export const FAILURE_ERROR_CODES = {
  providerProcessExited: "provider_process_exited",
  providerTurnStartFailed: "provider_turn_start_failed",
  providerTurnStartDeadline: "provider_turn_start_deadline",
  threadProvisioningFailed: "thread_provisioning_failed",
  threadCommandFailed: "thread_command_failed",
  turnFailedUnknown: "turn_failed_unknown",
  turnInterruptedUnknown: "turn_interrupted_unknown",
  queueDeliveryFailed: "queue_delivery_failed",
  inboxActionFailed: "inbox_action_failed",
  filePreviewFailed: "file_preview_failed",
  authCallbackFailed: "auth_callback_failed",
  marketplaceSyncFailed: "marketplace_sync_failed",
  gitStatusFailed: "git_status_failed",
} as const;

export const PROVIDER_ERROR_CATEGORY_TITLES = {
  "active-turn-not-steerable": "Turn is not steerable",
  "bad-request": "Provider rejected request",
  billing: "Provider billing issue",
  "budget-exceeded": "Provider budget exceeded",
  "connection-failed": "Provider connection failed",
  "context-window-exceeded": "Context window exceeded",
  internal: "Provider internal error",
  "max-output-tokens": "Provider output token limit reached",
  "max-turns": "Maximum turns reached",
  overloaded: "Provider overloaded",
  policy: "Provider policy blocked request",
  "rate-limit": "Provider rate limit reached",
  sandbox: "Provider sandbox error",
  "stream-disconnected": "Provider stream disconnected",
  "structured-output-retries": "Structured output retries exhausted",
  "thread-rollback-failed": "Thread rollback failed",
  "too-many-failed-attempts": "Provider failed after too many attempts",
  unauthorized: "Provider authorization failed",
  unknown: "Provider error",
} as const satisfies Record<ProviderErrorCategory, string>;

const SAFE_ERROR_CODE_PATTERN = /^[A-Za-z0-9_.:-]{2,64}$/;

const GENERIC_FAILURE_REASONS = new Set([
  "",
  "the turn failed",
  "the turn failed.",
  "the turn was interrupted",
  "the turn was interrupted.",
  "provider error",
  "provider error.",
  "system error",
  "system error.",
  "the last agent run failed and needs recovery",
  "the last agent run failed and needs recovery.",
  "command turn.submit failed",
  "command thread.start failed",
  "provisioning thread failed",
]);

export function normalizeErrorCodeToken(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();

  if (trimmed.length === 0 || !SAFE_ERROR_CODE_PATTERN.test(trimmed)) {
    return null;
  }

  return trimmed;
}

export function isGenericFailureReason(
  reason: string | null | undefined,
): boolean {
  if (typeof reason !== "string") return true;
  const normalized = reason.trim().toLowerCase();

  return GENERIC_FAILURE_REASONS.has(normalized);
}

export function describeInterruptionFailure(
  reason: ThreadInterruptionFailureReason | null | undefined,
): { code: string; message: string } {
  switch (reason) {
    case "host-daemon-restarted":
      return {
        code: "host_daemon_restarted",
        message: "Turn interrupted because the host daemon restarted.",
      };
    case "host-connection-lost":
      return {
        code: "host_connection_lost",
        message:
          "Turn interrupted because the connection to the host was lost.",
      };
    case "provider-turn-idle":
      return {
        code: "provider_turn_idle",
        message: "Turn stopped because the provider stopped sending progress.",
      };
    case "host-removed":
      return {
        code: "host_removed",
        message: "Turn stopped because the machine was removed.",
      };
    case "app-update":
      return {
        code: "app_update",
        message: "Turn paused for an Omnyo update.",
      };
    case "manual-stop":
      return {
        code: "manual_stop",
        message: "Turn stopped by user request.",
      };
    default:
      return {
        code: FAILURE_ERROR_CODES.turnInterruptedUnknown,
        message: "The turn was interrupted without a recorded reason.",
      };
  }
}

export function describeProviderErrorCategory(
  category: ProviderErrorCategory,
  httpStatusCode?: number | null,
): string {
  const base = PROVIDER_ERROR_CATEGORY_TITLES[category];

  if (
    typeof httpStatusCode === "number" &&
    Number.isInteger(httpStatusCode) &&
    httpStatusCode >= 100 &&
    httpStatusCode <= 599
  ) {
    return `${base} (HTTP ${httpStatusCode})`;
  }

  return base;
}

export function resolveProviderFailureCode(
  errorInfo: ProviderErrorInfo | null | undefined,
): string | null {
  if (!errorInfo) return null;

  const providerCode = normalizeErrorCodeToken(errorInfo.providerCode);

  const meaningfulProviderCode =
    providerCode !== null &&
    providerCode.toLowerCase() !== "unknown" &&
    providerCode.toLowerCase() !== "error"
      ? providerCode
      : null;

  const categoryToken = `provider_${errorInfo.category.replaceAll("-", "_")}`;
  const base = meaningfulProviderCode ?? categoryToken;

  const status = errorInfo.httpStatusCode;

  if (
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599 &&
    !base.endsWith(`_${status}`) &&
    base !== String(status)
  ) {
    return `${base}_${status}`;
  }

  return base;
}

export function formatErrorWithCode(
  message: string,
  code: string | null | undefined,
): string {
  const trimmedMessage = message.trim();
  const normalizedCode = normalizeErrorCodeToken(code);

  if (normalizedCode === null) {
    return trimmedMessage;
  }

  if (trimmedMessage.length === 0) {
    return `[${normalizedCode}]`;
  }

  const lower = trimmedMessage.toLowerCase();
  const bracketed = `[${normalizedCode.toLowerCase()}]`;

  if (lower.includes(bracketed)) {
    return trimmedMessage;
  }

  return `${trimmedMessage} [${normalizedCode}]`;
}

import {
  describeProviderErrorCategory,
  normalizeErrorCodeToken,
  resolveProviderFailureCode,
  type ProviderErrorCategory,
} from "@omnyo/domain";
import type { EventProjectionErrorMessage } from "./event-projection-types.js";

interface TimelineErrorDisplay {
  title: string;
  detail: string | null;
  errorCode: string | null;
}

const providerErrorCategoryTitles = {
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
} satisfies Record<ProviderErrorCategory, string>;

const MAX_ERROR_TITLE_LENGTH = 120;

const reconnectProgressPattern = /^Reconnecting\.\.\.\s+\d+\/\d+$/u;

interface ReconnectDisplay {
  progress: string;
  cause: string | null;
}

interface ErrorHeadline {
  headline: string;
  simplifiedJson: boolean;
}

function tryExtractJsonErrorMessage(jsonText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(jsonText);

    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }

    const record = parsed as Record<string, unknown>;

    const nestedError =
      typeof record.error === "object" && record.error !== null
        ? (record.error as Record<string, unknown>)
        : null;

    const candidate =
      typeof nestedError?.message === "string"
        ? nestedError.message
        : typeof record.message === "string"
          ? record.message
          : null;

    if (candidate === null) {
      return null;
    }

    const normalized = candidate.replace(/\s+/gu, " ").trim();

    return normalized.length > 0 ? normalized : null;
  } catch {
    return null;
  }
}

function truncateHeadline(text: string): string {
  if (text.length <= MAX_ERROR_TITLE_LENGTH) {
    return text;
  }

  const budget = MAX_ERROR_TITLE_LENGTH - 1;
  const slice = text.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");

  const cut =
    lastSpace >= Math.floor(budget * 0.6)
      ? slice.slice(0, lastSpace).trimEnd()
      : slice.trimEnd();

  return `${cut}…`;
}

function extractReadableErrorHeadline(content: string): ErrorHeadline {
  const firstLineRaw =
    content
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";

  if (firstLineRaw.length === 0) {
    return { headline: "", simplifiedJson: false };
  }

  let candidate = firstLineRaw.replace(/\s+/gu, " ");
  let simplifiedJson = false;

  const firstBrace = content.indexOf("{");
  const lastBrace = content.lastIndexOf("}");

  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const jsonText = content.slice(firstBrace, lastBrace + 1);
    const extracted = tryExtractJsonErrorMessage(jsonText);

    if (extracted !== null) {
      const prefix = content
        .slice(0, firstBrace)
        .replace(/\s+/gu, " ")
        .trim()
        .replace(/[:\-\u2014]+$/u, "")
        .trim();

      candidate = prefix.length > 0 ? `${prefix} — ${extracted}` : extracted;
      simplifiedJson = true;
    }
  }

  return {
    headline: truncateHeadline(candidate),
    simplifiedJson,
  };
}

function reconnectDisplay(
  message: EventProjectionErrorMessage,
): ReconnectDisplay | null {
  if (message.detail === null) {
    return null;
  }

  const [first, ...rest] = message.detail.split("\n");

  if (first === undefined || !reconnectProgressPattern.test(first.trim())) {
    return null;
  }

  return { progress: first.trim(), cause: nonEmpty(rest.join("\n")) };
}

function resolveTimelineErrorCode(
  message: EventProjectionErrorMessage,
): string | null {
  return (
    normalizeErrorCodeToken(message.commandErrorCode) ??
    resolveProviderFailureCode(message.providerErrorInfo) ??
    normalizeErrorCodeToken(message.systemErrorCode)
  );
}

export function buildTimelineErrorDisplay(
  message: EventProjectionErrorMessage,
): TimelineErrorDisplay {
  const errorCode = resolveTimelineErrorCode(message);
  const reconnect = reconnectDisplay(message);

  if (reconnect) {
    return { title: reconnect.progress, detail: reconnect.cause, errorCode };
  }

  return { ...resolveErrorTitleDetail(message), errorCode };
}

function resolveErrorTitleDetail(
  message: EventProjectionErrorMessage,
): Omit<TimelineErrorDisplay, "errorCode"> {
  if (
    message.rawType === "provider/error" &&
    message.providerErrorInfo &&
    message.providerErrorInfo.category !== "unknown"
  ) {
    const title =
      providerErrorCategoryTitles[message.providerErrorInfo.category];

    return { title, detail: detailBeyondTitle(message.detail, title) };
  }

  if (message.rawType === "provider/error") {
    const content =
      nonEmpty(message.detail) ?? nonEmpty(message.message) ?? "Provider error";

    if (
      content === "Provider error" &&
      message.providerErrorInfo?.httpStatusCode != null
    ) {
      return {
        title: describeProviderErrorCategory(
          message.providerErrorInfo.category,
          message.providerErrorInfo.httpStatusCode,
        ),
        detail: null,
      };
    }

    const { headline, simplifiedJson } = extractReadableErrorHeadline(content);

    if (
      !content.includes("\n") &&
      content.length <= MAX_ERROR_TITLE_LENGTH &&
      !simplifiedJson
    ) {
      return { title: content, detail: null };
    }

    const title = headline || "Provider error";

    return {
      title,
      detail: detailBeyondTitle(content, title),
    };
  }

  if (message.message.length <= MAX_ERROR_TITLE_LENGTH) {
    return {
      title: message.message,
      detail: detailBeyondTitle(message.detail, message.message),
    };
  }

  const { headline } = extractReadableErrorHeadline(message.message);
  const title = headline || "System error";

  return {
    title,
    detail: detailBeyondTitle(message.detail ?? message.message, title),
  };
}

function detailBeyondTitle(
  detail: string | null,
  title: string,
): string | null {
  if (detail === null || detail.trim() === title.trim()) {
    return null;
  }

  return detail;
}

function nonEmpty(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : null;
}

import { formatErrorWithCode, normalizeErrorCodeToken } from "@omnyo/domain";
import { extractErrorMessage } from "@omnyo/domain/core-ui";
import { OmnyoHttpError } from "@omnyo/sdk/browser";

const HTTP_STATUS_PREFIX_PATTERN = /^HTTP \d{3}:\s*/u;

export function isFetchFailureMessage(message: string): boolean {
  return /^(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource)$/u.test(
    message,
  );
}

export function asHttpError(error: unknown): OmnyoHttpError | null {
  return error instanceof OmnyoHttpError ? error : null;
}

export function getHttpErrorMessage(error: OmnyoHttpError): string | null {
  const bodyMessage = extractErrorMessage(error.body);

  if (bodyMessage) {
    return bodyMessage;
  }

  const normalizedMessage = extractErrorMessage(error.message);

  if (normalizedMessage === null) {
    return null;
  }

  const strippedMessage = normalizedMessage.replace(
    HTTP_STATUS_PREFIX_PATTERN,
    "",
  );

  return strippedMessage.length > 0 ? strippedMessage : null;
}

export function getHttpErrorCode(error: unknown): string | null {
  if (error instanceof OmnyoHttpError) {
    const bodyCode =
      typeof error.body === "object" &&
      error.body !== null &&
      "code" in error.body &&
      typeof error.body.code === "string"
        ? normalizeErrorCodeToken(error.body.code)
        : null;

    return (
      bodyCode ?? normalizeErrorCodeToken(error.code) ?? `http_${error.status}`
    );
  }

  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return normalizeErrorCodeToken(error.code);
  }

  return null;
}

export function formatErrorForDisplay(
  error: unknown,
  fallback = "Unexpected error",
  fallbackCode?: string,
): string {
  if (error instanceof OmnyoHttpError) {
    const message =
      getHttpErrorMessage(error) ?? `${fallback} (HTTP ${error.status})`;

    return formatErrorWithCode(message, getHttpErrorCode(error));
  }

  if (error instanceof Error) {
    const message = extractErrorMessage(error.message) ?? fallback;
    const code = getHttpErrorCode(error) ?? fallbackCode ?? null;

    return formatErrorWithCode(message, code);
  }

  const extracted = extractErrorMessage(error);

  return formatErrorWithCode(extracted ?? fallback, fallbackCode ?? null);
}

export function isQueuedMessageNotFoundError(error: unknown): boolean {
  return (
    error instanceof OmnyoHttpError &&
    error.status === 404 &&
    error.code === "invalid_request" &&
    extractErrorMessage(error.body) === "Queued message not found"
  );
}

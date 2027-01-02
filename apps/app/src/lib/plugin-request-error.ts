import type { PluginRequestError } from "@omnyo/plugin-sdk";
import type { ErrorDiagnosticContext } from "@omnyo/process-utils/error-reporting-privacy";
import { redactCredentialText } from "@omnyo/domain";
import { isSplitModuleFetchFailure } from "./split-load";
import { createRandomUuid } from "./random-uuid";

export const PLUGIN_READ_DEADLINE_MS = 5_000;

export async function boundedFrontendRead<T>(
  request: Promise<T>,
  operation: string,
  deadlineMs = PLUGIN_READ_DEADLINE_MS,
  timeoutError: (message: string) => Error = (message) => new Error(message),
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      request,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Object.assign(
                timeoutError(
                  `${operation} timed out after ${deadlineMs / 1000} seconds.`,
                ),
                { code: "timeout" },
              ),
            ),
          deadlineMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type Reporter = (
  error: PluginRequestError,
  diagnostic: ErrorDiagnosticContext,
) => void;

const PRIVATE_STATUS_REPORT_INTERVAL_MS = 5 * 60_000;

let reporter: Reporter | undefined;

let lastPrivateStatusReportAt = -Infinity;

const identified = new WeakSet<Error>();

export function setPluginErrorReporter(next: Reporter | undefined) {
  reporter = next;
  lastPrivateStatusReportAt = -Infinity;
}

type Stage = PluginRequestError["stage"];

const diagnosticStages = {
  input: "admission",
  transport: "connect",
  http: "receive",
  response: "receive",
  resource: "execute",
  stylesheet: "receive",
  render: "execute",
  frontend: "startup",
} as const satisfies Record<Stage, string>;

function failureClass(stage: Stage, status: number | null, code: unknown) {
  if (code === "timeout") return "timeout";

  if (status === 429) return "rate-limit";

  if (status !== null && status >= 500) return "upstream-unavailable";

  if (code === "body_read_failed") return "connection";

  if (
    code === "invalid_json" ||
    code === "invalid_output" ||
    code === "non_json_result"
  )
    return "invalid-response";

  switch (stage) {
    case "transport":
      return "connection";
    case "input":
      return "sdk-rejected";
    case "http":
    case "response":
      return "upstream-rejected";
    default:
      return "internal";
  }
}

function validationDetail(error: Error): string {
  const issues: unknown = Reflect.get(error, "issues");
  const first: unknown = Array.isArray(issues) ? issues[0] : undefined;

  if (!first || typeof first !== "object") return "";
  const message: unknown = Reflect.get(first, "message");

  if (typeof message !== "string") return "";
  const path: unknown = Reflect.get(first, "path");

  const field = Array.isArray(path)
    ? path
        .filter((part) => typeof part === "string" || typeof part === "number")
        .join(".")
    : "";

  return field ? ` (${field}: ${message})` : ` (${message})`;
}

export function identifyPluginError(
  pluginId: string,
  operation: string,
  cause: unknown,
  fallbackStage: Stage,
  reporting?: "handled-disconnect" | "private-bot-status",
): PluginRequestError {
  const original =
    cause instanceof Error
      ? cause
      : new Error(typeof cause === "string" ? cause : "The operation failed", {
          cause,
        });

  if (identified.has(original)) return original as PluginRequestError;
  const explicitStage: unknown = Reflect.get(original, "stage");

  const stage =
    typeof explicitStage === "string" &&
    Object.hasOwn(diagnosticStages, explicitStage)
      ? (explicitStage as Stage)
      : fallbackStage;

  const httpStatus: unknown = Reflect.get(original, "status");

  const status =
    typeof httpStatus === "number" && httpStatus >= 100 && httpStatus <= 599
      ? httpStatus
      : null;

  const code: unknown = Reflect.get(original, "code");

  const errorId = createRandomUuid().replaceAll("-", "");

  const category = failureClass(stage, status, code);

  const chunkLoadFailed =
    stage === "frontend" &&
    category === "internal" &&
    isSplitModuleFetchFailure(original);

  const detail = redactCredentialText(
    original.message + validationDetail(original),
  ).slice(0, 1024);

  const reason =
    stage === "transport" && code !== "timeout"
      ? `Could not reach the server. ${detail}`
      : detail;

  const message = `${pluginId} · ${operation} — ${reason}${status === null ? "" : ` (HTTP ${status})`} · Error ID ${errorId}`;

  const error =
    Object.isExtensible(original) && Reflect.set(original, "message", message)
      ? original
      : Object.assign(
          new Error(message, { cause: original }),
          typeof code === "string" ? { code } : {},
        );

  const failure = Object.assign(error, {
    pluginId,
    operation,
    stage,
    status,
    errorId,
  });

  identified.add(failure);

  if (
    reporting === "handled-disconnect" &&
    original instanceof TypeError &&
    category === "connection" &&
    status === null
  )
    return failure;

  if (!reporter) return failure;

  if (
    reporting === "private-bot-status" &&
    stage === "http" &&
    status === 500 &&
    code === "handler_error"
  ) {
    const now = performance.now();

    if (now - lastPrivateStatusReportAt < PRIVATE_STATUS_REPORT_INTERVAL_MS)
      return failure;
    lastPrivateStatusReportAt = now;
  }

  reporter(failure, {
    operation: "plugin",
    dependency: "plugin",
    outcome: "terminal",
    stage:
      stage === "response" && code === "invalid_json"
        ? "decode"
        : diagnosticStages[stage],
    failureClass: chunkLoadFailed ? "connection" : category,
    ...(chunkLoadFailed && { failureCode: "web_chunk_load_failed" }),
    ...(status === null ? {} : { status }),
  });

  return failure;
}

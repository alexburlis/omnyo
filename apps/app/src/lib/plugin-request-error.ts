import type { PluginRequestError } from "@omnyo/plugin-sdk";
import type { ErrorDiagnosticContext } from "@omnyo/process-utils/error-reporting-privacy";
import { redactCredentialText } from "@omnyo/domain";
import { isFetchFailureMessage } from "./http-error";
import { createRandomUuid } from "./random-uuid";

export const PLUGIN_READ_DEADLINE_MS = 5_000;

export async function boundedFrontendRead<T>(
  request: Promise<T>,
  operation: string,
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
                new Error(
                  `${operation} timed out after ${PLUGIN_READ_DEADLINE_MS / 1000} seconds.`,
                ),
                { code: "timeout" },
              ),
            ),
          PLUGIN_READ_DEADLINE_MS,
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

let reporter: { report: Reporter; deferred: WeakSet<Error> } | undefined;

const identified = new WeakSet<Error>();

export function setPluginErrorReporter(next: Reporter | undefined) {
  reporter = next ? { report: next, deferred: new WeakSet() } : undefined;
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
  boundary: Stage | "rpc",
): PluginRequestError {
  const original =
    cause instanceof Error
      ? cause
      : new Error(typeof cause === "string" ? cause : "The operation failed", {
          cause,
        });

  if (identified.has(original)) {
    const failure = original as PluginRequestError;

    if (boundary !== "rpc" && reporter?.deferred.delete(original))
      reportPluginError(failure);

    return failure;
  }

  const fallbackStage = boundary === "rpc" ? "input" : boundary;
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

  const deferReport =
    boundary === "rpc" &&
    stage === "transport" &&
    status === null &&
    code === undefined &&
    original instanceof TypeError &&
    isFetchFailureMessage(original.message);

  const errorId = createRandomUuid().replaceAll("-", "");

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

  if (deferReport) reporter?.deferred.add(failure);
  else reportPluginError(failure);

  return failure;
}

function reportPluginError(failure: PluginRequestError) {
  const { stage, status, code } = failure;
  reporter?.report(failure, {
    operation: "plugin",
    dependency: "plugin",
    outcome: "terminal",
    stage:
      stage === "response" && code === "invalid_json"
        ? "decode"
        : diagnosticStages[stage],
    failureClass: failureClass(stage, status, code),
    ...(status === null ? {} : { status }),
  });
}

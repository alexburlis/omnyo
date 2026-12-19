import { createHash } from "node:crypto";
import { eq, gte, and } from "drizzle-orm";
import { normalizeErrorCodeToken } from "@omnyo/domain";
import {
  getThread,
  getAppSettings,
  threadFailures,
  type DbConnection,
} from "@omnyo/db";
import {
  captureProcessError,
  type ErrorDiagnosticContext,
} from "@omnyo/process-utils/error-reporting";
import {
  readAllowedCommandErrorCode,
  readAllowedFailureCode,
  readAllowedProviderCategory,
  readAllowedProviderId,
} from "@omnyo/process-utils/error-reporting-privacy";
import { listOpenFailures } from "../inbox/store.js";
import {
  buildTurnFailedEvent,
  isUnexpectedTurnInterruption,
  loadFailedTurn,
  loadFailedTurnErrorMessage,
  loadFailedTurnSystemError,
} from "./turn-failed.js";

const observationStartedAt = Date.now();

const reportedFailures = new WeakMap<DbConnection, Set<string>>();

const MAX_REPORTED_FAILURES = 4096;

const RETIRED_CLAUDE_POOL_ERROR =
  "API Error: 409 This conversation used an older Claude account pool. Use Account Pooler bypass for this thread to sign in directly through Claude Code, or start a new conversation to use a pooled Anthropic API key.";

const expectedCodes = new Set([
  "provision_cancelled",
  "runtime_update_busy",
  "runtime_update_held",
  "cancelled",
  "canceled",
  "request_cancelled",
  "turn_cancelled",
  "ABORT_ERR",
]);

const expectedCategories = new Set([
  "rate-limit",
  "billing",
  "budget-exceeded",
  "active-turn-not-steerable",
]);

const HOST_INTERRUPTION_CODES = new Set([
  "host_daemon_restarted",
  "host_connection_lost",
  "host_shutdown",
  "host_disconnected",
]);

function mapDomainProviderCategory(
  category: string | undefined,
): ReturnType<typeof readAllowedProviderCategory> {
  switch (category) {
    case "unauthorized":
      return "auth";
    case "billing":
      return "billing";
    case "rate-limit":
      return "rate_limit";
    case "budget-exceeded":
      return "quota";
    case "overloaded":
      return "overloaded";
    case "context-window-exceeded":
      return "context_length";
    case "connection-failed":
    case "stream-disconnected":
      return "network";
    case "internal":
      return "server";
    case "not-found":
      return "not_found";
    case "bad-request":
    case "policy":
    case "active-turn-not-steerable":
      return "invalid_request";
    default:
      return "unknown";
  }
}

function mapProviderFailureCode(
  category: string | undefined,
): NonNullable<ReturnType<typeof readAllowedFailureCode>> {
  switch (category) {
    case "unauthorized":
      return "provider_auth_error";
    case "billing":
      return "provider_billing_error";
    case "rate-limit":
      return "provider_rate_limit";
    case "budget-exceeded":
      return "provider_quota_exceeded";
    case "overloaded":
      return "provider_overloaded";
    case "context-window-exceeded":
      return "provider_context_length";
    case "connection-failed":
    case "stream-disconnected":
      return "provider_network_error";
    case "internal":
      return "provider_server_error";
    case "not-found":
      return "provider_not_found";
    case "bad-request":
    case "policy":
    case "active-turn-not-steerable":
      return "provider_invalid_request";
    default:
      return "provider_error";
  }
}

function mapStartupFailureCode(
  commandCode: string,
): NonNullable<ReturnType<typeof readAllowedFailureCode>> {
  switch (commandCode) {
    case "missing_executable":
      return "provider_cli_missing";
    case "provider_cli_unsupported_version":
      return "provider_cli_unsupported_version";
    case "provider_turn_start_deadline":
      return "provider_turn_start_deadline";
    case "provider_turn_start_failed":
      return "provider_turn_start_failed";
    case "thread_provisioning_failed":
      return "thread_provisioning_failed";
    case "command_failed":
    case "thread_command_failed":
      return "thread_command_failed";
    default:
      return readAllowedFailureCode(commandCode) ?? "other";
  }
}

function failureClass(
  category: string | undefined,
): ErrorDiagnosticContext["failureClass"] {
  switch (category) {
    case "connection-failed":
    case "stream-disconnected":
      return "connection";
    case "bad-request":
    case "context-window-exceeded":
    case "not-found":
    case "policy":
      return "upstream-rejected";
    case "overloaded":
      return "upstream-unavailable";
    case "internal":
      return "internal";
    default:
      return "unknown";
  }
}

function commandFailureClass(
  commandCode: string | undefined,
  category: string | undefined,
): ErrorDiagnosticContext["failureClass"] {
  switch (commandCode) {
    case "command_timeout":
    case "windows_job_timeout":
    case "workspace_read_timeout":
      return "timeout";
    case "host_unavailable":
    case "provider_bridge_unavailable":
      return "connection";
    case "credential_rejected":
      return "upstream-rejected";
    case "command_failed":
    case "missing_executable":
    case "provider_cli_unsupported_version":
    case "turn_start_unconfirmed":
    case "steer_unconfirmed":
      return "internal";
    default:
      return failureClass(category);
  }
}

type ModelConfirmationFailureCode =
  | "claude_model_confirmation_rejected"
  | "claude_model_confirmation_timeout"
  | "claude_model_confirmation_transport"
  | "claude_model_confirmation_unknown";

function resolveModelConfirmationDiagnostic(code: string | null | undefined):
  | {
      failureClass: ErrorDiagnosticContext["failureClass"];
      failureCode: ModelConfirmationFailureCode;
    }
  | undefined {
  switch (code) {
    case "claude_model_confirmation_rejected":
      return { failureClass: "sdk-rejected", failureCode: code };
    case "claude_model_confirmation_timeout":
      return { failureClass: "timeout", failureCode: code };
    case "claude_model_confirmation_transport":
      return { failureClass: "connection", failureCode: code };
    case "claude_model_confirmation_unknown":
      return { failureClass: "unknown", failureCode: code };
    default:
      return undefined;
  }
}

function classifyInterruption(args: {
  code: ReturnType<typeof readAllowedFailureCode>;
  interrupted: boolean;
  approvalLimit: boolean;
}) {
  if (args.code !== undefined && HOST_INTERRUPTION_CODES.has(args.code))
    return {
      failureCode: args.code,
      failureClass: "connection",
      dependency: "host-daemon",
    } as const;

  if (args.code === "provider_turn_idle")
    return {
      failureCode: args.code,
      failureClass: "timeout",
      dependency: "provider",
    } as const;

  if (!args.interrupted) return undefined;

  return args.approvalLimit
    ? ({
        failureCode: "codex_approval_limit",
        failureClass: "sdk-rejected",
        dependency: "provider",
      } as const)
    : ({
        failureCode: "turn_interrupted_unknown",
        failureClass: "unknown",
        dependency: "provider",
      } as const);
}

export function captureActionableProviderFailures(
  db: DbConnection,
  threadIds: readonly string[],
): void {
  let seen = reportedFailures.get(db);

  if (seen === undefined) {
    seen = new Set();
    reportedFailures.set(db, seen);
  }

  for (const failure of listOpenFailures(db, threadIds)) {
    if (
      failure.state !== "actionable" ||
      failure.createdAt < observationStartedAt ||
      seen.has(failure.id)
    )
      continue;
    const failed = buildTurnFailedEvent(db, failure.threadId);
    const request = loadFailedTurn(db, failure.threadId);
    const thread = getThread(db, failure.threadId);

    if (
      failed === null ||
      request === null ||
      failure.requestId === null ||
      failure.requestId !== failed.requestId ||
      (thread?.status !== "error" && thread?.status !== "idle")
    )
      continue;
    const interrupted = thread.status === "idle";

    if (
      interrupted &&
      !isUnexpectedTurnInterruption(
        db,
        thread.id,
        failure.turnId,
        request.requestSequence,
      )
    )
      continue;
    seen.add(failure.id);

    if (seen.size > MAX_REPORTED_FAILURES) {
      const oldest = seen.values().next().value;

      if (oldest !== undefined) seen.delete(oldest);
    }

    if (!getAppSettings(db).crashReportsEnabled) continue;

    const errorInfo = failed.errorInfo;
    const category = errorInfo?.category;

    if (
      (category !== undefined && expectedCategories.has(category)) ||
      expectedCodes.has(errorInfo?.providerCode ?? "") ||
      (thread.providerId === "claude-code" &&
        category === "bad-request" &&
        errorInfo?.httpStatusCode === 409 &&
        errorInfo.providerCode === null &&
        loadFailedTurnErrorMessage(db, thread.id) === RETIRED_CLAUDE_POOL_ERROR)
    )
      continue;

    const systemError = loadFailedTurnSystemError(db, {
      threadId: failure.threadId,
      failed: request,
    });

    const commandCode = systemError?.commandErrorCode;
    const expectedFailure = systemError?.expectedFailure;

    const modelConfirmation = resolveModelConfirmationDiagnostic(
      systemError?.errorInfo?.providerCode,
    );

    const normalizedProviderCode = normalizeErrorCodeToken(
      errorInfo?.providerCode,
    );

    const interruptionCode =
      readAllowedFailureCode(failure.errorCode) ??
      readAllowedFailureCode(commandCode) ??
      readAllowedFailureCode(normalizedProviderCode?.replaceAll("-", "_"));

    if (expectedFailure === true || expectedCodes.has(commandCode ?? ""))
      continue;

    const interruption = classifyInterruption({
      code: interruptionCode,
      interrupted,
      approvalLimit:
        thread.providerId === "codex" &&
        failed.turnId === failure.turnId &&
        category === "policy" &&
        errorInfo?.providerCode === "codex_approval_limit",
    });

    if (
      interruption === undefined &&
      errorInfo === null &&
      (commandCode === undefined || expectedFailure !== false)
    )
      continue;

    const eventId = createHash("sha256")
      .update(failure.id)
      .digest("hex")
      .slice(0, 32);

    const operationId = `${eventId.slice(0, 8)}-${eventId.slice(8, 12)}-${eventId.slice(12, 16)}-${eventId.slice(16, 20)}-${eventId.slice(20)}`;
    const status = errorInfo?.httpStatusCode;
    const safeProviderId = readAllowedProviderId(thread.providerId) ?? "other";

    if (interruption !== undefined) {
      const error = new Error(
        `Thread interrupted: ${interruption.failureCode} (${operationId})`,
      );

      captureProcessError(error, {
        level: "error",
        stage: "request",
        eventId,
        diagnostic: {
          operation: "thread-interrupted",
          stage: "execute",
          ...interruption,
          outcome: "terminal",
          retryable: false,
          operationId,
          attempt: failed.attemptNumber,
          providerId: safeProviderId,
          ...(interruption.failureCode === "codex_approval_limit" &&
          errorInfo?.approvalDenialCount !== undefined
            ? { approvalDenialCount: errorInfo.approvalDenialCount }
            : {}),
        },
      });
      continue;
    }

    const diagnosticCategory =
      commandCode === undefined &&
      status === 404 &&
      (category === undefined || category === "unknown")
        ? "not-found"
        : category;

    const mappedProviderCategory =
      mapDomainProviderCategory(diagnosticCategory);

    const operation =
      modelConfirmation !== undefined
        ? "claude-model-confirmation"
        : commandCode === undefined
          ? "provider-request"
          : "thread-startup";

    const resolvedFailureCode =
      modelConfirmation !== undefined
        ? modelConfirmation.failureCode
        : commandCode === undefined
          ? mapProviderFailureCode(diagnosticCategory)
          : mapStartupFailureCode(commandCode);

    const error = new Error(
      modelConfirmation === undefined
        ? `Provider operation failed: ${resolvedFailureCode ?? "unknown"} (${operationId})`
        : `Claude model confirmation failed: ${modelConfirmation.failureCode} (${operationId})`,
    );

    captureProcessError(error, {
      level: "error",
      stage: "request",
      eventId,
      diagnostic: {
        operation,
        stage: "complete",
        failureClass:
          modelConfirmation?.failureClass ??
          commandFailureClass(commandCode, diagnosticCategory),
        outcome: "terminal",
        retryable: false,
        dependency: operation === "thread-startup" ? "host-daemon" : "provider",
        operationId,
        attempt: failed.attemptNumber,
        providerId: safeProviderId,
        ...(operation === "provider-request"
          ? { providerCategory: mappedProviderCategory }
          : {}),
        ...(operation === "provider-request" &&
        resolvedFailureCode === "provider_error"
          ? { inputAccepted: failed.inputAccepted }
          : {}),
        ...(resolvedFailureCode === undefined
          ? {}
          : { failureCode: resolvedFailureCode }),
        ...(commandCode !== undefined && modelConfirmation === undefined
          ? {
              commandErrorCode:
                readAllowedCommandErrorCode(commandCode) ?? "other",
            }
          : {}),
        ...(status !== null &&
        status !== undefined &&
        Number.isInteger(status) &&
        status >= 100 &&
        status <= 599
          ? { status }
          : {}),
      },
    });
  }
}

export function captureDueProviderFailures(db: DbConnection): void {
  const rows = db
    .select({ threadId: threadFailures.threadId })
    .from(threadFailures)
    .where(
      and(
        eq(threadFailures.state, "actionable"),
        gte(threadFailures.createdAt, observationStartedAt),
      ),
    )
    .limit(4096)
    .all();

  captureActionableProviderFailures(db, [
    ...new Set(rows.map((row) => row.threadId)),
  ]);
}

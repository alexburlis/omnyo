import type {
  Client,
  Envelope,
  ErrorEvent,
  Event,
  EventEnvelope,
  EventItem,
  EventHint,
  Exception,
  Integration,
  StackFrame,
  Transport,
} from "@sentry/core";

const operations = [
  "request",
  "thread-startup",
  "thread-interrupted",
  "claude-model-confirmation",
  "timeline-read",
  "provider-request",
  "voice-transcription",
  "plugin",
  "onboarding",
  "startup",
  "uncaught-exception",
  "web-runtime",
] as const;

const stages = [
  "admission",
  "queue",
  "connect",
  "send",
  "receive",
  "decode",
  "execute",
  "persist",
  "complete",
  "startup",
  "unknown",
] as const;

const failureClasses = [
  "timeout",
  "dns",
  "connection",
  "tls",
  "rate-limit",
  "upstream-rejected",
  "sdk-rejected",
  "upstream-unavailable",
  "invalid-response",
  "empty-result",
  "cancelled",
  "internal",
  "unknown",
] as const;

const outcomes = ["terminal", "recovered", "cancelled", "deferred"] as const;

const dependencies = [
  "coordinator",
  "host-daemon",
  "provider",
  "relay",
  "local-voice",
  "plugin",
  "storage",
] as const;

const localVoiceFailureCodes = [
  "host_unavailable",
  "invalid_audio",
  "not_ready",
  "unready",
  "audio_decode_failed",
  "decode_failed",
  "empty_transcript",
  "timeout",
  "local_failure",
] as const;

export function readLocalVoiceFailureCode(value: unknown) {
  return allowed(value, localVoiceFailureCodes);
}

const transportCodes = [
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "ABORT_ERR",
  "EADDRINUSE",
] as const;

const exceptionTypes = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "AbortError",
  "TimeoutError",
  "DOMException",
  "TRPCError",
  "SplitDownloadError",
] as const;

const mechanisms = [
  "generic",
  "onerror",
  "onunhandledrejection",
  "instrument",
  "auto.browser.global_handlers.onerror",
  "auto.browser.global_handlers.onunhandledrejection",
] as const;

const modules = [
  "app",
  "server",
  "coordinator",
  "host-daemon",
  "desktop",
  "web",
  "@omnyo/domain",
  "@omnyo/process-utils",
  "@omnyo/plugin-sdk",
  "@omnyo/server-contract",
  "@omnyo/host-daemon-contract",
] as const;

const commandErrorCodes = [
  "attachment_unavailable",
  "command_failed",
  "command_timeout",
  "competing_turn",
  "credential_rejected",
  "direct_access_busy",
  "direct_access_conflict",
  "direct_access_held",
  "direct_access_owner_mismatch",
  "direct_access_primary_changed",
  "file_changed",
  "file_too_large",
  "filesystem_mutator_busy",
  "filesystem_mutator_stopped",
  "folder_picker_failed",
  "global_skill_conflict",
  "host_unavailable",
  "interactive_request_resolution_unavailable",
  "invalid_command",
  "invalid_path",
  "invalid_ref",
  "invalid_remote_url",
  "invalid_skill_name",
  "invalid_skill_tree",
  "missing_executable",
  "mutation_outcome_unknown",
  "not_a_skill",
  "path_exists",
  "plugin_host_replacing",
  "preview_unavailable",
  "provider_bridge_unavailable",
  "provider_cli_unsupported_version",
  "provider_installation_operation_conflict",
  "runtime_update_busy",
  "runtime_update_held",
  "runtime_update_owner_mismatch",
  "server_move_already_activated",
  "server_move_blocked",
  "server_move_busy",
  "server_move_cancelled",
  "server_move_download_failed",
  "server_move_fenced",
  "server_move_install_failed",
  "server_move_rejected",
  "server_move_server_entry_unavailable",
  "server_moved",
  "skill_not_found",
  "skill_outside_root",
  "skill_tree_transport_unavailable",
  "stale_turn",
  "steer_unconfirmed",
  "target_not_empty",
  "terminal_not_found",
  "thread_busy_in_other_environment",
  "turn_start_unconfirmed",
  "unknown_environment",
  "unknown_thread_runtime",
  "unsupported_platform",
  "windows_job_timeout",
  "workspace_identity_busy",
  "workspace_read_timeout",
  "workspace_type_mismatch",
  "ENOENT",
  "EACCES",
  "EPERM",
  "EEXIST",
  "EISDIR",
  "ENOTDIR",
  "EMFILE",
  "ENOSPC",
  "ERR_IPC_CHANNEL_CLOSED",
  "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
  "other",
] as const;

const uncaughtOrigins = ["uncaughtException", "unhandledRejection"] as const;

const providerIds = [
  "claude-code",
  "codex",
  "antigravity",
  "opencode",
  "cursor",
  "gemini",
  "acp",
  "other",
] as const;

const providerCategories = [
  "auth",
  "billing",
  "rate_limit",
  "quota",
  "overloaded",
  "context_length",
  "model_unavailable",
  "network",
  "timeout",
  "server",
  "invalid_request",
  "not_found",
  "cancelled",
  "unknown",
] as const;

const httpMethods = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
] as const;

const failureCodes = [
  "turn_failed",
  "turn_interrupted",
  "turn_interrupted_unknown",
  "codex_approval_limit",
  "provider_turn_idle",
  "host_daemon_restarted",
  "host_connection_lost",
  "host_shutdown",
  "host_disconnected",
  "thread_stopped",
  "thread_command_failed",
  "thread_provisioning_failed",
  "provider_process_exited",
  "provider_turn_start_failed",
  "provider_turn_start_deadline",
  "provider_error",
  "provider_auth_error",
  "provider_billing_error",
  "provider_rate_limit",
  "provider_quota_exceeded",
  "provider_overloaded",
  "provider_context_length",
  "provider_model_unavailable",
  "provider_network_error",
  "provider_timeout",
  "provider_server_error",
  "provider_invalid_request",
  "provider_not_found",
  "provider_cancelled",
  "provider_session_not_found",
  "provider_cli_missing",
  "provider_cli_unsupported_version",
  "server_internal_error",
  "request_timeout",
  "db_busy",
  "db_locked",
  "db_corrupt",
  "db_io_error",
  "db_constraint",
  "fs_enospc",
  "fs_emfile",
  "fs_enoent",
  "fs_eacces",
  "fs_eperm",
  "voice_timeout",
  "voice_connection_error",
  "voice_upstream_error",
  "voice_empty_result",
  "voice_transcription_failed",
  "claude_model_confirmation_rejected",
  "claude_model_confirmation_timeout",
  "claude_model_confirmation_transport",
  "claude_model_confirmation_unknown",
  "startup_failed",
  "web_http_error",
  "web_request_timeout",
  "web_null_dereference",
  "web_not_a_function",
  "web_fetch_failed",
  "web_json_parse_failed",
  "web_chunk_load_failed",
  "web_resize_observer_loop",
  "web_react_invariant",
  "web_range_error",
  "web_reference_error",
  "web_uri_error",
  "dom_abort_error",
  "dom_quota_exceeded",
  "dom_not_allowed",
  "dom_security_error",
  "dom_network_error",
  "dom_invalid_state",
  "other",
] as const;

const httpRoutePattern =
  /^\/api\/v1\/(?:[a-z0-9_-]+|:[a-zA-Z][a-zA-Z0-9_]*)(?:\/(?:[a-z0-9_-]+|:[a-zA-Z][a-zA-Z0-9_]*))*$/u;

const deadlineSitePattern =
  /^(?:app:\/\/\/(?:apps\/(?:app|server|host-daemon)|packages\/[a-z][a-z0-9-]*)\/src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.[cm]?[jt]sx?|app:\/\/\/(?:assets\/[A-Za-z0-9_-]+\.(?:js|mjs)|(?:server|host-daemon)\/dist\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js|dist\/(?:start-server|omnyo-app|bb-app|host-daemon)\.js)|plugins\/(?:runtime\/server\/[a-f0-9]{64}\/[a-f0-9]{64}\/server\.cjs|cache\/(?:builtin\/(?:identity_v1_[a-f0-9]{64}|[a-f0-9-]{36})|identity-v1\/[a-z0-9-]{1,96}\/[a-f0-9]{64})\/dist\/server\.js)|sha256:[a-f0-9]{16}):[1-9][0-9]{0,7}:[0-9]{1,7}$/u;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readAllowedCommandErrorCode(
  value: unknown,
): (typeof commandErrorCodes)[number] | undefined {
  return allowed(value, commandErrorCodes);
}

export function readAllowedTransportCode(
  value: unknown,
): (typeof transportCodes)[number] | undefined {
  return allowed(value, transportCodes);
}

export function readAllowedProviderId(
  value: unknown,
): (typeof providerIds)[number] | undefined {
  return allowed(value, providerIds);
}

export function readAllowedProviderCategory(
  value: unknown,
): (typeof providerCategories)[number] | undefined {
  return allowed(value, providerCategories);
}

export function readAllowedHttpMethod(
  value: unknown,
): (typeof httpMethods)[number] | undefined {
  return allowed(value, httpMethods);
}

export function readAllowedFailureCode(
  value: unknown,
): (typeof failureCodes)[number] | undefined {
  return allowed(value, failureCodes);
}

export function readSafeHttpRoute(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 120) return undefined;

  return httpRoutePattern.test(value) ? value : undefined;
}

interface GeneralErrorDiagnosticContext {
  operation: (typeof operations)[number];
  stage: (typeof stages)[number];
  failureClass: (typeof failureClasses)[number];
  outcome: (typeof outcomes)[number];
  retryable?: boolean;
  attempt?: number;
  approvalDenialCount?: number;
  inputAccepted?: boolean;
  durationMs?: number;
  status?: number;
  transportCode?: (typeof transportCodes)[number];
  voiceFailureCode?: (typeof localVoiceFailureCodes)[number];
  commandErrorCode?: (typeof commandErrorCodes)[number];
  failureCode?: (typeof failureCodes)[number];
  reactErrorCode?: number;
  providerId?: (typeof providerIds)[number];
  providerCategory?: (typeof providerCategories)[number];
  httpMethod?: (typeof httpMethods)[number];
  httpRoute?: string;
  uncaughtOrigin?: (typeof uncaughtOrigins)[number];
  deadlineSite?: string;
  deadlineDelayMs?: number;
  dependency?: (typeof dependencies)[number];
  operationId?: string;
  itemCount?: number;
}

export interface TimelineProjectionDiagnosticContext {
  operation: "timeline-read";
  stage: "execute";
  failureClass: "internal";
  outcome: "terminal";
  reason: "missing-turn-start";
  source: "turn/completed" | "turn/input/accepted" | "message";
  projectionEventCount: number;
  projectionMessageCount: number;
  projectionStartSequence: number;
  projectionEndSequence: number;
  failureSequence: number;
  turnEventCount: number;
  turnStartCount: number;
  eventsOrdered: boolean;
  storedStart:
    | "unknown"
    | "missing"
    | "before-window"
    | "in-window"
    | "after-failure";
  storedStartSequence?: number;
}

export type SplitLoadDiagnosticContext = {
  operation: "split-load";
  outcome: "terminal";
  attempt: number;
  assetName?: string;
  online?: boolean;
} & (
  | {
      stage: "download";
      kind: "http";
      failureClass: "upstream-rejected";
      status: number;
      downloadPhase?: "request" | "body";
    }
  | {
      stage: "download";
      kind: "timeout";
      failureClass: "timeout";
      downloadPhase?: "request" | "body";
      assetAttemptId?: string;
    }
  | {
      stage: "download";
      kind: "network";
      failureClass: "connection";
      downloadPhase?: "request" | "body";
      assetAttemptId?: string;
    }
  | {
      stage: "import";
      kind: "module";
      failureClass: "unknown";
      preflight?: "downloaded" | "unlisted";
      importFailure?: "fetch" | "css-preload" | "syntax" | "exception";
    }
);

export type ErrorDiagnosticContext =
  | GeneralErrorDiagnosticContext
  | SplitLoadDiagnosticContext
  | TimelineProjectionDiagnosticContext;

export interface ErrorReportIdentity {
  service: "coordinator" | "desktop" | "host-daemon" | "web";
  release?: string;
  runtimeRelease?: string;
  sourceRevision?: string;
  webOrigin?: string;
  platform?: string;
  arch?: string;
  runtime?: { name: string; version: string };
}

function allowed<T extends string>(
  value: unknown,
  values: readonly T[],
): T | undefined {
  return values.find((candidate) => candidate === value);
}

function boundedNumber(
  value: unknown,
  maximum: number,
  minimum = 0,
): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
    ? Math.round(value)
    : undefined;
}

function readBoundedField(
  value: object,
  key: string,
  maximum: number,
  minimum = 0,
): number | undefined {
  return boundedNumber(Reflect.get(value, key), maximum, minimum);
}

function assignDefined<T extends object>(target: T, entries: Partial<T>): T {
  for (const [key, val] of Object.entries(entries)) {
    if (val !== undefined) {
      Reflect.set(target, key, val);
    }
  }

  return target;
}

export function readDiagnosticAssetName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;

  const hash = value.match(
    /^[A-Za-z0-9_-]{1,96}-([A-Za-z0-9_-]{8})\.(?:js|css)$/,
  )?.[1];

  return hash !== undefined && /[A-Z0-9_-]/.test(hash) ? value : undefined;
}

export const SPLIT_ASSET_ATTEMPT_HEADER = "x-omnyo-asset-attempt";

export function isSplitDiagnosticAssetPath(path: string): boolean {
  return (
    path.startsWith("/assets/") &&
    readDiagnosticAssetName(path.slice("/assets/".length)) !== undefined
  );
}

export function readSplitAssetAttemptId(value: unknown): string | undefined {
  return typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
    ? value
    : undefined;
}

function readSplitLoadDiagnosticContext(
  value: object,
): SplitLoadDiagnosticContext | undefined {
  const stage: unknown = Reflect.get(value, "stage");
  const kind: unknown = Reflect.get(value, "kind");
  const attempt = boundedNumber(Reflect.get(value, "attempt"), 1_000, 1);

  if (attempt === undefined || Reflect.get(value, "outcome") !== "terminal")
    return undefined;
  const assetName = readDiagnosticAssetName(Reflect.get(value, "assetName"));
  const online: unknown = Reflect.get(value, "online");

  const base = {
    operation: "split-load" as const,
    outcome: "terminal" as const,
    attempt,
    ...(assetName === undefined ? {} : { assetName }),
    ...(typeof online === "boolean" ? { online } : {}),
  };

  if (stage === "import" && kind === "module") {
    const preflight = allowed(Reflect.get(value, "preflight"), [
      "downloaded",
      "unlisted",
    ]);

    const importFailure = allowed(Reflect.get(value, "importFailure"), [
      "fetch",
      "css-preload",
      "syntax",
      "exception",
    ]);

    return {
      ...base,
      stage,
      kind,
      failureClass: "unknown",
      ...(preflight === undefined ? {} : { preflight }),
      ...(importFailure === undefined ? {} : { importFailure }),
    };
  }

  if (stage !== "download") return undefined;

  const downloadPhase = allowed(Reflect.get(value, "downloadPhase"), [
    "request",
    "body",
  ]);

  const download = {
    ...base,
    ...(downloadPhase === undefined ? {} : { downloadPhase }),
  };

  if (kind === "timeout" || kind === "network") {
    const assetAttemptId =
      downloadPhase === "request"
        ? readSplitAssetAttemptId(Reflect.get(value, "assetAttemptId"))
        : undefined;

    const correlated = {
      ...download,
      ...(assetAttemptId === undefined ? {} : { assetAttemptId }),
    };

    return kind === "timeout"
      ? { ...correlated, stage, kind, failureClass: "timeout" }
      : { ...correlated, stage, kind, failureClass: "connection" };
  }

  const status = boundedNumber(Reflect.get(value, "status"), 599, 100);

  return kind === "http" && status !== undefined
    ? { ...download, stage, kind, status, failureClass: "upstream-rejected" }
    : undefined;
}

export function readErrorDiagnosticContext(
  value: unknown,
): ErrorDiagnosticContext | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  if (Reflect.get(value, "operation") === "split-load")
    return readSplitLoadDiagnosticContext(value);

  if (
    Reflect.get(value, "operation") === "timeline-read" &&
    Reflect.get(value, "reason") === "missing-turn-start"
  )
    return readTimelineProjectionDiagnosticContext(value);
  const operation = allowed(Reflect.get(value, "operation"), operations);
  const stage = allowed(Reflect.get(value, "stage"), stages);

  const failureClass = allowed(
    Reflect.get(value, "failureClass"),
    failureClasses,
  );

  const outcome = allowed(Reflect.get(value, "outcome"), outcomes);

  if (!operation || !stage || !failureClass || !outcome) return undefined;

  const context: GeneralErrorDiagnosticContext = {
    operation,
    stage,
    failureClass,
    outcome,
  };

  const retryable: unknown = Reflect.get(value, "retryable");
  const operationId: unknown = Reflect.get(value, "operationId");
  const deadlineSite: unknown = Reflect.get(value, "deadlineSite");
  const failureCode = readAllowedFailureCode(Reflect.get(value, "failureCode"));

  const inputAccepted: unknown = Reflect.get(value, "inputAccepted");

  const approvalDenialCount: unknown = Reflect.get(
    value,
    "approvalDenialCount",
  );

  const dependency = allowed(Reflect.get(value, "dependency"), dependencies);

  return assignDefined(context, {
    retryable: typeof retryable === "boolean" ? retryable : undefined,
    operationId:
      typeof operationId === "string" && uuidPattern.test(operationId)
        ? operationId
        : undefined,
    attempt: readBoundedField(value, "attempt", 1_000),
    inputAccepted:
      operation === "provider-request" &&
      outcome === "terminal" &&
      failureClass === "unknown" &&
      failureCode === "provider_error" &&
      typeof inputAccepted === "boolean"
        ? inputAccepted
        : undefined,
    approvalDenialCount:
      operation === "thread-interrupted" &&
      failureCode === "codex_approval_limit" &&
      Reflect.get(value, "providerId") === "codex" &&
      Number.isInteger(approvalDenialCount)
        ? boundedNumber(approvalDenialCount, 1_000, 1)
        : undefined,
    durationMs: readBoundedField(value, "durationMs", 86_400_000),
    status: readBoundedField(value, "status", 599, 100),
    transportCode: readAllowedTransportCode(
      Reflect.get(value, "transportCode"),
    ),
    commandErrorCode: readAllowedCommandErrorCode(
      Reflect.get(value, "commandErrorCode"),
    ),
    failureCode,
    reactErrorCode:
      operation === "web-runtime" && failureCode === "web_react_invariant"
        ? readBoundedField(value, "reactErrorCode", 99_999)
        : undefined,
    providerId: readAllowedProviderId(Reflect.get(value, "providerId")),
    providerCategory: readAllowedProviderCategory(
      Reflect.get(value, "providerCategory"),
    ),
    httpMethod: readAllowedHttpMethod(Reflect.get(value, "httpMethod")),
    httpRoute: readSafeHttpRoute(Reflect.get(value, "httpRoute")),
    uncaughtOrigin: allowed(
      Reflect.get(value, "uncaughtOrigin"),
      uncaughtOrigins,
    ),
    deadlineSite:
      typeof deadlineSite === "string" &&
      deadlineSite.length <= 240 &&
      deadlineSitePattern.test(deadlineSite)
        ? deadlineSite
        : undefined,
    deadlineDelayMs: readBoundedField(value, "deadlineDelayMs", 86_400_000),
    dependency,
    voiceFailureCode:
      operation === "voice-transcription" && dependency === "local-voice"
        ? readLocalVoiceFailureCode(Reflect.get(value, "voiceFailureCode"))
        : undefined,
    itemCount: readBoundedField(value, "itemCount", 100_000),
  });
}

function readTimelineProjectionDiagnosticContext(
  value: object,
): TimelineProjectionDiagnosticContext | undefined {
  const source = allowed(Reflect.get(value, "source"), [
    "turn/completed",
    "turn/input/accepted",
    "message",
  ]);

  const storedStart = allowed(Reflect.get(value, "storedStart"), [
    "unknown",
    "missing",
    "before-window",
    "in-window",
    "after-failure",
  ]);

  const eventsOrdered: unknown = Reflect.get(value, "eventsOrdered");

  const counts = {
    projectionEventCount: readBoundedField(
      value,
      "projectionEventCount",
      10_000_000,
    ),
    projectionMessageCount: readBoundedField(
      value,
      "projectionMessageCount",
      10_000_000,
    ),
    projectionStartSequence: readBoundedField(
      value,
      "projectionStartSequence",
      Number.MAX_SAFE_INTEGER,
    ),
    projectionEndSequence: readBoundedField(
      value,
      "projectionEndSequence",
      Number.MAX_SAFE_INTEGER,
    ),
    failureSequence: readBoundedField(
      value,
      "failureSequence",
      Number.MAX_SAFE_INTEGER,
    ),
    turnEventCount: readBoundedField(value, "turnEventCount", 10_000_000),
    turnStartCount: readBoundedField(value, "turnStartCount", 10_000_000),
  };

  const storedStartSequence = readBoundedField(
    value,
    "storedStartSequence",
    Number.MAX_SAFE_INTEGER,
  );

  if (
    !source ||
    !storedStart ||
    typeof eventsOrdered !== "boolean" ||
    counts.projectionEventCount === undefined ||
    counts.projectionMessageCount === undefined ||
    counts.projectionStartSequence === undefined ||
    counts.projectionEndSequence === undefined ||
    counts.failureSequence === undefined ||
    counts.turnEventCount === undefined ||
    counts.turnStartCount === undefined ||
    Reflect.get(value, "stage") !== "execute" ||
    Reflect.get(value, "failureClass") !== "internal" ||
    Reflect.get(value, "outcome") !== "terminal"
  )
    return undefined;

  return {
    operation: "timeline-read",
    stage: "execute",
    failureClass: "internal",
    outcome: "terminal",
    reason: "missing-turn-start",
    source,
    storedStart,
    eventsOrdered,
    projectionEventCount: counts.projectionEventCount,
    projectionMessageCount: counts.projectionMessageCount,
    projectionStartSequence: counts.projectionStartSequence,
    projectionEndSequence: counts.projectionEndSequence,
    failureSequence: counts.failureSequence,
    turnEventCount: counts.turnEventCount,
    turnStartCount: counts.turnStartCount,
    ...(storedStartSequence === undefined ? {} : { storedStartSequence }),
  };
}

export function ownedErrorSource(value: string): string | undefined {
  if (value.length > 1_024) return undefined;
  const path = value.replaceAll("\\", "/").split(/[?#]/, 1)[0] ?? "";

  const source = path.match(
    /(?:^|\/)((?:apps\/(?:app|server|host-daemon)|packages\/[a-z][a-z0-9-]*)\/src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.[cm]?[jt]sx?)$/,
  )?.[1];

  const asset = path.match(
    /(?:^|\/)(assets\/[A-Za-z0-9_-]+\.(?:js|mjs))$/,
  )?.[1];

  const runtime = path.match(
    /(?:^|\/)((?:server|host-daemon)\/dist\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js|dist\/(?:start-server|omnyo-app|bb-app|host-daemon)\.js)$/,
  )?.[1];

  const owned = source ?? asset ?? runtime;

  return owned === undefined ? undefined : `app:///${owned}`;
}

function readPluginOverlayContext(value: unknown) {
  if (typeof value !== "object" || value === null) return undefined;
  const pluginId: unknown = Reflect.get(value, "pluginId");
  const bundleHash: unknown = Reflect.get(value, "bundleHash");

  if (
    typeof pluginId !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,95}$/.test(pluginId)
  )
    return undefined;

  return {
    pluginId,
    ...(typeof bundleHash === "string" && /^[a-f0-9]{16}$/.test(bundleHash)
      ? { bundleHash }
      : {}),
  };
}

function ownedLocalVoiceSource(source: string): string | undefined {
  if (source.length > 1_024) return undefined;
  const path = source.replaceAll("\\", "/").split(/[?#]/, 1)[0] ?? "";

  const match = path.match(
    /(?:^|\/)(?:(standalone-plugins\/local-voice\/(?:server\.ts|dist\/server\.js)|builtin-plugins\/local-voice\/dist\/server\.js|plugins\/cache\/builtin\/identity_v1_[a-f0-9]{64}\/dist\/server\.js|plugins\/runtime\/server\/7bc46bf5b13670cef58d9412dae6b06c2098204257a4c962f92d0bae7b53bc4a\/[a-f0-9]{64}\/server\.cjs)|plugins\/cache\/builtin\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/dist\/server\.js)$/u,
  );

  if (match === null) return undefined;

  return match[1] ?? "builtin-plugins/local-voice/dist/server.js";
}

function scrubFrame(
  frame: StackFrame,
  overlayAsset: { path: string; origin: string | undefined } | undefined,
  localVoice: boolean,
): StackFrame | undefined {
  const source = frame.filename ?? frame.abs_path ?? "";

  const pluginSource =
    overlayAsset !== undefined && source.length <= 1_024
      ? source.split(/[?#]/, 1)[0]
      : undefined;

  const localVoiceSource = localVoice
    ? ownedLocalVoiceSource(source)
    : undefined;

  const filename =
    overlayAsset !== undefined &&
    (pluginSource === overlayAsset.path ||
      pluginSource === `app://${overlayAsset.path}` ||
      (overlayAsset.origin !== undefined &&
        pluginSource === `${overlayAsset.origin}${overlayAsset.path}`))
      ? `app://${overlayAsset.path}`
      : localVoiceSource === undefined
        ? ownedErrorSource(source)
        : `app:///${localVoiceSource}`;

  if (filename === undefined) return undefined;

  return assignDefined<StackFrame>(
    { filename },
    {
      module: allowed(frame.module, modules),
      lineno: boundedNumber(frame.lineno, 100_000_000, 1),
      colno: boundedNumber(frame.colno, 100_000_000),
      in_app: typeof frame.in_app === "boolean" ? frame.in_app : undefined,
    },
  );
}

function diagnosticSummary(context: ErrorDiagnosticContext): string {
  if (context.operation === "split-load") {
    return context.stage === "import"
      ? `Web feature import failed: ${context.importFailure ?? "unclassified"}`
      : `Web feature download failed: ${context.kind === "http" ? `HTTP ${context.status}` : context.kind}`;
  }

  if ("reason" in context) return "Timeline projection is missing a turn start";

  const labels = {
    request: "Request failed",
    "thread-startup": "Thread startup failed",
    "thread-interrupted": "Thread interrupted",
    "claude-model-confirmation": "Claude model confirmation failed",
    "timeline-read": "Timeline read failed",
    "provider-request": "Provider request failed",
    "voice-transcription": "Voice transcription failed",
    plugin: "Plugin operation failed",
    startup: "Process startup failed",
    "uncaught-exception": "Uncaught process failure",
    "web-runtime": "Web runtime error",
    onboarding: "Onboarding failed",
  };

  const base = `${labels[context.operation]}: ${context.voiceFailureCode ?? context.failureClass}`;

  const codeLabel =
    context.failureCode === undefined
      ? undefined
      : context.reactErrorCode !== undefined
        ? `${context.failureCode} #${context.reactErrorCode}`
        : context.failureCode;

  const withCode = codeLabel ? `${base} [${codeLabel}]` : base;

  if (
    context.operation === "request" &&
    context.httpMethod !== undefined &&
    context.httpRoute !== undefined
  ) {
    return `${withCode} (${context.httpMethod} ${context.httpRoute})`;
  }

  return withCode;
}

function scrubException(
  exception: Exception,
  context: ErrorDiagnosticContext | undefined,
  overlayAsset: Parameters<typeof scrubFrame>[1],
): Exception {
  const type = allowed(exception.type, exceptionTypes) ?? "Error";

  const result: Exception = {
    type,
    value: context === undefined ? type : diagnosticSummary(context),
  };

  const module = allowed(exception.module, modules);

  if (module !== undefined) result.module = module;
  const mechanismType = allowed(exception.mechanism?.type, mechanisms);

  if (mechanismType !== undefined) {
    result.mechanism = { type: mechanismType };

    if (typeof exception.mechanism?.handled === "boolean")
      result.mechanism.handled = exception.mechanism.handled;
  }

  const frames = exception.stacktrace?.frames?.slice(-80).flatMap((frame) => {
    const safe = scrubFrame(
      frame,
      overlayAsset,
      context?.operation === "voice-transcription" &&
        context.dependency === "local-voice",
    );

    return safe === undefined ? [] : [safe];
  });

  if (frames !== undefined && frames.length > 0) result.stacktrace = { frames };

  return result;
}

export function scrubDiagnosticErrorEvent(
  event: Event,
  identity?: ErrorReportIdentity,
): ErrorEvent {
  const diagnostic = readErrorDiagnosticContext(event.contexts?.diagnostic);

  const overlay =
    identity?.service === "web"
      ? readPluginOverlayContext(event.contexts?.pluginOverlay)
      : undefined;

  const overlayAsset =
    overlay?.bundleHash === undefined
      ? undefined
      : {
          path: `/api/v1/plugin-app-assets/${overlay.bundleHash}/app.js`,
          origin: identity?.webOrigin,
        };

  const result: ErrorEvent = { type: undefined };

  if (
    typeof event.event_id === "string" &&
    /^[0-9a-f]{32}$/i.test(event.event_id)
  )
    result.event_id = event.event_id;

  if (typeof event.timestamp === "number" && Number.isFinite(event.timestamp))
    result.timestamp = event.timestamp;
  result.level = event.level === "fatal" ? "fatal" : "error";

  if (identity !== undefined) {
    result.tags = { service: identity.service };
    result.platform = identity.service === "web" ? "javascript" : "node";

    const stage = allowed(event.tags?.stage, [
      "plugin",
      "request",
      "startup",
      "uncaught-exception",
    ]);

    if (stage !== undefined) result.tags.stage = stage;

    if (identity.release !== undefined) result.release = identity.release;
    result.environment = "production";

    if (identity.platform !== undefined)
      result.tags.platform = identity.platform;

    if (identity.arch !== undefined) result.tags.arch = identity.arch;

    if (identity.runtime !== undefined)
      result.contexts = { runtime: { ...identity.runtime } };

    if (
      identity.runtimeRelease !== undefined ||
      identity.sourceRevision !== undefined
    ) {
      result.contexts = {
        ...result.contexts,
        artifact: {
          ...(identity.runtimeRelease === undefined
            ? {}
            : { runtimeRelease: identity.runtimeRelease }),
          ...(identity.sourceRevision === undefined
            ? {}
            : { sourceRevision: identity.sourceRevision }),
        },
      };
    }
  }

  if (diagnostic !== undefined) {
    result.contexts = { ...result.contexts, diagnostic: { ...diagnostic } };

    if (
      identity?.service === "coordinator" &&
      diagnostic.operation === "thread-interrupted"
    )
      result.user = { ip_address: "0.0.0.0" };

    const extraFingerprint: string[] = [];

    if (diagnostic.operation !== "split-load" && !("reason" in diagnostic)) {
      if (diagnostic.failureCode !== undefined) {
        extraFingerprint.push(diagnostic.failureCode);

        if (result.tags !== undefined) {
          result.tags.failure_code = diagnostic.failureCode;
        }
      }

      if (diagnostic.reactErrorCode !== undefined) {
        extraFingerprint.push(`react-${diagnostic.reactErrorCode}`);
      }

      if (diagnostic.providerId !== undefined && result.tags !== undefined) {
        result.tags.provider = diagnostic.providerId;
      }

      if (
        diagnostic.providerCategory !== undefined &&
        result.tags !== undefined
      ) {
        result.tags.provider_category = diagnostic.providerCategory;
      }

      if (
        diagnostic.operation === "request" &&
        diagnostic.httpRoute !== undefined
      ) {
        extraFingerprint.push(diagnostic.httpRoute);
      }
    }

    result.fingerprint = [
      "{{ default }}",
      diagnostic.operation,
      diagnostic.failureClass,
      ...extraFingerprint,
    ];

    if (
      "voiceFailureCode" in diagnostic &&
      diagnostic.voiceFailureCode !== undefined
    )
      result.fingerprint.push(diagnostic.voiceFailureCode);
  }

  if (overlay !== undefined)
    result.contexts = { ...result.contexts, pluginOverlay: overlay };

  if (event.exception?.values !== undefined)
    result.exception = {
      values: event.exception.values
        .slice(-8)
        .map((exception) =>
          scrubException(exception, diagnostic, overlayAsset),
        ),
    };
  else if (event.message !== undefined || event.logentry !== undefined)
    result.message =
      diagnostic === undefined ? "Error" : diagnosticSummary(diagnostic);

  const images = event.debug_meta?.images?.slice(0, 80).flatMap((image) => {
    if (
      image.type !== "sourcemap" ||
      typeof image.code_file !== "string" ||
      typeof image.debug_id !== "string" ||
      !uuidPattern.test(image.debug_id)
    )
      return [];
    const codeFile = ownedErrorSource(image.code_file);

    return codeFile === undefined
      ? []
      : [
          {
            type: "sourcemap" as const,
            code_file: codeFile,
            debug_id: image.debug_id,
          },
        ];
  });

  if (images !== undefined && images.length > 0) result.debug_meta = { images };

  return result;
}

export interface ErrorReportingEligibility {
  enabled: boolean;
  generation: number;
}

export function createErrorReportingBoundary(
  eligibility: () => ErrorReportingEligibility,
  scrub: (event: Event, hint?: EventHint) => Event,
): {
  integration: Integration;
  beforeSend: (event: ErrorEvent, hint: EventHint) => ErrorEvent | null;
  transport: (transport: Transport) => Transport;
} {
  const tokenKey = Symbol("capture eligibility");
  const snapshots = new WeakMap<object, ErrorReportingEligibility>();
  const pending = new Map<string, number>();

  const eligible = (snapshot: ErrorReportingEligibility | undefined) => {
    const current = eligibility();

    return (
      snapshot?.enabled === true &&
      current.enabled &&
      snapshot.generation === current.generation
    );
  };

  const mark = (hint: EventHint | undefined): EventHint => {
    const token = {};
    snapshots.set(token, { ...eligibility() });
    const marked = { ...hint, [tokenKey]: token };

    return marked;
  };

  const read = (hint: EventHint | undefined) => {
    const token: unknown =
      hint === undefined ? undefined : Reflect.get(hint, tokenKey);

    return typeof token === "object" && token !== null
      ? snapshots.get(token)
      : undefined;
  };

  const prepare = (event: Event, hint: EventHint | undefined): Event | null => {
    const snapshot = read(hint);

    if (!eligible(snapshot)) return null;
    const result = scrub(event, hint);
    const diagnostic = readErrorDiagnosticContext(result.contexts?.diagnostic);

    if (
      result.level !== "fatal" &&
      diagnostic !== undefined &&
      diagnostic.outcome !== "terminal"
    )
      return null;

    if (result.event_id !== undefined && snapshot !== undefined)
      pending.set(result.event_id, snapshot.generation);

    return result;
  };

  return {
    integration: {
      name: "OmnyoErrorReportingBoundary",
      setup(client: Client) {
        for (const method of [
          "captureException",
          "captureMessage",
          "captureEvent",
        ] as const) {
          const original = client[method].bind(client) as (
            first: never,
            ...rest: unknown[]
          ) => string;

          const hintIndex = method === "captureMessage" ? 2 : 1;

          client[method] = ((first: never, ...rest: unknown[]) => {
            if (!eligibility().enabled) return "";
            rest[hintIndex - 1] = mark(
              rest[hintIndex - 1] as EventHint | undefined,
            );

            return original(first, ...rest);
          }) as Client[typeof method];
        }
      },
      processEvent: (event, hint) =>
        event.type === "feedback"
          ? prepare(event, hint)
          : eligible(read(hint))
            ? event
            : null,
    },
    beforeSend: (event, hint) => {
      const prepared = prepare(event, hint);

      return prepared === null ? null : { ...prepared, type: undefined };
    },
    transport(transport) {
      return {
        flush: (timeout) => transport.flush(timeout),
        send(envelope: Envelope) {
          const items: EventItem[] = [];

          for (const [header, payload] of envelope[1]) {
            if (
              (header.type !== "event" && header.type !== "feedback") ||
              typeof payload !== "object" ||
              payload === null ||
              !("event_id" in payload) ||
              typeof payload.event_id !== "string"
            )
              continue;
            const generation = pending.get(payload.event_id);
            pending.delete(payload.event_id);

            if (
              !eligible(
                generation === undefined
                  ? undefined
                  : { enabled: true, generation },
              )
            )
              continue;

            if (
              !("type" in payload) ||
              (payload.type !== undefined && payload.type !== "feedback")
            )
              continue;
            items.push([{ type: header.type }, scrub(payload)]);
          }

          if (items.length === 0) return Promise.resolve({});
          const eventId = items[0]?.[1].event_id;

          if (eventId === undefined) return Promise.resolve({});

          const safeEnvelope: EventEnvelope = [
            { event_id: eventId, sent_at: new Date().toISOString() },
            items,
          ];

          return transport.send(safeEnvelope);
        },
      };
    },
  };
}

import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  captureProcessError,
  type ErrorDiagnosticContext,
} from "@omnyo/process-utils/error-reporting";
import {
  readAllowedTransportCode,
  readLocalVoiceFailureCode,
} from "@omnyo/process-utils/error-reporting-privacy";
import type { AiServiceRegistration } from "./ai-service-registry.js";
import {
  AiTaskEmptyResultError,
  isAiTaskAvailable,
  runAiTask,
} from "./ai-tasks.js";
import type { VoiceTranscriptionContext } from "@omnyo/server-contract";

interface TranscribeVoiceInputArgs {
  file: File;
  prompt?: string;
  signal: AbortSignal;
  diagnostic?: VoiceTranscriptionContext;
  willRetryProviderFailure?: boolean;
}

const VOICE_TRANSCRIPTION_MAX_BYTES = 25 * 1024 * 1024;

export function resolveVoiceTranscriptionEnabled(
  deps: LoggedWorkSessionDeps,
): boolean {
  return isAiTaskAvailable(deps, "voice");
}

function trimPrompt(prompt: string | undefined): string | null {
  const trimmed = prompt?.trim() ?? "";

  return trimmed.length > 0 ? trimmed : null;
}

function readVoiceErrorTransportCode(error: unknown) {
  let current: unknown = error;

  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== "object" || current === null) return undefined;
    const code = readAllowedTransportCode(Reflect.get(current, "code"));

    if (code !== undefined) return code;
    current = Reflect.get(current, "cause");
  }

  return undefined;
}

function readVoiceErrorHttpStatus(error: unknown): number | undefined {
  let current: unknown = error;

  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== "object" || current === null) return undefined;

    for (const key of ["status", "statusCode", "httpStatusCode"]) {
      const value: unknown = Reflect.get(current, key);

      if (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 400 &&
        value <= 599
      ) {
        return value;
      }
    }

    current = Reflect.get(current, "cause");
  }

  return undefined;
}

function classifyVoiceTranscriptionDiagnostic(
  reason: "failed" | "timeout",
  error: unknown,
  durationMs: number,
  diagnostic: VoiceTranscriptionContext | undefined,
  service?: AiServiceRegistration,
): ErrorDiagnosticContext {
  const localVoice =
    service?.pluginId === "local-voice" && service.id === "local-voice";

  const voiceFailureCode =
    localVoice && error instanceof Error && "code" in error
      ? readLocalVoiceFailureCode(error.code)
      : undefined;

  const base = {
    operation: "voice-transcription" as const,
    stage: "complete" as const,
    outcome: "terminal" as const,
    dependency: (localVoice ? "local-voice" : "provider") as
      | "local-voice"
      | "provider",
    ...(voiceFailureCode === undefined ? {} : { voiceFailureCode }),
    durationMs,
    ...(diagnostic === undefined
      ? {}
      : {
          operationId: diagnostic.recordingId,
          attempt: diagnostic.attempt,
        }),
  };

  if (reason === "timeout") {
    return {
      ...base,
      failureClass: "timeout",
      failureCode: "voice_timeout",
      retryable: true,
    };
  }

  if (error instanceof AiTaskEmptyResultError) {
    return {
      ...base,
      failureClass: "empty-result",
      failureCode: "voice_empty_result",
      retryable: false,
    };
  }

  const transportCode = readVoiceErrorTransportCode(error);

  if (transportCode !== undefined) {
    return {
      ...base,
      failureClass: transportCode.includes("TIMEOUT")
        ? "timeout"
        : "connection",
      failureCode: transportCode.includes("TIMEOUT")
        ? "voice_timeout"
        : "voice_connection_error",
      transportCode,
      retryable: false,
    };
  }

  const status = readVoiceErrorHttpStatus(error);

  if (status !== undefined) {
    return {
      ...base,
      failureClass:
        status >= 500 ? "upstream-unavailable" : "upstream-rejected",
      failureCode: "voice_upstream_error",
      status,
      retryable: status >= 500 || status === 429,
    };
  }

  if (
    service?.id === "local-voice" ||
    (error instanceof Error && "code" in error)
  ) {
    return {
      ...base,
      failureClass: "sdk-rejected",
      failureCode: "voice_transcription_failed",
      retryable: false,
    };
  }

  return {
    ...base,
    failureClass: "internal",
    failureCode: "voice_transcription_failed",
    retryable: false,
  };
}

export async function transcribeVoiceInput(
  deps: LoggedWorkSessionDeps,
  args: TranscribeVoiceInputArgs,
): Promise<string> {
  if (args.file.size === 0) {
    throw new ApiError(400, "invalid_request", "Audio file must not be empty");
  }

  if (args.file.size > VOICE_TRANSCRIPTION_MAX_BYTES) {
    throw new ApiError(400, "invalid_request", "Audio file exceeds 25MB limit");
  }

  const hint = trimPrompt(args.prompt);

  const outcome = await runAiTask(deps, {
    task: "voice",
    label: "Voice transcription",
    signal: args.signal,
    logContext: args.diagnostic,
    call: (service, signal) => {
      if (service.transcribe === null) {
        throw new Error("This service does not transcribe audio");
      }

      return service.transcribe(args.file, { signal, hint });
    },
    accept: (raw) => (typeof raw === "string" ? raw.trim() || null : null),
  });

  if (outcome.ok) {
    return outcome.value;
  }

  if (
    !args.willRetryProviderFailure &&
    (outcome.reason === "failed" || outcome.reason === "timeout")
  ) {
    captureProcessError(
      outcome.error ?? new Error("Voice transcription failed"),
      {
        level: "error",
        stage: "request",
        diagnostic: classifyVoiceTranscriptionDiagnostic(
          outcome.reason,
          outcome.error,
          outcome.durationMs,
          args.diagnostic,
          outcome.service,
        ),
      },
    );
  }

  switch (outcome.reason) {
    case "off":
    case "unavailable":
      throw new ApiError(501, "not_configured", outcome.message);
    case "timeout":
      throw new ApiError(
        504,
        "transcription_timeout",
        "Voice transcription timed out",
        true,
      );
    case "failed":
      throw new ApiError(502, "provider_rpc_error", outcome.message);
    case "cancelled":
      throw new ApiError(400, "cancelled", "Voice transcription was cancelled");
  }
}

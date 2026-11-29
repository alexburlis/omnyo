import type { ProviderRawEvent } from "@omnyo/domain";
import { providerRawEventSchema } from "@omnyo/domain";
import type { ThreadDelta } from "../thread-delta.js";
import type { ProviderVisibilityMetadata } from "./provider-visibility.js";
import type { JsonRpcMessage } from "./runtime-json-rpc.js";

export interface StringRecord {
  [key: string]: unknown;
}

export function isRecord(value: unknown): value is StringRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getRecordProperty(
  value: StringRecord,
  key: string,
): StringRecord | null {
  const next = value[key];

  return isRecord(next) ? next : null;
}

export function getStringProperty(
  value: StringRecord,
  key: string,
): string | undefined {
  const next = value[key];

  return typeof next === "string" ? next : undefined;
}

export function getRawSdkMessage(event: JsonRpcMessage): StringRecord | null {
  if (event.method !== "sdk/message") {
    return null;
  }

  if (!isRecord(event.params)) {
    return null;
  }

  const message = event.params["message"];

  return isRecord(message) ? message : null;
}

export function createDeltaVisibilityHelpers(
  visibilityMetadata: ProviderVisibilityMetadata,
) {
  const toRawEvent = (rawEvent: JsonRpcMessage): ProviderRawEvent => {
    const parsed = providerRawEventSchema.safeParse(rawEvent);

    if (parsed.success) {
      return parsed.data;
    }

    return {
      jsonrpc: "2.0",
      ...(rawEvent.id !== undefined ? { id: rawEvent.id } : {}),
      method: rawEvent.method,
      params: {
        serializationError:
          "Provider raw event params were not JSON-serializable.",
      },
    };
  };

  const sdkEnvelopeFor = (message: unknown): JsonRpcMessage => ({
    jsonrpc: "2.0",
    method: "sdk/message",
    params: { message },
  });

  const noTurnFallbackFor = (args: {
    rawEvent: JsonRpcMessage;
  }): { raw: ProviderRawEvent; rawType: string } | undefined => {
    const description = visibilityMetadata.describeRawEvent(args.rawEvent);

    if (description.coverage !== "unknown") {
      return undefined;
    }

    return {
      raw: toRawEvent(args.rawEvent),
      rawType: description.kind,
    };
  };

  const unhandledDeltas = (args: {
    rawEvent: JsonRpcMessage;
    rawType?: string;
    providerTurnId?: string;
    parentRef?: string;
  }): ThreadDelta[] => {
    const description = visibilityMetadata.describeRawEvent(args.rawEvent);

    if (description.coverage !== "unknown" && args.rawType === undefined) {
      return [];
    }

    return [
      {
        kind: "unhandled",
        raw: toRawEvent(args.rawEvent),
        rawType: args.rawType ?? description.kind,
        vouchedTurn: args.providerTurnId !== undefined,
        ...(args.providerTurnId !== undefined
          ? { providerTurnId: args.providerTurnId }
          : {}),
        ...(args.parentRef !== undefined ? { parentRef: args.parentRef } : {}),
      },
    ];
  };

  const unexpectedSdkEventDeltas = (args: {
    message: unknown;
    providerTurnId?: string;
    parentRef?: string;
  }): ThreadDelta[] =>
    unhandledDeltas({
      rawEvent: sdkEnvelopeFor(args.message),
      providerTurnId: args.providerTurnId,
      parentRef: args.parentRef,
    });

  return {
    toRawEvent,
    sdkEnvelopeFor,
    noTurnFallbackFor,
    unhandledDeltas,
    unexpectedSdkEventDeltas,
  };
}

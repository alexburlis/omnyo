import { z } from "zod";
import { BRIDGE_JSON_RPC_ERRORS } from "../errors.js";
import { initializeParamsSchema } from "../handshake.js";
import { BRIDGE_NOTIFICATION_METHODS } from "../notifications.js";
import {
  providerInstallationRunParamsSchema,
  providerInstallationStatusParamsSchema,
  providerMaintenanceParamsSchema,
} from "../provider-maintenance.js";
import {
  BRIDGE_REQUEST_METHODS,
  modelListParamsSchema,
  skillsConfigureParamsSchema,
  threadArchiveParamsSchema,
  threadDiscardParamsSchema,
  threadForkParamsSchema,
  threadGoalClearParamsSchema,
  threadNameSetParamsSchema,
  threadResumeParamsSchema,
  threadSpeedSetParamsSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  threadUnarchiveParamsSchema,
  turnStartParamsSchema,
  turnSteerParamsSchema,
} from "../requests.js";
import {
  THREAD_DELTA_NOTIFICATION_METHOD,
  type ThreadDelta,
} from "../thread-delta.js";
import {
  BridgeRecoveryError,
  createBridgeIo,
  createBridgeLineHandler,
  type BridgeJsonRpcId,
  type BridgeSendError,
} from "./bridge-harness.js";
import {
  decodeBridgeJsonRpcResponse,
  type BridgeJsonRpcResponse,
} from "./bridge-tool-calls.js";
import {
  experimental_defineProviderBridge,
  type ProviderBridgeContext,
  type ProviderBridgeEntry,
} from "./provider-bridge-entry.js";
import {
  createBridgeCommandDecoder,
  createBridgeRuntimeRequestBroker,
  type BridgeCommandDiscriminatedUnion,
  type BridgeRuntimeRequestBroker,
} from "./runtime-json-rpc.js";

export const STANDARD_BRIDGE_COMMAND_PARAMS = {
  [BRIDGE_REQUEST_METHODS.initialize]: initializeParamsSchema,
  [BRIDGE_REQUEST_METHODS.modelList]: modelListParamsSchema,
  [BRIDGE_REQUEST_METHODS.providerHealth]: providerMaintenanceParamsSchema,
  [BRIDGE_REQUEST_METHODS.providerUsage]: providerMaintenanceParamsSchema,
  [BRIDGE_REQUEST_METHODS.providerInstallationStatus]:
    providerInstallationStatusParamsSchema,
  [BRIDGE_REQUEST_METHODS.providerInstallationRun]:
    providerInstallationRunParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadStart]: threadStartParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadResume]: threadResumeParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadFork]: threadForkParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadStop]: threadStopParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadDiscard]: threadDiscardParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadNameSet]: threadNameSetParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadArchive]: threadArchiveParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadUnarchive]: threadUnarchiveParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadGoalClear]: threadGoalClearParamsSchema,
  [BRIDGE_REQUEST_METHODS.threadSpeedSet]: threadSpeedSetParamsSchema,
  [BRIDGE_REQUEST_METHODS.turnStart]: turnStartParamsSchema,
  [BRIDGE_REQUEST_METHODS.turnSteer]: turnSteerParamsSchema,
  [BRIDGE_REQUEST_METHODS.skillsConfigure]: skillsConfigureParamsSchema,
} as const;

export type StandardBridgeMethod = keyof typeof STANDARD_BRIDGE_COMMAND_PARAMS;

export function createStandardBridgeCommandSchema<
  const TMethods extends readonly StandardBridgeMethod[],
  const TOverrides extends Partial<Record<TMethods[number], z.ZodTypeAny>> = {},
>(
  methods: TMethods,
  overrides?: TOverrides,
): z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      method: z.ZodLiteral<TMethods[number]>;
      params: TMethods[number] extends keyof TOverrides
        ? TOverrides[TMethods[number]] extends z.ZodTypeAny
          ? TOverrides[TMethods[number]]
          : (typeof STANDARD_BRIDGE_COMMAND_PARAMS)[TMethods[number]]
        : (typeof STANDARD_BRIDGE_COMMAND_PARAMS)[TMethods[number]];
    }>,
    ...z.ZodObject<{
      method: z.ZodLiteral<TMethods[number]>;
      params: TMethods[number] extends keyof TOverrides
        ? TOverrides[TMethods[number]] extends z.ZodTypeAny
          ? TOverrides[TMethods[number]]
          : (typeof STANDARD_BRIDGE_COMMAND_PARAMS)[TMethods[number]]
        : (typeof STANDARD_BRIDGE_COMMAND_PARAMS)[TMethods[number]];
    }>[],
  ],
  "method"
> {
  type Variant = z.ZodObject<{
    method: z.ZodLiteral<TMethods[number]>;
    params: TMethods[number] extends keyof TOverrides
      ? TOverrides[TMethods[number]] extends z.ZodTypeAny
        ? TOverrides[TMethods[number]]
        : (typeof STANDARD_BRIDGE_COMMAND_PARAMS)[TMethods[number]]
      : (typeof STANDARD_BRIDGE_COMMAND_PARAMS)[TMethods[number]];
  }>;

  const variants = methods.map((method) => {
    const override = overrides
      ? (overrides as Record<string, z.ZodTypeAny | undefined>)[method]
      : undefined;

    return z.object({
      method: z.literal(method),
      params: override ?? STANDARD_BRIDGE_COMMAND_PARAMS[method],
    });
  });

  if (variants.length === 0) {
    throw new Error("createStandardBridgeCommandSchema requires >= 1 method");
  }

  return z.discriminatedUnion("method", [
    variants[0]!,
    ...variants.slice(1),
  ] as [Variant, ...Variant[]]);
}

export interface BridgeRuntime {
  send: (message: unknown) => void;
  sendResult: (id: BridgeJsonRpcId, result: unknown) => void;
  sendError: BridgeSendError;
  sendNotification: (method: string, params: Record<string, unknown>) => void;
  sendThreadDeltas: (threadId: string, deltas: readonly ThreadDelta[]) => void;
  sendThreadIdentity: (args: {
    threadId: string;
    providerThreadId: string;
    sessionRestorable?: boolean;
  }) => void;
  sendSessionReplaced: (args: {
    threadId: string;
    providerThreadId: string | null;
    reason: string;
    contextLost?: boolean;
    showRuntimeNote?: boolean;
  }) => void;
  emitSessionError: (args: {
    threadId?: string;
    providerThreadId?: string;
    message: string;
  }) => void;
  runtimeRequestBroker: BridgeRuntimeRequestBroker;
  handleLine: (line: string) => void;
  providerBridge: ProviderBridgeEntry;
  triggerShutdown: (reason: "close" | "sigterm" | "sigint") => void;
  finishShutdown: (code?: number) => Promise<void>;
}

export function createBridgeRuntime<TCommand extends { method: string }>(args: {
  commandSchema: BridgeCommandDiscriminatedUnion<TCommand>;
  handleRequest: (request: TCommand & { id: BridgeJsonRpcId }) => Promise<void>;
  onResponse?: (response: BridgeJsonRpcResponse) => boolean | void;
  mapRequestError?: (error: unknown) => unknown;
  onDecodeError?: (
    decoded:
      | { kind: "unknown-method"; id: BridgeJsonRpcId; method: string }
      | {
          kind: "invalid-params";
          id: BridgeJsonRpcId;
          method: string;
          issues: string;
        },
  ) => void;
  onStart?: (context: ProviderBridgeContext) => void;
  onShutdown?: (reason: "close" | "sigterm" | "sigint") => void;
  write?: (line: string) => void;
}): BridgeRuntime {
  const { send, sendError, sendResult } = createBridgeIo<unknown>({
    write: args.write,
  });

  const runtimeRequestBroker = createBridgeRuntimeRequestBroker({ send });
  const decodeCommand = createBridgeCommandDecoder(args.commandSchema);
  let shuttingDown = false;
  let closeTemp: (() => Promise<void>) | undefined;

  const sendNotification = (
    method: string,
    params: Record<string, unknown>,
  ): void => {
    send({ jsonrpc: "2.0", method, params });
  };

  const sendThreadDeltas = (
    threadId: string,
    deltas: readonly ThreadDelta[],
  ): void => {
    if (deltas.length === 0) return;
    sendNotification(THREAD_DELTA_NOTIFICATION_METHOD, { threadId, deltas });
  };

  const sendThreadIdentity = (identity: {
    threadId: string;
    providerThreadId: string;
    sessionRestorable?: boolean;
  }): void => {
    sendNotification(BRIDGE_NOTIFICATION_METHODS.threadIdentity, identity);
  };

  const sendSessionReplaced = (replaced: {
    threadId: string;
    providerThreadId: string | null;
    reason: string;
    contextLost?: boolean;
    showRuntimeNote?: boolean;
  }): void => {
    sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, replaced);
  };

  const emitSessionError = (err: {
    threadId?: string;
    providerThreadId?: string;
    message: string;
  }): void => {
    sendNotification(BRIDGE_NOTIFICATION_METHODS.error, err);
  };

  const handleParsedMessage = (message: unknown): void => {
    const response = decodeBridgeJsonRpcResponse(message);

    if (response !== null) {
      if (args.onResponse?.(response) === true) return;
      runtimeRequestBroker.handleResponse(response);

      return;
    }

    const decoded = decodeCommand(message);

    switch (decoded.kind) {
      case "ignored":
        return;
      case "unknown-method":
        args.onDecodeError?.(decoded);
        sendError(
          decoded.id,
          BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          `Unknown method: ${decoded.method}`,
        );

        return;
      case "invalid-params":
        args.onDecodeError?.(decoded);
        sendError(
          decoded.id,
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          `Invalid params for ${decoded.method}: ${decoded.issues}`,
        );

        return;
      case "request":
        void args.handleRequest(decoded.request).catch((rawError: unknown) => {
          const error = args.mapRequestError
            ? args.mapRequestError(rawError)
            : rawError;

          if (error instanceof BridgeRecoveryError) {
            sendError(decoded.request.id, error.code, error.message, {
              recovery: error.recovery,
            });

            return;
          }

          const messageText =
            error instanceof Error ? error.message : String(error);

          sendError(
            decoded.request.id,
            BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
            messageText,
          );
        });
    }
  };

  const handleLine = createBridgeLineHandler({ handleParsedMessage });

  const triggerShutdown = (reason: "close" | "sigterm" | "sigint"): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    runtimeRequestBroker.rejectAll(new Error("Bridge shutting down"));
    args.onShutdown?.(reason);
  };

  const finishShutdown = async (code = 0): Promise<void> => {
    try {
      if (closeTemp !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined;

        try {
          await Promise.race([
            closeTemp(),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 3_000);
              timer.unref?.();
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
    } catch {}

    process.exit(code);
  };

  const providerBridge = experimental_defineProviderBridge({
    handleLine,
    start: (context) => {
      closeTemp = context.closeTemp;
      args.onStart?.(context);
    },
    onClose: () => triggerShutdown("close"),
    onSigterm: () => triggerShutdown("sigterm"),
    onSigint: () => triggerShutdown("sigint"),
  });

  return {
    send,
    sendResult,
    sendError,
    sendNotification,
    sendThreadDeltas,
    sendThreadIdentity,
    sendSessionReplaced,
    emitSessionError,
    runtimeRequestBroker,
    handleLine,
    providerBridge,
    triggerShutdown,
    finishShutdown,
  };
}

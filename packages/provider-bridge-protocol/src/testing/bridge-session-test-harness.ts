import type { ThreadEvent } from "@omnyo/domain";
import { z } from "zod";
import type { BridgeExecutionOptions } from "../execution-options.js";
import {
  BRIDGE_REQUEST_METHODS,
  threadIdentityResultSchema,
} from "../requests.js";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "../version.js";
import { assembleCapturedThreadEvents } from "./bridge-delta-assembly.js";
import {
  createBridgeJsonRpcTestHarness,
  type BridgeJsonRpcLineHandler,
  type BridgeJsonRpcObject,
  type BridgeJsonRpcOutputMessage,
} from "./bridge-json-rpc-test-helpers.js";

export type ExecutionOptionsPreset =
  | "full"
  | "accept-edits-ask"
  | "accept-edits-deny"
  | "auto-ask"
  | "auto-deny";

export function executionOptionsPreset(
  preset: ExecutionOptionsPreset = "full",
  overrides: Partial<BridgeExecutionOptions> = {},
): BridgeExecutionOptions {
  if (preset === "full") {
    return {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
      ...overrides,
    } as BridgeExecutionOptions;
  }

  if (preset === "accept-edits-ask" || preset === "accept-edits-deny") {
    return {
      permissionMode: "accept-edits",
      permissionScope: "workspace",
      approvalReviewer: "user",
      permissionEscalation: preset === "accept-edits-ask" ? "ask" : "deny",
      ...overrides,
    } as BridgeExecutionOptions;
  }

  return {
    permissionMode: "auto",
    permissionScope: "workspace",
    approvalReviewer: "automatic",
    permissionEscalation: preset === "auto-ask" ? "ask" : "deny",
    ...overrides,
  } as BridgeExecutionOptions;
}

export interface BridgeSessionTestHarness {
  readonly messages: BridgeJsonRpcOutputMessage[];
  takeMessages: () => BridgeJsonRpcOutputMessage[];
  request: (
    method: string,
    params?: BridgeJsonRpcObject,
  ) => Promise<BridgeJsonRpcOutputMessage>;
  initialize: (
    params?: BridgeJsonRpcObject,
  ) => Promise<BridgeJsonRpcOutputMessage>;
  startThread: (args?: {
    threadId?: string;
    cwd?: string;
    options?: BridgeExecutionOptions;
    input?: BridgeJsonRpcObject["input"];
    extra?: BridgeJsonRpcObject;
  }) => Promise<{
    response: BridgeJsonRpcOutputMessage;
    threadId: string;
    providerThreadId: string;
  }>;
  resumeThread: (args: {
    threadId: string;
    providerThreadId: string;
    cwd?: string;
    options?: BridgeExecutionOptions;
    extra?: BridgeJsonRpcObject;
  }) => Promise<BridgeJsonRpcOutputMessage>;
  forkThread: (args: {
    threadId: string;
    sourceProviderThreadId: string;
    sourceProviderCheckpointId?: string;
    cwd?: string;
    options?: BridgeExecutionOptions;
    extra?: BridgeJsonRpcObject;
  }) => Promise<{
    response: BridgeJsonRpcOutputMessage;
    threadId: string;
    providerThreadId: string;
  }>;
  startTurn: (args: {
    threadId: string;
    providerThreadId: string;
    text?: string;
    input?: BridgeJsonRpcObject["input"];
    clientRequestId?: string;
    options?: BridgeExecutionOptions;
    extra?: BridgeJsonRpcObject;
  }) => Promise<BridgeJsonRpcOutputMessage>;
  steerTurn: (args: {
    threadId: string;
    providerThreadId: string;
    expectedTurnId: string;
    text?: string;
    input?: BridgeJsonRpcObject["input"];
    clientRequestId?: string;
    options?: BridgeExecutionOptions;
  }) => Promise<BridgeJsonRpcOutputMessage>;
  stopThread: (
    threadId: string,
    providerThreadId: string,
    intent?: "interrupt" | "release",
    activeTurnId?: string | null,
  ) => Promise<BridgeJsonRpcOutputMessage>;
  notifications: (method?: string) => BridgeJsonRpcOutputMessage[];
  deltasOf: (threadId?: string) => unknown[];
  assembledEvents: () => ThreadEvent[];
  waitFor: <T>(
    predicate: () => T | undefined | false | null,
    label: string,
    timeoutMs?: number,
  ) => Promise<T>;
  waitForMessage: (
    predicate: (message: BridgeJsonRpcOutputMessage) => boolean,
    label: string,
    timeoutMs?: number,
  ) => Promise<BridgeJsonRpcOutputMessage>;
  dispose: () => Promise<void>;
  restore: () => void;
}

const deltaListSchema = z.object({
  threadId: z.string(),
  deltas: z.array(z.unknown()),
});

export function createBridgeSessionTestHarness(args: {
  handleLine: BridgeJsonRpcLineHandler;
  providerId?: string;
  defaultCwd?: string;
  defaultOptions?: BridgeExecutionOptions;
  timeoutMs?: number;
}): BridgeSessionTestHarness {
  const providerId = args.providerId ?? "test-provider";
  const defaultCwd = args.defaultCwd ?? "/tmp";
  const defaultOptions = args.defaultOptions ?? executionOptionsPreset("full");
  const baseTimeoutMs = args.timeoutMs ?? 15_000;
  const jsonRpc = createBridgeJsonRpcTestHarness(args.handleLine);
  const startedThreads = new Map<string, string>();
  let nextId = 1;
  let nextTurnSeq = 1;

  const request = async (
    method: string,
    params: BridgeJsonRpcObject = {},
  ): Promise<BridgeJsonRpcOutputMessage> => {
    const id = nextId++;
    jsonRpc.sendRequest(id, method, params);

    return jsonRpc.waitForResponse(id);
  };

  const initialize = (params: BridgeJsonRpcObject = {}) =>
    request(BRIDGE_REQUEST_METHODS.initialize, {
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      client: { name: "test", version: "1.0.0" },
      ...params,
    });

  const startThread: BridgeSessionTestHarness["startThread"] = async (
    input = {},
  ) => {
    const threadId = input.threadId ?? `thread-${nextId}`;

    const response = await request(BRIDGE_REQUEST_METHODS.threadStart, {
      threadId,
      cwd: input.cwd ?? defaultCwd,
      options: (input.options ??
        defaultOptions) as unknown as BridgeJsonRpcObject["options"],
      instructionMode: "default",
      ...(input.input !== undefined ? { input: input.input } : {}),
      ...(input.extra ?? {}),
    });

    if (response.error) {
      throw new Error(`thread/start failed: ${response.error.message}`);
    }

    const { providerThreadId } = threadIdentityResultSchema.parse(
      response.result,
    );

    startedThreads.set(threadId, providerThreadId);

    return { response, threadId, providerThreadId };
  };

  const forkThread: BridgeSessionTestHarness["forkThread"] = async (input) => {
    const response = await request(BRIDGE_REQUEST_METHODS.threadFork, {
      threadId: input.threadId,
      sourceProviderThreadId: input.sourceProviderThreadId,
      ...(input.sourceProviderCheckpointId !== undefined
        ? { sourceProviderCheckpointId: input.sourceProviderCheckpointId }
        : {}),
      cwd: input.cwd ?? defaultCwd,
      options: (input.options ??
        defaultOptions) as unknown as BridgeJsonRpcObject["options"],
      instructionMode: "default",
      ...(input.extra ?? {}),
    });

    if (response.error) {
      throw new Error(`thread/fork failed: ${response.error.message}`);
    }

    const { providerThreadId } = threadIdentityResultSchema.parse(
      response.result,
    );

    startedThreads.set(input.threadId, providerThreadId);

    return { response, threadId: input.threadId, providerThreadId };
  };

  const stopThread: BridgeSessionTestHarness["stopThread"] = async (
    threadId,
    providerThreadId,
    intent = "release",
    activeTurnId = null,
  ) => {
    startedThreads.delete(threadId);

    return request(BRIDGE_REQUEST_METHODS.threadStop, {
      threadId,
      providerThreadId,
      intent,
      activeTurnId,
    });
  };

  const waitFor: BridgeSessionTestHarness["waitFor"] = async (
    predicate,
    label,
    timeoutMs = baseTimeoutMs,
  ) => {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const value = predicate();

      if (value !== undefined && value !== false && value !== null) {
        return value;
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    throw new Error(`Timed out waiting for ${label}`);
  };

  return {
    get messages() {
      return jsonRpc.messages;
    },
    takeMessages: () => jsonRpc.takeMessages(),
    request,
    initialize,
    startThread,
    resumeThread: (input) =>
      request(BRIDGE_REQUEST_METHODS.threadResume, {
        threadId: input.threadId,
        providerThreadId: input.providerThreadId,
        cwd: input.cwd ?? defaultCwd,
        options: (input.options ??
          defaultOptions) as unknown as BridgeJsonRpcObject["options"],
        instructionMode: "default",
        ...(input.extra ?? {}),
      }),
    forkThread,
    startTurn: (input) =>
      request(BRIDGE_REQUEST_METHODS.turnStart, {
        threadId: input.threadId,
        providerThreadId: input.providerThreadId,
        input: input.input ?? [{ type: "text", text: input.text ?? "hello" }],
        clientRequestId: input.clientRequestId ?? `creq_test_${nextTurnSeq++}`,
        options: (input.options ??
          defaultOptions) as unknown as BridgeJsonRpcObject["options"],
        ...(input.extra ?? {}),
      }),
    steerTurn: (input) =>
      request(BRIDGE_REQUEST_METHODS.turnSteer, {
        threadId: input.threadId,
        providerThreadId: input.providerThreadId,
        expectedTurnId: input.expectedTurnId,
        input: input.input ?? [{ type: "text", text: input.text ?? "steer" }],
        clientRequestId: input.clientRequestId ?? `creq_test_${nextTurnSeq++}`,
        options: (input.options ??
          defaultOptions) as unknown as BridgeJsonRpcObject["options"],
      }),
    stopThread,
    notifications: (method) =>
      jsonRpc.messages.filter(
        (m) =>
          m.method !== undefined &&
          (method === undefined || m.method === method),
      ),
    deltasOf: (threadId) =>
      jsonRpc.messages
        .filter((m) => m.method === "thread/delta")
        .flatMap((m) => {
          const parsed = deltaListSchema.safeParse(m.params);

          if (!parsed.success) return [];

          if (threadId !== undefined && parsed.data.threadId !== threadId) {
            return [];
          }

          return parsed.data.deltas;
        }),
    assembledEvents: () =>
      assembleCapturedThreadEvents(jsonRpc.messages, providerId),
    waitFor,
    waitForMessage: (predicate, label, timeoutMs) =>
      waitFor(() => jsonRpc.messages.find(predicate), label, timeoutMs),
    dispose: async () => {
      try {
        for (const [threadId, providerThreadId] of [
          ...startedThreads.entries(),
        ]) {
          await stopThread(threadId, providerThreadId, "release", null).catch(
            () => undefined,
          );
        }
      } finally {
        jsonRpc.restore();
      }
    },
    restore: () => jsonRpc.restore(),
  };
}

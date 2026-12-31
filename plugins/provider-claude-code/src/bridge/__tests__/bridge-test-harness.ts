import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CanUseTool,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  type JsonValue,
} from "@omnyo/plugin-sdk/provider-bridge";
import {
  experimental_createBridgeSessionTestHarness as createBridgeSessionTestHarness,
  experimental_executionOptionsPreset as executionOptionsPreset,
  type BridgeJsonRpcLineHandler,
  type BridgeJsonRpcOutputMessage,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import { vi } from "vitest";
import type { ClaudeUserQuestionInput } from "../../interactive-contract.js";
import type { buildSessionOptions } from "../session-options.js";

export type BridgeSessionOptions = ReturnType<typeof buildSessionOptions>;

export type BridgeSessionHooks = NonNullable<BridgeSessionOptions["hooks"]>;

export type BridgePreToolUseHooks = NonNullable<
  BridgeSessionHooks["PreToolUse"]
>;

export type BridgePreToolUseHook =
  BridgePreToolUseHooks[number]["hooks"][number];

export type SdkResultUsage = Extract<SDKMessage, { type: "result" }>["usage"];

export type ExecutionOptions = ReturnType<typeof executionOptionsPreset>;

export interface ControlledClaudeQuery {
  applyFlagSettings: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit(message: SDKMessage): void;
  fail(error: Error): void;
  finish(): void;
  getContextUsage: ReturnType<typeof vi.fn>;
  initializationResult: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  mcpServerStatus: ReturnType<typeof vi.fn>;
  setModel: ReturnType<typeof vi.fn>;
  setPermissionMode: ReturnType<typeof vi.fn>;
  [Symbol.asyncIterator](): AsyncIterator<SDKMessage>;
}

export interface ClaudeQueryCallOptions {
  allowDangerouslySkipPermissions?: boolean;
  allowedTools?: string[];
  canUseTool?: CanUseTool;
  disallowedTools?: string[];
  env?: Record<string, string | undefined>;
  extraArgs?: Record<string, string | null>;
  hooks?: BridgeSessionHooks;
  mcpServers?: BridgeSessionOptions["mcpServers"];
  model?: string;
  permissionMode?: string;
  resume?: string;
  sandbox?: BridgeSessionOptions["sandbox"];
  sessionId?: string;
  settingSources?: string[];
  settings?: BridgeSessionOptions["settings"];
  stderr?: (data: string) => void;
  systemPrompt?: BridgeSessionOptions["systemPrompt"];
}

export interface ClaudeQueryCall {
  options: ClaudeQueryCallOptions;
  prompt: AsyncIterable<SDKUserMessage>;
}

type QueryIteratorResult =
  | { result: IteratorResult<SDKMessage>; type: "result" }
  | { error: Error; type: "error" };

export const CLAUDE_EXECUTABLE_NAME =
  process.platform === "win32" ? "claude.exe" : "claude";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isClaudeQueryCall(value: unknown): value is ClaudeQueryCall {
  if (!isRecord(value) || !isRecord(value.options)) {
    return false;
  }

  const { prompt } = value;

  if (
    prompt === null ||
    typeof prompt !== "object" ||
    !(Symbol.asyncIterator in prompt)
  ) {
    return false;
  }

  return (
    value.options.canUseTool === undefined ||
    typeof value.options.canUseTool === "function"
  );
}

export function getLatestQueryCallFrom(
  queryMock: ReturnType<typeof vi.fn>,
): ClaudeQueryCall {
  const latestCall = queryMock.mock.calls.at(-1)?.[0];

  if (!isClaudeQueryCall(latestCall)) {
    throw new Error("Expected Claude SDK query options");
  }

  return latestCall;
}

export function createControlledClaudeQuery(): ControlledClaudeQuery {
  let finishNext: ((result: IteratorResult<SDKMessage>) => void) | undefined;
  let failNext: ((error: Error) => void) | undefined;
  const pendingResults: QueryIteratorResult[] = [];

  function pushResult(result: IteratorResult<SDKMessage>): void {
    if (finishNext) {
      const resolve = finishNext;
      finishNext = undefined;
      failNext = undefined;
      resolve(result);

      return;
    }

    pendingResults.push({ type: "result", result });
  }

  function pushError(error: Error): void {
    if (failNext) {
      const reject = failNext;
      finishNext = undefined;
      failNext = undefined;
      reject(error);

      return;
    }

    pendingResults.push({ type: "error", error });
  }

  const iterator: AsyncIterator<SDKMessage> = {
    next: () => {
      const pending = pendingResults.shift();

      if (pending?.type === "result") return Promise.resolve(pending.result);

      if (pending?.type === "error") return Promise.reject(pending.error);

      return new Promise<IteratorResult<SDKMessage>>((resolve, reject) => {
        finishNext = resolve;
        failNext = reject;
      });
    },
    return: async () => {
      finishNext = undefined;
      failNext = undefined;

      return { value: undefined, done: true };
    },
  };

  return {
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(() => pushResult({ value: undefined, done: true })),
    emit: (message: SDKMessage) => pushResult({ value: message, done: false }),
    fail: (error: Error) => pushError(error),
    finish: () => pushResult({ value: undefined, done: true }),
    getContextUsage: vi.fn().mockResolvedValue(null),
    initializationResult: vi.fn(),
    interrupt: vi.fn().mockResolvedValue(undefined),
    mcpServerStatus: vi
      .fn()
      .mockResolvedValue([{ name: "omnyo-bridge", status: "connected" }]),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    [Symbol.asyncIterator]: () => iterator,
  };
}

export async function readNextPrompt(
  call: ClaudeQueryCall,
): Promise<SDKUserMessage> {
  const result = await call.prompt[Symbol.asyncIterator]().next();

  if (result.done) {
    throw new Error("Expected Claude prompt input");
  }

  return result.value;
}

export async function readNextPromptText(
  call: ClaudeQueryCall,
): Promise<string> {
  const content = (await readNextPrompt(call)).message.content;

  if (typeof content !== "string") {
    throw new Error("Expected Claude prompt text content");
  }

  return content;
}

export async function invokeBridgeHooks(
  matchers:
    | readonly {
        hooks: readonly BridgePreToolUseHook[];
      }[]
    | undefined,
  input: Parameters<BridgePreToolUseHook>[0],
  toolUseId?: string,
): Promise<Awaited<ReturnType<BridgePreToolUseHook>>[]> {
  const outputs: Awaited<ReturnType<BridgePreToolUseHook>>[] = [];

  for (const matcher of matchers ?? []) {
    for (const hook of matcher.hooks) {
      outputs.push(
        await hook(input, toolUseId, {
          signal: new AbortController().signal,
        }),
      );
    }
  }

  return outputs;
}

export function createResultUsage(
  counts = { input: 0, output: 0, read: 0, write: 0 },
): SdkResultUsage {
  return {
    cache_creation: {
      ephemeral_1h_input_tokens: counts.write,
      ephemeral_5m_input_tokens: 0,
    },
    cache_creation_input_tokens: counts.write,
    cache_read_input_tokens: counts.read,
    fallback_credit: null,
    inference_geo: "",
    input_tokens: counts.input,
    iterations: [],
    output_tokens: counts.output,
    output_tokens_details: { thinking_tokens: 0 },
    server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
    service_tier: "standard",
    speed: "standard",
  };
}

export function createSystemInitMessage(
  sessionId: string,
  version = "2.1.322",
): SDKMessage {
  return {
    type: "system",
    subtype: "init",
    apiKeySource: "none",
    claude_code_version: version,
    cwd: "/tmp/worktree",
    tools: [],
    mcp_servers: [],
    model: "claude-opus-5-5",
    permissionMode: "default",
    slash_commands: [],
    output_style: "default",
    skills: [],
    plugins: [],
    uuid: "00000000-0000-4000-8000-000000000003",
    session_id: sessionId,
  };
}

export function createSuccessfulResultMessage(
  sessionId: string,
): Extract<SDKMessage, { type: "result"; subtype: "success" }> {
  return {
    type: "result",
    subtype: "success",
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    num_turns: 1,
    result: "ok",
    stop_reason: "end_turn",
    total_cost_usd: 0,
    usage: createResultUsage(),
    modelUsage: {},
    permission_denials: [],
    uuid: "00000000-0000-4000-8000-000000000004",
    session_id: sessionId,
  };
}

export function createErrorResultMessage(
  sessionId: string,
  errors: string[],
  uuid = "00000000-0000-4000-8000-000000000001",
): SDKMessage {
  return {
    type: "result",
    subtype: "error_during_execution",
    duration_ms: 0,
    duration_api_ms: 0,
    is_error: true,
    num_turns: 0,
    stop_reason: null,
    total_cost_usd: 0,
    usage: createResultUsage(),
    modelUsage: {},
    permission_denials: [],
    errors,
    uuid: uuid as `${string}-${string}-${string}-${string}-${string}`,
    session_id: sessionId,
  };
}

export function createAuthenticationErrorMessage(
  sessionId: string,
): SDKMessage {
  return {
    type: "assistant",
    error: "authentication_failed",
    message: {
      id: "authentication-error-message",
      type: "message",
      role: "assistant",
      container: null,
      content: [
        {
          type: "text",
          text: "Failed to authenticate: OAuth session expired and could not be refreshed",
          citations: null,
        },
      ],
      context_management: null,
      diagnostics: null,
      model: "<synthetic>",
      stop_details: null,
      stop_reason: "stop_sequence",
      stop_sequence: "",
      usage: createResultUsage(),
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-4000-8000-000000000002",
    session_id: sessionId,
  };
}

export function createAssistantToolUseMessage(args: {
  parentToolUseId: string | null;
  toolInput: Record<string, unknown>;
  toolName: string;
  toolUseId: string;
}): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `message-${args.toolUseId}`,
      type: "message",
      role: "assistant",
      container: null,
      content: [
        {
          type: "tool_use",
          id: args.toolUseId,
          name: args.toolName,
          input: args.toolInput,
        },
      ],
      context_management: null,
      diagnostics: null,
      model: "claude-sonnet-5",
      stop_details: null,
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: createResultUsage(),
    },
    parent_tool_use_id: args.parentToolUseId,
    uuid: `00000000-0000-4000-8000-${args.toolUseId}`,
    session_id: "session-1",
  };
}

export function createTempClaudeExecutable(tempDirs: string[]): {
  binDir: string;
  executablePath: string;
} {
  const binDir = mkdtempSync(join(tmpdir(), "omnyo-claude-path-"));
  tempDirs.push(binDir);
  const executablePath = join(binDir, CLAUDE_EXECUTABLE_NAME);
  writeFileSync(executablePath, "#!/bin/sh\nexit 0\n");
  chmodSync(executablePath, 0o755);

  return { binDir, executablePath };
}

export function createBridgeUserQuestionInput(): ClaudeUserQuestionInput {
  return {
    questions: [
      {
        question: "Which deployment target should I use?",
        header: "Target",
        options: [
          { label: "Staging", description: "Deploy to staging." },
          { label: "Production", description: "Deploy to production." },
        ],
        multiSelect: false,
      },
    ],
  };
}

export function defaultSessionInput(
  overrides: Partial<Parameters<typeof buildSessionOptions>[0]> = {},
): Parameters<typeof buildSessionOptions>[0] {
  return {
    chromeEnabled: false,
    disable1MContext: false,
    allowModelFallback: false,
    sandboxEnabled: true,
    codeMode: false,
    serviceTier: "default",
    workflowsEnabled: false,
    baseInstructions: "You are a coder.",
    cwd: "/tmp/worktree",
    instructionMode: "append",
    permissionMode: "default",
    permissionScope: "workspace",
    ...overrides,
  };
}

export function claudeOptions(
  preset: Parameters<typeof executionOptionsPreset>[0] = "accept-edits-ask",
  overrides: Record<string, unknown> = {},
): ExecutionOptions {
  return executionOptionsPreset(preset, {
    instructions: "test",
    providerOptions: { workflowsEnabled: false },
    ...overrides,
  } as Partial<ExecutionOptions>);
}

export function planCommandInput(text: string): JsonValue[] {
  return [
    {
      type: "text",
      text: `/plan ${text}`,
      mentions: [
        {
          start: 0,
          end: "/plan".length,
          resource: {
            kind: "command",
            trigger: "/",
            name: "plan",
            source: "command",
            origin: "builtin",
            label: "plan",
            argumentHint: null,
          },
        },
      ],
    },
  ];
}

export function skillMention(start: number, trigger: "$" | "/", name: string) {
  return {
    start,
    end: start + 1 + name.length,
    resource: {
      kind: "command",
      trigger,
      name,
      source: "skill",
      origin: "user",
      label: name,
      argumentHint: null,
    },
  };
}

export function interactionPayload(
  message: BridgeJsonRpcOutputMessage,
): Record<string, unknown> | undefined {
  if (
    message.method !== BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest ||
    !isRecord(message.params) ||
    !isRecord(message.params.payload)
  ) {
    return undefined;
  }

  return message.params.payload;
}

export function isApprovalInteraction(
  message: BridgeJsonRpcOutputMessage,
): boolean {
  return interactionPayload(message)?.kind === "approval";
}

export function isUserQuestionInteraction(
  message: BridgeJsonRpcOutputMessage,
): boolean {
  return interactionPayload(message)?.kind === "user_question";
}

export function getBridgeErrorMessages(
  messages: BridgeJsonRpcOutputMessage[],
): string[] {
  return messages.flatMap((message) => {
    if (message.method !== "error" || !isRecord(message.params)) {
      return [];
    }

    return typeof message.params.message === "string"
      ? [message.params.message]
      : [];
  });
}

export function getProviderThreadId(
  message: BridgeJsonRpcOutputMessage,
): string {
  if (
    !isRecord(message.result) ||
    typeof message.result.providerThreadId !== "string"
  ) {
    throw new Error("Expected response result with providerThreadId");
  }

  return message.result.providerThreadId;
}

export const defaultModelsResponse = {
  account: {},
  models: [
    {
      value: "default",
      displayName: "Default (recommended)",
      description:
        "Opus 4.8 with 1M context [NEW] · Most capable for complex work",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
    },
    {
      value: "claude-haiku-4-5",
      displayName: "Haiku",
      description: "Haiku 4.5",
    },
    {
      value: "claude-sonnet-4-6",
      displayName: "Sonnet",
      description: "Sonnet 4.6 · Best for everyday tasks",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high"],
    },
    {
      value: "claude-sonnet-4-6[1m]",
      displayName: "Sonnet (1M context)",
      description: "Sonnet 4.6 with 1M context · Billed as extra usage",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high"],
    },
  ],
};

export function createClaudeBridgeTestEnv(args: {
  handleLine: BridgeJsonRpcLineHandler;
  queryMock: ReturnType<typeof vi.fn>;
  captureQueries?: boolean;
}) {
  const queries: ControlledClaudeQuery[] = [];

  if (args.captureQueries !== false) {
    args.queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      queries.push(query);

      return query;
    });
  }

  const baseSession = createBridgeSessionTestHarness({
    handleLine: args.handleLine,
    providerId: "claude-code",
    defaultCwd: "/tmp/worktree",
    defaultOptions: claudeOptions(),
  });

  const session: typeof baseSession = {
    ...baseSession,
    get messages() {
      return baseSession.messages;
    },
    startTurn: (input) =>
      baseSession.startTurn({
        clientRequestId: "creq_abcdefghjk",
        ...input,
      }),
    steerTurn: (input) =>
      baseSession.steerTurn({
        clientRequestId: "creq_abcdefghjk",
        ...input,
      }),
  };

  const flushWork = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  const respond = (id: string | number | undefined, result: unknown): void => {
    args.handleLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };

  const respondError = (
    id: string | number | undefined,
    code: number,
    message: string,
  ): void => {
    args.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
    );
  };

  const latestCall = () => getLatestQueryCallFrom(args.queryMock);
  const latestOptions = () => latestCall().options;

  const canUseTool = (): CanUseTool => {
    const fn = latestOptions().canUseTool;

    if (!fn) throw new Error("Expected Claude SDK query to receive canUseTool");

    return fn;
  };

  const waitForBridgeRequest = async (
    matches: (message: BridgeJsonRpcOutputMessage) => boolean,
  ) =>
    session.waitFor(() => {
      const req = session.messages.find(matches);

      return req?.id !== undefined ? req : false;
    }, "bridge request");

  const forwardAskUserQuestion = async ({
    input = createBridgeUserQuestionInput(),
    toolUseID,
  }: {
    input?: ClaudeUserQuestionInput;
    toolUseID: string;
  }) => {
    const resultPromise = canUseTool()("AskUserQuestion", input, {
      requestId: "control-request",
      signal: new AbortController().signal,
      toolUseID,
    });

    const questionRequest = await waitForBridgeRequest(
      isUserQuestionInteraction,
    );

    return { questionRequest, resultPromise };
  };

  const stop = async (
    threadId: string,
    providerThreadId = threadId,
    intent: "interrupt" | "release" = "interrupt",
  ) => {
    const stopPromise = session.stopThread(threadId, providerThreadId, intent);
    await flushWork();
    queries.forEach((query) => query.finish());

    return stopPromise;
  };

  const cleanup = () => {
    queries.forEach((query) => query.finish());
    session.restore();
  };

  return {
    session,
    queries,
    respond,
    respondError,
    latestCall,
    latestOptions,
    canUseTool,
    waitForBridgeRequest,
    forwardAskUserQuestion,
    stop,
    cleanup,
    flushWork,
  };
}

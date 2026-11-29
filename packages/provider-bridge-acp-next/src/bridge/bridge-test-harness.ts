import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import {
  createStandaloneBuiltinCompactCommandInput,
  type DynamicTool,
  type PermissionMode,
  type PromptMode,
  type ReasoningLevel,
} from "@omnyo/domain";
import { THREAD_DELTA_NOTIFICATION_METHOD } from "@omnyo/provider-bridge-protocol";
import { ACP_BRIDGE_MCP_SERVER_NAME } from "@omnyo/provider-bridge-protocol/acp/tool-proxy-mcp";
import {
  createBridgeSessionTestHarness,
  executionOptionsPreset,
  type BridgeJsonRpcOutputMessage,
} from "@omnyo/provider-bridge-protocol/testing";
import { handleLine } from "./bridge.js";

export const FAKE_AGENT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fake-acp-agent.mjs",
);

export const CLIENT_REQUEST_ID = "creq_abcdefghjk";

export const realSetTimeout = setTimeout;

export interface AgentLaunchArgs {
  dialectId?: string;
  parameterizedModelPicker?: boolean;
  agent?: { command: string; args: string[] };
  envVars?: Record<string, string | undefined>;
  modelListArgs?: string[];
  selectFlag?: string;
  primaryModels?: string[];
  cwd?: string;
  modelPickerPrimaryModels?: string[];
  reasoningCli?: {
    flag: string;
    supportedLevels: ReasoningLevel[];
    levelValues?: Partial<Record<ReasoningLevel, string>>;
    defaultLevel?: ReasoningLevel;
  };
  nativeReasoning?: {
    configId: string;
    supportedLevels: ReasoningLevel[];
    levelValues?: Partial<Record<ReasoningLevel, string>>;
    defaultLevel?: ReasoningLevel;
  };
  permissionCli?: {
    full?: string[];
    workspaceWrite?: string[];
    readonly?: string[];
    insertAfterArgs?: number;
  };
}

export interface StartThreadArgs extends AgentLaunchArgs {
  permissionMode?: PermissionMode;
  promptMode?: PromptMode;
  permissionEscalation?: "ask" | "deny" | null;
  instructions?: string;
  dynamicTools?: DynamicTool[];
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: "default" | "fast";
  additionalWorkspaceWriteRoots?: string[];
}

export interface LoggedAcpRequest {
  method?: string;
  params?: Record<string, unknown>;
}

export function executionOptions(
  args: {
    permissionMode?: PermissionMode;
    promptMode?: PromptMode;
    permissionEscalation?: "ask" | "deny" | null;
    envVars?: Record<string, string | undefined>;
    instructions?: string;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: "default" | "fast";
    providerOptions?: Record<string, unknown>;
    sessionOptions?: Record<string, string | boolean>;
  } = {},
): Record<string, unknown> {
  const mode = args.permissionMode ?? "full";

  const preset =
    mode === "full"
      ? executionOptionsPreset("full")
      : mode === "auto"
        ? executionOptionsPreset(
            args.permissionEscalation === "deny" ? "auto-deny" : "auto-ask",
          )
        : executionOptionsPreset(
            args.permissionEscalation === "deny"
              ? "accept-edits-deny"
              : "accept-edits-ask",
          );

  return {
    ...preset,
    ...(args.permissionEscalation !== undefined
      ? { permissionEscalation: args.permissionEscalation }
      : {}),
    ...(args.promptMode ? { promptMode: args.promptMode } : {}),
    ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
    ...(args.envVars ? { envVars: args.envVars } : {}),
    ...(args.instructions ? { instructions: args.instructions } : {}),
    ...(args.model ? { model: args.model } : {}),
    ...(args.reasoningLevel ? { reasoningLevel: args.reasoningLevel } : {}),
    ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
    ...(args.providerOptions ? { providerOptions: args.providerOptions } : {}),
  };
}

export function acpLaunchSpec(args: AgentLaunchArgs): Record<string, unknown> {
  const agent = args.agent ?? {
    command: process.execPath,
    args: [FAKE_AGENT_PATH],
  };

  return {
    displayName: "Fake ACP",
    command: agent.command,
    args: agent.args,
    ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
    env: args.envVars ?? {},
    ...(args.modelListArgs
      ? {
          modelCli: {
            listArgs: [...agent.args, ...args.modelListArgs],
            ...(args.selectFlag ? { selectFlag: args.selectFlag } : {}),
            primaryModels: args.primaryModels ?? [],
          },
        }
      : {}),
    ...(args.reasoningCli ? { reasoningCli: args.reasoningCli } : {}),
    ...(args.nativeReasoning ? { nativeReasoning: args.nativeReasoning } : {}),
    ...(args.permissionCli ? { permissionCli: args.permissionCli } : {}),
  };
}

export function launchProviderOptions(
  args: AgentLaunchArgs,
): Record<string, unknown> {
  return {
    ...(args.dialectId ? { acpDialect: args.dialectId } : {}),
    ...(args.parameterizedModelPicker === true
      ? { parameterizedModelPicker: true }
      : {}),
    ...(args.modelPickerPrimaryModels
      ? { primaryModels: args.modelPickerPrimaryModels }
      : {}),
    acpLaunchSpec: acpLaunchSpec(args),
  };
}

export function compactCommandInput(): unknown[] {
  return JSON.parse(
    JSON.stringify(createStandaloneBuiltinCompactCommandInput()),
  ) as unknown[];
}

export function loggedPrompts(path: string): string[] {
  if (!existsSync(path)) return [];

  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string);
}

export function loggedAcpRequests(path: string): LoggedAcpRequest[] {
  if (!existsSync(path)) return [];

  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LoggedAcpRequest);
}

export function setConfigRequests(requestLog: string): unknown[] {
  return loggedAcpRequests(requestLog)
    .filter((request) => request.method === "session/set_config_option")
    .map((request) => request.params);
}

export async function waitForFileWithRealTimer(path: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(path)) return;

    await new Promise((resolveTick) => realSetTimeout(resolveTick, 20));
  }

  throw new Error(`Timed out waiting for ${path}`);
}

export function deltaKindsOf(message: BridgeJsonRpcOutputMessage): string[] {
  if (message.method !== THREAD_DELTA_NOTIFICATION_METHOD) return [];

  const params = message.params as { deltas?: { kind?: string }[] } | undefined;

  return (params?.deltas ?? []).map((delta) => delta.kind ?? "");
}

export function providerThreadIdOf(
  response: BridgeJsonRpcOutputMessage,
): string {
  const result = response.result;

  if (
    typeof result !== "object" ||
    result === null ||
    Array.isArray(result) ||
    typeof result.providerThreadId !== "string"
  ) {
    throw new Error(
      `construction response carries no providerThreadId: ${JSON.stringify(response)}`,
    );
  }

  return result.providerThreadId;
}

export function callDynamicToolBridge(args: {
  callId: string;
  host: string;
  port: number;
  threadId: string;
  token: string;
  tool: string;
  toolArguments: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<unknown> {
  return new Promise((resolveCall, rejectCall) => {
    const socket = createConnection({ host: args.host, port: args.port });
    let buffer = "";
    let settled = false;

    const rejectOnce = (error: Error) => {
      if (settled) return;

      settled = true;
      rejectCall(error);
    };

    const abort = () => {
      socket.destroy();
      rejectOnce(new Error("Cancelled by fixture"));
    };

    args.signal?.addEventListener("abort", abort, { once: true });
    socket.once("close", () =>
      args.signal?.removeEventListener("abort", abort),
    );
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({
          kind: "toolCall",
          arguments: args.toolArguments,
          callId: args.callId,
          threadId: args.threadId,
          token: args.token,
          tool: args.tool,
        })}\n`,
      );
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newlineIndex = buffer.indexOf("\n");

      if (newlineIndex === -1) return;

      const line = buffer.slice(0, newlineIndex);
      socket.end();

      if (settled) return;

      settled = true;

      try {
        resolveCall(JSON.parse(line));
      } catch (error) {
        rejectCall(error);
      }
    });
    socket.on("error", rejectOnce);
    socket.on("end", () => {
      if (!settled) {
        rejectOnce(
          new Error("Dynamic tool bridge socket closed without a response"),
        );
      }
    });
  });
}

export function createAcpBridgeTestEnv() {
  const workspaceDir = mkdtempSync(join(tmpdir(), "omnyo-acp-bridge-test-"));

  const session = createBridgeSessionTestHarness({
    handleLine,
    providerId: "acp",
    defaultCwd: workspaceDir,
  });

  const startedProviderThreadIds: string[] = [];
  const omnyoThreadIdByProviderThreadId = new Map<string, string>();
  let nextThreadSerial = 0;
  let nextRawRequestId = 10_000;

  const waitFor = async <T>(
    resolveValue: () => T | undefined,
    description: string,
    timeoutMs = 15_000,
  ): Promise<T> => {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const value = resolveValue();

      if (value !== undefined) return value;

      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${description}`);
      }

      await new Promise((resolveTick) => realSetTimeout(resolveTick, 20));
    }
  };

  const rawRequest = async (
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<BridgeJsonRpcOutputMessage> => {
    const id = nextRawRequestId++;
    handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));

    return waitFor(
      () => session.messages.find((m) => m.id === id),
      `response ${id}`,
      timeoutMs,
    );
  };

  const notifications = (method: string) => session.notifications(method);

  const threadEvents = (): Record<string, unknown>[] =>
    session.assembledEvents().map((event) => ({ ...event }));

  const threadEventsOfType = (type: string) =>
    threadEvents().filter((event) => event.type === type);

  const emittedDeltaKinds = () =>
    notifications(THREAD_DELTA_NOTIFICATION_METHOD).flatMap(deltaKindsOf);

  const omnyoThreadIdFor = (providerThreadId: string): string => {
    const recorded = omnyoThreadIdByProviderThreadId.get(providerThreadId);

    if (recorded !== undefined) return recorded;

    for (const message of notifications("thread/identity")) {
      const params = message.params;

      if (
        typeof params === "object" &&
        params !== null &&
        !Array.isArray(params) &&
        params.providerThreadId === providerThreadId &&
        typeof params.threadId === "string"
      ) {
        return params.threadId;
      }
    }

    throw new Error(`No Omnyo thread id recorded for ${providerThreadId}`);
  };

  const registerThread = (appThreadId: string, providerThreadId: string) => {
    startedProviderThreadIds.push(providerThreadId);
    omnyoThreadIdByProviderThreadId.set(providerThreadId, appThreadId);
  };

  const unregisterThread = (providerThreadId: string) => {
    const idx = startedProviderThreadIds.indexOf(providerThreadId);

    if (idx !== -1) startedProviderThreadIds.splice(idx, 1);
  };

  const startThread = async (
    args?: StartThreadArgs,
  ): Promise<{ appThreadId: string; providerThreadId: string }> => {
    nextThreadSerial += 1;
    const appThreadId = `thread-${nextThreadSerial}`;

    const response = await rawRequest("thread/start", {
      threadId: appThreadId,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        ...args,
        providerOptions: {
          ...launchProviderOptions(args ?? {}),
          ...(args?.additionalWorkspaceWriteRoots
            ? {
                additionalWorkspaceWriteRoots:
                  args.additionalWorkspaceWriteRoots,
              }
            : {}),
        },
      }),
      ...(args?.dynamicTools ? { dynamicTools: args.dynamicTools } : {}),
    });

    if (response.error) {
      throw new Error(`thread/start failed: ${response.error.message}`);
    }

    const providerThreadId = providerThreadIdOf(response);
    registerThread(appThreadId, providerThreadId);

    return { appThreadId, providerThreadId };
  };

  const startThreadResponse = async (
    envVars: Record<string, string | undefined>,
  ) => {
    nextThreadSerial += 1;

    return rawRequest("thread/start", {
      threadId: `thread-${nextThreadSerial}`,
      cwd: workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
    });
  };

  const stopThread = async (
    providerThreadId: string,
    intent: "interrupt" | "release" = "interrupt",
  ) => {
    unregisterThread(providerThreadId);

    return rawRequest("thread/stop", {
      threadId: omnyoThreadIdFor(providerThreadId),
      providerThreadId,
      intent,
      activeTurnId: null,
    });
  };

  const sendTurn = (
    method: "turn/start" | "turn/steer",
    providerThreadId: string,
    params: Record<string, unknown>,
  ) =>
    rawRequest(method, {
      threadId: omnyoThreadIdFor(providerThreadId),
      providerThreadId,
      clientRequestId: CLIENT_REQUEST_ID,
      options: executionOptions(),
      ...params,
    });

  const sendModelList = (
    args: AgentLaunchArgs & {
      modelLines?: string;
      selectedModel?: string;
      timeoutMs?: number;
    } = {},
  ) => {
    const { modelLines, selectedModel, timeoutMs, ...launch } = args;

    return rawRequest(
      "model/list",
      {
        ...(selectedModel === undefined ? {} : { selectedModel }),
        providerOptions: {
          ...(launch.dialectId ? { acpDialect: launch.dialectId } : {}),
          ...(launch.parameterizedModelPicker === true
            ? { parameterizedModelPicker: true }
            : {}),
          ...(launch.modelPickerPrimaryModels
            ? { primaryModels: launch.modelPickerPrimaryModels }
            : {}),
          acpLaunchSpec: acpLaunchSpec(
            modelLines === undefined
              ? launch
              : {
                  ...launch,
                  modelListArgs: launch.modelListArgs ?? ["--list-models"],
                  envVars: {
                    ...launch.envVars,
                    FAKE_ACP_MODEL_LINES: modelLines,
                  },
                },
          ),
        },
      },
      timeoutMs,
    );
  };

  const waitForTurnCompleted = (afterCount?: number) =>
    waitFor(
      () =>
        afterCount === undefined
          ? threadEventsOfType("turn/completed").at(-1)
          : threadEventsOfType("turn/completed").length > afterCount
            ? threadEventsOfType("turn/completed").at(-1)
            : undefined,
      "turn/completed thread event",
    );

  const agentMessageTexts = (): string[] => {
    const textsByItemId = new Map<string, string>();
    const order: string[] = [];

    const track = (itemId: string): void => {
      if (!textsByItemId.has(itemId)) {
        order.push(itemId);
        textsByItemId.set(itemId, "");
      }
    };

    for (const event of threadEvents()) {
      if (event.type === "item/agentMessage/delta") {
        const itemId = String(event.itemId);
        track(itemId);
        textsByItemId.set(
          itemId,
          (textsByItemId.get(itemId) ?? "") + String(event.delta ?? ""),
        );
        continue;
      }

      const item = event.item;

      if (
        event.type !== "item/completed" ||
        typeof item !== "object" ||
        item === null ||
        Array.isArray(item)
      ) {
        continue;
      }

      const typedItem = item as { id: string; type: string; text?: string };

      if (typedItem.type !== "agentMessage") continue;
      track(typedItem.id);
      textsByItemId.set(typedItem.id, typedItem.text ?? "");
    }

    return order.map((id) => textsByItemId.get(id) ?? "");
  };

  const completeTurnWith = async (
    providerThreadId: string,
    text: string,
    options: Record<string, unknown> = executionOptions(),
  ): Promise<string | undefined> => {
    const completedBefore = threadEventsOfType("turn/completed").length;

    const res = await sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text, mentions: [] }],
      options,
    });

    expect(res.error).toBeUndefined();
    await waitForTurnCompleted(completedBefore);

    return agentMessageTexts().at(-1);
  };

  const readDynamicToolEnv = async (providerThreadId: string) => {
    await completeTurnWith(providerThreadId, "echo-mcp-server-config");

    const configPrefix = "mcp-server-config:";

    const configText = agentMessageTexts().find((text) =>
      text.startsWith(configPrefix),
    );

    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }

    const [mcpServerConfig] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { env: { name: string; value: string }[]; name: string }[];

    if (!mcpServerConfig) {
      throw new Error("Fake ACP agent reported no MCP server config");
    }

    expect(mcpServerConfig.name).toBe(ACP_BRIDGE_MCP_SERVER_NAME);

    const envMap = new Map(
      mcpServerConfig.env.map(({ name, value }) => [name, value]),
    );

    const host = envMap.get("OMNYO_ACP_DYNAMIC_TOOL_HOST");
    const port = Number(envMap.get("OMNYO_ACP_DYNAMIC_TOOL_PORT"));
    const threadId = envMap.get("OMNYO_ACP_DYNAMIC_TOOL_THREAD_ID");
    const token = envMap.get("OMNYO_ACP_DYNAMIC_TOOL_TOKEN");

    if (!host || !Number.isInteger(port) || !threadId || !token) {
      throw new Error("MCP server config is missing dynamic tool bridge env");
    }

    return { host, port, threadId, token, mcpServerConfig };
  };

  const messagesForThread = (threadId: string) =>
    session.messages.filter((message) => {
      const params = message.params;

      return (
        typeof params === "object" &&
        params !== null &&
        !Array.isArray(params) &&
        params.threadId === threadId
      );
    });

  const contextWindowDeltasFor = (threadId: string) =>
    messagesForThread(threadId).flatMap((message) => {
      if (message.method !== THREAD_DELTA_NOTIFICATION_METHOD) return [];

      const params = message.params as
        | { deltas?: { kind?: string; used?: unknown; size?: unknown }[] }
        | undefined;

      return (params?.deltas ?? [])
        .filter((delta) => delta.kind === "contextWindow")
        .map((delta) => ({ used: delta.used, size: delta.size }));
    });

  const waitForAgentExit = async (readyFile: string): Promise<void> => {
    const pid = Number(readFileSync(readyFile, "utf8"));
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    await waitFor(
      () => {
        try {
          process.kill(pid, 0);

          return undefined;
        } catch {
          return true;
        }
      },
      "agent termination",
      5_000,
    );
  };

  const respond = (id: string | number | undefined, result: unknown) => {
    handleLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };

  const cleanup = async () => {
    vi.useRealTimers();

    for (const providerThreadId of startedProviderThreadIds.splice(0)) {
      await rawRequest("thread/stop", {
        threadId: omnyoThreadIdFor(providerThreadId),
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      }).catch(() => undefined);
    }

    vi.unstubAllEnvs();
    session.restore();
    rmSync(workspaceDir, { recursive: true, force: true });
  };

  return {
    workspaceDir,
    session,
    rawRequest,
    waitFor,
    notifications,
    threadEvents,
    threadEventsOfType,
    emittedDeltaKinds,
    omnyoThreadIdFor,
    registerThread,
    unregisterThread,
    startThread,
    startThreadResponse,
    stopThread,
    sendTurn,
    sendModelList,
    waitForTurnCompleted,
    agentMessageTexts,
    completeTurnWith,
    readDynamicToolEnv,
    messagesForThread,
    contextWindowDeltasFor,
    waitForAgentExit,
    respond,
    cleanup,
    threadStates: (kind: string) =>
      threadEventsOfType("thread/extensionState/updated")
        .filter((event) => event.kind === kind)
        .map((event) => event.payload),
  };
}

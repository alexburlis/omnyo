import type { PermissionMode, PromptMode } from "@omnyo/domain";
import {
  isClosedProcessStdinError,
  spawnManagedProcess,
} from "@omnyo/process-utils";
import {
  experimental_recordProviderChildIo,
  readBoundedLines,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import type { z } from "zod";
import {
  AcpAgentExitedError,
  AcpAgentResponseError,
  type AcpAgentConnection,
  type AcpAgentExitInfo,
} from "./agent-connection.js";
import type { AcpConfigOption, AcpContentBlock, AcpToolKind } from "../wire.js";

const STREAM_MAX_LINE_BYTES = 4 * 1024 * 1024;

const STDERR_TAIL_MAX_CHUNKS = 40;

const STDERR_LINE_MAX_BYTES = 64 * 1024;

export interface BuildAntigravityStreamArgsOptions {
  cwd: string;
  orchestratorModelSlug: string;
  settingsJson: string;
  permissionMode: PermissionMode;
  promptMode?: PromptMode | undefined;
  workspaceWriteRoots?: readonly string[] | undefined;
  resumeConversationId?: string | undefined;
}

export interface CreateAntigravityStreamConnectionOptions extends BuildAntigravityStreamArgsOptions {
  command: string;
  env: Record<string, string | undefined>;
  recordThreadId: string | null;
  configOptions: readonly AcpConfigOption[];
  onResponse?(method: string, result: unknown): void;
  onNotification(method: string, params: unknown): void;
  onExit(info: AcpAgentExitInfo): void;
}

interface PendingTurn {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout> | undefined;
  sawAnyText: boolean;
  turnPrefix: string;
}

interface PendingInit {
  resolve(conversationId: string): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout> | undefined;
}

interface AntigravityStreamEvent {
  event?: string;
  conversation_id?: string;
  step_update?: {
    conversation_id?: string;
    step_index?: number;
    state?: string;
    step_type?: string;
    tool_name?: string;
    text_delta?: string;
    duration_seconds?: number;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      thinking_tokens?: number;
      cache_read_tokens?: number;
      total_tokens?: number;
    };
    tool_info?: {
      name?: string;
      parameters?: Record<string, unknown>;
      output?: unknown;
      error?: unknown;
    };
  };
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    error?: string;
  };
}

export function buildAntigravityStreamArgs(
  options: BuildAntigravityStreamArgsOptions,
): string[] {
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--model",
    options.orchestratorModelSlug,
    "--settings",
    options.settingsJson,
  ];

  if (options.resumeConversationId) {
    args.push("--conversation", options.resumeConversationId);
  }

  if (options.promptMode === "plan") {
    args.push("--mode", "plan");
  } else if (options.permissionMode === "full") {
    args.push("--dangerously-skip-permissions");
  } else if (options.permissionMode === "auto") {
    args.push("--mode", "auto");
  } else {
    args.push("--mode", "accept-edits");
  }

  for (const root of options.workspaceWriteRoots ?? []) {
    if (root && root !== options.cwd) {
      args.push("--add-dir", root);
    }
  }

  return args;
}

function classifyAntigravityToolKind(
  toolName: string | undefined,
): AcpToolKind {
  switch (toolName) {
    case "run_command":
    case "send_command_input":
    case "command_status":
    case "notebook_execution":
      return "execute";
    case "view_file":
    case "read_file":
    case "read_resource":
    case "list_dir":
    case "list_resources":
      return "read";
    case "find_by_name":
    case "grep_search":
      return "search";
    case "read_url_content":
    case "search_web":
    case "open_browser_url":
    case "read_browser_page":
      return "fetch";
    case "write_to_file":
    case "replace_file_content":
    case "multi_replace_file_content":
    case "sed_file":
    case "notebook_edit":
      return "edit";
    default:
      return "other";
  }
}

function extractToolLocationPath(
  parameters: Record<string, unknown> | undefined,
): string | undefined {
  if (!parameters) {
    return undefined;
  }

  for (const key of [
    "Path",
    "TargetFile",
    "AbsolutePath",
    "DirectoryPath",
    "SearchDirectory",
    "path",
    "filePath",
    "file_path",
    "target_file",
  ]) {
    const candidate = parameters[key];

    if (typeof candidate === "string" && candidate.trim() !== "") {
      return candidate.trim();
    }
  }

  return undefined;
}

function formatToolTitle(
  toolName: string | undefined,
  parameters: Record<string, unknown> | undefined,
): string {
  const commandLine = parameters?.["CommandLine"];

  if (typeof commandLine === "string" && commandLine.trim() !== "") {
    return commandLine.trim();
  }

  const locationPath = extractToolLocationPath(parameters);

  if (toolName && locationPath) {
    return `${toolName}: ${locationPath}`;
  }

  return toolName ?? "tool";
}

function formatToolOutputText(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string") {
    return value === "" ? undefined : value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function formatAntigravityStreamPromptContent(
  blocks: readonly AcpContentBlock[],
): string {
  const parts: string[] = [];

  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      if (block.text !== "") {
        parts.push(block.text);
      }

      continue;
    }

    if (block.type === "resource_link" && typeof block.uri === "string") {
      const label =
        typeof block.name === "string" && block.name.trim() !== ""
          ? block.name.trim()
          : block.uri;

      const localPath = block.uri.startsWith("file://")
        ? block.uri.slice("file://".length)
        : block.uri;

      parts.push(`[attached file (${label}): ${localPath}]`);
      continue;
    }

    if (
      block.type === "resource" &&
      typeof block.resource === "object" &&
      block.resource !== null
    ) {
      const text = (block.resource as { text?: unknown }).text;

      if (typeof text === "string" && text !== "") {
        parts.push(text);
      }
    }
  }

  return parts.join("\n\n");
}

function parseSchemaOrThrow<TResult>(
  schema: z.ZodType<TResult>,
  value: unknown,
  method: string,
): TResult {
  const parsed = schema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  throw new Error(
    `Invalid Antigravity stream response for "${method}": ${parsed.error.message}`,
  );
}

export function createAntigravityStreamConnection(
  options: CreateAntigravityStreamConnectionOptions,
): AcpAgentConnection {
  const args = buildAntigravityStreamArgs(options);

  const managed = spawnManagedProcess({
    command: options.command,
    args,
    cwd: options.cwd,
    env: options.env,
  });

  const { child } = managed;
  experimental_recordProviderChildIo(child, {
    threadId: options.recordThreadId,
  });

  const stderrChunks: string[] = [];
  let conversationId: string | undefined;
  let pendingInit: PendingInit | undefined;
  let pendingTurn: PendingTurn | undefined;
  let turnCounter = 0;
  let cancelRequested = false;
  let exited = false;
  let stopping = false;
  let stopPromise: Promise<void> | undefined;

  function stopAgent(gracePeriodMs = 1_000): Promise<void> {
    stopPromise ??= managed.stop({ gracePeriodMs }).then((result) => {
      if (result.treeTermination === "unverified") {
        stderrChunks.push(
          "Antigravity agent exited, but descendant cleanup could not be confirmed",
        );
      }
    });

    return stopPromise;
  }

  function rejectPending(error: Error): void {
    if (pendingInit) {
      const current = pendingInit;
      pendingInit = undefined;

      if (current.timeout) {
        clearTimeout(current.timeout);
      }

      current.reject(error);
    }

    if (pendingTurn) {
      const current = pendingTurn;
      pendingTurn = undefined;

      if (current.timeout) {
        clearTimeout(current.timeout);
      }

      if (cancelRequested) {
        current.resolve({ stopReason: "cancelled" });
      } else {
        current.reject(error);
      }
    }
  }

  function handleStreamLine(line: string): void {
    if (stopping) {
      return;
    }

    const trimmed = line.trim();

    if (!trimmed.startsWith("{")) {
      return;
    }

    let parsed: AntigravityStreamEvent;

    try {
      parsed = JSON.parse(trimmed) as AntigravityStreamEvent;
    } catch {
      return;
    }

    if (parsed.event === "init") {
      const id = parsed.conversation_id;

      if (typeof id === "string" && id !== "") {
        conversationId = id;

        if (pendingInit) {
          const current = pendingInit;
          pendingInit = undefined;

          if (current.timeout) {
            clearTimeout(current.timeout);
          }

          current.resolve(id);
        }
      }

      return;
    }

    const activeConversationId =
      parsed.conversation_id ??
      parsed.step_update?.conversation_id ??
      parsed.result?.conversation_id ??
      conversationId ??
      "";

    if (parsed.event === "step_update" && parsed.step_update) {
      const step = parsed.step_update;

      if (step.step_type === "agent_response") {
        if (typeof step.text_delta === "string" && step.text_delta !== "") {
          if (pendingTurn) {
            pendingTurn.sawAnyText = true;
          }

          options.onNotification("session/update", {
            sessionId: activeConversationId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: step.text_delta },
            },
          });
        }

        return;
      }

      if (step.step_type === "thought") {
        if (typeof step.text_delta === "string" && step.text_delta !== "") {
          options.onNotification("session/update", {
            sessionId: activeConversationId,
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: step.text_delta },
            },
          });
        }

        return;
      }

      if (step.step_type === "tool") {
        const stepIndex = step.step_index ?? 0;
        const turnPrefix = pendingTurn?.turnPrefix ?? `t${turnCounter}`;
        const toolCallId = `agy-${turnPrefix}-step-${stepIndex}`;
        const toolName = step.tool_info?.name ?? step.tool_name;
        const parameters = step.tool_info?.parameters;
        const kind = classifyAntigravityToolKind(toolName);
        const title = formatToolTitle(toolName, parameters);
        const locationPath = extractToolLocationPath(parameters);

        const rawInput =
          kind === "execute" &&
          typeof parameters?.["CommandLine"] === "string" &&
          parameters["command"] === undefined
            ? { ...parameters, command: parameters["CommandLine"] }
            : parameters;

        if (step.state === "ACTIVE") {
          options.onNotification("session/update", {
            sessionId: activeConversationId,
            update: {
              sessionUpdate: "tool_call",
              toolCallId,
              title,
              ...(toolName ? { name: toolName } : {}),
              kind,
              status: "in_progress",
              ...(locationPath ? { locations: [{ path: locationPath }] } : {}),
              ...(rawInput !== undefined ? { rawInput } : {}),
            },
          });
        } else {
          const isError =
            step.tool_info?.error !== undefined &&
            step.tool_info.error !== null;

          const outputText = formatToolOutputText(
            isError ? step.tool_info?.error : step.tool_info?.output,
          );

          options.onNotification("session/update", {
            sessionId: activeConversationId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              title,
              ...(toolName ? { name: toolName } : {}),
              kind,
              status: isError ? "failed" : "completed",
              ...(locationPath ? { locations: [{ path: locationPath }] } : {}),
              ...(rawInput !== undefined ? { rawInput } : {}),
              ...(step.tool_info?.output !== undefined
                ? { rawOutput: step.tool_info.output }
                : isError
                  ? { rawOutput: step.tool_info?.error }
                  : {}),
              ...(outputText !== undefined
                ? {
                    content: [
                      {
                        type: "content",
                        content: { type: "text", text: outputText },
                      },
                    ],
                  }
                : {}),
            },
          });
        }

        return;
      }

      return;
    }

    if (parsed.event === "result" && parsed.result) {
      const result = parsed.result;
      const current = pendingTurn;
      pendingTurn = undefined;

      if (current?.timeout) {
        clearTimeout(current.timeout);
      }

      if (
        current &&
        !current.sawAnyText &&
        result.status === "SUCCESS" &&
        typeof result.response === "string" &&
        result.response !== ""
      ) {
        options.onNotification("session/update", {
          sessionId: activeConversationId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: result.response },
          },
        });
      }

      if (result.status === "SUCCESS") {
        cancelRequested = false;
        current?.resolve({ stopReason: "end_turn" });

        return;
      }

      if (cancelRequested) {
        cancelRequested = false;
        current?.resolve({ stopReason: "cancelled" });

        return;
      }

      current?.reject(
        new AcpAgentResponseError(
          result.error?.trim() ||
            `Antigravity stream session failed (${result.status ?? "ERROR"})`,
          -32000,
        ),
      );
    }
  }

  if (child.stdout) {
    readBoundedLines({
      input: child.stdout,
      maxLineBytes: STREAM_MAX_LINE_BYTES,
      onLine: handleStreamLine,
      onOverflow: (bytes) => {
        stderrChunks.push(`[stdout line omitted: ${bytes} bytes]`);
      },
    });
  }

  if (child.stderr) {
    const pushStderrLine = (line: string): void => {
      stderrChunks.push(line);

      if (stderrChunks.length > STDERR_TAIL_MAX_CHUNKS) {
        stderrChunks.shift();
      }
    };

    readBoundedLines({
      input: child.stderr,
      maxLineBytes: STDERR_LINE_MAX_BYTES,
      onLine: pushStderrLine,
      onOverflow: (bytes) => {
        pushStderrLine(`[stderr line omitted: ${bytes} bytes]`);
      },
    });
  }

  child.stdin?.on("error", (error) => {
    if (!isClosedProcessStdinError(error)) {
      throw error;
    }

    if (stopping || exited) {
      return;
    }

    exited = true;
    const message = `Antigravity stream agent "${options.command}" stdin closed: ${error.message}`;
    rejectPending(new AcpAgentExitedError(message));
    options.onExit({
      code: null,
      signal: null,
      stderrTail: [...stderrChunks, message].join("\n"),
    });
  });

  child.on("error", (error) => {
    if (exited) {
      return;
    }

    exited = true;
    rejectPending(
      new AcpAgentExitedError(
        `Failed to launch Antigravity CLI "${options.command}": ${error.message}`,
      ),
    );
    options.onExit({ code: null, signal: null, stderrTail: error.message });
  });

  child.on("exit", (code, signal) => {
    if (exited) {
      return;
    }

    exited = true;
    const stderrTail = stderrChunks.join("\n");
    rejectPending(
      new AcpAgentExitedError(
        `Antigravity CLI "${options.command}" exited (code ${code ?? "null"}, signal ${signal ?? "null"})${
          stderrTail ? `: ${stderrTail}` : ""
        }`,
      ),
    );

    const reportExit = (cleanupError: unknown): void => {
      const cleanupDetail =
        cleanupError === null
          ? []
          : [`Agent cleanup failed: ${String(cleanupError)}`];

      options.onExit({
        code,
        signal,
        stderrTail: [...stderrChunks, ...cleanupDetail].join("\n"),
      });
    };

    void stopAgent().then(() => reportExit(null), reportExit);
  });

  function awaitConversationInit(timeoutMs?: number): Promise<string> {
    if (conversationId !== undefined) {
      return Promise.resolve(conversationId);
    }

    if (stopping || exited) {
      return Promise.reject(
        new AcpAgentExitedError(
          `Antigravity CLI "${options.command}" is not running`,
        ),
      );
    }

    return new Promise<string>((resolveInit, rejectInit) => {
      const timeout =
        timeoutMs !== undefined && timeoutMs > 0
          ? setTimeout(() => {
              if (pendingInit) {
                pendingInit = undefined;
                rejectInit(
                  new Error(
                    `Antigravity CLI "${options.command}" did not emit init within ${timeoutMs}ms`,
                  ),
                );
              }
            }, timeoutMs)
          : undefined;

      timeout?.unref?.();
      pendingInit = { resolve: resolveInit, reject: rejectInit, timeout };
    });
  }

  return {
    get exited() {
      return stopping || exited;
    },

    async request<TResult>({
      method,
      params,
      resultSchema,
      timeoutMs,
    }: {
      method: string;
      params: unknown;
      resultSchema: z.ZodType<TResult>;
      timeoutMs?: number;
    }): Promise<TResult> {
      switch (method) {
        case "initialize": {
          return parseSchemaOrThrow(
            resultSchema,
            {
              protocolVersion: 1,
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: { load: {}, resume: {} },
                promptCapabilities: { image: false },
              },
            },
            method,
          );
        }

        case "authenticate":
          return parseSchemaOrThrow(resultSchema, null, method);

        case "session/new":
        case "session/load":
        case "session/resume": {
          const resolvedId = await awaitConversationInit(timeoutMs);

          const payload = {
            sessionId: resolvedId,
            configOptions: [...options.configOptions],
          };

          options.onResponse?.(method, payload);

          return parseSchemaOrThrow(resultSchema, payload, method);
        }

        case "session/set_config_option":
        case "session/set_model": {
          const payload = { configOptions: [...options.configOptions] };
          options.onResponse?.(method, payload);

          return parseSchemaOrThrow(resultSchema, payload, method);
        }

        case "session/prompt": {
          if (stopping || exited) {
            throw new AcpAgentExitedError(
              `Antigravity CLI "${options.command}" is not running`,
            );
          }

          const stdin = child.stdin;

          if (!stdin || stdin.destroyed || !stdin.writable) {
            throw new AcpAgentExitedError(
              `Antigravity CLI "${options.command}" stdin is closed`,
            );
          }

          if (pendingTurn) {
            throw new Error("An Antigravity stream prompt is already active");
          }

          await awaitConversationInit(timeoutMs);

          const promptBlocks =
            typeof params === "object" &&
            params !== null &&
            "prompt" in params &&
            Array.isArray((params as { prompt?: unknown }).prompt)
              ? (params as { prompt: readonly AcpContentBlock[] }).prompt
              : [];

          const content = formatAntigravityStreamPromptContent(promptBlocks);
          turnCounter += 1;
          cancelRequested = false;

          const turnResult = await new Promise<unknown>(
            (resolveTurn, rejectTurn) => {
              const timeout =
                timeoutMs !== undefined && timeoutMs > 0
                  ? setTimeout(() => {
                      if (pendingTurn) {
                        pendingTurn = undefined;
                        rejectTurn(
                          new Error(
                            `Antigravity stream prompt timed out after ${timeoutMs}ms`,
                          ),
                        );
                      }
                    }, timeoutMs)
                  : undefined;

              timeout?.unref?.();
              pendingTurn = {
                resolve: resolveTurn,
                reject: rejectTurn,
                timeout,
                sawAnyText: false,
                turnPrefix: `t${turnCounter}`,
              };

              const envelope = JSON.stringify({
                event: "user",
                message: { content },
              });

              stdin.write(`${envelope}\n`);
            },
          );

          return parseSchemaOrThrow(resultSchema, turnResult, method);
        }

        default:
          throw new AcpAgentResponseError(
            `Method "${method}" is not supported on Antigravity Orchestrator stream sessions`,
            -32601,
          );
      }
    },

    notify(method: string) {
      if (method === "session/cancel" && !stopping && !exited) {
        cancelRequested = true;

        try {
          child.kill("SIGINT");
        } catch {}
      }
    },

    async kill() {
      if (stopping) {
        await stopPromise;

        return;
      }

      stopping = true;
      rejectPending(
        new AcpAgentExitedError(
          `Antigravity CLI "${options.command}" was stopped`,
        ),
      );

      if (!exited && child.stdin && !child.stdin.destroyed) {
        child.stdin.end();
      }

      await stopAgent();
    },
  };
}

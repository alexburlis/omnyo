import type { ChildProcess } from "node:child_process";
import {
  bridgeErrorDataSchema,
  type ProviderErrorInfo,
  type ProviderRateLimitState,
  type StderrTailCollector,
  experimental_createStderrTailCollector,
  experimental_isClosedProcessStdinError,
  experimental_killPortableProcess,
  experimental_readBoundedLines,
  experimental_recordProviderChildIo,
  experimental_spawnPortableProcess,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import { codexKnownErrorInfoSchema } from "../schemas.js";
import { toProviderErrorInfo } from "../delta-translation.js";

const CLOSE_AFTER_EXIT_GRACE_MS = 1_000;

const TERMINATE_ESCALATION_MS = 1_000;

const KILL_ESCALATION_MS = 4_000;

export interface CodexAppServerRequestResponder {
  result(value: unknown): void;
  error(code: number, message: string): void;
}

export interface CodexAppServerExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderrTail: string;
  spawnFailed: boolean;
}

interface CreateCodexAppServerConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  recordThreadId: string | null;
  onNotification(method: string, params: unknown): void;
  onRequest(
    method: string,
    params: unknown,
    responder: CodexAppServerRequestResponder,
  ): void;
  onExit(info: CodexAppServerExitInfo): void;
}

interface CodexAppServerRequestArgs<TResult> {
  method: string;
  params?: unknown;
  resultSchema: z.ZodType<TResult>;
  timeoutMs?: number;
}

export interface CodexAppServerConnection {
  request<TResult>(args: CodexAppServerRequestArgs<TResult>): Promise<TResult>;
  kill(): Promise<void>;
  readonly exited: boolean;
  readonly pid: number | undefined;
}

export class CodexAppServerExitedError extends Error {
  readonly spawnFailed: boolean;

  constructor(message: string, options?: { spawnFailed?: boolean }) {
    super(message);
    this.name = "CodexAppServerExitedError";
    this.spawnFailed = options?.spawnFailed ?? false;
  }
}

const nativeFailureSchema = z.object({
  codexErrorInfo: codexKnownErrorInfoSchema.optional().catch(undefined),
  httpStatusCode: z
    .number()
    .int()
    .min(100)
    .max(599)
    .optional()
    .catch(undefined),
});

export class CodexAppServerRpcError extends Error {
  readonly errorInfo?: ProviderErrorInfo;
  readonly rateLimits?: ProviderRateLimitState;
  constructor(
    message: string,
    readonly code: number | undefined,
    data?: unknown,
  ) {
    super(message);
    this.name = "CodexAppServerRpcError";

    const suppliedInfo = bridgeErrorDataSchema
      .pick({ errorInfo: true })
      .safeParse(data).data?.errorInfo;

    const suppliedLimits = bridgeErrorDataSchema
      .pick({ rateLimits: true })
      .safeParse(data).data?.rateLimits;

    const native = nativeFailureSchema.safeParse(data).data;
    const translated = toProviderErrorInfo(native?.codexErrorInfo);
    this.errorInfo =
      suppliedInfo ??
      (translated === null
        ? native?.httpStatusCode === undefined
          ? undefined
          : {
              category: "unknown",
              providerCode: null,
              httpStatusCode: native.httpStatusCode,
            }
        : {
            ...translated,
            httpStatusCode: native?.httpStatusCode ?? translated.httpStatusCode,
          });
    this.rateLimits = suppliedLimits;
  }
}

interface PendingChildRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout | null;
}

interface ParsedChildMessage {
  id?: string | number;
  method?: string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  params?: unknown;
}

type ChildExitStatus = {
  code: number | null;
  signal: NodeJS.Signals | null;
};

type ConnectionState =
  | { kind: "running" }
  | {
      kind: "terminating";
      terminationTimer: NodeJS.Timeout | null;
      escalationTimer: NodeJS.Timeout | null;
      brokenError: CodexAppServerExitedError | null;
    }
  | {
      kind: "exited";
      status: ChildExitStatus;
      closeGraceTimer: NodeJS.Timeout;
      escalationTimer: NodeJS.Timeout | null;
      brokenError: CodexAppServerExitedError | null;
      killStarted: boolean;
    }
  | {
      kind: "finalized";
      spawnFailed: boolean;
    };

function assertNever(value: never): never {
  throw new Error(`Unexpected connection state: ${JSON.stringify(value)}`);
}

function clearTimers(state: ConnectionState): void {
  switch (state.kind) {
    case "running":
    case "finalized":
      return;
    case "terminating":
      if (state.terminationTimer !== null) {
        clearTimeout(state.terminationTimer);
      }

      if (state.escalationTimer !== null) {
        clearTimeout(state.escalationTimer);
      }

      return;
    case "exited":
      clearTimeout(state.closeGraceTimer);

      if (state.escalationTimer !== null) {
        clearTimeout(state.escalationTimer);
      }

      return;
    default:
      assertNever(state);
  }
}

function isConnectionExited(state: ConnectionState): boolean {
  switch (state.kind) {
    case "running":
      return false;
    case "terminating":
    case "exited":
      return state.brokenError !== null;
    case "finalized":
      return true;
    default:
      return assertNever(state);
  }
}

function rejectionForNewRequest(
  state: ConnectionState,
): CodexAppServerExitedError | null {
  switch (state.kind) {
    case "running":
      return null;
    case "terminating":
      return (
        state.brokenError ??
        new CodexAppServerExitedError("codex app-server is not running", {
          spawnFailed: false,
        })
      );
    case "exited":
      if (state.brokenError !== null) {
        return state.brokenError;
      }

      if (state.killStarted) {
        return new CodexAppServerExitedError(
          "codex app-server is not running",
          {
            spawnFailed: false,
          },
        );
      }

      return null;
    case "finalized":
      return new CodexAppServerExitedError("codex app-server is not running", {
        spawnFailed: state.spawnFailed,
      });
    default:
      return assertNever(state);
  }
}

function parseChildLine(line: string): ParsedChildMessage | null {
  const trimmed = line.trim();

  if (!trimmed) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  return parsed as ParsedChildMessage;
}

export function createCodexAppServerConnection(
  options: CreateCodexAppServerConnectionOptions,
): CodexAppServerConnection {
  const child: ChildProcess = experimental_spawnPortableProcess({
    command: options.command,
    args: options.args,
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  experimental_recordProviderChildIo(child, {
    threadId: options.recordThreadId,
  });

  const pending = new Map<number, PendingChildRequest>();

  const stderr: StderrTailCollector = experimental_createStderrTailCollector(
    child.stderr,
  );

  let nextRequestId = 1;
  let lifecycle: ConnectionState = { kind: "running" };
  let resolveExit!: () => void;

  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  function rejectAllPending(error: Error): void {
    for (const [, request] of pending) {
      if (request.timeout !== null) {
        clearTimeout(request.timeout);
      }

      request.reject(error);
    }

    pending.clear();
  }

  function startEscalationTimer(): NodeJS.Timeout {
    const escalation = setTimeout(() => {
      if (lifecycle.kind !== "finalized") {
        experimental_killPortableProcess(child, "SIGKILL");
      }
    }, KILL_ESCALATION_MS);

    escalation.unref?.();

    return escalation;
  }

  function killChild(): Promise<void> {
    switch (lifecycle.kind) {
      case "running": {
        const terminationTimer = setTimeout(() => {
          if (lifecycle.kind === "terminating") {
            experimental_killPortableProcess(child, "SIGTERM");
          }
        }, TERMINATE_ESCALATION_MS);

        terminationTimer.unref?.();

        const escalationTimer = startEscalationTimer();

        lifecycle = {
          kind: "terminating",
          terminationTimer,
          escalationTimer,
          brokenError: null,
        };
        child.stdin?.end();

        return exitPromise;
      }

      case "exited":
        if (!lifecycle.killStarted) {
          lifecycle = {
            ...lifecycle,
            killStarted: true,
            escalationTimer:
              lifecycle.escalationTimer ?? startEscalationTimer(),
          };
          child.stdin?.end();
        }

        return exitPromise;
      case "terminating":
      case "finalized":
        return exitPromise;
      default:
        return assertNever(lifecycle);
    }
  }

  function handleBrokenStdin(error: Error): void {
    if (lifecycle.kind !== "running") {
      return;
    }

    const code =
      "code" in error && typeof error.code === "string"
        ? ` (${error.code})`
        : "";

    const detail = `stdin failed${code}: ${error.message}`;

    const brokenError = new CodexAppServerExitedError(
      `codex app-server ${detail}`,
    );

    stderr.append(detail);

    lifecycle = {
      kind: "terminating",
      terminationTimer: null,
      escalationTimer: null,
      brokenError,
    };
    experimental_killPortableProcess(child, "SIGKILL");
  }

  function writeLine(message: object): void {
    switch (lifecycle.kind) {
      case "terminating":
      case "finalized":
        return;
      case "exited":
        if (lifecycle.killStarted || lifecycle.brokenError !== null) {
          return;
        }

        break;
      case "running":
        break;
      default:
        assertNever(lifecycle);
    }

    const stdin = child.stdin;

    if (!stdin || stdin.destroyed || !stdin.writable) {
      if (lifecycle.kind === "running") {
        handleBrokenStdin(new Error("stdin is not writable"));
      }

      return;
    }

    stdin.write(JSON.stringify(message) + "\n");
  }

  function finalizeExit(status: ChildExitStatus, spawnFailed: boolean): void {
    if (lifecycle.kind === "finalized") {
      return;
    }

    clearTimers(lifecycle);
    lifecycle = { kind: "finalized", spawnFailed };

    child.stdout?.destroy();
    child.stderr?.destroy();
    const stderrTail = stderr.formatTail();
    rejectAllPending(
      new CodexAppServerExitedError(
        `codex app-server exited (code ${status.code ?? "null"}, signal ${status.signal ?? "null"})${
          stderrTail ? `: ${stderrTail}` : ""
        }`,
        { spawnFailed },
      ),
    );

    try {
      options.onExit({ ...status, stderrTail, spawnFailed });
    } finally {
      resolveExit();
    }
  }

  if (child.stdout) {
    experimental_readBoundedLines({
      input: child.stdout,
      onOverflow: (bytes) => {
        switch (lifecycle.kind) {
          case "finalized":
            return;
          case "running":
            stderr.append(`stdout line exceeded limit (${bytes} bytes)`);
            lifecycle = {
              kind: "terminating",
              terminationTimer: null,
              escalationTimer: null,
              brokenError: null,
            };
            experimental_killPortableProcess(child, "SIGKILL");

            return;
          case "terminating":
            stderr.append(`stdout line exceeded limit (${bytes} bytes)`);
            experimental_killPortableProcess(child, "SIGKILL");

            return;
          case "exited":
            stderr.append(`stdout line exceeded limit (${bytes} bytes)`);
            lifecycle = { ...lifecycle, killStarted: true };
            experimental_killPortableProcess(child, "SIGKILL");

            return;
          default:
            assertNever(lifecycle);
        }
      },
      onLine: (line) => {
        if (lifecycle.kind === "finalized") {
          return;
        }

        const message = parseChildLine(line);

        if (!message) {
          return;
        }

        const id = message.id;

        if (
          (typeof id === "string" || typeof id === "number") &&
          message.method === undefined
        ) {
          const numericId = typeof id === "number" ? id : Number(id);
          const request = pending.get(numericId);

          if (!request) {
            return;
          }

          pending.delete(numericId);

          if (request.timeout !== null) {
            clearTimeout(request.timeout);
          }

          if (message.error) {
            request.reject(
              new CodexAppServerRpcError(
                message.error.message ??
                  `codex app-server returned error code ${message.error.code ?? "unknown"}`,
                message.error.code,
                message.error.data,
              ),
            );
          } else {
            request.resolve(message.result);
          }

          return;
        }

        if (typeof message.method !== "string") {
          return;
        }

        if (typeof id === "string" || typeof id === "number") {
          let settled = false;
          options.onRequest(message.method, message.params, {
            result(value) {
              if (settled || lifecycle.kind === "finalized") return;
              settled = true;
              writeLine({ jsonrpc: "2.0", id, result: value ?? null });
            },
            error(code, errorMessage) {
              if (settled || lifecycle.kind === "finalized") return;
              settled = true;
              writeLine({
                jsonrpc: "2.0",
                id,
                error: { code, message: errorMessage },
              });
            },
          });

          return;
        }

        options.onNotification(message.method, message.params);
      },
    });
  }

  child.on("error", (error) => {
    stderr.append(error.message);
    finalizeExit({ code: null, signal: null }, true);
  });

  child.stdin?.on("error", (error) => {
    if (!experimental_isClosedProcessStdinError(error)) {
      throw error;
    }

    handleBrokenStdin(error);
  });

  child.on("exit", (code, signal) => {
    if (lifecycle.kind === "finalized" || lifecycle.kind === "exited") {
      return;
    }

    const status: ChildExitStatus = {
      code: code ?? null,
      signal: signal ?? null,
    };

    const escalationTimer =
      lifecycle.kind === "terminating" ? lifecycle.escalationTimer : null;

    const brokenError =
      lifecycle.kind === "terminating" ? lifecycle.brokenError : null;

    const killStarted = lifecycle.kind === "terminating";

    if (
      lifecycle.kind === "terminating" &&
      lifecycle.terminationTimer !== null
    ) {
      clearTimeout(lifecycle.terminationTimer);
    }

    const closeGraceTimer = setTimeout(() => {
      finalizeExit(status, false);
    }, CLOSE_AFTER_EXIT_GRACE_MS);

    closeGraceTimer.unref?.();
    lifecycle = {
      kind: "exited",
      status,
      closeGraceTimer,
      escalationTimer,
      brokenError,
      killStarted,
    };
  });

  child.on("close", (code, signal) => {
    switch (lifecycle.kind) {
      case "finalized":
        return;
      case "exited":
        finalizeExit(lifecycle.status, false);

        return;
      case "running":
      case "terminating":
        finalizeExit({ code: code ?? null, signal: signal ?? null }, false);

        return;
      default:
        assertNever(lifecycle);
    }
  });

  return {
    get exited() {
      return isConnectionExited(lifecycle);
    },

    get pid() {
      return child.pid;
    },

    request({ method, params, resultSchema, timeoutMs }) {
      const rejection = rejectionForNewRequest(lifecycle);

      if (rejection !== null) {
        return Promise.reject(rejection);
      }

      const id = nextRequestId;
      nextRequestId += 1;

      return new Promise((resolve, reject) => {
        const entry: PendingChildRequest = {
          resolve: (value) => {
            const parsed = resultSchema.safeParse(value);

            if (parsed.success) {
              resolve(parsed.data);
            } else {
              reject(
                new Error(
                  `codex app-server returned an unexpected ${method} result: ${parsed.error.message}`,
                ),
              );
            }
          },
          reject,
          timeout: null,
        };

        if (timeoutMs !== undefined) {
          entry.timeout = setTimeout(() => {
            pending.delete(id);
            reject(
              new Error(
                `codex app-server did not answer ${method} within ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
          entry.timeout.unref?.();
        }

        pending.set(id, entry);
        writeLine({ jsonrpc: "2.0", id, method, params });
      });
    },

    kill() {
      return killChild();
    },
  };
}

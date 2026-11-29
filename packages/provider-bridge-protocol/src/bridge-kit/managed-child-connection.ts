import {
  isClosedProcessStdinError,
  spawnManagedProcess,
  type ManagedProcess,
} from "@omnyo/process-utils";
import type { z } from "zod";
import { readBoundedLines } from "./bounded-line-reader.js";
import { experimental_recordProviderChildIo } from "./bridge-recorder.js";
import {
  parseJsonRpcLine,
  sendJsonRpcError,
  sendJsonRpcRequest,
  sendJsonRpcResult,
  type JsonRpcMessage,
  type PendingJsonRpcRequest,
} from "./runtime-json-rpc.js";

export interface StderrTailCollectorOptions {
  maxChunks?: number;
  maxLineBytes?: number;
  maxBytes?: number;
  mirrorPrefix?: string;
  onChunk?: (text: string) => void;
}

export interface StderrTailCollector {
  formatTail: () => string;
  chunks: () => readonly string[];
  append: (text: string) => void;
}

export function createStderrTailCollector(
  stream: NodeJS.ReadableStream | null | undefined,
  options: StderrTailCollectorOptions = {},
): StderrTailCollector {
  const maxChunks = options.maxChunks ?? 40;
  const maxLineBytes = options.maxLineBytes ?? 64 * 1024;
  const maxBytes = options.maxBytes ?? 64 * 1024;
  const ring: string[] = [];
  let totalBytes = 0;

  const append = (text: string): void => {
    const trimmed = text.trim();

    if (!trimmed) return;

    const clipped =
      Buffer.byteLength(trimmed) > maxLineBytes
        ? `${Buffer.from(trimmed).subarray(0, maxLineBytes).toString("utf8")}…`
        : trimmed;

    ring.push(clipped);
    totalBytes += Buffer.byteLength(clipped);

    while (ring.length > maxChunks || totalBytes > maxBytes) {
      const removed = ring.shift();

      if (removed === undefined) break;
      totalBytes -= Buffer.byteLength(removed);
    }

    if (options.mirrorPrefix !== undefined) {
      process.stderr.write(`${options.mirrorPrefix}${clipped}\n`);
    }

    options.onChunk?.(clipped);
  };

  if (stream) {
    readBoundedLines({
      input: stream,
      maxLineBytes,
      onLine: append,
      onOverflow: (bytes) => append(`[stderr line truncated: ${bytes} bytes]`),
    });
  }

  return {
    append,
    chunks: () => [...ring],
    formatTail: () => ring.join("\n"),
  };
}

export interface StdioJsonRpcConnection {
  sendRequest: <TResult>(args: {
    method: string;
    params?: unknown;
    resultSchema: z.ZodType<TResult>;
    timeoutMs?: number;
    afterTimeout?: PendingJsonRpcRequest;
  }) => Promise<TResult>;
  sendNotification: (method: string, params?: unknown) => void;
  sendResult: (id: string | number, result: unknown) => void;
  sendError: (id: string | number, message: string, code?: number) => void;
  close: () => Promise<void>;
  stderrTail: () => string;
  readonly pid: number | undefined;
  readonly exitPromise: Promise<void>;
}

export function createStdioJsonRpcConnection(args: {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  recordThreadId?: string | null;
  label: string;
  closeGraceMs?: number;
  endStdinBeforeTermMs?: number;
  terminateGraceMs?: number;
  mirrorStderrPrefix?: string;
  mapExitError?: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
    spawnFailed: boolean;
  }) => Error;
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (
    request: { id: string | number; method: string; params: unknown },
    responder: {
      result: (result: unknown) => void;
      error: (message: string, code?: number) => void;
    },
  ) => void;
  onExit?: (error: Error) => void;
}): StdioJsonRpcConnection {
  const managed: ManagedProcess = spawnManagedProcess({
    command: args.command,
    args: args.args,
    cwd: args.cwd,
    env: args.env,
  });

  const { child } = managed;

  if (args.recordThreadId !== undefined) {
    experimental_recordProviderChildIo(child, {
      threadId: args.recordThreadId,
    });
  }

  const stderr = createStderrTailCollector(child.stderr, {
    mirrorPrefix: args.mirrorStderrPrefix,
  });

  const pending = new Map<string | number, PendingJsonRpcRequest>();
  let nextId = 1;
  let closed = false;
  let spawnFailed = false;
  let settledExit = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveExit!: () => void;

  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const failPending = (error: Error): void => {
    for (const entry of pending.values()) {
      entry.reject(error);
    }

    pending.clear();
  };

  const buildExitError = (
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Error => {
    const tail = stderr.formatTail();

    if (args.mapExitError) {
      return args.mapExitError({ code, signal, stderr: tail, spawnFailed });
    }

    const reason =
      code !== null
        ? `code ${code}`
        : signal !== null
          ? `signal ${signal}`
          : "unknown reason";

    return new Error(
      `${args.label} exited (${reason})${tail ? `: ${tail}` : ""}`,
    );
  };

  const finalize = (error: Error): void => {
    if (settledExit) return;
    settledExit = true;
    closed = true;

    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }

    failPending(error);
    args.onExit?.(error);
    resolveExit();
  };

  child.on("error", (error) => {
    spawnFailed = true;
    finalize(error);
  });

  child.stdin?.on("error", (error) => {
    if (closed || isClosedProcessStdinError(error)) {
      finalize(buildExitError(child.exitCode, child.signalCode));

      return;
    }

    finalize(error);
  });

  child.on("exit", (code, signal) => {
    const error = buildExitError(code, signal);

    if (args.closeGraceMs !== undefined && args.closeGraceMs > 0) {
      failPending(error);
      closeTimer = setTimeout(() => finalize(error), args.closeGraceMs);
      closeTimer.unref?.();

      return;
    }

    finalize(error);
  });

  child.on("close", (code, signal) => {
    finalize(buildExitError(code, signal));
  });

  if (child.stdout) {
    readBoundedLines({
      input: child.stdout,
      onLine: (line) => {
        const parsedLine = parseJsonRpcLine(line);

        if (parsedLine.kind === "response") {
          const entry = pending.get(parsedLine.parsedId);

          if (!entry) return;
          pending.delete(parsedLine.parsedId);

          const rpcError = parsedLine.parsed["error"] as
            | { message?: string }
            | undefined;

          if (rpcError !== undefined) {
            entry.reject(
              new Error(rpcError.message ?? `${args.label} RPC error`),
            );

            return;
          }

          entry.resolve(parsedLine.parsed["result"]);

          return;
        }

        if (parsedLine.kind === "request") {
          args.onRequest?.(
            {
              id: parsedLine.parsedId,
              method: parsedLine.parsedMethod,
              params: parsedLine.rawRequest.params,
            },
            {
              result: (result) =>
                sendJsonRpcResult({ child, id: parsedLine.parsedId, result }),
              error: (messageText, code) =>
                sendJsonRpcError({
                  child,
                  id: parsedLine.parsedId,
                  message: messageText,
                  code,
                }),
            },
          );

          return;
        }

        if (parsedLine.kind === "notification") {
          args.onNotification?.(
            parsedLine.notificationMethod,
            parsedLine.parsed["params"],
          );
        }
      },
      onOverflow: (bytes) => {
        stderr.append(`[stdout JSON-RPC line truncated: ${bytes} bytes]`);
      },
    });
  }

  return {
    pid: child.pid,
    exitPromise,
    stderrTail: () => stderr.formatTail(),
    sendRequest: (request) => {
      if (closed || settledExit) {
        return Promise.reject(buildExitError(child.exitCode, child.signalCode));
      }

      const message: JsonRpcMessage = {
        jsonrpc: "2.0",
        method: request.method,
        ...(request.params !== undefined ? { params: request.params } : {}),
      };

      return sendJsonRpcRequest({
        child,
        pending,
        getNextId: () => nextId++,
        message,
        resultSchema: request.resultSchema,
        timeoutMs: request.timeoutMs,
        afterTimeout: request.afterTimeout,
      });
    },
    sendNotification: (method, params) => {
      if (closed || settledExit) return;

      const line = JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });

      child.stdin?.write(`${line}\n`);
    },
    sendResult: (id, result) => {
      if (closed || settledExit) return;
      sendJsonRpcResult({ child, id, result });
    },
    sendError: (id, messageText, code) => {
      if (closed || settledExit) return;
      sendJsonRpcError({ child, id, message: messageText, code });
    },
    close: async () => {
      if (closed) {
        await exitPromise;

        return;
      }

      closed = true;

      if (
        args.endStdinBeforeTermMs !== undefined &&
        args.endStdinBeforeTermMs > 0 &&
        child.stdin &&
        !child.stdin.destroyed
      ) {
        child.stdin.end();
        await Promise.race([
          exitPromise,
          new Promise<void>((resolve) =>
            setTimeout(resolve, args.endStdinBeforeTermMs),
          ),
        ]);
      }

      if (!settledExit) {
        await managed.stop({ gracePeriodMs: args.terminateGraceMs ?? 1_000 });
      }

      await exitPromise;
    },
  };
}

import type { ProviderFailureMetadata } from "@omnyo/domain";
import { isClosedProcessStdinError } from "@omnyo/process-utils";
import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import { z } from "zod";
import { bridgeErrorDataSchema, type ProviderRecoveryHint } from "../errors.js";
import {
  bridgeRequestEnvelopeSchema,
  type BridgeJsonRpcResponse,
} from "./bridge-tool-calls.js";
import type { ProviderRequestCommandPlan } from "./contracts.js";

export type JsonRpcObject = Record<string, unknown>;

export interface JsonRpcMessage extends JsonRpcObject {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: unknown;
}

export interface ProviderInboundRequest {
  id?: string | number;
  method: string;
  params?: unknown;
}

export type ProviderRuntimeEvent = JsonRpcObject;

export const JSON_RPC_INVALID_PARAMS_CODE = -32602;

export class ProviderRequestDecodeError extends Error {
  readonly code = JSON_RPC_INVALID_PARAMS_CODE;

  constructor(message: string) {
    super(message);
    this.name = "ProviderRequestDecodeError";
  }
}

export class ProviderResponseEncodeError extends Error {
  readonly code = JSON_RPC_INVALID_PARAMS_CODE;

  constructor(message: string) {
    super(message);
    this.name = "ProviderResponseEncodeError";
  }
}

export class JsonRpcResponseError extends Error {
  readonly code: number;
  readonly recovery: ProviderRecoveryHint | null;
  readonly errorInfo?: ProviderFailureMetadata["errorInfo"];
  readonly rateLimits?: ProviderFailureMetadata["rateLimits"];

  constructor(
    code: number,
    message: string,
    recovery: ProviderRecoveryHint | null = null,
    failure: ProviderFailureMetadata = {},
  ) {
    super(message);
    this.name = "JsonRpcResponseError";
    this.code = code;
    this.recovery = recovery;
    this.errorInfo = failure.errorInfo;
    this.rateLimits = failure.rateLimits;
  }
}

export class JsonRpcRequestTimeoutError extends Error {
  readonly method: string;

  constructor(method: string) {
    super(`JSON-RPC request timed out: ${method}`);
    this.name = "JsonRpcRequestTimeoutError";
    this.method = method;
  }
}

export interface PendingJsonRpcRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export const ignoredJsonRpcResultSchema = z.unknown();

export interface ParsedJsonRpcNonJsonLine {
  kind: "non_json";
}

export interface ParsedJsonRpcInvalidLine {
  kind: "invalid_json_rpc";
}

export interface ParsedJsonRpcResponseLine {
  kind: "response";
  parsed: JsonRpcObject;
  parsedId: string | number;
}

export interface ParsedJsonRpcRequestLine {
  kind: "request";
  parsedId: string | number;
  parsedMethod: string;
  rawRequest: JsonRpcMessage;
}

export interface ParsedJsonRpcNotificationLine {
  kind: "notification";
  notificationMethod: string;
  parsed: JsonRpcObject;
}

export type ParsedJsonRpcLine =
  | ParsedJsonRpcNonJsonLine
  | ParsedJsonRpcInvalidLine
  | ParsedJsonRpcResponseLine
  | ParsedJsonRpcRequestLine
  | ParsedJsonRpcNotificationLine;

export interface SendJsonRpcRequestArgs<TResult> {
  child: ChildProcess;
  getNextId: () => number;
  message: JsonRpcMessage | ProviderRequestCommandPlan;
  pending: Map<string | number, PendingJsonRpcRequest>;
  resultSchema: z.ZodType<TResult>;
  timeoutMs?: number;
  afterTimeout?: PendingJsonRpcRequest;
}

interface SendJsonRpcResultArgs {
  child: ChildProcess;
  id: string | number;
  result: unknown;
}

interface SendJsonRpcErrorArgs {
  child: ChildProcess;
  code?: number;
  id: string | number;
  message: string;
}

interface SendProviderResponseEncodeErrorArgs {
  child: ChildProcess;
  error: unknown;
  id: string | number;
}

interface SettleJsonRpcResponseArgs {
  id: string | number;
  pending: Map<string | number, PendingJsonRpcRequest>;
  response: JsonRpcObject;
}

const jsonRpcStdinErrorHandledStreams = new WeakSet<Writable>();

function isJsonRpcObject(value: unknown): value is JsonRpcObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

function formatJsonRpcErrorMessage(error: unknown): string {
  if (isJsonRpcObject(error) && typeof error.message === "string") {
    return error.message;
  }

  return JSON.stringify(error);
}

function jsonRpcResponseError(error: unknown): Error {
  if (
    isJsonRpcObject(error) &&
    typeof error.code === "number" &&
    typeof error.message === "string"
  ) {
    return new JsonRpcResponseError(
      error.code,
      error.message,
      decodeRecoveryHint(error.data),
      bridgeErrorDataSchema.safeParse(error.data).data,
    );
  }

  return new Error(formatJsonRpcErrorMessage(error));
}

function decodeRecoveryHint(data: unknown): ProviderRecoveryHint | null {
  if (data === undefined) {
    return null;
  }

  const parsed = bridgeErrorDataSchema.safeParse(data);

  return parsed.success ? (parsed.data.recovery ?? null) : null;
}

function handleJsonRpcStdinError(error: Error): void {
  if (isClosedProcessStdinError(error)) {
    return;
  }

  throw error;
}

function ensureJsonRpcStdinErrorHandler(stdin: Writable): void {
  if (jsonRpcStdinErrorHandledStreams.has(stdin)) {
    return;
  }

  jsonRpcStdinErrorHandledStreams.add(stdin);
  stdin.on("error", handleJsonRpcStdinError);
}

function writeJsonRpcLine(child: ChildProcess, line: string): void {
  const stdin = child.stdin;

  if (!stdin || stdin.destroyed || !stdin.writable) {
    return;
  }

  ensureJsonRpcStdinErrorHandler(stdin);
  stdin.write(line + "\n");
}

export function parseJsonRpcLine(line: string): ParsedJsonRpcLine {
  let parsed: unknown;

  try {
    parsed = JSON.parse(line);
  } catch {
    return { kind: "non_json" };
  }

  if (!isJsonRpcObject(parsed)) {
    return { kind: "invalid_json_rpc" };
  }

  const parsedId = parsed.id;
  const parsedMethod = parsed.method;

  if (isJsonRpcId(parsedId) && !parsedMethod) {
    return {
      kind: "response",
      parsed,
      parsedId,
    };
  }

  if (isJsonRpcId(parsedId) && typeof parsedMethod === "string") {
    const rawRequest: JsonRpcMessage = {
      jsonrpc: "2.0",
      id: parsedId,
      method: parsedMethod,
      ...(Object.hasOwn(parsed, "params") ? { params: parsed.params } : {}),
    };

    return {
      kind: "request",
      parsedId,
      parsedMethod,
      rawRequest,
    };
  }

  if (typeof parsedMethod === "string") {
    return {
      kind: "notification",
      notificationMethod: parsedMethod,
      parsed,
    };
  }

  return { kind: "invalid_json_rpc" };
}

export function getJsonRpcStringParam(
  message: JsonRpcObject,
  key: string,
): string | undefined {
  if (!isJsonRpcObject(message.params)) {
    return undefined;
  }

  const value = message.params[key];

  return typeof value === "string" ? value : undefined;
}

export function settleJsonRpcResponse(args: SettleJsonRpcResponseArgs): void {
  const pending = args.pending.get(args.id);

  if (!pending) {
    return;
  }

  args.pending.delete(args.id);

  if (args.response.error) {
    pending.reject(jsonRpcResponseError(args.response.error));

    return;
  }

  pending.resolve(args.response.result);
}

function toJsonRpcMessage(
  message: JsonRpcMessage | ProviderRequestCommandPlan,
): JsonRpcMessage {
  if ("jsonrpc" in message) {
    return message;
  }

  return {
    jsonrpc: "2.0",
    method: message.method,
    ...(message.params !== undefined ? { params: message.params } : {}),
  };
}

export function sendJsonRpcRequest<TResult>(
  args: SendJsonRpcRequestArgs<TResult>,
): Promise<TResult> {
  const id = args.getNextId();
  const message = toJsonRpcMessage(args.message);
  const withId: JsonRpcMessage = { ...message, id };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (args.afterTimeout === undefined) {
        args.pending.delete(id);
      } else {
        args.pending.set(id, args.afterTimeout);
      }

      reject(new JsonRpcRequestTimeoutError(message.method));
    }, args.timeoutMs ?? 30_000);

    args.pending.set(id, {
      resolve: (result) => {
        clearTimeout(timer);
        const parsedResult = args.resultSchema.safeParse(result);

        if (!parsedResult.success) {
          const issues = parsedResult.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; ");

          reject(
            new Error(
              `Invalid JSON-RPC result for ${message.method}: ${issues}`,
            ),
          );

          return;
        }

        resolve(parsedResult.data);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    writeJsonRpcLine(args.child, JSON.stringify(withId));
  });
}

export function sendJsonRpcResult(args: SendJsonRpcResultArgs): void {
  writeJsonRpcLine(
    args.child,
    JSON.stringify({
      jsonrpc: "2.0",
      id: args.id,
      result: args.result,
    }),
  );
}

export function sendJsonRpcError(args: SendJsonRpcErrorArgs): void {
  writeJsonRpcLine(
    args.child,
    JSON.stringify({
      jsonrpc: "2.0",
      id: args.id,
      error: {
        code: args.code ?? -32000,
        message: args.message,
      },
    }),
  );
}

export function sendProviderResponseEncodeErrorIfKnown(
  args: SendProviderResponseEncodeErrorArgs,
): boolean {
  if (!(args.error instanceof ProviderResponseEncodeError)) {
    return false;
  }

  sendJsonRpcError({
    child: args.child,
    id: args.id,
    message: args.error.message,
    code: args.error.code,
  });

  return true;
}

export interface BridgeCommandDiscriminatedUnion<
  TCommand extends { method: string },
> {
  readonly options: readonly {
    readonly shape: { readonly method: { readonly value: string } };
  }[];
  safeParse(input: unknown): z.ZodSafeParseResult<TCommand>;
}

export type DecodedBridgeCommandRequest<TCommand extends { method: string }> =
  | { kind: "request"; request: TCommand & { id: string | number } }
  | { kind: "unknown-method"; id: string | number; method: string }
  | {
      kind: "invalid-params";
      id: string | number;
      method: string;
      issues: string;
    }
  | { kind: "ignored" };

function formatBridgeCommandZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const issuePath = issue.path.join(".");

      return issuePath ? `${issuePath}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

export function createBridgeCommandDecoder<TCommand extends { method: string }>(
  schema: BridgeCommandDiscriminatedUnion<TCommand>,
): (raw: unknown) => DecodedBridgeCommandRequest<TCommand> {
  const knownMethods = new Set<string>(
    schema.options.map((option) => option.shape.method.value),
  );

  return (raw: unknown): DecodedBridgeCommandRequest<TCommand> => {
    const envelope = bridgeRequestEnvelopeSchema.safeParse(raw);

    if (!envelope.success) {
      return { kind: "ignored" };
    }

    const { id, method } = envelope.data;

    if (!knownMethods.has(method)) {
      return {
        kind: "unknown-method",
        id,
        method,
      };
    }

    const command = schema.safeParse({
      method,
      params: envelope.data.params ?? {},
    });

    if (!command.success) {
      return {
        kind: "invalid-params",
        id,
        method,
        issues: formatBridgeCommandZodIssues(command.error),
      };
    }

    return {
      kind: "request",
      request: { ...command.data, id },
    };
  };
}

export interface BridgeRuntimeRequestMessage {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params: Record<string, unknown>;
}

export interface BridgeRuntimeRequestOptions {
  signal?: AbortSignal;
  onAbort?: (requestId: number) => void;
}

export interface BridgeRuntimeRequestBroker {
  sendRequest(
    method: string,
    params: Record<string, unknown>,
    options?: BridgeRuntimeRequestOptions,
  ): Promise<unknown>;
  handleResponse(response: BridgeJsonRpcResponse): boolean;
  rejectAll(error: Error): void;
}

export function createBridgeRuntimeRequestBroker(args: {
  send: (message: BridgeRuntimeRequestMessage) => void;
}): BridgeRuntimeRequestBroker {
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      cleanup?: () => void;
    }
  >();

  let requestIdCounter = 0;

  return {
    sendRequest(
      method: string,
      params: Record<string, unknown>,
      options?: BridgeRuntimeRequestOptions,
    ): Promise<unknown> {
      const signal = options?.signal;

      if (signal?.aborted) {
        return Promise.reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error("Request aborted"),
        );
      }

      requestIdCounter += 1;
      const requestId = requestIdCounter;

      const responsePromise = new Promise<unknown>((resolve, reject) => {
        let onAbortListener: (() => void) | undefined;

        const cleanup = () => {
          if (signal && onAbortListener) {
            signal.removeEventListener("abort", onAbortListener);
          }
        };

        if (signal) {
          onAbortListener = () => {
            if (!pending.delete(requestId)) return;
            cleanup();
            options?.onAbort?.(requestId);
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("Request aborted"),
            );
          };

          signal.addEventListener("abort", onAbortListener, { once: true });
        }

        pending.set(requestId, { resolve, reject, cleanup });
      });

      args.send({ jsonrpc: "2.0", id: requestId, method, params });

      return responsePromise;
    },
    handleResponse(response: BridgeJsonRpcResponse): boolean {
      if (typeof response.id !== "number") {
        return false;
      }

      const entry = pending.get(response.id);

      if (entry === undefined) {
        return false;
      }

      pending.delete(response.id);
      entry.cleanup?.();

      if ("error" in response) {
        entry.reject(
          new Error(response.error.message ?? "Runtime request failed"),
        );

        return true;
      }

      entry.resolve(response.result);

      return true;
    },
    rejectAll(error: Error): void {
      for (const entry of pending.values()) {
        entry.cleanup?.();
        entry.reject(error);
      }

      pending.clear();
    },
  };
}

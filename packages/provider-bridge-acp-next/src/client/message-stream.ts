import type { AnyMessage, Stream } from "@agentclientprotocol/sdk";
import { MAX_JSON_RPC_LINE_BYTES } from "@omnyo/provider-bridge-protocol/bridge-kit";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { isJsonObject } from "../session/decode.js";

export type AcpDiscardReason =
  | "not-json"
  | "not-a-message"
  | "unexpected-response"
  | "line-too-long";

export interface AcpMessageStreamOptions {
  input: Readable;
  output: Writable;
  closeOnInputEnd: boolean;
  maxLineBytes?: number;
  onSessionUpdate(params: unknown): void;
  onNotification?(method: string, params: unknown): void;
  onDiscard(reason: AcpDiscardReason, line: string): void;
}

const SESSION_UPDATE_METHOD = "session/update";

type JsonRpcId = string | number;

function readId(message: Record<string, unknown>): JsonRpcId | undefined {
  const id = message["id"];

  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

export function createAcpMessageStream(
  options: AcpMessageStreamOptions,
): Stream {
  const maxLineBytes = options.maxLineBytes ?? MAX_JSON_RPC_LINE_BYTES;
  const outstandingRequestIds = new Set<JsonRpcId>();

  let closed = false;
  let detach = () => {};

  function issuedRequestId(id: JsonRpcId): JsonRpcId | undefined {
    if (outstandingRequestIds.has(id)) {
      return id;
    }

    if (typeof id === "string" && id.trim() !== "") {
      const numericId = Number(id);

      if (outstandingRequestIds.has(numericId)) {
        return numericId;
      }
    }

    return undefined;
  }

  const readable = new ReadableStream<AnyMessage>({
    start(controller) {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      let pendingBytes = 0;
      let discarding = false;
      let discardedBytes = 0;

      const handleLine = (rawLine: string) => {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

        if (closed || line.trim() === "") {
          return;
        }

        let parsed: unknown;

        try {
          parsed = JSON.parse(line);
        } catch {
          options.onDiscard("not-json", line);

          return;
        }

        if (!isJsonObject(parsed)) {
          options.onDiscard("not-a-message", line);

          return;
        }

        const method = parsed["method"];
        const id = readId(parsed);

        if (typeof method !== "string") {
          const issuedId = id === undefined ? undefined : issuedRequestId(id);

          if (issuedId === undefined) {
            options.onDiscard("unexpected-response", line);

            return;
          }

          outstandingRequestIds.delete(issuedId);
          parsed["id"] = issuedId;
        } else if (id === undefined) {
          options.onNotification?.(method, parsed["params"]);

          if (method === SESSION_UPDATE_METHOD) {
            options.onSessionUpdate(parsed["params"]);

            return;
          }
        }

        controller.enqueue(parsed as AnyMessage);
      };

      const close = () => {
        if (closed) {
          return;
        }

        closed = true;
        detach();
        controller.close();
      };

      const onData = (chunk: Buffer | string) => {
        if (closed) {
          return;
        }

        const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
        let start = 0;

        for (;;) {
          const newlineIndex = text.indexOf("\n", start);

          if (newlineIndex === -1) {
            break;
          }

          const segment = text.slice(start, newlineIndex);

          if (discarding) {
            discardedBytes += Buffer.byteLength(segment);
            discarding = false;
            options.onDiscard("line-too-long", `${discardedBytes} bytes`);
            discardedBytes = 0;
          } else {
            const lineBytes = pendingBytes + Buffer.byteLength(segment);

            if (lineBytes > maxLineBytes) {
              options.onDiscard("line-too-long", `${lineBytes} bytes`);
            } else {
              handleLine(pending + segment);
            }
          }

          pending = "";
          pendingBytes = 0;
          start = newlineIndex + 1;
        }

        const tail = text.slice(start);
        const tailBytes = Buffer.byteLength(tail);

        if (discarding) {
          discardedBytes += tailBytes;

          return;
        }

        pendingBytes += tailBytes;

        if (pendingBytes > maxLineBytes) {
          discarding = true;
          discardedBytes = pendingBytes;
          pending = "";
          pendingBytes = 0;

          return;
        }

        pending += tail;
      };

      const onEnd = () => {
        if (!closed) {
          const remaining = decoder.end();

          if (discarding) {
            discardedBytes += Buffer.byteLength(remaining);
            options.onDiscard("line-too-long", `${discardedBytes} bytes`);
            discarding = false;
            discardedBytes = 0;
          } else if (pending.length > 0 || remaining.length > 0) {
            const totalBytes = pendingBytes + Buffer.byteLength(remaining);

            if (totalBytes > maxLineBytes) {
              options.onDiscard("line-too-long", `${totalBytes} bytes`);
            } else {
              handleLine(pending + remaining);
            }
          }
        }

        pending = "";
        pendingBytes = 0;

        if (options.closeOnInputEnd) {
          close();
        }
      };

      const onError = () => {
        if (options.closeOnInputEnd) {
          close();
        }
      };

      detach = () => {
        options.input.off("data", onData);
        options.input.off("end", onEnd);
        options.input.off("error", onError);
      };

      options.input.on("data", onData);
      options.input.on("end", onEnd);
      options.input.on("error", onError);
    },
    cancel() {
      closed = true;
      detach();
    },
  });

  const writable = new WritableStream<AnyMessage>({
    write(message) {
      if (options.output.destroyed || !options.output.writable) {
        throw new Error("ACP agent stdin is not writable");
      }

      if ("method" in message && "id" in message) {
        const id = message.id;

        if (typeof id === "string" || typeof id === "number") {
          outstandingRequestIds.add(id);
        }
      }

      options.output.write(`${JSON.stringify(message)}\n`);
    },
  });

  return { readable, writable };
}

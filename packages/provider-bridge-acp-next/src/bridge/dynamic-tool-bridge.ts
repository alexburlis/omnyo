import {
  ACP_BRIDGE_MCP_SERVER_NAME,
  buildAcpMcpServerConfig,
  dynamicToolBridgeRequestSchema,
  type AcpMcpServerConfig,
} from "../acp/tool-proxy-mcp.js";
import type { AcpSessionMcpServer } from "./workspace-mcp-servers.js";
import type { DynamicTool } from "@omnyo/domain";
import {
  buildBridgeToolCallContent,
  providerToolCallCancellationSchema,
  PROVIDER_TOOL_CALL_CANCELLED_METHOD,
  type BridgeToolCallContent,
  type BridgeToolCallImage,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { z } from "zod";
import type { AcpSessionParams } from "../session-params.js";

const MAX_DYNAMIC_TOOL_BRIDGE_REQUEST_BYTES = 4 * 1024 * 1024;

const HTTP_MCP_PATH = "/mcp";

const HTTP_PROGRESS_INTERVAL_MS = 15_000;

const jsonRpcRequestSchema = z.object({
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
});

interface AcpDynamicToolBridge {
  host: string;
  port: number;
  server: Server;
  sockets: Set<Socket>;
  token: string;
}

interface AcpHttpDynamicToolBridge {
  host: string;
  port: number;
  server: HttpServer;
  sockets: Set<Socket>;
}

type HttpSessionMode = "static" | "lazy-native" | "list-refresh";

interface HttpSessionState {
  threadId: string;
  mode: HttpSessionMode;
  dynamicTools: readonly DynamicTool[];
  toolsByName: ReadonlyMap<string, DynamicTool>;
  initialToolNames: readonly string[];
  activeToolNames: string[];
  sseStreams: Set<ServerResponse>;
  pending: Map<string | number, AbortController>;
}

function classifyHttpSessionMode(
  dynamicTools: readonly DynamicTool[],
): HttpSessionMode {
  if (dynamicTools.some((tool) => tool.exposure === "deferred-lookup")) {
    return "list-refresh";
  }

  if (dynamicTools.some((tool) => tool.exposure === "deferred-native")) {
    return "lazy-native";
  }

  return "static";
}

function broadcastToolsListChanged(session: HttpSessionState): void {
  const notification = {
    jsonrpc: "2.0",
    method: "notifications/tools/list_changed",
  };

  for (const stream of session.sseStreams) {
    writeSseEvent(stream, notification);
  }
}

function parseMatchedLookupToolName(
  content: string,
  toolsByName: ReadonlyMap<string, DynamicTool>,
): string | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;

  if (
    record.status !== "matched" ||
    record.kind !== "tool" ||
    typeof record.toolName !== "string" ||
    !toolsByName.has(record.toolName)
  ) {
    return null;
  }

  return record.toolName;
}

let nextHttpToolCallId = 0;

function objectParams(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

function readProgressToken(params: unknown): string | number | null {
  const meta = objectParams(objectParams(params)._meta).progressToken;

  return typeof meta === "string" || typeof meta === "number" ? meta : null;
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload, "utf8"),
  });
  res.end(payload);
}

function writeSseEvent(res: ServerResponse, message: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(message)}\n\n`);
}

function readRequestBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; reason: "too-large" }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.byteLength;

      if (totalBytes > maxBytes) {
        settled = true;
        chunks.length = 0;
        resolve({ ok: false, reason: "too-large" });

        return;
      }

      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

export type DynamicToolForwardResult =
  | {
      ok: true;
      content: string;
      contentBlocks: BridgeToolCallContent[];
      images: BridgeToolCallImage[];
      isError?: boolean;
    }
  | { ok: false; error: string };

export function createDynamicToolBridgeManager(deps: {
  forwardDynamicToolCall: (
    args: {
      arguments: Record<string, unknown>;
      callId: string;
      threadId: string;
      tool: string;
    },
    signal: AbortSignal,
  ) => Promise<DynamicToolForwardResult>;
  resolveBridgeProcessArgsForMcpServer: () => string[];
  resolveBridgeProcessEnvForMcpServer: () => AcpMcpServerConfig["env"];
}) {
  type DynamicToolBridgeState =
    | { kind: "idle" }
    | { kind: "starting"; promise: Promise<AcpDynamicToolBridge> }
    | { kind: "ready"; bridge: AcpDynamicToolBridge }
    | { kind: "closed" };

  type HttpDynamicToolBridgeState =
    | { kind: "idle" }
    | { kind: "starting"; promise: Promise<AcpHttpDynamicToolBridge> }
    | { kind: "ready"; bridge: AcpHttpDynamicToolBridge }
    | { kind: "closed" };

  let bridgeState: DynamicToolBridgeState = { kind: "idle" };
  let httpBridgeState: HttpDynamicToolBridgeState = { kind: "idle" };
  const httpSessionsByToken = new Map<string, HttpSessionState>();
  const httpTokenByThreadId = new Map<string, string>();

  function dynamicToolTokensMatch(
    candidate: string,
    expected: string,
  ): boolean {
    const candidateBytes = Buffer.from(candidate, "utf8");
    const expectedBytes = Buffer.from(expected, "utf8");

    if (candidateBytes.length !== expectedBytes.length) {
      return false;
    }

    return timingSafeEqual(candidateBytes, expectedBytes);
  }

  function findHttpSessionByAuthorization(
    authorization: string | undefined,
  ): HttpSessionState | null {
    if (!authorization) return null;
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());

    if (!match?.[1]) return null;
    const candidate = match[1];
    let matched: HttpSessionState | null = null;

    for (const [token, session] of httpSessionsByToken) {
      if (dynamicToolTokensMatch(candidate, token)) {
        matched = session;
      }
    }

    return matched;
  }

  function releaseSession(threadId: string): void {
    const token = httpTokenByThreadId.get(threadId);

    if (token === undefined) return;
    httpTokenByThreadId.delete(threadId);
    const session = httpSessionsByToken.get(token);
    httpSessionsByToken.delete(token);

    if (!session) return;

    for (const controller of session.pending.values()) {
      controller.abort();
    }

    session.pending.clear();

    for (const stream of session.sseStreams) {
      if (!stream.writableEnded && !stream.destroyed) {
        stream.end();
      }
    }

    session.sseStreams.clear();
  }

  function resetTransientTools(threadId: string): void {
    const token = httpTokenByThreadId.get(threadId);

    if (token === undefined) return;
    const session = httpSessionsByToken.get(token);

    if (!session || session.mode !== "list-refresh") return;

    const changed =
      session.activeToolNames.length !== session.initialToolNames.length ||
      session.activeToolNames.some(
        (name, index) => name !== session.initialToolNames[index],
      );

    if (!changed) return;
    session.activeToolNames = [...session.initialToolNames];
    broadcastToolsListChanged(session);
  }

  async function handleHttpMcpRequest(
    port: number,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const host = req.headers.host;

    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      writeJsonResponse(res, 403, { error: "Forbidden host" });

      return;
    }

    if (
      req.headers.origin !== undefined ||
      req.headers["sec-fetch-site"] !== undefined
    ) {
      writeJsonResponse(res, 403, { error: "Browser origins are forbidden" });

      return;
    }

    let pathname: string;

    try {
      pathname = new URL(req.url ?? "/", `http://127.0.0.1:${port}`).pathname;
    } catch {
      writeJsonResponse(res, 400, { error: "Invalid request URL" });

      return;
    }

    if (pathname !== HTTP_MCP_PATH) {
      writeJsonResponse(res, 404, { error: "Not found" });

      return;
    }

    if (req.method === "GET") {
      const session = findHttpSessionByAuthorization(req.headers.authorization);

      if (session && session.mode === "list-refresh") {
        if (!(req.headers.accept ?? "").includes("text/event-stream")) {
          res.writeHead(406, { "Content-Type": "text/plain" });
          res.end("Accept: text/event-stream required");

          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.flushHeaders();
        session.sseStreams.add(res);
        res.once("close", () => {
          session.sseStreams.delete(res);
        });

        return;
      }

      res.writeHead(405, { Allow: "POST" });
      res.end();

      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" });
      res.end();

      return;
    }

    const session = findHttpSessionByAuthorization(req.headers.authorization);

    if (!session) {
      writeJsonResponse(res, 401, { error: "Unauthorized" });

      return;
    }

    let bodyResult:
      | { ok: true; text: string }
      | { ok: false; reason: "too-large" };

    try {
      bodyResult = await readRequestBody(
        req,
        MAX_DYNAMIC_TOOL_BRIDGE_REQUEST_BYTES,
      );
    } catch {
      writeJsonResponse(res, 400, { error: "Failed to read request body" });

      return;
    }

    if (!bodyResult.ok) {
      writeJsonResponse(res, 413, { error: "Dynamic tool request too large" });

      return;
    }

    let rawJson: unknown;

    try {
      rawJson = JSON.parse(bodyResult.text);
    } catch {
      writeJsonResponse(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Invalid JSON" },
      });

      return;
    }

    const parsed = jsonRpcRequestSchema.safeParse(rawJson);

    if (!parsed.success) {
      writeJsonResponse(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      });

      return;
    }

    const message = parsed.data;

    if (message.method === PROVIDER_TOOL_CALL_CANCELLED_METHOD) {
      const cancellation = providerToolCallCancellationSchema.safeParse(
        message.params,
      );

      if (cancellation.success) {
        session.pending.get(cancellation.data.requestId)?.abort();
      }

      res.writeHead(202);
      res.end();

      return;
    }

    if (message.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();

      return;
    }

    if (message.id === undefined || message.method === undefined) {
      res.writeHead(202);
      res.end();

      return;
    }

    switch (message.method) {
      case "initialize": {
        process.stderr.write(
          `acp bridge: "${ACP_BRIDGE_MCP_SERVER_NAME}" answered HTTP initialize for thread "${session.threadId}" (${session.dynamicTools.length} tools)\n`,
        );

        const requestedProtocol = objectParams(message.params).protocolVersion;

        writeJsonResponse(res, 200, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion:
              typeof requestedProtocol === "string"
                ? requestedProtocol
                : "2024-11-05",
            capabilities: {
              tools:
                session.mode === "list-refresh" ? { listChanged: true } : {},
            },
            serverInfo: { name: ACP_BRIDGE_MCP_SERVER_NAME, version: "1.0.0" },
          },
        });

        return;
      }

      case "tools/list": {
        const listedTools: Array<{
          name: string;
          description: string;
          inputSchema: unknown;
        }> = [];

        for (const name of session.activeToolNames) {
          const tool = session.toolsByName.get(name);

          if (!tool) continue;
          listedTools.push({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          });
        }

        writeJsonResponse(res, 200, {
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: listedTools },
        });

        return;
      }

      case "tools/call": {
        if (session.pending.has(message.id)) {
          writeJsonResponse(res, 409, {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32600, message: "Duplicate request id" },
          });

          return;
        }

        const params = objectParams(message.params);
        const name = typeof params.name === "string" ? params.name : "";

        const tool = session.activeToolNames.includes(name)
          ? session.toolsByName.get(name)
          : undefined;

        if (!tool) {
          writeJsonResponse(res, 200, {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `Unknown tool: ${name}` },
          });

          return;
        }

        const rawArguments = params.arguments;

        const toolArguments =
          rawArguments &&
          typeof rawArguments === "object" &&
          !Array.isArray(rawArguments)
            ? (rawArguments as Record<string, unknown>)
            : {};

        const controller = new AbortController();
        session.pending.set(message.id, controller);

        const onClose = () => {
          if (!res.writableEnded) controller.abort();
        };

        res.once("close", onClose);

        const progressToken = readProgressToken(message.params);

        const useSse =
          progressToken !== null &&
          (req.headers.accept ?? "").includes("text/event-stream");

        let heartbeat: ReturnType<typeof setInterval> | undefined;

        if (useSse) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          res.flushHeaders();
          let progress = 0;

          const configuredInterval = Number(
            process.env.OMNYO_ACP_DYNAMIC_TOOL_PROGRESS_INTERVAL_MS,
          );

          const intervalMs =
            Number.isFinite(configuredInterval) && configuredInterval > 0
              ? configuredInterval
              : HTTP_PROGRESS_INTERVAL_MS;

          heartbeat = setInterval(() => {
            if (controller.signal.aborted) return;
            progress += 1;
            writeSseEvent(res, {
              jsonrpc: "2.0",
              method: "notifications/progress",
              params: { progressToken, progress },
            });
          }, intervalMs);
        }

        nextHttpToolCallId += 1;

        const callId = `acp-http-mcp-${tool.name}-${Date.now()}-${nextHttpToolCallId}`;

        const sendToolPayload = (payload: unknown) => {
          if (useSse) {
            writeSseEvent(res, payload);

            if (!res.writableEnded && !res.destroyed) res.end();
          } else {
            writeJsonResponse(res, 200, payload);
          }
        };

        try {
          const result = await deps.forwardDynamicToolCall(
            {
              arguments: toolArguments,
              callId,
              threadId: session.threadId,
              tool: tool.name,
            },
            controller.signal,
          );

          if (controller.signal.aborted) {
            if (!res.headersSent && !res.destroyed) {
              res.writeHead(204);
              res.end();
            } else if (!res.writableEnded && !res.destroyed) {
              res.end();
            }

            return;
          }

          if (!result.ok) {
            sendToolPayload({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                content: [{ type: "text", text: result.error }],
                isError: true,
              },
            });

            return;
          }

          if (
            session.mode === "list-refresh" &&
            tool.name === "omnyo_lookup" &&
            !result.isError
          ) {
            const matchedToolName = parseMatchedLookupToolName(
              result.content,
              session.toolsByName,
            );

            if (
              matchedToolName !== null &&
              !session.activeToolNames.includes(matchedToolName)
            ) {
              session.activeToolNames.push(matchedToolName);
              broadcastToolsListChanged(session);
            }
          }

          sendToolPayload({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: buildBridgeToolCallContent(result),
              ...(result.isError ? { isError: true } : {}),
            },
          });
        } catch (error) {
          if (controller.signal.aborted) {
            if (!res.headersSent && !res.destroyed) {
              res.writeHead(204);
              res.end();
            } else if (!res.writableEnded && !res.destroyed) {
              res.end();
            }

            return;
          }

          sendToolPayload({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: [
                {
                  type: "text",
                  text: error instanceof Error ? error.message : String(error),
                },
              ],
              isError: true,
            },
          });
        } finally {
          if (heartbeat !== undefined) clearInterval(heartbeat);
          res.removeListener("close", onClose);
          session.pending.delete(message.id);
        }

        return;
      }

      default:
        writeJsonResponse(res, 200, {
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32601,
            message: `Unsupported MCP method: ${message.method}`,
          },
        });
    }
  }

  function handleDynamicToolBridgeSocket(
    bridge: AcpDynamicToolBridge,
    socket: Socket,
  ): void {
    const controller = new AbortController();
    socket.once("close", () => controller.abort());
    let handled = false;
    let buffer = "";
    let bufferBytes = 0;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", (chunk: string) => {
      if (handled) return;
      const newlineIndex = chunk.indexOf("\n");

      if (newlineIndex === -1) {
        bufferBytes += Buffer.byteLength(chunk, "utf8");

        if (bufferBytes > MAX_DYNAMIC_TOOL_BRIDGE_REQUEST_BYTES) {
          handled = true;
          buffer = "";
          socket.end(
            `${JSON.stringify({ ok: false, error: "Dynamic tool request too large" })}\n`,
          );

          return;
        }

        buffer += chunk;

        return;
      }

      const tail = chunk.slice(0, newlineIndex);
      const totalBytes = bufferBytes + Buffer.byteLength(tail, "utf8");
      handled = true;

      if (totalBytes > MAX_DYNAMIC_TOOL_BRIDGE_REQUEST_BYTES) {
        buffer = "";
        socket.end(
          `${JSON.stringify({ ok: false, error: "Dynamic tool request too large" })}\n`,
        );

        return;
      }

      const line = buffer + tail;
      buffer = "";
      let parsed: unknown;

      try {
        parsed = JSON.parse(line);
      } catch {
        socket.end(`${JSON.stringify({ ok: false, error: "Invalid JSON" })}\n`);

        return;
      }

      const request = dynamicToolBridgeRequestSchema.safeParse(parsed);

      if (
        !request.success ||
        !dynamicToolTokensMatch(request.data.token, bridge.token)
      ) {
        socket.end(
          `${JSON.stringify({ ok: false, error: "Invalid dynamic tool request" })}\n`,
        );

        return;
      }

      if (request.data.kind === "initialized") {
        process.stderr.write(
          `acp bridge: "${ACP_BRIDGE_MCP_SERVER_NAME}" answered initialize for thread "${request.data.threadId}" (${request.data.toolCount} tools)\n`,
        );
        socket.end(`${JSON.stringify({ ok: true, content: "" })}\n`);

        return;
      }

      void deps
        .forwardDynamicToolCall(request.data, controller.signal)
        .then((response) => {
          if (controller.signal.aborted) return;
          socket.end(`${JSON.stringify(response)}\n`);
        });
    });
  }

  async function ensureDynamicToolBridge(): Promise<AcpDynamicToolBridge> {
    if (bridgeState.kind === "ready") {
      return bridgeState.bridge;
    }

    if (bridgeState.kind === "starting") {
      return bridgeState.promise;
    }

    if (bridgeState.kind === "closed") {
      throw new Error("ACP dynamic tool bridge is closed");
    }

    const startingPromise = new Promise<AcpDynamicToolBridge>(
      (resolveBridge, rejectBridge) => {
        const host = "127.0.0.1";
        const sockets = new Set<Socket>();

        const server = createServer((socket) => {
          socket.on("error", () => {});

          if (bridgeState.kind === "ready") {
            sockets.add(socket);
            socket.once("close", () => sockets.delete(socket));
            handleDynamicToolBridgeSocket(bridgeState.bridge, socket);
          } else if (bridgeState.kind === "starting") {
            sockets.add(socket);
            socket.once("close", () => sockets.delete(socket));
            void startingPromise.then((bridge) => {
              if (bridgeState.kind === "closed") {
                socket.destroy();

                return;
              }

              handleDynamicToolBridgeSocket(bridge, socket);
            });
          } else {
            socket.destroy();
          }
        });

        server.once("error", rejectBridge);
        server.listen(0, host, () => {
          const address = server.address();

          if (!address || typeof address === "string") {
            rejectBridge(
              new Error("ACP dynamic tool bridge did not bind a TCP port"),
            );

            return;
          }

          const bridge: AcpDynamicToolBridge = {
            host,
            port: address.port,
            server,
            sockets,
            token: randomBytes(32).toString("hex"),
          };

          if (
            bridgeState.kind === "starting" &&
            bridgeState.promise === startingPromise
          ) {
            bridgeState = { kind: "ready", bridge };
          }

          resolveBridge(bridge);
        });
      },
    ).catch((error: unknown) => {
      if (
        bridgeState.kind === "starting" &&
        bridgeState.promise === startingPromise
      ) {
        bridgeState = { kind: "idle" };
      }

      throw error;
    });

    if ((bridgeState as DynamicToolBridgeState).kind === "idle") {
      bridgeState = { kind: "starting", promise: startingPromise };
    }

    return startingPromise;
  }

  async function ensureHttpBridge(): Promise<AcpHttpDynamicToolBridge> {
    if (httpBridgeState.kind === "ready") {
      return httpBridgeState.bridge;
    }

    if (httpBridgeState.kind === "starting") {
      return httpBridgeState.promise;
    }

    if (httpBridgeState.kind === "closed") {
      throw new Error("ACP HTTP dynamic tool bridge is closed");
    }

    const startingPromise = new Promise<AcpHttpDynamicToolBridge>(
      (resolveBridge, rejectBridge) => {
        const host = "127.0.0.1";
        const sockets = new Set<Socket>();
        let boundPort = 0;

        const server = createHttpServer((req, res) => {
          void handleHttpMcpRequest(boundPort, req, res).catch(() => {
            if (!res.headersSent && !res.destroyed) {
              writeJsonResponse(res, 500, { error: "Internal server error" });
            } else if (!res.writableEnded && !res.destroyed) {
              res.end();
            }
          });
        });

        server.on("connection", (socket) => {
          sockets.add(socket);
          socket.once("close", () => sockets.delete(socket));
        });
        server.once("error", rejectBridge);
        server.listen(0, host, () => {
          const address = server.address();

          if (!address || typeof address === "string") {
            rejectBridge(
              new Error("ACP HTTP dynamic tool bridge did not bind a TCP port"),
            );

            return;
          }

          boundPort = address.port;

          const bridge: AcpHttpDynamicToolBridge = {
            host,
            port: address.port,
            server,
            sockets,
          };

          if (
            httpBridgeState.kind === "starting" &&
            httpBridgeState.promise === startingPromise
          ) {
            httpBridgeState = { kind: "ready", bridge };
          }

          resolveBridge(bridge);
        });
      },
    ).catch((error: unknown) => {
      if (
        httpBridgeState.kind === "starting" &&
        httpBridgeState.promise === startingPromise
      ) {
        httpBridgeState = { kind: "idle" };
      }

      throw error;
    });

    if ((httpBridgeState as HttpDynamicToolBridgeState).kind === "idle") {
      httpBridgeState = { kind: "starting", promise: startingPromise };
    }

    return startingPromise;
  }

  async function buildSessionMcpServers(
    params: AcpSessionParams,
    options?: { preferHttp?: boolean },
  ): Promise<AcpSessionMcpServer[]> {
    const dynamicTools = params.dynamicTools ?? [];

    if (dynamicTools.length === 0) {
      releaseSession(params.threadId);

      return [];
    }

    if (options?.preferHttp === true) {
      const httpBridge = await ensureHttpBridge();
      releaseSession(params.threadId);
      const token = randomBytes(32).toString("hex");
      const mode = classifyHttpSessionMode(dynamicTools);

      const toolsByName = new Map(
        dynamicTools.map((tool) => [tool.name, tool]),
      );

      const initialToolNames =
        mode === "list-refresh"
          ? dynamicTools
              .filter((tool) => tool.exposure !== "deferred-lookup")
              .map((tool) => tool.name)
          : dynamicTools.map((tool) => tool.name);

      httpTokenByThreadId.set(params.threadId, token);
      httpSessionsByToken.set(token, {
        threadId: params.threadId,
        mode,
        dynamicTools: [...dynamicTools],
        toolsByName,
        initialToolNames,
        activeToolNames: [...initialToolNames],
        sseStreams: new Set(),
        pending: new Map(),
      });

      const config: AcpSessionMcpServer = {
        type: "http",
        name: ACP_BRIDGE_MCP_SERVER_NAME,
        url: `http://${httpBridge.host}:${httpBridge.port}${HTTP_MCP_PATH}`,
        headers: [{ name: "Authorization", value: `Bearer ${token}` }],
      };

      process.stderr.write(
        `acp bridge: built "${config.name}" HTTP session MCP config for thread "${params.threadId}" (${dynamicTools.length} tools)\n`,
      );

      return [config];
    }

    const bridge = await ensureDynamicToolBridge();

    const config = buildAcpMcpServerConfig({
      bridgeArgs: deps.resolveBridgeProcessArgsForMcpServer(),
      command: process.execPath,
      dynamicTools,
      host: bridge.host,
      port: bridge.port,
      runtimeEnv: deps.resolveBridgeProcessEnvForMcpServer(),
      threadId: params.threadId,
      token: bridge.token,
    });

    process.stderr.write(
      `acp bridge: built "${config.name}" session MCP config for thread "${params.threadId}" (${dynamicTools.length} tools)\n`,
    );

    return [config];
  }

  async function close(): Promise<void> {
    const previous = bridgeState;
    const previousHttp = httpBridgeState;
    bridgeState = { kind: "closed" };
    httpBridgeState = { kind: "closed" };

    for (const session of httpSessionsByToken.values()) {
      for (const controller of session.pending.values()) {
        controller.abort();
      }

      session.pending.clear();

      for (const stream of session.sseStreams) {
        if (!stream.writableEnded && !stream.destroyed) {
          stream.end();
        }
      }

      session.sseStreams.clear();
    }

    httpSessionsByToken.clear();
    httpTokenByThreadId.clear();

    const [dynamicToolBridge, httpDynamicToolBridge] = await Promise.all([
      previous.kind === "ready"
        ? Promise.resolve(previous.bridge)
        : previous.kind === "starting"
          ? previous.promise.catch(() => null)
          : Promise.resolve(null),
      previousHttp.kind === "ready"
        ? Promise.resolve(previousHttp.bridge)
        : previousHttp.kind === "starting"
          ? previousHttp.promise.catch(() => null)
          : Promise.resolve(null),
    ]);

    const closePromises: Promise<void>[] = [];

    if (dynamicToolBridge) {
      const { server, sockets } = dynamicToolBridge;
      closePromises.push(
        new Promise<void>((resolveClose) => {
          server.close(() => resolveClose());

          for (const socket of sockets) {
            socket.destroy();
          }
        }),
      );
    }

    if (httpDynamicToolBridge) {
      const { server, sockets } = httpDynamicToolBridge;
      closePromises.push(
        new Promise<void>((resolveClose) => {
          server.close(() => resolveClose());

          for (const socket of sockets) {
            socket.destroy();
          }
        }),
      );
    }

    await Promise.all(closePromises);
  }

  return {
    buildSessionMcpServers,
    resetTransientTools,
    releaseSession,
    close,
  };
}

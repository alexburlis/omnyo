import {
  ACP_BRIDGE_MCP_SERVER_NAME,
  buildAcpMcpServerConfig,
  dynamicToolBridgeRequestSchema,
  type AcpMcpServerConfig,
} from "../acp/tool-proxy-mcp.js";
import type {
  BridgeToolCallContent,
  BridgeToolCallImage,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import type { AcpSessionParams } from "../session-params.js";

const MAX_DYNAMIC_TOOL_BRIDGE_REQUEST_BYTES = 4 * 1024 * 1024;

interface AcpDynamicToolBridge {
  host: string;
  port: number;
  server: Server;
  sockets: Set<Socket>;
  token: string;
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

  let bridgeState: DynamicToolBridgeState = { kind: "idle" };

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

  async function buildSessionMcpServers(
    params: AcpSessionParams,
  ): Promise<AcpMcpServerConfig[]> {
    const dynamicTools = params.dynamicTools ?? [];

    if (dynamicTools.length === 0) {
      return [];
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
    bridgeState = { kind: "closed" };

    const dynamicToolBridge =
      previous.kind === "ready"
        ? previous.bridge
        : previous.kind === "starting"
          ? await previous.promise.catch(() => null)
          : null;

    if (!dynamicToolBridge) {
      return;
    }

    const { server, sockets } = dynamicToolBridge;

    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());

      for (const socket of sockets) {
        socket.destroy();
      }
    });
  }

  return {
    buildSessionMcpServers,
    close,
  };
}

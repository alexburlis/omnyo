import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcpSessionParams } from "../session-params.js";
import { createDynamicToolBridgeManager } from "./dynamic-tool-bridge.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function sessionParams(
  threadId = "thr-http-1",
  toolName = "AskUserQuestion",
): AcpSessionParams {
  return {
    threadId,
    cwd: process.cwd(),
    agent: { command: process.execPath, args: [] },
    envVars: {},
    permissionMode: "full",
    workspaceWriteRoots: [],
    modelSelection: undefined,
    launchReasoningLevel: undefined,
    nativeReasoning: undefined,
    parameterizedModelPicker: false,
    dynamicTools: [
      {
        name: toolName,
        description: "Ask the user a question.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
  };
}

function sendHttp(args: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<{
  status: number;
  headers: Record<string, unknown>;
  text: string;
}> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(args.url);

    const payload =
      args.body === undefined ? undefined : JSON.stringify(args.body);

    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname,
        method: args.method ?? "POST",
        headers: {
          ...(payload === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(payload, "utf8")),
              }),
          ...args.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, unknown>,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );

    req.on("error", reject);

    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

describe("dynamic tool loopback Streamable HTTP MCP", () => {
  it("returns an HTTP MCP config without resolving stdio args when preferHttp is true, and falls back to stdio otherwise", async () => {
    const resolveBridgeProcessArgsForMcpServer = vi.fn(() => ["--mcp-stdio"]);

    const manager = createDynamicToolBridgeManager({
      forwardDynamicToolCall: async () => ({
        ok: true,
        content: "ok",
        contentBlocks: [],
        images: [],
      }),
      resolveBridgeProcessArgsForMcpServer,
      resolveBridgeProcessEnvForMcpServer: () => [],
    });

    cleanups.push(() => manager.close());

    const [httpServer] = await manager.buildSessionMcpServers(
      sessionParams("thr-http"),
      { preferHttp: true },
    );

    expect(httpServer).toMatchObject({
      type: "http",
      name: "omnyo-bridge",
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u),
      headers: [
        {
          name: "Authorization",
          value: expect.stringMatching(/^Bearer [0-9a-f]{64}$/u),
        },
      ],
    });
    expect(resolveBridgeProcessArgsForMcpServer).not.toHaveBeenCalled();

    const [stdioServer] = await manager.buildSessionMcpServers(
      sessionParams("thr-stdio"),
      { preferHttp: false },
    );

    expect(stdioServer).toMatchObject({
      name: "omnyo-bridge",
      command: process.execPath,
      args: ["--mcp-stdio"],
    });
    expect(resolveBridgeProcessArgsForMcpServer).toHaveBeenCalledTimes(1);
  });

  it("enforces Host, Origin, Sec-Fetch-Site, method, and bearer token revocation checks", async () => {
    const calls: Array<{ threadId: string; tool: string }> = [];
    let releaseCall: (() => void) | undefined;

    const manager = createDynamicToolBridgeManager({
      forwardDynamicToolCall: async (args, signal) => {
        calls.push({ threadId: args.threadId, tool: args.tool });

        if (args.tool === "slow_tool") {
          await new Promise<void>((resolve) => {
            const finish = () => resolve();
            releaseCall = finish;
            signal.addEventListener("abort", finish, { once: true });
          });

          if (signal.aborted) {
            return { ok: false, error: "cancelled" };
          }
        }

        return {
          ok: true,
          content: JSON.stringify({ echoed: args.arguments }),
          contentBlocks: [],
          images: [],
        };
      },
      resolveBridgeProcessArgsForMcpServer: () => ["--mcp-stdio"],
      resolveBridgeProcessEnvForMcpServer: () => [],
    });

    cleanups.push(() => manager.close());

    const [server] = await manager.buildSessionMcpServers(
      sessionParams("thr-sec", "slow_tool"),
      { preferHttp: true },
    );

    if (!server || !("url" in server)) {
      throw new Error("Expected HTTP MCP config");
    }

    const authHeader = server.headers[0]!.value;
    const baseHeaders = { Authorization: authHeader };

    expect(
      (
        await sendHttp({
          url: server.url,
          headers: { ...baseHeaders, Host: "evil.example:80" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await sendHttp({
          url: server.url,
          headers: { ...baseHeaders, Origin: "https://example.com" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await sendHttp({
          url: server.url,
          headers: { ...baseHeaders, "Sec-Fetch-Site": "cross-site" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await sendHttp({
          url: server.url,
          headers: { Authorization: "Bearer deadbeef" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        })
      ).status,
    ).toBe(401);

    for (const method of ["GET", "DELETE"]) {
      const response = await sendHttp({
        url: server.url,
        method,
        headers: baseHeaders,
      });

      expect(response.status).toBe(405);
      expect(response.headers.allow).toBe("POST");
    }

    const init = await sendHttp({
      url: server.url,
      headers: baseHeaders,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05" },
      },
    });

    expect(init.status).toBe(200);
    expect(JSON.parse(init.text)).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "omnyo-bridge" },
      },
    });

    expect(
      (
        await sendHttp({
          url: server.url,
          headers: baseHeaders,
          body: { jsonrpc: "2.0", method: "notifications/initialized" },
        })
      ).status,
    ).toBe(202);

    const list = await sendHttp({
      url: server.url,
      headers: baseHeaders,
      body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    });

    expect(JSON.parse(list.text)).toMatchObject({
      result: { tools: [expect.objectContaining({ name: "slow_tool" })] },
    });

    const inFlight = sendHttp({
      url: server.url,
      headers: baseHeaders,
      body: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "slow_tool", arguments: { x: 1 } },
      },
    });

    await expect.poll(() => calls.length).toBe(1);

    const cancelled = await sendHttp({
      url: server.url,
      headers: baseHeaders,
      body: {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 3 },
      },
    });

    expect(cancelled.status).toBe(202);
    expect((await inFlight).status).toBe(204);
    releaseCall?.();

    manager.releaseSession("thr-sec");
    expect(
      (
        await sendHttp({
          url: server.url,
          headers: baseHeaders,
          body: { jsonrpc: "2.0", id: 4, method: "tools/list" },
        })
      ).status,
    ).toBe(401);
  });
});

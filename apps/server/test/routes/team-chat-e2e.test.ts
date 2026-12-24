import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

const GENERAL_CHANNEL_ID = "ch_general";

const VALID_1X1_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

function memberHeaders(
  proof: string,
  userId = "usr_alice",
): Record<string, string> {
  return {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": userId,
    "x-omnyo-gate-user-role": "member",
    [TUNNEL_PROOF_HEADER]: proof,
  };
}

async function openWs(
  url: string,
  headers?: Record<string, string>,
): Promise<WebSocket> {
  const ws = new WebSocket(url, headers ? { headers } : undefined);

  await new Promise<void>((resolvePromise, rejectPromise) => {
    ws.once("open", () => resolvePromise());
    ws.once("error", rejectPromise);
  });

  return ws;
}

describe("team-chat live two-user HTTP + WS E2E", () => {
  it("dispatches both initial reads once when Team Chat takes 3.8 seconds to start", async () => {
    await withTestHarness(async ({ app, pluginService }) => {
      expect((await pluginService.setEnabled("team-chat", true))?.status).toBe(
        "running",
      );

      const starting = {
        outcome: "not-running",
        status: "starting",
        detail: null,
      } as const;

      vi.spyOn(pluginService, "getRpcHandler")
        .mockReturnValueOnce(starting)
        .mockReturnValueOnce(starting);
      vi.spyOn(pluginService, "waitForPluginStartup").mockImplementation(() =>
        delay(3_800),
      );
      const invoke = vi.spyOn(pluginService, "invokeRpcHandler");

      const methods = ["bootstrap", "attention.list"];

      const responses = await Promise.all(
        methods.map((method) =>
          app.request(`/api/v1/plugins/team-chat/rpc/${method}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          }),
        ),
      );

      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      expect(invoke.mock.calls.map(([, method]) => method).sort()).toEqual(
        [...methods].sort(),
      );
    });
  });

  it.each([
    { method: "bootstrap", input: { initialChannelId: GENERAL_CHANNEL_ID } },
    { method: "attention.list", input: {} },
  ])(
    "dispatches $method once when an existing client requests it during startup",
    async ({ method, input }) => {
      const server = await startTestServer();
      const plugins = server.pluginService;
      const invoke = vi.spyOn(plugins, "invokeRpcHandler");
      const starting = plugins.setEnabled("team-chat", true);

      try {
        await vi.waitFor(
          () => {
            expect(plugins.getRpcHandler("team-chat", method)).toMatchObject({
              outcome: "not-running",
              status: "starting",
            });
          },
          { interval: 1 },
        );

        const response = await fetch(
          `${server.baseUrl}/api/v1/plugins/team-chat/rpc/${method}`,
          {
            method: "POST",
            headers: {
              "x-omnyo-local-token": server.localAuthToken,
              "content-type": "application/json",
            },
            body: JSON.stringify(input),
          },
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ ok: true });
        expect(invoke).toHaveBeenCalledTimes(1);
      } finally {
        await starting.finally(() => server.close());
      }
    },
  );

  it("delivers real-time messages, Slack threads, chunked PNG/SVG attachments, presence, search, and private isolation", async () => {
    const server = await startTestServer();

    const sockets: WebSocket[] = [];

    try {
      const installed = await server.pluginService.setEnabled(
        "team-chat",
        true,
      );

      expect(installed?.status).toBe("running");

      const aliceHeaders = memberHeaders(server.tunnelProofToken, "usr_alice");
      const ownerHeaders = { "x-omnyo-local-token": server.localAuthToken };
      const wsBase = server.baseUrl.replace(/^http/u, "ws");

      const ownerWs = await openWs(`${wsBase}/ws`, ownerHeaders);
      sockets.push(ownerWs);

      const aliceWs = await openWs(`${wsBase}/ws`, aliceHeaders);
      sockets.push(aliceWs);

      ownerWs.send(
        JSON.stringify({ type: "subscribe", target: { kind: "system" } }),
      );
      aliceWs.send(
        JSON.stringify({ type: "subscribe", target: { kind: "system" } }),
      );

      const ownerSignals: Array<{ channel?: string; payload?: unknown }> = [];
      const aliceSignals: Array<{ channel?: string; payload?: unknown }> = [];

      ownerWs.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          pluginId?: string;
          channel?: string;
          payload?: unknown;
        };

        if (msg.type === "plugin-signal" && msg.pluginId === "team-chat") {
          ownerSignals.push({ channel: msg.channel, payload: msg.payload });
        }
      });

      aliceWs.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          pluginId?: string;
          channel?: string;
          payload?: unknown;
        };

        if (msg.type === "plugin-signal" && msg.pluginId === "team-chat") {
          aliceSignals.push({ channel: msg.channel, payload: msg.payload });
        }
      });

      const ownerPresence = await openWs(
        `${wsBase}/api/v1/plugins/team-chat/http/presence`,
        ownerHeaders,
      );

      sockets.push(ownerPresence);

      const alicePresence = await openWs(
        `${wsBase}/api/v1/plugins/team-chat/http/presence`,
        aliceHeaders,
      );

      sockets.push(alicePresence);

      const bootOwnerRes = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/bootstrap`,
        {
          method: "POST",
          headers: { ...ownerHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            profiles: [
              {
                userId: "local-owner",
                handle: "alex",
                displayName: "Alex",
                role: "owner",
              },
              {
                userId: "usr_alice",
                handle: "alice",
                displayName: "Alice",
                role: "member",
              },
            ],
          }),
        },
      );

      expect(bootOwnerRes.status).toBe(200);

      const bootOwner = (
        (await bootOwnerRes.json()) as {
          ok: true;
          result: { onlineUserIds: string[] };
        }
      ).result;

      expect(bootOwner.onlineUserIds).toEqual(
        expect.arrayContaining(["local-owner", "usr_alice"]),
      );

      const aliceSendRes = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/messages.send`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            body: "e2etokenroot hello @alex",
          }),
        },
      );

      expect(aliceSendRes.status).toBe(200);

      const { message: rootMsg } = (
        (await aliceSendRes.json()) as {
          ok: true;
          result: { message: { id: string } };
        }
      ).result;

      await expect
        .poll(() =>
          ownerSignals.some(
            (s) =>
              (s.payload as { type?: string; messageId?: string } | undefined)
                ?.type === "message.created" &&
              (s.payload as { messageId?: string } | undefined)?.messageId ===
                rootMsg.id,
          ),
        )
        .toBe(true);

      const ownerReplyRes = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/messages.send`,
        {
          method: "POST",
          headers: { ...ownerHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            parentMessageId: rootMsg.id,
            broadcastToChannel: true,
            body: "Thread reply also sent to channel",
          }),
        },
      );

      expect(ownerReplyRes.status).toBe(200);

      const { message: replyMsg } = (
        (await ownerReplyRes.json()) as {
          ok: true;
          result: { message: { id: string } };
        }
      ).result;

      const channelListRes = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/messages.list`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({ channelId: GENERAL_CHANNEL_ID }),
        },
      );

      const channelList = (
        (await channelListRes.json()) as {
          ok: true;
          result: { messages: Array<{ id: string }> };
        }
      ).result;

      expect(channelList.messages.map((m) => m.id)).toContain(replyMsg.id);

      const pngInit = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/upload-init`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            fileName: "paste.png",
            mime: "image/png",
            sizeBytes: VALID_1X1_PNG.byteLength,
          }),
        },
      );

      expect(pngInit.status).toBe(201);

      const { attachmentId: pngId } = (await pngInit.json()) as {
        attachmentId: string;
      };

      const pngChunk = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/upload-chunk?attachmentId=${encodeURIComponent(pngId)}`,
        {
          method: "POST",
          headers: {
            ...aliceHeaders,
            "x-omnyo-upload": "1",
            "x-attachment-id": pngId,
            "content-type": "application/octet-stream",
          },
          body: VALID_1X1_PNG,
        },
      );

      expect(pngChunk.status).toBe(200);

      const pngComplete = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/upload-complete`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({ attachmentId: pngId }),
        },
      );

      expect(pngComplete.status).toBe(200);

      await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/messages.send`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            body: "png screenshot",
            attachmentIds: [pngId],
          }),
        },
      );

      const pngDl = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/download?id=${encodeURIComponent(pngId)}`,
        { headers: ownerHeaders },
      );

      expect(pngDl.status).toBe(200);
      expect(pngDl.headers.get("content-type")).toBe("image/png");
      expect(pngDl.headers.get("content-disposition")).toContain("inline");
      expect(pngDl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(pngDl.headers.get("content-security-policy")).toBe("sandbox");

      const svgInit = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/upload-init`,
        {
          method: "POST",
          headers: { ...ownerHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            fileName: "payload.svg",
            mime: "image/svg+xml",
            sizeBytes: 28,
          }),
        },
      );

      const { attachmentId: svgId } = (await svgInit.json()) as {
        attachmentId: string;
      };

      await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/upload-chunk?attachmentId=${encodeURIComponent(svgId)}`,
        {
          method: "POST",
          headers: {
            ...ownerHeaders,
            "x-omnyo-upload": "1",
            "x-attachment-id": svgId,
            "content-type": "application/octet-stream",
          },
          body: Buffer.from("<svg onload=alert(1)></svg>"),
        },
      );

      await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/upload-complete`,
        {
          method: "POST",
          headers: { ...ownerHeaders, "content-type": "application/json" },
          body: JSON.stringify({ attachmentId: svgId }),
        },
      );

      await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/messages.send`,
        {
          method: "POST",
          headers: { ...ownerHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            body: "svg attachment",
            attachmentIds: [svgId],
          }),
        },
      );

      const svgDl = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/http/attachments/download?id=${encodeURIComponent(svgId)}`,
        { headers: aliceHeaders },
      );

      expect(svgDl.status).toBe(200);
      expect(svgDl.headers.get("content-type")).toBe(
        "application/octet-stream",
      );
      expect(svgDl.headers.get("content-disposition")).toContain("attachment");
      expect(svgDl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(svgDl.headers.get("content-security-policy")).toBe("sandbox");

      const privRes = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/channels.create`,
        {
          method: "POST",
          headers: { ...ownerHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            kind: "private",
            name: "exec-private",
          }),
        },
      );

      const { channel: privChannel } = (
        (await privRes.json()) as {
          ok: true;
          result: { channel: { id: string } };
        }
      ).result;

      const privBlocked = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/messages.list`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({ channelId: privChannel.id }),
        },
      );

      expect(privBlocked.ok).toBe(false);

      const searchPublic = await fetch(
        `${server.baseUrl}/api/v1/plugins/team-chat/rpc/search.messages`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({ query: "e2etokenroot" }),
        },
      );

      const searchBody = (
        (await searchPublic.json()) as {
          ok: true;
          result: { results: Array<{ message: { id: string } }> };
        }
      ).result;

      expect(searchBody.results.map((r) => r.message.id)).toContain(rootMsg.id);
    } finally {
      for (const socket of sockets) {
        socket.terminate();
      }

      await server.close();
    }
  });
});

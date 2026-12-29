import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { describe, expect, it, vi } from "vitest";
import { serverMessageLenientSchema } from "@omnyo/server-contract";
import {
  createDesktopNotificationDelivery,
  desktopNotificationGroupId,
  desktopNotificationId,
  macNotificationAudio,
  parseDesktopNotificationGroupThreadId,
  parseDesktopNotificationKind,
  startDesktopNotifications,
} from "../src/desktop-notifications.js";
import { activateRemoteServer } from "../src/remote-server-load.js";

class TestNotification extends EventEmitter {
  show = vi.fn(() => this.emit("show"));
  close = vi.fn(() => this.emit("close"));
}

const message = {
  id: "closed-window-event",
  title: "Thread ready",
  body: "Finished with the window closed",
  threadId: "thread-1",
  channels: ["desktop"],
};

function options() {
  const notifications: TestNotification[] = [];

  return {
    notifications,
    isSupported: vi.fn(() => true),
    foregroundWindowId: vi.fn<() => number | null>(() => null),
    createNotification: vi.fn(() => {
      const notification = new TestNotification();
      notifications.push(notification);

      return notification;
    }),
    openThread: vi.fn(),
    removeThreadNotifications: vi.fn(),
    onError: vi.fn(),
  };
}

describe("desktop notification owner", () => {
  it("leaves every foreground notice pending for the focused renderer, including non-chat messages", async () => {
    const args = options();
    const delivery = createDesktopNotificationDelivery(args);
    args.foregroundWindowId.mockReturnValue(7);
    const testNotice = { ...message, id: "test", threadId: null };

    expect(await delivery.deliver(message)).toBe(false);
    expect(await delivery.deliver(testNotice)).toBe(false);
    expect(delivery.acceptedIds()).toEqual([]);
    expect(delivery.presentation(8, message.id)).toBe("skip");
    expect(delivery.presentation(7, message.id)).toBe("foreground");
    expect(delivery.presentation(7)).toBe("foreground");
    args.foregroundWindowId.mockReturnValue(null);

    expect(await delivery.deliver(message)).toBe(false);
    expect(args.notifications).toHaveLength(0);
    expect(delivery.presentation(7)).toBe("background");
    expect(await delivery.deliver(testNotice)).toBe(true);
    expect(args.notifications).toHaveLength(1);
    delivery.acknowledge(testNotice.id);
    args.foregroundWindowId.mockReturnValue(7);
    expect(delivery.presentation(7, testNotice.id)).toBe("skip");
    delivery.stop();
  });

  it("only lets the focused legacy renderer request a native alert and never replays it", async () => {
    const args = options();
    args.foregroundWindowId.mockReturnValue(7);
    const delivery = createDesktopNotificationDelivery(args);

    try {
      expect(await delivery.deliver(message, 8)).toBe(false);
      expect(await delivery.deliver(message)).toBe(false);
      expect(await delivery.deliver(message, 7)).toBe(true);
      delivery.acknowledge(message.id);
      expect(await delivery.deliver(message, 7)).toBe(false);
      expect(delivery.presentation(7, message.id)).toBe("skip");
      expect(args.notifications).toHaveLength(1);
    } finally {
      delivery.stop();
    }
  });

  it("keeps the selected native sound in the background", async () => {
    const args = options();
    const delivery = createDesktopNotificationDelivery(args);
    await delivery.deliver({
      ...message,
      id: "next",
      sound: "omnyo-resolve.wav",
    });
    expect(args.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ sound: "omnyo-resolve.wav" }),
    );
    expect(macNotificationAudio("omnyo-resolve.wav")).toEqual({
      sound: "omnyo-resolve.wav",
    });
    expect(macNotificationAudio(null)).toEqual({ silent: true });
    expect(macNotificationAudio(undefined)).toEqual({});
    delivery.stop();
  });

  it("accepts once before renderer startup, shares acceptance on reopen, and opens the thread on click", async () => {
    const args = options();
    const delivery = createDesktopNotificationDelivery(args);

    try {
      expect(
        await Promise.all([
          delivery.deliver(message),
          delivery.deliver(message),
        ]),
      ).toEqual([true, true]);
      expect(await delivery.deliver(message)).toBe(true);
      expect(args.notifications).toHaveLength(1);
      args.notifications[0]?.emit("click");
      expect(args.openThread).toHaveBeenCalledExactlyOnceWith(message.threadId);
    } finally {
      delivery.stop();
    }
  });

  it("withdraws only the read chat's shown banners and keeps them accepted", async () => {
    const args = options();
    const delivery = createDesktopNotificationDelivery(args);

    try {
      await delivery.deliver(message);
      await delivery.deliver({ ...message, id: "second-event" });
      await delivery.deliver({ ...message, id: "other", threadId: "thread-2" });
      delivery.withdrawThread("thread-1");
      expect(
        args.notifications.map(({ close }) => close.mock.calls.length),
      ).toEqual([1, 1, 0]);
      expect(args.removeThreadNotifications).toHaveBeenCalledExactlyOnceWith(
        "thread-1",
      );
      expect(delivery.acceptedIds()).toEqual([
        message.id,
        "second-event",
        "other",
      ]);
      delivery.withdrawThread("thread-1");
      expect(args.notifications[0]?.close).toHaveBeenCalledOnce();
    } finally {
      delivery.stop();
    }
  });

  it("keeps refused notifications unaccepted and retries the same identity", async () => {
    const args = options();
    args.createNotification.mockImplementationOnce(() => {
      const notification = new TestNotification();
      notification.show.mockImplementation(() => notification.emit("failed"));
      args.notifications.push(notification);

      return notification;
    });
    const delivery = createDesktopNotificationDelivery(args);

    try {
      expect(await delivery.deliver(message)).toBe(false);
      expect(delivery.acceptedIds()).toEqual([]);
      expect(await delivery.deliver(message)).toBe(true);
      expect(args.notifications).toHaveLength(2);
      expect(args.onError).toHaveBeenCalledOnce();
    } finally {
      delivery.stop();
    }
  });

  it("does not acknowledge an in-flight notification after shutdown", async () => {
    const args = options();
    args.createNotification.mockImplementationOnce(() => {
      const notification = new TestNotification();
      notification.show.mockImplementation(() => false);
      args.notifications.push(notification);

      return notification;
    });
    const delivery = createDesktopNotificationDelivery(args);
    const accepted = delivery.deliver(message);
    delivery.stop();
    args.notifications[0]?.emit("show");
    expect(await accepted).toBe(false);
    expect(delivery.acceptedIds()).toEqual([]);
    expect(await delivery.deliver(message)).toBe(false);
  });

  it("rejects unsupported, malformed and other-channel messages without displaying", async () => {
    const args = options();
    const delivery = createDesktopNotificationDelivery(args);

    try {
      expect(await delivery.deliver({ ...message, threadId: 1 })).toBe(false);
      expect(await delivery.deliver({ ...message, channels: ["web"] })).toBe(
        false,
      );
      args.isSupported.mockReturnValue(false);
      expect(await delivery.deliver(message)).toBe(false);
      expect(args.notifications).toHaveLength(0);
    } finally {
      delivery.stop();
    }
  });

  it("drains a queued notice with no renderer and retries a lost acknowledgment without redisplaying", async () => {
    let accepted = false;
    let queuedMessage = message;
    let acknowledgments = 0;

    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(chunk);
      const input: unknown = JSON.parse(Buffer.concat(chunks).toString());
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        expect(input).toEqual({ channel: "desktop" });
        response.end(
          JSON.stringify({
            ok: true,
            result: { messages: accepted ? [] : [queuedMessage] },
          }),
        );
      } else if (request.url?.endsWith("notifications.ack")) {
        expect(input).toEqual({
          id: queuedMessage.id,
          clientId: "desktop-test-owner",
          channel: "desktop",
        });
        acknowledgments += 1;

        if (acknowledgments === 1) {
          accepted = true;
          response.writeHead(503).end(JSON.stringify({ ok: false }));
        } else {
          accepted = true;
          response.end(
            JSON.stringify({
              ok: true,
              result: { ok: true, acceptedTargetCount: 1 },
            }),
          );
        }
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");
    const args = options();

    const owner = startDesktopNotifications({
      ...args,
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
    });

    try {
      await vi.waitFor(() => expect(acknowledgments).toBe(2), {
        timeout: 4_000,
      });
      expect(acknowledgments).toBe(2);
      expect(args.notifications).toHaveLength(1);
      expect(await owner.deliver(message.id)).toBe(false);
      expect(args.notifications).toHaveLength(1);
      expect(args.onError).toHaveBeenCalledOnce();
      queuedMessage = { ...message, id: "reopened-window-event" };
      accepted = false;
      expect(await owner.deliver(queuedMessage.id)).toBe(true);
      expect(acknowledgments).toBe(3);
      expect(args.notifications).toHaveLength(2);
      expect(await owner.deliver(queuedMessage.id)).toBe(false);
      expect(args.notifications).toHaveLength(2);

      args.foregroundWindowId.mockReturnValue(7);
      queuedMessage = { ...message, id: "legacy" };
      accepted = false;
      expect(await owner.deliver(queuedMessage.id)).toBe(false);
      expect(await owner.deliver("unrelated", 7)).toBe(false);
      expect(await owner.deliver(queuedMessage.id, 7)).toBe(true);
      expect(acknowledgments).toBe(4);
      expect(args.notifications).toHaveLength(3);
    } finally {
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("reports activity, heartbeats and screen locks after switching to a custom server", async () => {
    const reports: unknown[] = [];

    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(chunk);
      const input: unknown = JSON.parse(Buffer.concat(chunks).toString());
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        response.end(JSON.stringify({ ok: true, result: { messages: [] } }));
      } else if (request.url?.endsWith("presence.report")) {
        reports.push(input);
        response.end(JSON.stringify({ ok: true, result: { ok: true } }));
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");
    const args = options();

    const desktop: {
      notifications?: ReturnType<typeof startDesktopNotifications>;
    } = {};

    let idleSeconds = 7;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    try {
      const loaded = await activateRemoteServer({
        serverUrl: `http://127.0.0.1:${address.port}`,
        isCurrent: () => true,
        loadUrl: vi.fn(async () => {}),
        loadStartupError: vi.fn(async () => {}),
        logWarning: vi.fn(),
        onPageLoaded: vi.fn(async () => {}),
        async stopOwnedRuntime() {
          desktop.notifications?.stop();
          delete desktop.notifications;
        },
        startRemoteSystemConfigSync(serverUrl) {
          desktop.notifications = startDesktopNotifications({
            ...args,
            serverUrl,
            clientId: "desktop-test-owner",
            fetchImpl: fetch,
            getCookie: async () => "",
            readPresence: () => ({ idleSeconds, locked: false }),
          });
        },
      });

      expect(loaded).toBe(true);
      await vi.waitFor(() =>
        expect(reports).toEqual([
          { clientId: "desktop-test-owner", idleSeconds: 7, locked: false },
        ]),
      );
      idleSeconds = 0;
      vi.advanceTimersByTime(30_000);
      await vi.waitFor(() =>
        expect(reports.at(-1)).toEqual({
          clientId: "desktop-test-owner",
          idleSeconds: 0,
          locked: false,
        }),
      );
      desktop.notifications?.reportPresence({ idleSeconds: 9, locked: true });
      await vi.waitFor(() =>
        expect(reports.at(-1)).toEqual({
          clientId: "desktop-test-owner",
          idleSeconds: 9,
          locked: true,
        }),
      );
      expect(args.onError).not.toHaveBeenCalled();
    } finally {
      desktop.notifications?.stop();
      vi.useRealTimers();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("shows a notice queued after connecting when the server signals it", async () => {
    let queued = false;
    let pendingReads = 0;

    const server = createServer((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        pendingReads += 1;
        response.end(
          JSON.stringify({
            ok: true,
            result: { messages: queued ? [message] : [] },
          }),
        );
      } else if (request.url?.endsWith("notifications.ack")) {
        queued = false;
        response.end(
          JSON.stringify({
            ok: true,
            result: { ok: true, acceptedTargetCount: 1 },
          }),
        );
      } else if (request.url?.endsWith("presence.report")) {
        response.end(JSON.stringify({ ok: true, result: { ok: true } }));
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    const subscriptions: unknown[] = [];
    websocket.on("connection", (client) =>
      client.on("message", (data) => {
        subscriptions.push(JSON.parse(data.toString()));
      }),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");
    const args = options();

    const owner = startDesktopNotifications({
      ...args,
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
    });

    try {
      await vi.waitFor(() => expect(pendingReads).toBe(1));
      expect(args.notifications).toHaveLength(0);
      queued = true;

      for (const client of websocket.clients)
        client.send(
          JSON.stringify({
            type: "plugin-signal",
            pluginId: "push-notifications",
            channel: "omnyo-notification-v1",
            payload: message,
          }),
        );
      await vi.waitFor(() => expect(args.notifications).toHaveLength(1));
      await vi.waitFor(() => expect(queued).toBe(false));
      expect(subscriptions).toContainEqual({
        type: "subscribe",
        target: { kind: "thread-list" },
      });

      const readChange = (lastReadAt: number | null) =>
        JSON.stringify({
          type: "changed",
          entity: "thread",
          id: message.threadId,
          changes: ["read-state-changed"],
          metadata: { listEntry: { id: message.threadId, lastReadAt } },
        });

      for (const client of websocket.clients) client.send(readChange(null));

      for (const client of websocket.clients) client.send(readChange(1));
      await vi.waitFor(() =>
        expect(args.removeThreadNotifications).toHaveBeenCalledOnce(),
      );
      expect(args.removeThreadNotifications).toHaveBeenCalledWith(
        message.threadId,
      );
      expect(args.notifications[0]?.close).toHaveBeenCalledOnce();
    } finally {
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("notifies system config sync on realtime connect and config-changed events until stopped", async () => {
    const server = createServer((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        response.end(JSON.stringify({ ok: true, result: { messages: [] } }));
      } else if (request.url?.endsWith("presence.report")) {
        response.end(JSON.stringify({ ok: true, result: { ok: true } }));
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    const subscriptions: unknown[] = [];
    websocket.on("connection", (client) =>
      client.on("message", (data) => {
        subscriptions.push(JSON.parse(data.toString()));
      }),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");

    const onSystemConfigChanged = vi.fn();

    const owner = startDesktopNotifications({
      ...options(),
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
      onSystemConfigChanged,
    });

    try {
      await vi.waitFor(() => {
        expect(onSystemConfigChanged).toHaveBeenCalledTimes(1);
        expect(subscriptions).toContainEqual({
          type: "subscribe",
          target: { kind: "system" },
        });
      });

      const systemConfigChanged = JSON.stringify({
        type: "changed",
        entity: "system",
        changes: ["config-changed"],
      });

      for (const client of websocket.clients) client.send(systemConfigChanged);

      await vi.waitFor(() =>
        expect(onSystemConfigChanged).toHaveBeenCalledTimes(2),
      );

      owner.stop();

      for (const client of websocket.clients) client.send(systemConfigChanged);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(onSystemConfigChanged).toHaveBeenCalledTimes(2);
    } finally {
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("parses macOS notification group and kind IDs and reconciles stale banners on reconnect", async () => {
    expect(
      parseDesktopNotificationGroupThreadId(
        desktopNotificationGroupId("thread-1"),
      ),
    ).toBe("thread-1");
    expect(parseDesktopNotificationGroupThreadId("other:thread-1")).toBeNull();
    const finishedId = desktopNotificationId("n1", "turn-finished");
    expect(parseDesktopNotificationKind(finishedId)).toBe("turn-finished");
    expect(parseDesktopNotificationKind("legacy-id")).toBeNull();

    const staleCalls: unknown[] = [];

    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString();
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        response.end(JSON.stringify({ ok: true, result: { messages: [] } }));
      } else if (request.url?.endsWith("presence.report")) {
        response.end(JSON.stringify({ ok: true, result: { ok: true } }));
      } else if (request.url?.endsWith("notifications.stale")) {
        staleCalls.push(JSON.parse(raw));
        response.end(
          JSON.stringify({
            ok: true,
            result: {
              stale: [
                { threadId: "t-all", kind: "turn-finished" },
                { threadId: "t-part", kind: "turn-finished" },
              ],
            },
          }),
        );
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");

    const removeNotificationIds = vi.fn();

    const listDeliveredNotifications = vi.fn(async () => [
      {
        id: desktopNotificationId("1", "turn-finished"),
        threadId: "t-all",
        kind: "turn-finished" as const,
      },
      {
        id: desktopNotificationId("2", "turn-finished"),
        threadId: "t-part",
        kind: "turn-finished" as const,
      },
      {
        id: desktopNotificationId("3", "pending-interaction"),
        threadId: "t-part",
        kind: "pending-interaction" as const,
      },
    ]);

    const args = {
      ...options(),
      removeNotificationIds,
      listDeliveredNotifications,
    };

    const owner = startDesktopNotifications({
      ...args,
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
    });

    try {
      await vi.waitFor(() => {
        expect(args.removeThreadNotifications).toHaveBeenCalledWith("t-all");
        expect(removeNotificationIds).toHaveBeenCalledWith([
          desktopNotificationId("2", "turn-finished"),
        ]);
      });
      expect(staleCalls).toHaveLength(1);

      removeNotificationIds.mockClear();

      for (const client of websocket.clients)
        client.send(
          JSON.stringify({
            type: "plugin-signal",
            pluginId: "push-notifications",
            channel: "omnyo-notification-dismiss-v1",
            payload: { threadId: "t-part", kinds: ["pending-interaction"] },
          }),
        );
      await vi.waitFor(() =>
        expect(removeNotificationIds).toHaveBeenCalledWith([
          desktopNotificationId("3", "pending-interaction"),
        ]),
      );

      args.removeThreadNotifications.mockClear();

      for (const client of websocket.clients)
        client.send(
          JSON.stringify({
            type: "changed",
            entity: "thread",
            id: "t-del",
            changes: ["thread-deleted"],
          }),
        );
      await vi.waitFor(() =>
        expect(args.removeThreadNotifications).toHaveBeenCalledWith("t-del"),
      );
      expect(args.onError).not.toHaveBeenCalled();
    } finally {
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("ignores older servers that lack notifications.stale without closing the socket", async () => {
    let staleAttempts = 0;

    const server = createServer((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        response.end(JSON.stringify({ ok: true, result: { messages: [] } }));
      } else if (request.url?.endsWith("presence.report")) {
        response.end(JSON.stringify({ ok: true, result: { ok: true } }));
      } else if (request.url?.endsWith("notifications.stale")) {
        staleAttempts += 1;
        response.writeHead(404).end(
          JSON.stringify({
            ok: false,
            error: { code: "unknown_method", message: "unknown method" },
          }),
        );
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");

    const args = {
      ...options(),
      listDeliveredNotifications: vi.fn(async () => [
        {
          id: desktopNotificationId("1", "turn-finished"),
          threadId: "t-1",
          kind: "turn-finished" as const,
        },
      ]),
    };

    const owner = startDesktopNotifications({
      ...args,
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
    });

    try {
      await vi.waitFor(() => expect(staleAttempts).toBe(1));
      owner.reconcile();
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(staleAttempts).toBe(1);
      expect(args.onError).not.toHaveBeenCalled();
      expect(websocket.clients.size).toBe(1);
    } finally {
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("ignores non-matching changed broadcasts and still handles signal, dismiss, read-state, and delete messages", async () => {
    let pendingRequests = 0;

    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        pendingRequests += 1;
        response.end(JSON.stringify({ ok: true, result: { messages: [] } }));
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing port");

    const args = options();

    const owner = startDesktopNotifications({
      ...args,
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
    });

    try {
      await vi.waitFor(() => expect(websocket.clients.size).toBe(1));
      await vi.waitFor(() => expect(pendingRequests).toBeGreaterThanOrEqual(1));
      const before = pendingRequests;
      const socket = [...websocket.clients][0]!;

      for (const change of [
        "events-appended",
        "status-changed",
        "work-changed",
      ]) {
        socket.send(
          JSON.stringify({
            type: "changed",
            entity: "thread",
            id: "t-noise",
            changes: [change],
          }),
        );
      }

      socket.send(
        JSON.stringify({
          type: "plugin-signal",
          pluginId: "other-plugin",
          channel: "notification",
        }),
      );
      socket.send(
        JSON.stringify({
          type: "changed",
          entity: "thread",
          id: "t-read",
          changes: ["read-state-changed"],
          metadata: { listEntry: { lastReadAt: 123 } },
        }),
      );
      socket.send(
        JSON.stringify({
          type: "changed",
          entity: "thread",
          id: "t-del",
          changes: ["thread-deleted"],
        }),
      );
      socket.send(
        JSON.stringify({
          type: "plugin-signal",
          pluginId: "push-notifications",
          channel: "omnyo-notification-dismiss-v1",
          payload: { threadId: "t-dismiss", kinds: ["turn-finished"] },
        }),
      );
      socket.send(
        JSON.stringify({
          type: "plugin-signal",
          pluginId: "push-notifications",
          channel: "omnyo-notification-v1",
        }),
      );

      await vi.waitFor(() => expect(pendingRequests).toBe(before + 1));
      expect(args.removeThreadNotifications).toHaveBeenCalledWith("t-read");
      expect(args.removeThreadNotifications).toHaveBeenCalledWith("t-del");
      expect(args.onError).not.toHaveBeenCalled();
    } finally {
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("skips adapter.onmessage and serverMessageLenientSchema.safeParse for plugin-signal and non-system changed frames", async () => {
    let pendingRequests = 0;
    const pendingBody = JSON.stringify({ ok: true, result: { messages: [] } });

    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");

      if (request.url?.endsWith("notifications.pending")) {
        pendingRequests += 1;
        response.end(pendingBody);
      } else {
        response.writeHead(404).end();
      }
    });

    const websocket = new WebSocketServer({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (address === null || typeof address === "string") {
      throw new Error("Expected TCP server address");
    }

    const args = options();

    const safeParseSpy = vi.spyOn(serverMessageLenientSchema, "safeParse");
    const jsonParseSpy = vi.spyOn(JSON, "parse");

    const owner = startDesktopNotifications({
      ...args,
      serverUrl: `http://127.0.0.1:${address.port}`,
      clientId: "desktop-test-owner",
      fetchImpl: fetch,
      getCookie: async () => "",
      readPresence: () => ({ idleSeconds: 0, locked: false }),
    });

    try {
      const [socket] = await once(websocket, "connection");
      await vi.waitFor(() => expect(pendingRequests).toBeGreaterThanOrEqual(1));
      safeParseSpy.mockClear();
      jsonParseSpy.mockClear();

      for (let i = 0; i < 10; i += 1) {
        socket.send(
          JSON.stringify({
            type: "changed",
            entity: "thread",
            id: "t-stream",
            changes: ["events-appended"],
          }),
        );
        socket.send(
          JSON.stringify({
            type: "plugin-signal",
            pluginId: "other-plugin",
            channel: "update",
          }),
        );
      }

      socket.send(
        JSON.stringify({
          type: "changed",
          entity: "project",
          id: "p-1",
          changes: ["project-updated"],
        }),
      );

      const systemFrame = JSON.stringify({
        type: "changed",
        entity: "system",
        changes: ["plugins-changed"],
      });

      socket.send(systemFrame);

      await vi.waitFor(() => expect(safeParseSpy).toHaveBeenCalledTimes(1));

      const socketJsonParses = jsonParseSpy.mock.calls.filter(
        ([input]) => input !== pendingBody,
      );

      expect(socketJsonParses).toEqual([[systemFrame], [systemFrame]]);
      expect(safeParseSpy.mock.calls[0]?.[0]).toMatchObject({
        type: "changed",
        entity: "system",
        changes: ["plugins-changed"],
      });
      expect(args.onError).not.toHaveBeenCalled();
    } finally {
      jsonParseSpy.mockRestore();
      safeParseSpy.mockRestore();
      owner.stop();

      for (const client of websocket.clients) client.terminate();
      await new Promise<void>((resolve) => websocket.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

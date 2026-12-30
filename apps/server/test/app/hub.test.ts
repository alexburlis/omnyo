import { subscribeMockHubSocket } from "../helpers/mock-hub-socket.js";
import { Buffer } from "node:buffer";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ENVIRONMENT_CHANGE_KINDS,
  HOST_CHANGE_KINDS,
  PROJECT_CHANGE_KINDS,
  SYSTEM_CHANGE_KINDS,
  THREAD_CHANGE_KINDS,
  type ThreadChangeKind,
} from "@omnyo/domain";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { terminalServerMessageSchema } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NotificationHub,
  OUTSTANDING_HOST_RPC_GRACE_MS,
} from "../../src/ws/hub.js";
import {
  ALL_USERS_AUDIENCE,
  audienceForUser,
  OWNER_AUDIENCE,
} from "../../src/ws/audience.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { TRANSPORT_TEST_BRIDGE_LAUNCH } from "../helpers/provider-registry.js";

function appendRawChangeKind(changes: string[], kind: string): void {
  changes.push(kind);
}

describe("NotificationHub", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("includes thread notification metadata when provided", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();

    subscribeMockHubSocket(hub, socket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    hub.notifyThread("thread-1", ["archived-changed"], OWNER_AUDIENCE, {
      projectId: "project-1",
    });

    expect(socket.messages).toHaveLength(1);
    expect(JSON.parse(socket.messages[0])).toMatchObject({
      type: "changed",
      entity: "thread",
      id: "thread-1",
      metadata: { projectId: "project-1" },
      changes: ["archived-changed"],
    });
  });

  it("attaches authoritative thread list entries to list changes including status changes", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();
    const listEntry = makeThreadListEntry({ id: "thread-1", title: "Renamed" });
    const resolver = vi.fn(() => listEntry);

    hub.setThreadListEntryResolver(resolver);
    subscribeMockHubSocket(hub, socket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });

    for (const changes of [
      ["title-changed"],
      ["queue-changed"],
      ["interactions-changed"],
      ["environment-changed"],
      ["read-state-changed"],
    ] as const)
      hub.notifyThread("thread-1", [...changes], OWNER_AUDIENCE);

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      backgroundActivityChanged: true,
    });

    expect(
      socket.messages.map((message) => JSON.parse(message).metadata.listEntry),
    ).toEqual(Array.from({ length: 6 }, () => listEntry));

    resolver.mockClear();
    socket.messages.length = 0;
    hub.notifyThread("thread-1", ["status-changed"], OWNER_AUDIENCE, {
      statusChange: {
        status: "idle",
        runtime: listEntry.runtime,
        activity: listEntry.activity,
        latestAttentionAt: 1,
        lastMessageAt: null,
        updatedAt: 1,
      },
    });
    hub.notifyThread("thread-1", ["status-changed"], OWNER_AUDIENCE);
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);
    hub.notifyThread("thread-1", ["archived-changed"], OWNER_AUDIENCE);

    expect(resolver).toHaveBeenCalledTimes(2);
    expect(
      socket.messages.map((message) => JSON.parse(message).metadata?.listEntry),
    ).toEqual([listEntry, listEntry, undefined, undefined]);
  });

  it("subscribes clients and delivers environment notifications", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();

    subscribeMockHubSocket(hub, socket, {
      kind: "environment-detail",
      environmentId: "environment-1",
    });
    hub.notifyEnvironment(
      "environment-1",
      ["metadata-changed"],
      OWNER_AUDIENCE,
    );

    expect(socket.messages).toHaveLength(1);
    expect(JSON.parse(socket.messages[0])).toMatchObject({
      type: "changed",
      entity: "environment",
      id: "environment-1",
      changes: ["metadata-changed"],
    });
  });

  it("cleans up subscriptions on client disconnect", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();

    subscribeMockHubSocket(hub, socket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    subscribeMockHubSocket(hub, socket, {
      kind: "project-detail",
      projectId: "project-1",
    });
    hub.unregisterClient(socket);
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);
    hub.notifyProject("project-1", ["threads-changed"], OWNER_AUDIENCE);

    expect(socket.messages).toHaveLength(0);
  });

  it("registers terminal clients and removes them when the socket disconnects", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();

    hub.registerTerminalClient("term-1", socket);
    hub.sendTerminalClientMessage("term-1", {
      type: "output",
      chunk: {
        seq: 0,
        dataBase64: "aGVsbG8=",
      },
    });
    hub.unregisterTerminalClientSocket(socket);
    hub.sendTerminalClientMessage("term-1", {
      type: "output",
      chunk: {
        seq: 1,
        dataBase64: "d29ybGQ=",
      },
    });

    expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
      {
        type: "output",
        chunk: {
          seq: 0,
          dataBase64: "aGVsbG8=",
        },
      },
    ]);
  });

  it("gives terminal resize ownership to the latest client and restores it on detach", () => {
    const hub = new NotificationHub();
    const first = createMockHubSocket();
    const second = createMockHubSocket();

    hub.registerTerminalClient("term-1", first);
    hub.claimTerminalResizeOwnership("term-1", first);
    hub.registerTerminalClient("term-1", second);
    hub.claimTerminalResizeOwnership("term-1", second);

    expect(hub.isTerminalResizeOwner("term-1", first)).toBe(false);
    expect(hub.isTerminalResizeOwner("term-1", second)).toBe(true);

    hub.unregisterTerminalClient("term-1", second);
    expect(hub.isTerminalResizeOwner("term-1", first)).toBe(true);
  });

  it("sends terminal output without a schema parse and still parses other terminal messages", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();
    const parse = vi.spyOn(terminalServerMessageSchema, "parse");

    const output = {
      type: "output" as const,
      chunk: { seq: 0, dataBase64: "aGVsbG8=" },
    };

    try {
      hub.registerTerminalClient("term-1", socket);

      hub.sendTerminalClientMessage("term-1", output);
      hub.sendTerminalSocketMessage(socket, output);
      expect(parse).not.toHaveBeenCalled();
      hub.sendTerminalSocketMessage(socket, { type: "pong" });
      expect(parse).toHaveBeenCalledTimes(1);

      expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
        output,
        output,
        { type: "pong" },
      ]);
    } finally {
      parse.mockRestore();
    }
  });

  it("queues terminal output while a browser socket is above high water", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();

    const socket = {
      ...createMockHubSocket(),
      raw: { bufferedAmount: 2 * 1024 * 1024 },
    };

    hub.registerTerminalClient("term-1", socket);

    hub.sendTerminalClientMessage("term-1", {
      type: "output",
      chunk: { seq: 0, dataBase64: "YQ==" },
    });
    hub.sendTerminalClientMessage("term-1", {
      type: "output",
      chunk: { seq: 1, dataBase64: "Yg==" },
    });
    expect(socket.messages).toEqual([]);

    socket.raw.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
      {
        type: "output",
        chunk: { seq: 0, dataBase64: "YQ==" },
      },
      {
        type: "output",
        chunk: { seq: 1, dataBase64: "Yg==" },
      },
    ]);
  });

  it("isolates a throwing terminal browser socket from healthy clients", () => {
    const hub = new NotificationHub();
    const healthy = createMockHubSocket();
    const closed: Array<{ code?: number; reason?: string }> = [];

    const failing = {
      close(code?: number, reason?: string) {
        closed.push({ code, reason });
      },
      send() {
        throw new Error("socket send failed");
      },
    };

    hub.registerTerminalClient("term-1", failing);
    hub.registerTerminalClient("term-1", healthy);

    expect(() =>
      hub.sendTerminalClientMessage("term-1", {
        type: "output",
        chunk: { seq: 0, dataBase64: "YQ==" },
      }),
    ).not.toThrow();
    hub.sendTerminalClientMessage("term-1", {
      type: "output",
      chunk: { seq: 1, dataBase64: "Yg==" },
    });

    expect(closed).toEqual([{ code: 1013, reason: "terminal-send-failed" }]);
    expect(healthy.messages.map((message) => JSON.parse(message))).toEqual([
      {
        type: "output",
        chunk: { seq: 0, dataBase64: "YQ==" },
      },
      {
        type: "output",
        chunk: { seq: 1, dataBase64: "Yg==" },
      },
    ]);
  });

  it("closes a terminal browser whose bounded output queue overflows", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();

    const socket = {
      ...createMockHubSocket(),
      raw: { bufferedAmount: 2 * 1024 * 1024 },
    };

    hub.registerTerminalClient("term-1", socket);
    const dataBase64 = Buffer.alloc(64 * 1024).toString("base64");

    for (let seq = 0; seq < 512; seq += 1) {
      hub.sendTerminalClientMessage("term-1", {
        type: "output",
        chunk: { seq, dataBase64 },
      });
    }

    expect(socket.closed).toContainEqual({
      code: 1013,
      reason: "terminal-backpressure",
    });
    expect(socket.messages).toEqual([]);
  });

  it("notifies all clients subscribed to the same thread", () => {
    const hub = new NotificationHub();
    const socket1 = createMockHubSocket();
    const socket2 = createMockHubSocket();
    const socket3 = createMockHubSocket();

    subscribeMockHubSocket(hub, socket1, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    subscribeMockHubSocket(hub, socket2, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    subscribeMockHubSocket(hub, socket3, {
      kind: "thread-detail",
      threadId: "thread-2",
    });
    hub.notifyThread("thread-1", ["status-changed"], OWNER_AUDIENCE);

    expect(socket1.messages).toHaveLength(1);
    expect(socket2.messages).toHaveLength(1);
    expect(socket3.messages).toHaveLength(0);
  });

  it("cancels the replaced daemon session's pending disconnect timer", async () => {
    vi.useFakeTimers();

    try {
      const hub = new NotificationHub();
      const socket1 = createMockHubSocket();
      const socket2 = createMockHubSocket();
      const callback = vi.fn();

      hub.registerDaemon("session-1", "host-1", socket1);
      hub.scheduleDaemonDisconnect("session-1", 1_000, callback);

      hub.registerDaemon("session-2", "host-1", socket2);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(callback).not.toHaveBeenCalled();
      expect(socket1.messages).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a bound RPC without sending to a replacement session", async () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();
    hub.registerDaemon("replacement", "host-bound", socket);
    await expect(
      hub.requestHostOnlineRpc({
        hostId: "host-bound",
        expectedSessionId: "inventoried",
        timeoutMs: 100,
        message: {
          type: "host-rpc.request",
          requestId: "bound-delete",
          command: {
            type: "host.delete_thread_storage",
            threadId: "thr_abcdefghij",
          },
        },
      }),
    ).rejects.toThrow();
    expect(socket.messages).toEqual([]);
  });

  it("sends host RPC requests to the active daemon and resolves responses", async () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", "host-1", socket);

    const wait = hub.requestHostOnlineRpc({
      hostId: "host-1",
      expectedSessionId: "session-1",
      timeoutMs: 1_000,
      message: {
        type: "host-rpc.request",
        requestId: "rpc-1",
        command: {
          type: "provider.list_models",
          providerId: "codex",
          bridgeLaunch: TRANSPORT_TEST_BRIDGE_LAUNCH,
          contributedEnv: [],
        },
      },
    });

    expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
      {
        type: "host-rpc.request",
        requestId: "rpc-1",
        command: {
          type: "provider.list_models",
          providerId: "codex",
          bridgeLaunch: TRANSPORT_TEST_BRIDGE_LAUNCH,
          contributedEnv: [],
        },
      },
    ]);

    const disposition = hub.recordHostOnlineRpcResponse({
      message: {
        type: "host-rpc.response",
        requestId: "rpc-1",
        commandType: "provider.list_models",
        ok: true,
        result: { models: [], selectedOnlyModels: [] },
      },
      sessionId: "session-1",
    });

    expect(disposition).toEqual({ handled: true });

    await expect(wait).resolves.toEqual({
      type: "host-rpc.response",
      requestId: "rpc-1",
      commandType: "provider.list_models",
      ok: true,
      result: { models: [], selectedOnlyModels: [] },
    });
  });

  it("rejects in-flight host RPC requests when the daemon unregisters", async () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", "host-1", socket);

    const wait = hub.requestHostOnlineRpc({
      hostId: "host-1",
      timeoutMs: 1_000,
      message: {
        type: "host-rpc.request",
        requestId: "rpc-1",
        command: {
          type: "provider.list_models",
          providerId: "codex",
          bridgeLaunch: TRANSPORT_TEST_BRIDGE_LAUNCH,
          contributedEnv: [],
        },
      },
    });

    hub.unregisterDaemon("session-1");

    await expect(wait).rejects.toThrow("Host daemon is not connected");
  });

  it.each([true, false])(
    "acknowledges a completed old-session RPC from the same host after its waiter expired: ok=%s",
    async (ok) => {
      vi.useFakeTimers();
      const hub = new NotificationHub();
      hub.registerDaemon("old", "host-1", createMockHubSocket());

      const pending = hub.requestHostOnlineRpc({
        hostId: "host-1",
        timeoutMs: 10,
        message: {
          type: "host-rpc.request",
          requestId: "completed-rpc",
          command: {
            type: "environment.hook.cancel",
            operationId: "operation-1",
          },
        },
      });

      const expired = expect(pending).rejects.toThrow(
        "Timed out waiting for host RPC response",
      );

      await vi.advanceTimersByTimeAsync(10);
      await expired;
      expect(hub.countPendingHostRpcs()).toBe(1);
      hub.unregisterDaemon("old");
      hub.registerDaemon("replacement", "host-1", createMockHubSocket());
      expect(hub.countPendingHostRpcs()).toBe(1);

      const response = ok
        ? {
            type: "host-rpc.response" as const,
            requestId: "completed-rpc",
            commandType: "environment.hook.cancel" as const,
            ok: true as const,
            result: { status: "terminated" as const },
          }
        : {
            type: "host-rpc.response" as const,
            requestId: "completed-rpc",
            commandType: "environment.hook.cancel" as const,
            ok: false as const,
            errorCode: "fixture_failure",
            errorMessage: "The operation failed",
          };

      expect(
        hub.recordHostOnlineRpcResponse({
          sessionId: "replacement",
          message: response,
        }),
      ).toEqual({ handled: true });
      expect(hub.countPendingHostRpcs()).toBe(0);
      expect(
        hub.recordHostOnlineRpcResponse({
          sessionId: "replacement",
          message: response,
        }),
      ).toEqual({ handled: false, reason: "stale" });
    },
  );

  describe("outstanding host RPC accounting", () => {
    function requestHookCancel(
      hub: NotificationHub,
      requestId: string,
      hostId = "host-1",
    ) {
      return hub.requestHostOnlineRpc({
        hostId,
        timeoutMs: 10,
        message: {
          type: "host-rpc.request",
          requestId,
          command: {
            type: "environment.hook.cancel",
            operationId: requestId,
          },
        },
      });
    }

    it("stops counting a request whose send failed", async () => {
      const hub = new NotificationHub();
      const socket = createMockHubSocket();
      socket.send = () => {
        throw new Error("socket already closed");
      };

      hub.registerDaemon("session-1", "host-1", socket);

      await expect(requestHookCancel(hub, "unsent")).rejects.toThrow(
        "socket already closed",
      );
      expect(hub.countPendingHostRpcs()).toBe(0);
    });

    it("forgets a replaced daemon instance's requests and keeps other hosts' requests", async () => {
      vi.useFakeTimers();
      const hub = new NotificationHub();
      hub.registerDaemon("old", "host-1", createMockHubSocket());
      hub.registerDaemon("other", "host-2", createMockHubSocket());

      const lost = expect(requestHookCancel(hub, "lost")).rejects.toThrow(
        "Timed out waiting for host RPC response",
      );

      const kept = expect(
        requestHookCancel(hub, "kept", "host-2"),
      ).rejects.toThrow("Timed out waiting for host RPC response");

      await vi.advanceTimersByTimeAsync(10);
      await Promise.all([lost, kept]);

      hub.forgetOutstandingHostRpcs("host-1");

      expect(hub.countPendingHostRpcs("host-1")).toBe(0);
      expect(hub.countPendingHostRpcs("host-2")).toBe(1);
      hub.unregisterDaemon("old");
      hub.registerDaemon("replacement", "host-1", createMockHubSocket());
      expect(
        hub.recordHostOnlineRpcResponse({
          sessionId: "replacement",
          message: {
            type: "host-rpc.response",
            requestId: "lost",
            commandType: "environment.hook.cancel",
            ok: true,
            result: { status: "terminated" },
          },
        }),
      ).toEqual({ handled: false, reason: "stale" });
    });

    it("keeps an unanswered request through the reconnect grace and then stops counting it", async () => {
      vi.useFakeTimers();
      const hub = new NotificationHub();
      hub.registerDaemon("session-1", "host-1", createMockHubSocket());

      const expired = expect(requestHookCancel(hub, "silent")).rejects.toThrow(
        "Timed out waiting for host RPC response",
      );

      await vi.advanceTimersByTimeAsync(10);
      await expired;
      expect(hub.countPendingHostRpcs()).toBe(1);
      await vi.advanceTimersByTimeAsync(OUTSTANDING_HOST_RPC_GRACE_MS - 1);
      expect(hub.countPendingHostRpcs()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(hub.countPendingHostRpcs()).toBe(0);
    });
  });

  it.each(["other-host", "wrong-type"])(
    "retains an old-session RPC when a completed response has %s",
    async (mismatch) => {
      const hub = new NotificationHub();
      hub.registerDaemon("old", "host-1", createMockHubSocket());

      const pending = hub.requestHostOnlineRpc({
        hostId: "host-1",
        timeoutMs: 1_000,
        message: {
          type: "host-rpc.request",
          requestId: "completed-rpc",
          command: {
            type: "environment.hook.cancel",
            operationId: "operation-1",
          },
        },
      });

      const disconnected = expect(pending).rejects.toThrow(
        "Host daemon is not connected",
      );

      hub.unregisterDaemon("old");
      await disconnected;
      hub.registerDaemon(
        "replacement",
        mismatch === "other-host" ? "host-2" : "host-1",
        createMockHubSocket(),
      );

      const response = {
        type: "host-rpc.response" as const,
        requestId: "completed-rpc",
        commandType:
          mismatch === "wrong-type"
            ? ("environment.hook.run" as const)
            : ("environment.hook.cancel" as const),
        ok: false as const,
        errorCode: "fixture_failure",
        errorMessage: "The operation failed",
      };

      expect(
        hub.recordHostOnlineRpcResponse({
          sessionId: "replacement",
          message: response,
        }).handled,
      ).toBe(false);
      expect(hub.countPendingHostRpcs()).toBe(1);
    },
  );

  it("protects the live original session and its waiter from another session's response", async () => {
    const hub = new NotificationHub();
    hub.registerDaemon("original", "host-1", createMockHubSocket());
    hub.registerDaemon("other", "host-2", createMockHubSocket());

    const pending = hub.requestHostOnlineRpc({
      hostId: "host-1",
      timeoutMs: 1_000,
      message: {
        type: "host-rpc.request",
        requestId: "live-rpc",
        command: {
          type: "environment.hook.cancel",
          operationId: "operation-1",
        },
      },
    });

    const response = {
      type: "host-rpc.response" as const,
      requestId: "live-rpc",
      commandType: "environment.hook.cancel" as const,
      ok: true as const,
      result: { status: "terminated" as const },
    };

    expect(
      hub.recordHostOnlineRpcResponse({
        sessionId: "other",
        message: response,
      }),
    ).toEqual({
      handled: false,
      reason: "session_mismatch",
      expectedSessionId: "original",
    });
    expect(hub.countPendingHostRpcs()).toBe(1);
    expect(
      hub.recordHostOnlineRpcResponse({
        sessionId: "original",
        message: response,
      }),
    ).toEqual({ handled: true });
    await expect(pending).resolves.toEqual(response);
    expect(hub.countPendingHostRpcs()).toBe(0);
  });

  it("claims a held response at once and delivers it after its daemon disconnects", async () => {
    const hub = new NotificationHub();
    hub.registerDaemon("session-1", "host-1", createMockHubSocket());

    const pending = hub.requestHostOnlineRpc({
      hostId: "host-1",
      timeoutMs: 1_000,
      message: {
        type: "host-rpc.request",
        requestId: "held-rpc",
        command: {
          type: "environment.hook.cancel",
          operationId: "operation-1",
        },
      },
    });

    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    let applyEvents = () => {};

    const eventsApplied = new Promise<void>((resolve) => {
      applyEvents = resolve;
    });

    const response = {
      type: "host-rpc.response" as const,
      requestId: "held-rpc",
      commandType: "environment.hook.cancel" as const,
      ok: true as const,
      result: { status: "terminated" as const },
    };

    expect(
      hub.recordHostOnlineRpcResponse({
        sessionId: "session-1",
        message: response,
        deliverAfter: () => eventsApplied,
      }),
    ).toEqual({ handled: true });
    expect(hub.countPendingHostRpcs()).toBe(0);

    hub.unregisterDaemon("session-1");
    await sleep(0);
    expect(settled).toBe(false);

    applyEvents();
    await expect(pending).resolves.toEqual(response);
    expect(hub.countPendingHostRpcs()).toBe(0);
  });

  it("skips and logs broadcasts that fail outgoing schema validation", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const hub = new NotificationHub();
      const socket = createMockHubSocket();
      subscribeMockHubSocket(hub, socket, {
        kind: "thread-detail",
        threadId: "thread-1",
      });

      const changes: ThreadChangeKind[] = ["events-appended"];
      appendRawChangeKind(changes, "not-a-real-change-kind");

      expect(() =>
        hub.notifyThread("thread-1", changes, OWNER_AUDIENCE),
      ).not.toThrow();

      expect(socket.messages).toHaveLength(0);
      expect(consoleError).toHaveBeenCalledWith(
        "Skipping invalid realtime broadcast",
        expect.anything(),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("delivers system notifications to system subscribers", () => {
    const hub = new NotificationHub();
    const socket = createMockHubSocket();

    subscribeMockHubSocket(hub, socket, { kind: "system" });
    hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    expect(socket.messages).toHaveLength(1);
    expect(JSON.parse(socket.messages[0])).toEqual({
      type: "changed",
      entity: "system",
      changes: ["config-changed"],
    });
  });

  it("delivers host notifications to list and detail subscribers", () => {
    const hub = new NotificationHub();
    const entityWideSocket = createMockHubSocket();
    const idScopedSocket = createMockHubSocket();
    const otherHostSocket = createMockHubSocket();

    subscribeMockHubSocket(hub, entityWideSocket, { kind: "host-list" });
    subscribeMockHubSocket(hub, idScopedSocket, {
      kind: "host-detail",
      hostId: "host-1",
    });
    subscribeMockHubSocket(hub, otherHostSocket, {
      kind: "host-detail",
      hostId: "host-2",
    });
    hub.notifyHost("host-1", ["host-connected"], OWNER_AUDIENCE);

    const expected = {
      type: "changed",
      entity: "host",
      id: "host-1",
      changes: ["host-connected"],
    };

    expect(
      entityWideSocket.messages.map((message) => JSON.parse(message)),
    ).toEqual([expected]);
    expect(
      idScopedSocket.messages.map((message) => JSON.parse(message)),
    ).toEqual([expected]);
    expect(otherHostSocket.messages).toHaveLength(0);
  });

  it("broadcasts host-connected when a daemon registers", () => {
    const hub = new NotificationHub();
    const clientSocket = createMockHubSocket();
    const daemonSocket = createMockHubSocket();

    subscribeMockHubSocket(hub, clientSocket, { kind: "host-list" });
    hub.registerDaemon("session-1", "host-1", daemonSocket);

    expect(clientSocket.messages.map((message) => JSON.parse(message))).toEqual(
      [
        {
          type: "changed",
          entity: "host",
          id: "host-1",
          changes: ["host-connected"],
        },
      ],
    );
  });

  it("passes every declared change kind through the outgoing schema gate", () => {
    const hub = new NotificationHub();
    const threadSocket = createMockHubSocket();
    const projectSocket = createMockHubSocket();
    const environmentSocket = createMockHubSocket();
    const hostSocket = createMockHubSocket();
    const systemSocket = createMockHubSocket();

    subscribeMockHubSocket(hub, threadSocket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    subscribeMockHubSocket(hub, projectSocket, {
      kind: "project-detail",
      projectId: "project-1",
    });
    subscribeMockHubSocket(hub, environmentSocket, {
      kind: "environment-detail",
      environmentId: "environment-1",
    });
    subscribeMockHubSocket(hub, hostSocket, {
      kind: "host-detail",
      hostId: "host-1",
    });
    subscribeMockHubSocket(hub, systemSocket, { kind: "system" });

    hub.notifyThread("thread-1", [...THREAD_CHANGE_KINDS], OWNER_AUDIENCE);
    hub.notifyProject("project-1", [...PROJECT_CHANGE_KINDS], OWNER_AUDIENCE);
    hub.notifyEnvironment(
      "environment-1",
      [...ENVIRONMENT_CHANGE_KINDS],
      OWNER_AUDIENCE,
    );
    hub.notifyHost("host-1", [...HOST_CHANGE_KINDS], OWNER_AUDIENCE);
    hub.notifySystem([...SYSTEM_CHANGE_KINDS], OWNER_AUDIENCE);

    expect(threadSocket.messages).toHaveLength(1);
    expect(JSON.parse(threadSocket.messages[0]).changes).toEqual([
      ...THREAD_CHANGE_KINDS,
    ]);
    expect(projectSocket.messages).toHaveLength(1);
    expect(JSON.parse(projectSocket.messages[0]).changes).toEqual([
      ...PROJECT_CHANGE_KINDS,
    ]);
    expect(environmentSocket.messages).toHaveLength(1);
    expect(JSON.parse(environmentSocket.messages[0]).changes).toEqual([
      ...ENVIRONMENT_CHANGE_KINDS,
    ]);
    expect(hostSocket.messages).toHaveLength(1);
    expect(JSON.parse(hostSocket.messages[0]).changes).toEqual([
      ...HOST_CHANGE_KINDS,
    ]);
    expect(systemSocket.messages).toHaveLength(1);
    expect(JSON.parse(systemSocket.messages[0]).changes).toEqual([
      ...SYSTEM_CHANGE_KINDS,
    ]);
  });
});

describe("NotificationHub events-appended thread-list coalescing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function messagesOf(socket: { messages: string[] }): Array<{
    changes: string[];
    id?: string;
    metadata?: { eventTypes?: string[] };
  }> {
    return socket.messages.map((message) => JSON.parse(message));
  }

  it("delivers every events-appended frame to detail subscribers but coalesces list-only subscribers to one per window", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const detailSocket = createMockHubSocket();
    const listSocket = createMockHubSocket();
    const listAndDetailSocket = createMockHubSocket();
    subscribeMockHubSocket(hub, detailSocket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    subscribeMockHubSocket(hub, listSocket, { kind: "thread-list" });
    subscribeMockHubSocket(hub, listAndDetailSocket, { kind: "thread-list" });
    subscribeMockHubSocket(hub, listAndDetailSocket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });

    let timelineSequence = 0;

    for (const eventType of [
      "item/agentMessage/delta",
      "item/agentMessage/delta",
      "item/started",
    ] as const) {
      hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
        eventTypes: [eventType],
        timelineSequence: ++timelineSequence,
      });
    }

    expect(detailSocket.messages).toHaveLength(3);
    expect(listAndDetailSocket.messages).toHaveLength(3);
    expect(listSocket.messages).toHaveLength(1);
    expect(messagesOf(listSocket)[0]).toMatchObject({
      id: "thread-1",
      changes: ["events-appended"],
      metadata: {
        eventTypes: ["item/agentMessage/delta"],
        timelineSequence: 1,
      },
    });

    vi.advanceTimersByTime(4_999);
    expect(listSocket.messages).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(listSocket.messages).toHaveLength(2);
    expect(messagesOf(listSocket)[1]).toMatchObject({
      id: "thread-1",
      changes: ["events-appended"],
      metadata: {
        eventTypes: ["item/agentMessage/delta", "item/started"],
        timelineSequence: 3,
      },
    });
    expect(detailSocket.messages).toHaveLength(3);
    expect(listAndDetailSocket.messages).toHaveLength(3);

    vi.advanceTimersByTime(5_000);
    expect(listSocket.messages).toHaveLength(2);
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["item/agentMessage/delta"],
    });
    expect(listSocket.messages).toHaveLength(3);
    vi.advanceTimersByTime(1_000);
    expect(listSocket.messages).toHaveLength(3);
  });

  it("bypasses coalescing when metadata carries a list-relevant signal or another change kind", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const listSocket = createMockHubSocket();
    subscribeMockHubSocket(hub, listSocket, { kind: "thread-list" });

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["item/agentMessage/delta"],
    });
    expect(listSocket.messages).toHaveLength(1);

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      backgroundActivityChanged: true,
      eventTypes: ["item/agentMessage/delta"],
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["turn/completed"],
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["client/turn/requested"],
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      hasPendingInteraction: true,
    });
    hub.notifyThread(
      "thread-1",
      ["events-appended", "read-state-changed"],
      OWNER_AUDIENCE,
      {
        eventTypes: ["item/agentMessage/delta"],
        projectId: "project-1",
      },
    );
    hub.notifyThread("thread-1", ["status-changed"], OWNER_AUDIENCE);
    expect(listSocket.messages).toHaveLength(7);
    expect(messagesOf(listSocket).map((message) => message.changes)).toEqual([
      ["events-appended"],
      ["events-appended"],
      ["events-appended"],
      ["events-appended"],
      ["events-appended"],
      ["events-appended", "read-state-changed"],
      ["status-changed"],
    ]);
  });

  it("coalesces per thread and resolves thread event waiters for every frame", async () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const listSocket = createMockHubSocket();
    subscribeMockHubSocket(hub, listSocket, { kind: "thread-list" });

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);
    hub.notifyThread("thread-2", ["events-appended"], OWNER_AUDIENCE);
    expect(messagesOf(listSocket).map((message) => message.id)).toEqual([
      "thread-1",
      "thread-2",
    ]);

    const waiter = hub.registerThreadEventWaiter("thread-1", 10_000).promise;
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);
    await expect(waiter).resolves.toEqual(["events-appended"]);
    vi.advanceTimersByTime(5_000);
    expect(listSocket.messages).toHaveLength(3);
    expect(messagesOf(listSocket)[2]).toEqual({
      type: "changed",
      entity: "thread",
      id: "thread-1",
      changes: ["events-appended"],
    });
  });

  it("delivers history compaction to detail subscribers and listeners but not to list-only sockets", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const detailSocket = createMockHubSocket();
    const listSocket = createMockHubSocket();
    const otherDetailSocket = createMockHubSocket();
    const seen: string[][] = [];
    hub.onChangedMessage((message) => {
      seen.push([...message.changes]);
    });
    subscribeMockHubSocket(hub, detailSocket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });
    subscribeMockHubSocket(hub, listSocket, { kind: "thread-list" });
    subscribeMockHubSocket(hub, otherDetailSocket, {
      kind: "thread-detail",
      threadId: "thread-2",
    });

    hub.notifyThread("thread-1", ["history-compacted"], OWNER_AUDIENCE);
    vi.advanceTimersByTime(1_000);

    expect(messagesOf(detailSocket)).toEqual([
      {
        type: "changed",
        entity: "thread",
        id: "thread-1",
        changes: ["history-compacted"],
      },
    ]);
    expect(listSocket.messages).toEqual([]);
    expect(otherDetailSocket.messages).toEqual([]);
    expect(seen).toEqual([["history-compacted"]]);

    hub.notifyThread("thread-1", ["history-rewritten"], OWNER_AUDIENCE);
    expect(listSocket.messages).toHaveLength(1);
  });

  it("still tells changed-message listeners about coalesced frames", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const seen: string[][] = [];
    hub.onChangedMessage((message) => {
      seen.push([...message.changes]);
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);
    expect(seen).toEqual([["events-appended"], ["events-appended"]]);
  });

  it("delivers list and detail notifications only to matching user audiences", () => {
    const hub = new NotificationHub();
    const ownerSocket = createMockHubSocket();
    const aliceSocket = createMockHubSocket();
    const bobSocket = createMockHubSocket();

    hub.registerClient(ownerSocket, { userId: "local-owner", role: "owner" });
    hub.registerClient(aliceSocket, { userId: "usr_alice", role: "member" });
    hub.registerClient(bobSocket, { userId: "usr_bob", role: "member" });

    for (const socket of [ownerSocket, aliceSocket, bobSocket]) {
      subscribeMockHubSocket(hub, socket, { kind: "host-list" });
      subscribeMockHubSocket(hub, socket, { kind: "thread-list" });
    }

    hub.notifyHost(
      "hst_alice",
      ["host-connected"],
      audienceForUser("usr_alice"),
    );
    hub.notifyThread(
      "thr_bob",
      ["archived-changed"],
      audienceForUser("usr_bob"),
    );
    hub.notifySystem(["plugins-changed"], ALL_USERS_AUDIENCE);
    subscribeMockHubSocket(hub, ownerSocket, { kind: "system" });
    subscribeMockHubSocket(hub, aliceSocket, { kind: "system" });
    hub.notifySystem(["plugins-changed"], ALL_USERS_AUDIENCE);

    expect(messagesOf(ownerSocket)).toEqual([
      { type: "changed", entity: "system", changes: ["plugins-changed"] },
    ]);
    expect(messagesOf(aliceSocket)).toEqual([
      {
        type: "changed",
        entity: "host",
        id: "hst_alice",
        changes: ["host-connected"],
      },
      { type: "changed", entity: "system", changes: ["plugins-changed"] },
    ]);
    expect(messagesOf(bobSocket)).toEqual([
      {
        type: "changed",
        entity: "thread",
        id: "thr_bob",
        changes: ["archived-changed"],
      },
    ]);
  });

  it("hoists threadOwnerResolver and caches stripped payloads across sockets", () => {
    const hub = new NotificationHub();
    const resolveThreadOwner = vi.fn(() => "usr_owner");
    const resourceAccessResolver = vi.fn(() => true);
    hub.setResourceAccessResolver(resourceAccessResolver, resolveThreadOwner);

    const ownerSocket = createMockHubSocket();
    const memberA = createMockHubSocket();
    const memberB = createMockHubSocket();

    hub.registerClient(ownerSocket, { userId: "usr_owner", role: "owner" });
    hub.registerClient(memberA, { userId: "usr_a", role: "member" });
    hub.registerClient(memberB, { userId: "usr_b", role: "member" });

    for (const socket of [ownerSocket, memberA, memberB]) {
      subscribeMockHubSocket(hub, socket, {
        kind: "thread-detail",
        threadId: "thr_shared",
      });
    }

    hub.notifyThread("thr_shared", ["events-appended"], ALL_USERS_AUDIENCE, {
      eventTypes: ["item/started"],
    });

    expect(resolveThreadOwner).toHaveBeenCalledTimes(1);
    expect(ownerSocket.messages).toHaveLength(1);
    expect(memberA.messages).toHaveLength(1);
    expect(memberB.messages).toHaveLength(1);
    expect(messagesOf(memberA)[0]).toEqual({
      type: "changed",
      entity: "thread",
      id: "thr_shared",
      changes: ["events-appended"],
    });
    expect(memberA.messages[0]).toBe(memberB.messages[0]);
    expect(messagesOf(ownerSocket)[0]).toMatchObject({
      metadata: { eventTypes: ["item/started"] },
    });
  });

  it("coalesces noisy usage events for thread-detail and flushes immediately on lifecycle signals", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const detailSocket = createMockHubSocket();
    subscribeMockHubSocket(hub, detailSocket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["thread/tokenUsage/updated"],
      timelineSequence: 10,
      eventSequenceRange: { from: 10, to: 10 },
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["thread/contextWindowUsage/updated"],
      timelineSequence: 11,
      eventSequenceRange: { from: 11, to: 11 },
    });

    expect(detailSocket.messages).toHaveLength(0);

    vi.advanceTimersByTime(149);
    expect(detailSocket.messages).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(detailSocket.messages).toHaveLength(1);
    expect(messagesOf(detailSocket)[0]).toMatchObject({
      changes: ["events-appended"],
      metadata: {
        eventTypes: [
          "thread/tokenUsage/updated",
          "thread/contextWindowUsage/updated",
        ],
        timelineSequence: 11,
        eventSequenceRange: { from: 10, to: 11 },
      },
    });

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["thread/tokenUsage/updated"],
      timelineSequence: 12,
    });
    expect(detailSocket.messages).toHaveLength(1);

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      eventTypes: ["turn/completed"],
      timelineSequence: 13,
    });
    expect(detailSocket.messages).toHaveLength(3);
    expect(messagesOf(detailSocket)[1]).toMatchObject({
      metadata: {
        eventTypes: ["thread/tokenUsage/updated"],
        timelineSequence: 12,
      },
    });
    expect(messagesOf(detailSocket)[2]).toMatchObject({
      metadata: {
        eventTypes: ["turn/completed"],
        timelineSequence: 13,
      },
    });
  });

  it("coalesces backgroundActivityChanged thread-list broadcasts and resolver calls within 500ms", () => {
    vi.useFakeTimers();
    const hub = new NotificationHub();
    const listSocket = createMockHubSocket();
    const detailSocket = createMockHubSocket();
    const listEntry = makeThreadListEntry({ id: "thread-1", title: "Worker" });
    const resolver = vi.fn(() => listEntry);

    hub.setThreadListEntryResolver(resolver);
    subscribeMockHubSocket(hub, listSocket, { kind: "thread-list" });
    subscribeMockHubSocket(hub, detailSocket, {
      kind: "thread-detail",
      threadId: "thread-1",
    });

    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      backgroundActivityChanged: true,
      eventTypes: ["item/started"],
      timelineSequence: 1,
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      backgroundActivityChanged: true,
      eventTypes: ["item/backgroundTask/progress"],
      timelineSequence: 2,
    });
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE, {
      backgroundActivityChanged: true,
      eventTypes: ["item/completed"],
      timelineSequence: 3,
    });

    expect(resolver).toHaveBeenCalledTimes(1);
    expect(listSocket.messages).toHaveLength(1);
    expect(detailSocket.messages).toHaveLength(3);

    vi.advanceTimersByTime(499);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(listSocket.messages).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(resolver).toHaveBeenCalledTimes(2);
    expect(listSocket.messages).toHaveLength(2);
    expect(messagesOf(listSocket)[1]).toMatchObject({
      metadata: {
        backgroundActivityChanged: true,
        eventTypes: [
          "item/started",
          "item/backgroundTask/progress",
          "item/completed",
        ],
        timelineSequence: 3,
        listEntry,
      },
    });
  });
});

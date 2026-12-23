import { afterEach } from "vitest";
import { createProject } from "@omnyo/db";
import { describe, expect, it, vi } from "vitest";
import { initDb } from "../../src/db.js";
import {
  onClientSocketMessage,
  onClientSocketOpen,
} from "../../src/ws/client-protocol.js";
import { NotificationHub } from "../../src/ws/hub.js";
import { audienceForUser, OWNER_AUDIENCE } from "../../src/ws/audience.js";
import { seedThread, seedHost, seedThreadFixture } from "../helpers/seed.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";

function createDetailFixture(hub: NotificationHub) {
  const db = initDb(":memory:");
  afterEachCleanup.push(() => db.$client.close());

  return { db, ...seedThreadFixture({ deps: { db, hub } }) };
}

const afterEachCleanup: Array<() => void> = [];

afterEach(() => {
  for (const close of afterEachCleanup.splice(0)) close();
});

function createProtocolDeps(hub: NotificationHub) {
  return {
    hub,
    watchInterests: {
      releaseSocket: vi.fn(),
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    },
  };
}

describe("client websocket protocol", () => {
  it("catches up a new system subscriber before delivering later publications", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const otherSocket = createMockHubSocket();
    const received = createMockHubSocket();

    const socket = {
      ...received,
      send(data: string) {
        received.send(data);

        if (received.messages.length === 1) {
          hub.notifySystem(["config-changed"], OWNER_AUDIENCE);
        }
      },
    };

    const subscribe = JSON.stringify({
      type: "subscribe",
      target: { kind: "system" },
    });

    onClientSocketOpen(hub, otherSocket, {
      userId: "local-owner",
      role: "owner",
    });
    onClientSocketMessage(deps, otherSocket, subscribe);
    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    hub.notifySystem(["command-catalog-changed"], OWNER_AUDIENCE);
    expect(received.messages).toEqual([]);
    const otherMessageCount = otherSocket.messages.length;

    onClientSocketMessage(deps, socket, subscribe);

    expect(received.messages.map((message) => JSON.parse(message))).toEqual([
      {
        type: "changed",
        entity: "system",
        changes: ["command-catalog-changed"],
      },
      { type: "changed", entity: "system", changes: ["config-changed"] },
    ]);
    expect(
      otherSocket.messages
        .slice(otherMessageCount)
        .map((message) => JSON.parse(message)),
    ).toEqual([
      { type: "changed", entity: "system", changes: ["config-changed"] },
    ]);
  });

  it("subscribes valid client messages parsed through the shared schema", () => {
    const hub = new NotificationHub();
    const { db, thread } = createDetailFixture(hub);
    const deps = { ...createProtocolDeps(hub), db };
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "thread-detail", threadId: thread.id },
      }),
    );
    hub.notifyThread(thread.id, ["events-appended"], OWNER_AUDIENCE);

    expect(socket.closed).toHaveLength(0);
    expect(socket.messages).toHaveLength(1);
    expect(JSON.parse(socket.messages[0])).toMatchObject({
      type: "changed",
      entity: "thread",
      id: thread.id,
      changes: ["events-appended"],
    });
  });

  it("rejects subscribe messages whose target id is not a string", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "thread-detail", threadId: 123 },
      }),
    );
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);

    expect(socket.closed).toEqual([{ code: 1008, reason: "invalid-message" }]);
    expect(socket.messages).toHaveLength(0);
  });

  it("removes subscriptions after unsubscribe messages", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "thread-detail", threadId: "thread-1" },
      }),
    );
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "unsubscribe",
        target: { kind: "thread-detail", threadId: "thread-1" },
      }),
    );
    hub.notifyThread("thread-1", ["events-appended"], OWNER_AUDIENCE);

    expect(socket.closed).toHaveLength(0);
    expect(socket.messages).toHaveLength(0);
  });

  it("rejects subscribe messages for unknown targets", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "bogus" },
      }),
    );

    expect(socket.closed).toEqual([{ code: 1008, reason: "invalid-message" }]);
    expect(socket.messages).toHaveLength(0);
  });

  it("rejects client messages with missing required fields", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "subscribe",
      }),
    );

    expect(socket.closed).toEqual([{ code: 1008, reason: "invalid-message" }]);
    expect(socket.messages).toHaveLength(0);
  });

  it("closes the socket instead of throwing on malformed JSON", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });

    expect(() => onClientSocketMessage(deps, socket, "{")).not.toThrow();
    expect(socket.closed).toEqual([{ code: 1008, reason: "invalid-message" }]);
  });

  it("updates watch interests from subscribe and unsubscribe messages", () => {
    const hub = new NotificationHub();
    const { db, environment } = createDetailFixture(hub);
    const deps = { ...createProtocolDeps(hub), db };
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "environment-detail", environmentId: environment.id },
      }),
    );
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "unsubscribe",
        target: { kind: "environment-detail", environmentId: environment.id },
      }),
    );

    expect(deps.watchInterests.subscribe).toHaveBeenCalledWith(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(deps.watchInterests.unsubscribe).toHaveBeenCalledWith(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
  });

  it("answers a ping with a pong on the same socket only", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();
    const otherSocket = createMockHubSocket();

    const onActivity = vi.fn();
    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketOpen(hub, otherSocket, {
      userId: "local-owner",
      role: "owner",
    });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({ type: "ping" }),
      onActivity,
    );

    expect(socket.closed).toHaveLength(0);
    expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
      { type: "pong" },
    ]);
    expect(otherSocket.messages).toHaveLength(0);
    expect(deps.watchInterests.subscribe).not.toHaveBeenCalled();
    expect(onActivity).not.toHaveBeenCalled();

    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({ type: "subscribe", target: { kind: "system" } }),
      onActivity,
    );
    expect(onActivity).toHaveBeenCalledTimes(1);
  });

  it("disconnects a backed-up ping client without queuing a pong", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);

    const socket = {
      ...createMockHubSocket(),
      raw: { bufferedAmount: 4 * 1024 * 1024 },
    };

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(deps, socket, JSON.stringify({ type: "ping" }));

    expect(socket.closed).toEqual([
      { code: 1013, reason: "client-backpressure" },
    ]);
    expect(socket.messages).toEqual([]);
    socket.raw.bufferedAmount = 0;
    onClientSocketMessage(deps, socket, JSON.stringify({ type: "ping" }));
    expect(socket.messages).toEqual([]);
  });

  it("rejects direct watch messages", () => {
    const hub = new NotificationHub();
    const deps = createProtocolDeps(hub);
    const socket = createMockHubSocket();

    onClientSocketOpen(hub, socket, { userId: "local-owner", role: "owner" });
    onClientSocketMessage(
      deps,
      socket,
      JSON.stringify({
        type: "watch.acquire",
        target: {
          kind: "environment-workspace",
          environmentId: "env-1",
        },
      }),
    );

    expect(socket.closed).toEqual([{ code: 1008, reason: "invalid-message" }]);
    expect(deps.watchInterests.subscribe).not.toHaveBeenCalled();
  });

  it("allows members to subscribe to list/system and their own detail targets, and ignores foreign details", () => {
    const db = initDb(":memory:");
    const hub = new NotificationHub();
    const deps = { ...createProtocolDeps(hub), db };

    const aliceHost = seedHost({ db, hub }, { id: "hst_alice" });
    const bobHost = seedHost({ db, hub }, { id: "hst_bob" });
    db.run(
      `UPDATE hosts SET owner_user_id = 'usr_alice' WHERE id = '${aliceHost.id}'`,
    );
    db.run(
      `UPDATE hosts SET owner_user_id = 'usr_bob' WHERE id = '${bobHost.id}'`,
    );

    const { project: aliceProject } = createProject(db, hub, {
      name: "Alice Project",
      ownerUserId: "usr_alice",
      source: { type: "local_path", hostId: aliceHost.id, path: "/tmp/alice" },
    });

    const { project: bobProject } = createProject(db, hub, {
      name: "Bob Project",
      ownerUserId: "usr_bob",
      source: { type: "local_path", hostId: bobHost.id, path: "/tmp/bob" },
    });

    const aliceThread = seedThread(
      { db, hub },
      { projectId: aliceProject.id, title: "Alice thread" },
    );

    const bobThread = seedThread(
      { db, hub },
      { projectId: bobProject.id, title: "Bob thread" },
    );

    db.run(
      `UPDATE threads SET owner_user_id = 'usr_alice' WHERE id = '${aliceThread.id}'`,
    );
    db.run(
      `UPDATE threads SET owner_user_id = 'usr_bob' WHERE id = '${bobThread.id}'`,
    );

    const ownerSocket = createMockHubSocket();
    onClientSocketOpen(hub, ownerSocket, {
      userId: "local-owner",
      role: "owner",
    });
    onClientSocketMessage(
      deps,
      ownerSocket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "thread-detail", threadId: bobThread.id },
      }),
    );
    expect(deps.watchInterests.subscribe).not.toHaveBeenCalled();

    const aliceSocket = createMockHubSocket();
    onClientSocketOpen(hub, aliceSocket, {
      userId: "usr_alice",
      role: "member",
    });

    onClientSocketMessage(
      deps,
      aliceSocket,
      JSON.stringify({ type: "subscribe", target: { kind: "host-list" } }),
    );
    onClientSocketMessage(
      deps,
      aliceSocket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "thread-detail", threadId: aliceThread.id },
      }),
    );
    onClientSocketMessage(
      deps,
      aliceSocket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "thread-detail", threadId: bobThread.id },
      }),
    );
    onClientSocketMessage(
      deps,
      aliceSocket,
      JSON.stringify({
        type: "subscribe",
        target: { kind: "host-detail", hostId: bobHost.id },
      }),
    );

    expect(deps.watchInterests.subscribe).toHaveBeenCalledTimes(2);
    expect(deps.watchInterests.subscribe).toHaveBeenCalledWith(aliceSocket, {
      kind: "thread-detail",
      threadId: aliceThread.id,
    });

    hub.notifyThread(
      aliceThread.id,
      ["events-appended"],
      audienceForUser("usr_alice"),
    );
    hub.notifyThread(
      bobThread.id,
      ["events-appended"],
      audienceForUser("usr_bob"),
    );
    hub.notifyHost(bobHost.id, ["host-connected"], audienceForUser("usr_bob"));

    expect(aliceSocket.messages.map((m) => JSON.parse(m))).toEqual([
      {
        type: "changed",
        entity: "thread",
        id: aliceThread.id,
        changes: ["events-appended"],
      },
    ]);
  });
});

it("evicts only subscriptions that lost read access and releases their watches", () => {
  const hub = new NotificationHub();
  let shared = true;
  hub.setResourceAccessResolver(
    (principal, kind, id) =>
      kind === "thread" &&
      (principal.userId === "author" || id === "other" || shared),
  );
  const releaseWatch = vi.fn();
  hub.setResourceUnsubscribeListener(releaseWatch);
  const reader = createMockHubSocket();
  const single = createMockHubSocket();
  const author = createMockHubSocket();
  const target = { kind: "thread-detail", threadId: "shared" } as const;

  for (const [socket, userId] of [
    [reader, "reader"],
    [single, "reader"],
    [author, "author"],
  ] as const) {
    hub.registerClient(socket, { userId, role: "member" });
    hub.subscribe(socket, target);
  }

  hub.subscribe(reader, { kind: "thread-detail", threadId: "other" });
  hub.notifyThreadCommentsChanged("shared");
  expect(JSON.parse(reader.messages[0])).toMatchObject({
    channel: "comments-changed",
  });
  shared = false;
  hub.evictResourceSubscribers("thread", "shared");
  expect(releaseWatch.mock.calls).toEqual([
    [reader, target],
    [single, target],
  ]);
  expect(JSON.parse(reader.messages[1])).toMatchObject({
    channel: "access-revoked",
    payload: { resourceId: "shared" },
  });
  expect(single.closed).toEqual([
    { code: 4003, reason: "resource_access_revoked" },
  ]);
  expect(reader.closed).toEqual([]);
  shared = true;
  hub.notifyThreadCommentsChanged("shared");
  expect(reader.messages).toHaveLength(2);
  expect(author.messages).toHaveLength(2);
  hub.notifyThreadCommentsChanged("other");
  expect(JSON.parse(reader.messages[2])).toMatchObject({
    payload: { threadId: "other" },
  });
});

import { describe, expect, it, vi } from "vitest";
import type { CodexAppServerConnection } from "./app-server-connection.js";
import { SharedThreadLifecycleRegistry } from "./shared-thread-lifecycle.js";

interface FakeSession {
  id: string;
  closing: boolean;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function createFakeConnection(options?: {
  exited?: boolean;
  onRequest?: (method: string, params: unknown) => Promise<unknown>;
}): {
  connection: CodexAppServerConnection;
  calls: Array<{ method: string; params: unknown }>;
  setExited: (value: boolean) => void;
} {
  let exited = options?.exited ?? false;
  const calls: Array<{ method: string; params: unknown }> = [];

  const connection: CodexAppServerConnection = {
    get exited() {
      return exited;
    },
    get pid() {
      return 1234;
    },
    request(args) {
      calls.push({ method: args.method, params: args.params });

      const resultPromise = options?.onRequest
        ? options.onRequest(args.method, args.params)
        : Promise.resolve({ status: "unsubscribed" });

      return resultPromise.then((value) => args.resultSchema.parse(value));
    },
    kill() {
      exited = true;

      return Promise.resolve();
    },
  };

  return {
    connection,
    calls,
    setExited: (value) => {
      exited = value;
    },
  };
}

describe("SharedThreadLifecycleRegistry", () => {
  it("waits for thread/closed after thread/unsubscribe and coalesces concurrent waiters", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const session: FakeSession = { id: "s1", closing: false };
    const { connection, calls } = createFakeConnection();

    registry.beginOpening("codex-1", session);
    registry.markReady("codex-1", session);
    expect(registry.getOwner("codex-1")).toBe(session);
    expect(registry.ownedCodexThreadIds(session)).toEqual(["codex-1"]);

    const closePromise = registry.beginClose("codex-1", session, connection);
    const secondClose = registry.beginClose("codex-1", session, connection);

    expect(registry.isClosing("codex-1")).toBe(true);
    expect(registry.getOwner("codex-1")).toBeUndefined();
    expect(registry.ownedCodexThreadIds(session)).toEqual([]);
    expect(calls).toEqual([
      { method: "thread/unsubscribe", params: { threadId: "codex-1" } },
    ]);

    let waiterDone = false;

    const waiter = registry.waitUntilUnloaded("codex-1").then(() => {
      waiterDone = true;
    });

    await Promise.resolve();
    expect(waiterDone).toBe(false);

    expect(registry.onThreadClosed("codex-1")).toEqual({
      kind: "confirmed-close",
    });

    await expect(closePromise).resolves.toBe("closed");
    await expect(secondClose).resolves.toBe("closed");
    await waiter;
    expect(waiterDone).toBe(true);
    expect(registry.has("codex-1")).toBe(false);
  });

  it("handles thread/closed arriving before thread/unsubscribe response", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const session: FakeSession = { id: "s1", closing: false };
    const unsubscribeReply = createDeferred<unknown>();

    const { connection } = createFakeConnection({
      onRequest: () => unsubscribeReply.promise,
    });

    registry.markReady("codex-1", session);
    const closePromise = registry.beginClose("codex-1", session, connection);

    expect(registry.onThreadClosed("codex-1")).toEqual({
      kind: "confirmed-close",
    });
    await expect(closePromise).resolves.toBe("closed");

    unsubscribeReply.resolve({ status: "unsubscribed" });
    await Promise.resolve();
    expect(registry.has("codex-1")).toBe(false);
  });

  it.each(["notLoaded", "notSubscribed"] as const)(
    "settles immediately when unsubscribe reports %s",
    async (status) => {
      const registry = new SharedThreadLifecycleRegistry<FakeSession>();
      const session: FakeSession = { id: "s1", closing: false };

      const { connection } = createFakeConnection({
        onRequest: () => Promise.resolve({ status }),
      });

      registry.markReady("codex-1", session);
      await expect(
        registry.beginClose("codex-1", session, connection),
      ).resolves.toBe("already-unloaded");
      expect(registry.has("codex-1")).toBe(false);
    },
  );

  it("never unsubscribes a thread owned by another session", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const owner: FakeSession = { id: "owner", closing: false };
    const other: FakeSession = { id: "other", closing: false };
    const { connection, calls } = createFakeConnection();

    registry.markReady("codex-1", owner);
    await expect(
      registry.beginClose("codex-1", other, connection),
    ).resolves.toBe("already-unloaded");
    expect(calls).toEqual([]);
    expect(registry.getOwner("codex-1")).toBe(owner);
  });

  it("preserves a live previousOwner on rollbackOpening and removes dead ones", () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const prev: FakeSession = { id: "prev", closing: false };
    const next: FakeSession = { id: "next", closing: false };

    registry.markReady("codex-1", prev);
    const opening = registry.beginOpening("codex-1", next);
    expect(opening.previousOwner).toBe(prev);

    registry.rollbackOpening(
      "codex-1",
      next,
      opening.previousOwner,
      (s) => !s.closing,
    );
    expect(registry.getOwner("codex-1")).toBe(prev);

    prev.closing = true;
    const secondOpening = registry.beginOpening("codex-1", next);
    registry.rollbackOpening(
      "codex-1",
      next,
      secondOpening.previousOwner,
      (s) => !s.closing,
    );
    expect(registry.has("codex-1")).toBe(false);
  });

  it("aborts waitUntilUnloaded and waitForCloseSignal via AbortSignal", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const session: FakeSession = { id: "s1", closing: false };
    const { connection } = createFakeConnection();
    const controller = new AbortController();

    registry.markReady("codex-1", session);
    void registry.beginClose("codex-1", session, connection, {
      closeWaitTimeoutMs: 5_000,
    });

    const waitUnload = registry.waitUntilUnloaded("codex-1", controller.signal);

    const waitClose = registry.waitForCloseSignal(
      "codex-1",
      5_000,
      controller.signal,
    );

    controller.abort();
    await waitUnload;
    await expect(waitClose).resolves.toBe(false);

    registry.onThreadClosed("codex-1");
  });

  it("wakes external close waiters on onThreadClosed and reports unsolicited closes", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const session: FakeSession = { id: "s1", closing: false };

    registry.markReady("codex-1", session);
    const wait = registry.waitForCloseSignal("codex-1", 5_000);
    expect(registry.onThreadClosed("codex-1")).toEqual({
      kind: "unsolicited-close",
      owner: session,
    });
    await expect(wait).resolves.toBe(true);
    expect(registry.has("codex-1")).toBe(false);
    expect(registry.onThreadClosed("codex-1")).toEqual({ kind: "untracked" });
  });

  it("settles closing threads and external waiters on onConnectionExited", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const session: FakeSession = { id: "s1", closing: false };
    const { connection } = createFakeConnection();

    registry.markReady("codex-1", session);
    registry.markReady("codex-2", session);
    const closePromise = registry.beginClose("codex-1", session, connection);
    const externalWait = registry.waitForCloseSignal("codex-untracked", 5_000);

    registry.onConnectionExited();
    await expect(closePromise).resolves.toBe("connection-exited");
    await expect(externalWait).resolves.toBe(true);
    expect(registry.has("codex-1")).toBe(false);
    expect(registry.has("codex-2")).toBe(false);
  });

  it("settles with unsubscribe-failed or connection-exited when unsubscribe rejects", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const session: FakeSession = { id: "s1", closing: false };

    const { connection, setExited } = createFakeConnection({
      onRequest: () => Promise.reject(new Error("boom")),
    });

    registry.markReady("codex-1", session);
    await expect(
      registry.beginClose("codex-1", session, connection),
    ).resolves.toBe("unsubscribe-failed");

    registry.markReady("codex-2", session);
    setExited(false);

    const exiting = createFakeConnection({
      onRequest: async () => {
        exiting.setExited(true);
        throw new Error("exited");
      },
    });

    await expect(
      registry.beginClose("codex-2", session, exiting.connection),
    ).resolves.toBe("connection-exited");
  });

  it("closes loaded unregistered threads unless already owned or closing", async () => {
    const registry = new SharedThreadLifecycleRegistry<FakeSession>();
    const owner: FakeSession = { id: "owner", closing: false };
    const { connection, calls } = createFakeConnection();

    registry.markReady("codex-owned", owner);
    await expect(
      registry.beginCloseLoadedUnregistered("codex-owned", connection),
    ).resolves.toBe("already-unloaded");
    expect(calls).toEqual([]);

    const closePromise = registry.beginCloseLoadedUnregistered(
      "codex-orphan",
      connection,
    );

    expect(registry.isClosing("codex-orphan")).toBe(true);
    expect(calls).toEqual([
      { method: "thread/unsubscribe", params: { threadId: "codex-orphan" } },
    ]);
    registry.onThreadClosed("codex-orphan");
    await expect(closePromise).resolves.toBe("closed");
  });

  it("times out a close when thread/closed never arrives", async () => {
    vi.useFakeTimers();

    try {
      const registry = new SharedThreadLifecycleRegistry<FakeSession>();
      const session: FakeSession = { id: "s1", closing: false };
      const { connection } = createFakeConnection();

      registry.markReady("codex-1", session);

      const closePromise = registry.beginClose("codex-1", session, connection, {
        closeWaitTimeoutMs: 250,
      });

      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(250);
      await expect(closePromise).resolves.toBe("timed-out");
      expect(registry.has("codex-1")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

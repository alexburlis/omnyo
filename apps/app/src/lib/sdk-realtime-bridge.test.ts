// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangedMessage, RealtimeSubscriptionTarget } from "@omnyo/domain";
import {
  createWsManagerRealtimeAdapter,
  type RealtimeBridgeManager,
} from "./sdk-realtime-bridge";
import type { WebSocketConnectedEvent, WebSocketConnectionStatus } from "./ws";
import { sdk } from "./sdk";

function createFakeManager(
  initialState: WebSocketConnectionStatus["state"] = "connecting",
) {
  let status: WebSocketConnectionStatus = {
    state: initialState,
    host: "localhost",
    since: null,
    failedAttempts: 0,
  };

  const changedListeners = new Set<(message: ChangedMessage) => void>();

  const connectedListeners = new Set<
    (event: WebSocketConnectedEvent) => void
  >();

  const stateListeners = new Set<() => void>();
  const subscribe = vi.fn<(target: RealtimeSubscriptionTarget) => void>();
  const unsubscribe = vi.fn<(target: RealtimeSubscriptionTarget) => void>();

  const manager: RealtimeBridgeManager = {
    subscribe,
    unsubscribe,
    onChanged(callback) {
      changedListeners.add(callback);

      return () => changedListeners.delete(callback);
    },
    onConnected(callback) {
      connectedListeners.add(callback);

      return () => connectedListeners.delete(callback);
    },
    onConnectionStateChange(callback) {
      stateListeners.add(callback);

      return () => stateListeners.delete(callback);
    },
    getConnectionStatus() {
      return status;
    },
  };

  return {
    manager,
    subscribe,
    unsubscribe,
    changedListeners,
    connectedListeners,
    stateListeners,
    emitChanged(message: ChangedMessage) {
      for (const listener of [...changedListeners]) listener(message);
    },
    emitConnected(event: WebSocketConnectedEvent) {
      status = { ...status, state: "connected" };

      for (const listener of [...connectedListeners]) listener(event);

      for (const listener of [...stateListeners]) listener();
    },
    setState(state: WebSocketConnectionStatus["state"]) {
      status = { ...status, state };

      for (const listener of [...stateListeners]) listener();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createWsManagerRealtimeAdapter", () => {
  it("retains and releases targets across all entity subscription types", () => {
    const fake = createFakeManager("connected");
    const adapter = createWsManagerRealtimeAdapter(fake.manager);

    const stops = [
      adapter.subscribe({ event: "thread:changed", callback: vi.fn() }),
      adapter.subscribe({
        event: "thread:changed",
        threadId: "t-1",
        callback: vi.fn(),
      }),
      adapter.subscribe({
        event: "project:changed",
        projectId: "p-1",
        callback: vi.fn(),
      }),
      adapter.subscribe({
        event: "environment:changed",
        callback: vi.fn(),
      }),
      adapter.subscribe({
        event: "host:changed",
        hostId: "h-1",
        callback: vi.fn(),
      }),
      adapter.subscribe({ event: "system:changed", callback: vi.fn() }),
      adapter.subscribe({
        event: "system:config-changed",
        callback: vi.fn(),
      }),
    ];

    expect(fake.subscribe.mock.calls.map(([target]) => target)).toEqual([
      { kind: "thread-list" },
      { kind: "thread-detail", threadId: "t-1" },
      { kind: "project-detail", projectId: "p-1" },
      { kind: "environment-list" },
      { kind: "host-detail", hostId: "h-1" },
      { kind: "system" },
      { kind: "system" },
    ]);

    expect(fake.changedListeners.size).toBe(1);

    for (const stop of stops) {
      stop();
      stop();
    }

    expect(fake.unsubscribe).toHaveBeenCalledTimes(7);
    expect(fake.changedListeners.size).toBe(0);
    expect(fake.connectedListeners.size).toBe(0);
    expect(fake.stateListeners.size).toBe(0);
  });

  it("filters id-scoped and system:config-changed events and isolates listener errors", () => {
    const fake = createFakeManager("connected");
    const adapter = createWsManagerRealtimeAdapter(fake.manager);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const threadAll = vi.fn(() => {
      throw new Error("boom");
    });

    const threadOne = vi.fn();
    const configOnly = vi.fn();
    const systemAll = vi.fn();

    const stops = [
      adapter.subscribe({ event: "thread:changed", callback: threadAll }),
      adapter.subscribe({
        event: "thread:changed",
        threadId: "t-1",
        callback: threadOne,
      }),
      adapter.subscribe({ event: "system:changed", callback: systemAll }),
      adapter.subscribe({
        event: "system:config-changed",
        callback: configOnly,
      }),
    ];

    fake.emitChanged({
      type: "changed",
      entity: "thread",
      id: "t-2",
      changes: ["work-changed"],
    });

    expect(threadAll).toHaveBeenCalledTimes(1);
    expect(threadOne).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "Omnyo realtime listener failed",
      expect.any(Error),
    );

    fake.emitChanged({
      type: "changed",
      entity: "thread",
      id: "t-1",
      changes: ["work-changed"],
    });
    expect(threadOne).toHaveBeenCalledTimes(1);

    fake.emitChanged({
      type: "changed",
      entity: "system",
      changes: ["app-update-changed"],
    });
    expect(systemAll).toHaveBeenCalledTimes(1);
    expect(configOnly).not.toHaveBeenCalled();

    fake.emitChanged({
      type: "changed",
      entity: "system",
      changes: ["config-changed"],
    });
    expect(systemAll).toHaveBeenCalledTimes(2);
    expect(configOnly).toHaveBeenCalledTimes(1);

    for (const stop of stops) stop();
  });

  it("replays last connection snapshot and propagates reconnected events without duplicates", async () => {
    const fake = createFakeManager("connected");
    const adapter = createWsManagerRealtimeAdapter(fake.manager);
    const events: Array<{ state: string; reconnected: boolean }> = [];

    const stop = adapter.subscribe({
      event: "realtime:connection",
      callback: (event) =>
        events.push({ state: event.state, reconnected: event.reconnected }),
    });

    await Promise.resolve();
    expect(events).toEqual([{ state: "connected", reconnected: false }]);

    fake.setState("connected");
    expect(events).toEqual([{ state: "connected", reconnected: false }]);

    fake.setState("reconnecting");
    expect(events).toEqual([
      { state: "connected", reconnected: false },
      { state: "connecting", reconnected: false },
    ]);

    fake.emitConnected({ reconnected: true, disconnectedAt: 100 });
    expect(events).toEqual([
      { state: "connected", reconnected: false },
      { state: "connecting", reconnected: false },
      { state: "connected", reconnected: true },
    ]);

    stop();
  });

  it("routes app sdk.subscribe without opening a second WebSocket", () => {
    const wsCtor = vi.fn();
    vi.stubGlobal("WebSocket", wsCtor);

    const stop = sdk.subscribe({
      event: "thread:changed",
      callback: () => {},
    });

    stop();
    expect(wsCtor).not.toHaveBeenCalled();
  });
});

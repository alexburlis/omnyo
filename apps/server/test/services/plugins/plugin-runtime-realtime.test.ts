import { describe, expect, it, vi } from "vitest";
import { NotificationHub } from "../../../src/ws/hub.js";
import { createHubRealtimeSubscribe } from "../../../src/services/plugins/plugin-runtime.js";

const OWNER = {
  kind: "users" as const,
  userIds: ["local-owner"],
};

describe("createHubRealtimeSubscribe", () => {
  it("dispatches all entity events in-process without opening a WebSocket and detaches when empty", () => {
    const hub = new NotificationHub();
    let activeAttachments = 0;

    const subscribe = createHubRealtimeSubscribe((listener) => {
      activeAttachments += 1;
      const detach = hub.onChangedMessage(listener);

      return () => {
        activeAttachments -= 1;
        detach();
      };
    });

    const threadMatched = vi.fn();
    const threadAll = vi.fn();
    const projectMatched = vi.fn();
    const envMatched = vi.fn();
    const hostMatched = vi.fn();
    const systemAll = vi.fn();
    const systemConfig = vi.fn();

    const unsubs = [
      subscribe({
        event: "thread:changed",
        threadId: "t-1",
        callback: threadMatched,
      }),
      subscribe({ event: "thread:changed", callback: threadAll }),
      subscribe({
        event: "project:changed",
        projectId: "p-1",
        callback: projectMatched,
      }),
      subscribe({
        event: "environment:changed",
        environmentId: "e-1",
        callback: envMatched,
      }),
      subscribe({
        event: "host:changed",
        hostId: "h-1",
        callback: hostMatched,
      }),
      subscribe({ event: "system:changed", callback: systemAll }),
      subscribe({ event: "system:config-changed", callback: systemConfig }),
    ];

    expect(activeAttachments).toBe(1);
    expect(hub.getClientCount()).toBe(0);

    hub.notifyThread("t-1", ["events-appended"], OWNER);
    hub.notifyThread("t-2", ["events-appended"], OWNER);
    hub.notifyProject("p-1", ["project-updated"], OWNER);
    hub.notifyProject("p-2", ["project-updated"], OWNER);
    hub.notifyEnvironment("e-1", ["metadata-changed"], OWNER);
    hub.notifyEnvironment("e-2", ["metadata-changed"], OWNER);
    hub.notifyHost("h-1", ["host-connected"], OWNER);
    hub.notifyHost("h-2", ["host-connected"], OWNER);
    hub.notifySystem(["plugins-changed"], OWNER);
    hub.notifySystem(["config-changed"], OWNER);

    expect(threadMatched).toHaveBeenCalledTimes(1);
    expect(threadAll).toHaveBeenCalledTimes(2);
    expect(projectMatched).toHaveBeenCalledTimes(1);
    expect(envMatched).toHaveBeenCalledTimes(1);
    expect(hostMatched).toHaveBeenCalledTimes(1);
    expect(systemAll).toHaveBeenCalledTimes(2);
    expect(systemConfig).toHaveBeenCalledTimes(1);
    expect(hub.getClientCount()).toBe(0);

    for (const unsub of unsubs.slice(0, -1)) unsub();
    expect(activeAttachments).toBe(1);

    unsubs[unsubs.length - 1]?.();
    expect(activeAttachments).toBe(0);
  });

  it("emits realtime:connection in a microtask and supports early unsubscribe", async () => {
    const hub = new NotificationHub();

    const subscribe = createHubRealtimeSubscribe((listener) =>
      hub.onChangedMessage(listener),
    );

    const received = vi.fn();
    const cancelled = vi.fn();

    subscribe({ event: "realtime:connection", callback: received });

    const unsubCancelled = subscribe({
      event: "realtime:connection",
      callback: cancelled,
    });

    unsubCancelled();

    expect(received).not.toHaveBeenCalled();
    await Promise.resolve();

    expect(received).toHaveBeenCalledTimes(1);
    expect(received).toHaveBeenCalledWith({
      state: "connected",
      reconnected: false,
      reconnectDelayMs: null,
    });
    expect(cancelled).not.toHaveBeenCalled();
  });
});

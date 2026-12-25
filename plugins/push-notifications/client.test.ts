// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientDelivery, ensureNotificationClientId } from "./client.js";

const originalNotificationLocks = Object.getOwnPropertyDescriptor(
  navigator,
  "locks",
);

function notificationLocksFixture() {
  const pending = new Map<string, Promise<unknown>>();

  return {
    request: vi.fn(
      <T>(name: string, callback: (lock: Lock) => T | PromiseLike<T>) => {
        const lock: Lock = { name, mode: "exclusive" };

        const operation = (pending.get(name) ?? Promise.resolve()).then(() =>
          callback(lock),
        );

        pending.set(
          name,
          operation.catch(() => undefined),
        );

        return operation;
      },
    ),
  };
}

function restoreNotificationLocks() {
  if (originalNotificationLocks === undefined)
    Reflect.deleteProperty(navigator, "locks");
  else Object.defineProperty(navigator, "locks", originalNotificationLocks);
}

class TestNotification {
  static permission: NotificationPermission = "granted";
  static instances: TestNotification[] = [];
  onclick: (() => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    TestNotification.instances.push(this);
  }
}

const message = {
  id: "event-1",
  title: "Finished",
  body: "Ready",
  threadId: "thread-1",
  channels: ["web"],
};

beforeEach(() => {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: notificationLocksFixture(),
  });
  TestNotification.permission = "granted";
  TestNotification.instances = [];
  localStorage.clear();
  vi.stubGlobal("Notification", TestNotification);
  vi.stubGlobal("isSecureContext", true);
  vi.spyOn(window, "focus").mockImplementation(() => undefined);
});

afterEach(() => {
  restoreNotificationLocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("client system notifications", () => {
  it.each([
    { platform: "macos", icon: undefined },
    { platform: "linux", icon: "http://localhost:3000/icon-192.png" },
    { platform: "web", icon: "http://localhost:3000/icon-192.png" },
  ])(
    "uses the appropriate notification icon on $platform",
    async ({ platform, icon }) => {
      if (platform !== "web") vi.stubGlobal("omnyoDesktop", { platform });
      const delivery = createClientDelivery(vi.fn());
      await delivery.deliver(
        { ...message, channels: [platform === "web" ? "web" : "desktop"] },
        true,
      );
      expect(TestNotification.instances).toHaveLength(1);
      expect(TestNotification.instances[0]?.options.icon).toBe(icon);
      delivery.dispose();
    },
  );

  it.each([
    { platform: "linux", native: true },
    { platform: "macos", native: false },
    { platform: "web", native: false },
    { platform: "older-linux", native: false },
  ])(
    "focuses the notification window on $platform",
    async ({ platform, native }) => {
      const focusWindow = vi.fn();

      if (platform !== "web") {
        vi.stubGlobal(
          "omnyoDesktop",
          platform === "older-linux"
            ? { platform: "linux" }
            : { platform, focusWindow },
        );
      }

      const navigate = vi.fn();
      const delivery = createClientDelivery(navigate);
      await delivery.deliver(
        {
          ...message,
          channels: [platform === "web" ? "web" : "desktop"],
        },
        true,
      );
      expect(focusWindow).not.toHaveBeenCalled();
      const notification = TestNotification.instances[0]!;
      notification.onclick?.();
      expect(focusWindow).toHaveBeenCalledTimes(native ? 1 : 0);
      expect(window.focus).toHaveBeenCalledOnce();
      expect(navigate).toHaveBeenCalledWith(message.threadId);
      expect(notification.close).toHaveBeenCalled();
      delivery.dispose();
    },
  );

  it("deduplicates windows, navigates on click, and cleans up on disposal", async () => {
    const navigate = vi.fn();
    const first = createClientDelivery(navigate);
    const second = createClientDelivery(navigate);
    await first.deliver(message, true);
    await second.deliver(message, true);
    expect(TestNotification.instances).toHaveLength(1);
    const notification = TestNotification.instances[0]!;
    expect(notification.options.body).toBe("Ready");
    notification.onclick?.();
    expect(window.focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("thread-1");
    await first.deliver({ ...message, id: "event-2" }, true);
    first.dispose();
    expect(TestNotification.instances[1]?.close).toHaveBeenCalled();
    await first.deliver({ ...message, id: "event-3" }, true);
    expect(TestNotification.instances).toHaveLength(2);
    second.dispose();
  });

  it("respects channel, permission, disabled state, and malformed input", async () => {
    const delivery = createClientDelivery(vi.fn());
    await delivery.deliver(message, false);
    await delivery.deliver({ ...message, channels: ["desktop"] }, true);
    await delivery.deliver({ ...message, threadId: 3 }, true);
    TestNotification.permission = "denied";
    await delivery.deliver(message, true);
    expect(TestNotification.instances).toHaveLength(0);
    vi.stubGlobal("omnyoDesktop", {});
    TestNotification.permission = "granted";
    await delivery.deliver(message, true);
    await delivery.deliver({ ...message, channels: ["desktop"] }, true);
    expect(TestNotification.instances).toHaveLength(1);
    delivery.dispose();
  });

  it("does not deliver in the mobile WebView or invent an unpersisted identity", async () => {
    const delivery = createClientDelivery(vi.fn());
    vi.stubGlobal("omnyo", { native: {} });
    await delivery.deliver(message, true);
    expect(TestNotification.instances).toHaveLength(0);
    vi.stubGlobal("omnyo", undefined);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Unavailable");
    });
    await expect(delivery.deliver(message, true)).rejects.toThrow(
      "Saved notification state could not be verified",
    );
    expect(TestNotification.instances).toHaveLength(0);
    delivery.dispose();
  });
});

describe("durable notification acceptance", () => {
  it.each([true, false])(
    "preserves desktop acceptance %s without a competing renderer notification",
    async (accepted) => {
      vi.stubGlobal("omnyoDesktop", { platform: "macos" });
      const deliver = vi.fn(async () => accepted);
      vi.stubGlobal("omnyoDesktopNotifications", { deliver });
      const delivery = createClientDelivery(vi.fn());
      const desktopMessage = { ...message, channels: ["desktop"] };

      expect(await delivery.deliver(desktopMessage, true)).toEqual({
        status: accepted ? "native" : "ignored",
      });
      expect(deliver).toHaveBeenCalledWith(desktopMessage.id);
      expect(TestNotification.instances).toHaveLength(0);
      delivery.dispose();
    },
  );

  it("reports false until the existing Notification API accepts, then deduplicates", async () => {
    const delivery = createClientDelivery(vi.fn());
    expect(await delivery.deliver(message, false)).toEqual({
      status: "ignored",
    });
    TestNotification.permission = "denied";
    expect(await delivery.deliver(message, true)).toEqual({
      status: "ignored",
    });
    TestNotification.permission = "granted";
    expect(await delivery.deliver(message, true)).toMatchObject({
      status: "renderer",
      id: message.id,
    });
    expect(await delivery.deliver(message, true)).toMatchObject({
      status: "renderer",
      id: message.id,
    });
    expect(TestNotification.instances).toHaveLength(1);
    delivery.dispose();
    expect(await delivery.deliver({ ...message, id: "later" }, true)).toEqual({
      status: "ignored",
    });
  });

  it("does not claim acceptance when the Notification constructor fails", async () => {
    vi.stubGlobal(
      "Notification",
      class {
        static permission = "granted";
        constructor() {
          throw new Error("OS API refused");
        }
      },
    );
    const delivery = createClientDelivery(vi.fn());
    await expect(delivery.deliver(message, true)).rejects.toThrow(
      "OS API refused",
    );
    expect(
      localStorage.getItem("omnyo.push-notifications.seen.web"),
    ).toBeNull();
    delivery.dispose();
  });
});

describe("foreground chat notification delivery", () => {
  it("never falls through to the OS for an unhandled foreground notice", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const delivery = createClientDelivery(vi.fn(), () => false);
    expect(
      await delivery.deliver({ ...message, threadId: null }, true),
    ).toEqual({ status: "ignored" });
    expect(TestNotification.instances).toHaveLength(0);
    delivery.dispose();
  });

  it("defers to a focused tab before a background tab can claim the event", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    Object.assign(navigator.locks, {
      query: async () => ({
        held: [{ name: "omnyo-notifications-web-foreground" }],
      }),
    });
    const delivery = createClientDelivery(vi.fn(), () => true);
    expect(await delivery.deliver(message, true)).toEqual({
      status: "ignored",
    });
    expect(TestNotification.instances).toHaveLength(0);
    expect(
      localStorage.getItem("omnyo.push-notifications.seen.web"),
    ).toBeNull();
    delivery.dispose();
  });

  it("uses the focused desktop window even when a native view has keyboard focus", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.stubGlobal("omnyoDesktop", { platform: "linux" });
    const native = vi.fn(async () => true);

    const presentation = vi
      .fn()
      .mockResolvedValueOnce("skip")
      .mockResolvedValueOnce("foreground");

    vi.stubGlobal("omnyoDesktopNotifications", {
      deliver: native,
      presentation,
    });
    const foreground = vi.fn(() => true);
    const delivery = createClientDelivery(vi.fn(), foreground);
    const desktop = { ...message, channels: ["desktop"] };
    expect(await delivery.deliver(desktop, true)).toEqual({
      status: "ignored",
    });
    expect(await delivery.deliver(desktop, true)).toMatchObject({
      status: "renderer",
    });
    expect(foreground).toHaveBeenCalledOnce();
    expect(native).not.toHaveBeenCalled();
    delivery.dispose();
  });

  it.each(["denied", "unsupported"])(
    "accepts once in the focused app with %s OS permission and preserves channel guards",
    async (permission) => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");

      if (permission === "unsupported")
        vi.stubGlobal("Notification", undefined);
      else TestNotification.permission = "denied";

      const foreground = vi.fn(() => true);
      const delivery = createClientDelivery(vi.fn(), foreground);
      expect(await delivery.deliver(message, false)).toEqual({
        status: "ignored",
      });
      expect(
        await delivery.deliver({ ...message, channels: ["desktop"] }, true),
      ).toEqual({ status: "ignored" });
      expect(await delivery.deliver(message, true)).toEqual({
        status: "renderer",
        id: message.id,
        channel: "web",
      });
      expect(await delivery.deliver(message, true)).toMatchObject({
        status: "renderer",
      });
      expect(foreground).toHaveBeenCalledOnce();
      expect(TestNotification.instances).toHaveLength(0);
      delivery.dispose();
    },
  );

  it("leaves alerts to an older Mac shell that delivers natively even in focus", async () => {
    vi.stubGlobal("omnyoDesktop", { platform: "macos" });
    const native = vi.fn(async () => true);
    vi.stubGlobal("omnyoDesktopNotifications", { deliver: native });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const foreground = vi.fn(() => true);
    const delivery = createClientDelivery(vi.fn(), foreground);
    expect(
      await delivery.deliver({ ...message, channels: ["desktop"] }, true),
    ).toEqual({ status: "native" });
    expect(native).toHaveBeenCalledExactlyOnceWith(message.id);
    expect(foreground).not.toHaveBeenCalled();
    delivery.dispose();
  });

  it("routes foreground desktop acceptance to renderer acknowledgment and delegates background delivery", async () => {
    vi.stubGlobal("omnyoDesktop", { platform: "macos" });
    const native = vi.fn(async () => true);

    const presentation = vi
      .fn()
      .mockResolvedValueOnce("foreground")
      .mockResolvedValueOnce("background");

    vi.stubGlobal("omnyoDesktopNotifications", {
      deliver: native,
      presentation,
    });
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const foreground = vi.fn(() => true);
    const delivery = createClientDelivery(vi.fn(), foreground);
    const desktop = { ...message, channels: ["desktop"] };
    expect(await delivery.deliver(desktop, true)).toMatchObject({
      status: "renderer",
      id: message.id,
    });
    expect(native).not.toHaveBeenCalled();
    focus.mockReturnValue(false);
    expect(
      await delivery.deliver({ ...desktop, id: "other-chat" }, true),
    ).toEqual({ status: "native" });
    expect(native).toHaveBeenCalledWith("other-chat", "background");
    expect(foreground).toHaveBeenCalledOnce();
    delivery.dispose();
  });
});

describe("canonical notification client identity", () => {
  const canonicalKey = "omnyo.push-notifications.client-id";

  it("creates, persists, and reuses only the canonical key while ignoring retired legacy keys", () => {
    localStorage.setItem(
      "bb.push-notifications.client-id",
      "retired-legacy-id",
    );
    localStorage.setItem("opaque.user.state", "untouched bytes");
    const createId = vi.fn(() => "new-client-id");

    expect(ensureNotificationClientId(localStorage, createId)).toBe(
      "new-client-id",
    );
    expect(ensureNotificationClientId(localStorage, createId)).toBe(
      "new-client-id",
    );
    expect(localStorage.getItem(canonicalKey)).toBe("new-client-id");
    expect(localStorage.getItem("bb.push-notifications.client-id")).toBe(
      "retired-legacy-id",
    );
    expect(localStorage.getItem("opaque.user.state")).toBe("untouched bytes");
    expect(createId).toHaveBeenCalledOnce();
  });

  it.each(["", "x".repeat(129)])(
    "refuses invalid stored canonical identity %j",
    (raw) => {
      localStorage.setItem(canonicalKey, raw);
      const createId = vi.fn(() => "unused-client-id");
      const write = vi.spyOn(Storage.prototype, "setItem");

      expect(() => ensureNotificationClientId(localStorage, createId)).toThrow(
        "Saved notification state is invalid",
      );
      expect(localStorage.getItem(canonicalKey)).toBe(raw);
      expect(write).not.toHaveBeenCalled();
      expect(createId).not.toHaveBeenCalled();
    },
  );

  it("refuses an unverified write instead of creating an ephemeral identity", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => undefined);
    const createId = vi.fn(() => "new-client-id");

    expect(() => ensureNotificationClientId(localStorage, createId)).toThrow(
      "Saved notification state could not be verified",
    );
    expect(localStorage.getItem(canonicalKey)).toBeNull();
  });

  it("uses one canonical owner across concurrent windows", async () => {
    const createId = vi
      .spyOn(crypto, "randomUUID")
      .mockReturnValue("c87a56d4-bae9-4869-aeca-1fe88b61601d");

    const first = createClientDelivery(vi.fn());
    const second = createClientDelivery(vi.fn());

    const results = await Promise.all([
      first.prepare(),
      second.prepare(),
      first.deliver(message, true),
      second.deliver(message, true),
    ]);

    expect(results.slice(0, 2)).toEqual([
      "c87a56d4-bae9-4869-aeca-1fe88b61601d",
      "c87a56d4-bae9-4869-aeca-1fe88b61601d",
    ]);
    expect(createId).toHaveBeenCalledOnce();
    expect(TestNotification.instances).toHaveLength(1);
    expect(
      vi
        .mocked(navigator.locks.request)
        .mock.calls.every(([name]) => name.startsWith("omnyo-notifications-")),
    ).toBe(true);
    first.dispose();
    second.dispose();
  });

  it("falls back cleanly when navigator.locks is unavailable on plain-HTTP origins", async () => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: undefined,
    });
    const delivery = createClientDelivery(vi.fn());
    const clientId = await delivery.prepare();
    expect(clientId.length).toBeGreaterThan(0);
    expect(localStorage.getItem(canonicalKey)).toBe(clientId);
    expect(await delivery.deliver(message, true)).toMatchObject({
      status: "renderer",
      id: message.id,
    });
    expect(TestNotification.instances).toHaveLength(1);
    expect(TestNotification.instances[0]?.options.tag).toBe("omnyo-thread-1");
    delivery.dispose();
  });

  it("withdraws active web notifications by thread and optional kinds", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const delivery = createClientDelivery(vi.fn());
    await delivery.deliver(
      { ...message, id: "m1", kind: "turn-finished" },
      true,
    );
    await delivery.deliver(
      { ...message, id: "m2", kind: "pending-interaction" },
      true,
    );
    await delivery.deliver(
      { ...message, id: "m3", threadId: "thread-2", kind: "turn-finished" },
      true,
    );
    expect(TestNotification.instances).toHaveLength(3);

    delivery.withdrawThread("thread-1", ["turn-finished"]);
    expect(
      TestNotification.instances.map((n) => n.close.mock.calls.length),
    ).toEqual([1, 0, 0]);

    delivery.withdrawThread("thread-1");
    expect(
      TestNotification.instances.map((n) => n.close.mock.calls.length),
    ).toEqual([1, 1, 0]);
    delivery.dispose();
  });
});

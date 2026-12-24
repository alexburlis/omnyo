import type { NotificationContent } from "expo-notifications";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface NotificationResponse {
  notification: {
    request: {
      content: {
        data: Record<string, string>;
      };
    };
  };
}

const mocks = vi.hoisted(() => ({
  addTokenListener: vi.fn(() => () => undefined),
  appStateListener: vi.fn<(state: string) => void>(),
  callRpc: vi.fn(async () => ({ stale: [] as unknown[] })),
  cleanups: [] as Array<() => void>,
  clearLastNotificationResponse: vi.fn(),
  connection: null as {
    profile: { id: string; serverUrl: string; mode: "direct" | "connect" };
    client: {
      sdk: { plugins: { callRpc: () => Promise<{ stale: unknown[] }> } };
      realtime: {
        onPluginSignal: (cb: (signal: unknown) => void) => () => void;
        onChanged: (cb: (message: unknown) => void) => () => void;
      };
    };
  } | null,
  dismissNotification: vi.fn(async (_id: string) => undefined),
  getLastNotificationResponse: vi.fn(() => null),
  getPresentedNotifications: vi.fn(
    async () => [] as { identifier: string; data: Record<string, unknown> }[],
  ),
  message: vi.fn<typeof import("@/ui").toast.message>(),
  platform: { OS: "ios" },
  pluginSignalListener: null as ((signal: unknown) => void) | null,
  changedListener: null as ((message: unknown) => void) | null,
  push: vi.fn(),
  realtimeState: "disconnected" as "connected" | "disconnected",
  responseListener: vi.fn<(response: NotificationResponse) => void>(),
  setNotificationHandler: vi.fn(),
}));

vi.mock("expo-notifications", () => ({
  addNotificationResponseReceivedListener: vi.fn((listener) => {
    mocks.responseListener.mockImplementation(listener);

    return { remove: vi.fn() };
  }),
  clearLastNotificationResponse: mocks.clearLastNotificationResponse,
  getLastNotificationResponse: mocks.getLastNotificationResponse,
  setNotificationHandler: mocks.setNotificationHandler,
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();

  return {
    ...react,
    useCallback: (callback: unknown) => callback,
    useEffect: (effect: () => void | (() => void)) => {
      const cleanup = effect();

      if (typeof cleanup === "function") mocks.cleanups.push(cleanup);
    },
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
  };
});

vi.mock("react-native", () => ({
  Platform: mocks.platform,
  AppState: {
    addEventListener: vi.fn(
      (_event: string, listener: (state: string) => void) => {
        mocks.appStateListener.mockImplementation(listener);

        return { remove: vi.fn() };
      },
    ),
  },
}));

vi.mock("@/app-shell", () => {
  const profile = {
    credential: "credential",
    handle: "profile",
    id: "profile-1",
    label: "Profile",
    mode: "connect",
    serverUrl: "https://omnyo.example.test",
  };

  return {
    useProfiles: () => ({
      activeProfile: profile,
      connection: mocks.connection,
      profiles: [profile],
      status: "ready",
    }),
    useAppRevealed: () => true,
    useRealtimeConnectionState: () => mocks.realtimeState,
  };
});

vi.mock("@/ui", () => ({
  ActionSheet: () => null,
  toast: { error: vi.fn(), message: mocks.message },
  useSheet: () => ({ present: vi.fn() }),
}));

vi.mock("./AppBadgeSync", () => ({ AppBadgeSync: () => null }));

vi.mock("./expo-push-module", () => ({
  getPushNotificationsModule: () => ({
    addTokenListener: mocks.addTokenListener,
    dismissNotification: mocks.dismissNotification,
    getPermission: vi.fn(async () => "denied"),
    getPresentedNotifications: mocks.getPresentedNotifications,
    projectId: null,
  }),
}));

vi.mock("./push-controller", () => ({
  getPushRegistrationController: () => ({
    handleTokenRolled: vi.fn(),
    reconcileRemovedProfiles: vi.fn(async () => undefined),
    refreshPermission: vi.fn(async () => "denied"),
    setEnabled: vi.fn(),
    sync: vi.fn(),
  }),
  getPushStore: () => ({ hasPrompted: vi.fn(() => true) }),
  getPushSubscriptionsApi: () => ({ checkStale: vi.fn(async () => []) }),
  usePushStoreSnapshot: () => ({
    enabledProfileIds: [],
    prompted: true,
  }),
}));

import { registerVisibleChat } from "./visible-chat";
import { PushNotificationsHost } from "./PushNotificationsHost";

const thread = {
  projectId: "proj_1",
  serverUrl: "https://omnyo.example.test",
  threadId: "thr_1",
};

const threadRoute = {
  pathname: "/webview",
  params: {
    path: "/projects/proj_1/threads/thr_1",
    profileId: "profile-1",
  },
};

async function foreground(content: Partial<NotificationContent>) {
  const handler = mocks.setNotificationHandler.mock.calls[0]?.[0];

  await expect(
    handler.handleNotification({ request: { content } }),
  ).resolves.toEqual({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  });
}

function runHostCleanups() {
  while (mocks.cleanups.length > 0) mocks.cleanups.pop()?.();
}

describe.each(["ios", "android"])("PushNotificationsHost on %s", (os) => {
  beforeEach(() => {
    runHostCleanups();
    vi.clearAllMocks();
    mocks.platform.OS = os;
    mocks.connection = null;
    mocks.realtimeState = "disconnected";
    mocks.pluginSignalListener = null;
    mocks.changedListener = null;
    mocks.getPresentedNotifications.mockResolvedValue([]);
    mocks.callRpc.mockResolvedValue({ stale: [] });
    PushNotificationsHost();
  });

  it("shows one in-app toast and opens its thread only on request", async () => {
    await foreground({
      data: thread,
      title: "Build",
      body: "Ready for review",
      sound: os === "ios" ? "custom" : "default",
    });

    expect(mocks.message).toHaveBeenCalledExactlyOnceWith("Build", {
      description: "Ready for review",
      action: { label: "Open", onClick: expect.any(Function) },
    });
    expect(mocks.push).not.toHaveBeenCalled();
    mocks.message.mock.calls[0]?.[1]?.action?.onClick();
    await vi.waitFor(() =>
      expect(mocks.push).toHaveBeenCalledExactlyOnceWith(threadRoute),
    );
  });

  it("stays quiet only for the visible thread on its own server", async () => {
    const old = registerVisibleChat(thread.serverUrl, "/threads/other");

    const leave = registerVisibleChat(
      thread.serverUrl,
      "/projects/proj_1/threads/thr_1?tab=diff",
    );

    old?.();

    try {
      await foreground({ data: thread, title: "Visible", sound: "custom" });
      expect(mocks.message).not.toHaveBeenCalled();
      await foreground({
        data: { ...thread, threadId: "other" },
        title: "Another chat",
        sound: null,
      });
      await foreground({
        data: { ...thread, serverUrl: "https://elsewhere.test" },
        title: "Another server",
      });
    } finally {
      leave?.();
    }

    await foreground({ data: thread, title: "No longer visible" });
    expect(mocks.message.mock.calls.map(([title]) => title)).toEqual([
      "Another chat",
      "Another server",
      "No longer visible",
    ]);
  });

  it("keeps non-chat notices in the app without an invalid Open action", async () => {
    await foreground({ data: {}, title: null, body: "Server updated" });
    await foreground({ data: {}, title: " ", body: null });
    expect(mocks.message).toHaveBeenCalledOnce();
    expect(mocks.message.mock.calls[0]?.[0]).toBe("Server updated");
    expect(mocks.message.mock.calls[0]?.[1]?.action).toBeUndefined();
  });

  it("opens a background notification tap without replaying the toast", async () => {
    mocks.responseListener({
      notification: { request: { content: { data: thread } } },
    });
    await vi.waitFor(() =>
      expect(mocks.push).toHaveBeenCalledExactlyOnceWith(threadRoute),
    );
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it("ignores silent dismiss payloads in the foreground handler", async () => {
    await foreground({
      data: { kind: "dismiss", threadIds: ["thr_1"] },
      title: "Should not appear",
    });
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it("dismisses delivered notifications when a chat becomes visible, on realtime dismiss/read/delete, and reconciles on connect and AppState active", async () => {
    mocks.getPresentedNotifications.mockResolvedValue([
      {
        identifier: "n-finished",
        data: { ...thread, kind: "turn-finished" },
      },
      {
        identifier: "n-input",
        data: { ...thread, kind: "pending-interaction" },
      },
    ]);
    mocks.callRpc.mockResolvedValue({
      stale: [{ threadId: "thr_1", kind: "turn-finished" }],
    });
    mocks.realtimeState = "connected";
    mocks.connection = {
      profile: {
        id: "profile-1",
        mode: "connect",
        serverUrl: thread.serverUrl,
      },
      client: {
        sdk: { plugins: { callRpc: mocks.callRpc } },
        realtime: {
          onPluginSignal(cb: (signal: unknown) => void) {
            mocks.pluginSignalListener = cb;

            return () => {
              mocks.pluginSignalListener = null;
            };
          },
          onChanged(cb: (message: unknown) => void) {
            mocks.changedListener = cb;

            return () => {
              mocks.changedListener = null;
            };
          },
        },
      },
    };

    runHostCleanups();
    PushNotificationsHost();

    await vi.waitFor(() =>
      expect(mocks.dismissNotification).toHaveBeenCalledExactlyOnceWith(
        "n-finished",
      ),
    );

    mocks.dismissNotification.mockClear();
    mocks.callRpc.mockClear();
    mocks.appStateListener("active");
    await vi.waitFor(() => expect(mocks.callRpc).toHaveBeenCalledOnce());

    mocks.dismissNotification.mockClear();

    const leave = registerVisibleChat(
      thread.serverUrl,
      "/projects/proj_1/threads/thr_1",
    );

    try {
      await vi.waitFor(() =>
        expect(mocks.dismissNotification).toHaveBeenCalledTimes(2),
      );
    } finally {
      leave?.();
    }

    mocks.dismissNotification.mockClear();
    mocks.pluginSignalListener?.({
      type: "plugin-signal",
      pluginId: "push-notifications",
      channel: "omnyo-notification-dismiss-v1",
      payload: { threadId: "thr_1", kinds: ["pending-interaction"] },
    });
    await vi.waitFor(() =>
      expect(mocks.dismissNotification).toHaveBeenCalledExactlyOnceWith(
        "n-input",
      ),
    );

    mocks.dismissNotification.mockClear();
    mocks.changedListener?.({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["read-state-changed"],
      metadata: { listEntry: { lastReadAt: null } },
    });
    await Promise.resolve();
    expect(mocks.dismissNotification).not.toHaveBeenCalled();

    mocks.changedListener?.({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["read-state-changed"],
      metadata: { listEntry: { lastReadAt: 500 } },
    });
    await vi.waitFor(() =>
      expect(mocks.dismissNotification).toHaveBeenCalledTimes(2),
    );

    mocks.dismissNotification.mockClear();
    mocks.changedListener?.({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["thread-deleted"],
    });
    await vi.waitFor(() =>
      expect(mocks.dismissNotification).toHaveBeenCalledTimes(2),
    );
  });
});

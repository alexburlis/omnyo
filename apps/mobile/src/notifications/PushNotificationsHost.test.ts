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
  clearLastNotificationResponse: vi.fn(),
  getLastNotificationResponse: vi.fn(() => null),
  message: vi.fn<typeof import("@/ui").toast.message>(),
  platform: { OS: "ios" },
  push: vi.fn(),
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
    useEffect: (effect: () => void | (() => void)) => effect(),
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
  };
});

vi.mock("react-native", () => ({
  Platform: mocks.platform,
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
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
      connection: null,
      profiles: [profile],
      status: "ready",
    }),
    useAppRevealed: () => true,
    useRealtimeConnectionState: () => "disconnected",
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
    getPermission: vi.fn(async () => "denied"),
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

describe.each(["ios", "android"])("PushNotificationsHost on %s", (os) => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.platform.OS = os;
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
});

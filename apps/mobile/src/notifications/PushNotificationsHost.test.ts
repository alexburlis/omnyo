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
  Platform: { OS: "ios" },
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
  toast: { error: vi.fn(), message: vi.fn() },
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

describe("PushNotificationsHost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    PushNotificationsHost();
  });

  it("keeps non-chat foreground pushes silent while retaining them in the notification list", async () => {
    const handler = mocks.setNotificationHandler.mock.calls[0]?.[0];

    expect(handler).toBeDefined();
    await expect(
      handler.handleNotification({ request: { content: { data: {} } } }),
    ).resolves.toEqual({
      shouldShowBanner: false,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    });
  });

  it("lets iOS present one alert except for the visible thread on the same server", async () => {
    const handler = mocks.setNotificationHandler.mock.calls[0]?.[0];
    const serverUrl = "https://omnyo.example.test";

    const show = (
      threadId: string,
      server = serverUrl,
      sound: string | null = "custom",
    ) =>
      handler.handleNotification({
        request: { content: { data: { threadId, serverUrl: server }, sound } },
      });

    const old = registerVisibleChat(serverUrl, "/threads/other");

    const leave = registerVisibleChat(
      serverUrl,
      "/projects/p/threads/here?tab=diff",
    );

    old?.();

    try {
      await expect(show("here")).resolves.toMatchObject({
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
      });
      await expect(show("other")).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
      await expect(
        show("here", "https://elsewhere.test"),
      ).resolves.toMatchObject({ shouldShowBanner: true });
      await expect(show("other", serverUrl, null)).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: false,
      });
    } finally {
      leave?.();
    }

    await expect(show("here")).resolves.toMatchObject({
      shouldShowBanner: true,
      shouldPlaySound: true,
    });
  });

  it("opens a project thread from a push response with its project route", async () => {
    mocks.responseListener({
      notification: {
        request: {
          content: {
            data: {
              projectId: "proj_1",
              serverUrl: "https://omnyo.example.test",
              threadId: "thr_1",
            },
          },
        },
      },
    });
    await vi.waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith({
        pathname: "/webview",
        params: {
          path: "/projects/proj_1/threads/thr_1",
          profileId: "profile-1",
        },
      }),
    );
  });
});

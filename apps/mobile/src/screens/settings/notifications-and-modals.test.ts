import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const mocks = vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;

  return {
    canGoBack: true,
    back: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    openSettings: vi.fn(async () => {}),
    pushPermission: "denied" as "granted" | "denied" | "undetermined" | null,
    pushSetEnabled: vi.fn(async () => ({
      action: "skipped",
      reason: "permission-denied",
    })),
    profiles: [
      {
        id: "profile-1",
        label: "Local Server",
        mode: "direct" as const,
        serverUrl: "https://omnyo.example.test",
        credential: "cred",
        handle: "local",
      },
    ],
    sheetPresent: vi.fn(),
    sheetDismiss: vi.fn(),
    captureActionSheetProps: null as Array<Record<string, unknown>> | null,
  };
});

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();

  return {
    ...react,
    useCallback: (cb: unknown) => cb,
    useEffect: () => {},
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => [
      typeof initial === "function" ? (initial as () => unknown)() : initial,
      vi.fn(),
    ],
  };
});

vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  Linking: { openSettings: mocks.openSettings, openURL: vi.fn() },
  Pressable: "MockPressable",
  View: "View",
}));

vi.mock("expo-notifications", () => ({
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  clearLastNotificationResponse: vi.fn(),
  getLastNotificationResponse: vi.fn(() => null),
  setNotificationHandler: vi.fn(),
}));

vi.mock("expo-router", () => {
  const StackScreen = Object.assign(() => null, {
    Toolbar: Object.assign(({ children }: { children?: unknown }) => children, {
      Button: "MockToolbarButton",
    }),
  });

  return {
    Stack: Object.assign(() => null, {
      Screen: StackScreen,
      Toolbar: StackScreen.Toolbar,
    }),
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ getState: () => ({ routes: [] }) }),
    useRouter: () => ({
      canGoBack: () => mocks.canGoBack,
      back: mocks.back,
      push: mocks.push,
      replace: mocks.replace,
    }),
  };
});

vi.mock("@/lib/haptics", () => ({ haptic: vi.fn(), iosHaptic: vi.fn() }));

vi.mock("@/lib/device-label", () => ({ describeThisDevice: () => "iPhone" }));

vi.mock("@/lib/profiles/supported-relay", () => ({
  isSupportedRelayServer: () => true,
}));

vi.mock("@/theme/ThemeProvider", () => ({
  useTheme: () => ({
    tokens: {
      background: "#0f1116",
      destructiveText: "#ff453a",
      foreground: "#ffffff",
      mutedForeground: "#8e8e93",
      success: "#30d158",
    },
  }),
}));

vi.mock("../../ui/Sheet", () => ({
  Sheet: ({ children }: { children?: unknown }) => children,
}));

vi.mock("../../ui/Button", () => ({ Button: "MockButton" }));

vi.mock("../../ui/Grouped", () => ({ GROUPED_CARD_RADIUS: 12 }));

vi.mock("../../ui/Icon", () => ({ Icon: "Icon" }));

vi.mock("../../ui/ListRow", () => ({
  ListRow: "MockListRow",
  LIST_ROW_ICON_SIZE: 20,
}));

vi.mock("../../ui/Separator", () => ({
  Separator: "Separator",
  SEPARATOR_INSET: 16,
}));

vi.mock("../../ui/Text", () => ({ Text: "MockText" }));

vi.mock("../../ui/cn", () => ({
  cn: (...xs: Array<string | false | null | undefined>) =>
    xs.filter(Boolean).join(" "),
}));

vi.mock("@/ui", () => ({
  ActionSheet: (props: Record<string, unknown>) => {
    if (mocks.captureActionSheetProps !== null) {
      mocks.captureActionSheetProps.push(props);

      return null;
    }

    return null;
  },
  Button: "MockButton",
  GroupedRow: "GroupedRow",
  Icon: "Icon",
  Input: "Input",
  ListRow: "MockListRow",
  Separator: "Separator",
  Sheet: ({ children }: { children?: unknown }) => children,
  Spinner: "Spinner",
  Text: "MockText",
  toast: { error: vi.fn(), message: vi.fn() },
  useSheet: () => ({
    present: mocks.sheetPresent,
    dismiss: mocks.sheetDismiss,
  }),
}));

vi.mock("@/app-shell", () => ({
  useProfiles: () => ({
    activeProfile: mocks.profiles[0],
    connection: null,
    profiles: mocks.profiles,
    addProfile: vi.fn(),
    updateProfile: vi.fn(),
    setActiveProfile: vi.fn(),
    status: "ready",
  }),
  useAppRevealed: () => true,
  useRealtimeConnectionState: () => "connected",
}));

vi.mock("@/data/connect", () => ({
  DEFAULT_CONNECT_APEX_URL: "https://connect.omnyo.test",
  describeEnrollmentError: () => "err",
  redeemEnrollment: vi.fn(),
  resolveEnrollmentTarget: vi.fn(),
}));

vi.mock("../../notifications/AppBadgeSync", () => ({
  AppBadgeSync: () => null,
}));

vi.mock("../../notifications/expo-push-module", () => ({
  getPushNotificationsModule: () => ({
    addTokenListener: vi.fn(() => () => {}),
    getPermission: vi.fn(async () => "denied"),
    projectId: "proj_expo",
  }),
}));

vi.mock("../../notifications/push-controller", () => ({
  getPushRegistrationController: () => ({
    handleTokenRolled: vi.fn(),
    reconcileRemovedProfiles: vi.fn(async () => undefined),
    refreshPermission: vi.fn(async () => "denied"),
    setEnabled: vi.fn(),
    sync: vi.fn(),
  }),
  getPushStore: () => ({
    hasPrompted: vi.fn(() => true),
    markPrompted: vi.fn(),
  }),
  usePushStoreSnapshot: () => ({
    enabledProfileIds: [],
    prompted: true,
    registrations: {},
  }),
}));

vi.mock("../../notifications/thread-probe", () => ({
  probeThreadOnServer: vi.fn(),
}));

vi.mock("@/notifications", () => ({
  usePushRegistration: () => ({
    available: true,
    enabled: false,
    permission: mocks.pushPermission,
    syncing: false,
    statusText: "Permission denied",
    setEnabled: mocks.pushSetEnabled,
  }),
}));

vi.mock("./GroupedScreen", () => ({
  GroupedScreen: ({ children }: { children?: unknown }) => children,
}));

vi.mock("./PrivacyPolicyRow", () => ({ PrivacyPolicyRow: () => null }));

vi.mock("./settings-badges", () => ({
  useBadgeColors: () => ({ blue: "#0a84ff", gray: "#8e8e93" }),
}));

vi.mock("./SettingsRows", () => ({
  SettingsHint: "SettingsHint",
  SettingsSection: ({ children }: { children?: unknown }) => children,
  SettingsSwitchRow: "MockSettingsSwitchRow",
}));

vi.mock("./useServerProbeAction", () => ({
  defaultServerLabel: () => "Server",
  useServerProbeAction: () => ({
    submit: { phase: "idle" },
    resetFailure: vi.fn(),
    submitServer: vi.fn(),
  }),
}));

vi.mock("../connect/AccountServersList", () => ({
  AccountServersList: () => null,
}));

vi.mock("../connect/ConnectScanner", () => ({
  ConnectScanner: () => null,
}));

type CollectedElement = ReactElement<Record<string, unknown>>;

function collectElements(
  node: unknown,
  out: CollectedElement[] = [],
): CollectedElement[] {
  if (!node || typeof node !== "object") return out;

  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, out);

    return out;
  }

  const el = node as CollectedElement;

  if (typeof el.type === "function") {
    collectElements((el.type as (p: unknown) => unknown)(el.props), out);
  } else if (el.type) {
    out.push(el);
  }

  if (el.props?.children) {
    collectElements(el.props.children, out);
  }

  return out;
}

describe("ENG-10 mobile modal Cancel, single-Cancel prompt, and denied-push Open Settings", () => {
  it("ActionSheet honors cancelLabel on iOS and hides Cancel when cancelLabel=null", async () => {
    process.env.EXPO_OS = "ios";
    mocks.captureActionSheetProps = null;
    vi.resetModules();
    const { ActionSheet } = await import("../../ui/ActionSheet");

    const withLabel = collectElements(
      ActionSheet({
        presentation: "prompt",
        controller: { present: vi.fn(), dismiss: vi.fn() } as never,
        cancelLabel: "Not now",
        actions: [{ key: "enable", label: "Turn on", onPress: vi.fn() }],
      }),
    );

    const cancelBtn = withLabel.find(
      (el) => el.props?.testID === "action-sheet-cancel",
    );

    expect(cancelBtn).toBeDefined();

    const withoutLabel = collectElements(
      ActionSheet({
        presentation: "prompt",
        controller: { present: vi.fn(), dismiss: vi.fn() } as never,
        cancelLabel: null,
        actions: [{ key: "enable", label: "Turn on", onPress: vi.fn() }],
      }),
    );

    expect(
      withoutLabel.find((el) => el.props?.testID === "action-sheet-cancel"),
    ).toBeUndefined();
  });

  it("PushNotificationsHost passes a single dismiss button ('Not now') with no duplicate Cancel", async () => {
    process.env.EXPO_OS = "ios";
    const capturedSheets: Array<Record<string, unknown>> = [];
    mocks.captureActionSheetProps = capturedSheets;

    const { PushNotificationsHost } =
      await import("../../notifications/PushNotificationsHost");

    collectElements(PushNotificationsHost());
    mocks.captureActionSheetProps = null;

    expect(capturedSheets).toHaveLength(1);
    expect(capturedSheets[0]?.cancelLabel).toBe("Not now");
    const actions = capturedSheets[0]?.actions as Array<{ key: string }>;
    expect(actions.map((a) => a.key)).toEqual(["enable"]);
  });

  it("NotificationsSettingsScreen offers 'Open Settings' calling Linking.openSettings() when push permission is denied", async () => {
    process.env.EXPO_OS = "ios";
    mocks.pushPermission = "denied";
    mocks.openSettings.mockClear();
    const capturedSheets: Array<Record<string, unknown>> = [];
    mocks.captureActionSheetProps = capturedSheets;

    const { NotificationsSettingsScreen } =
      await import("./NotificationsSettingsScreen");

    collectElements(NotificationsSettingsScreen());
    mocks.captureActionSheetProps = null;

    expect(capturedSheets.length).toBeGreaterThanOrEqual(1);

    const actions = capturedSheets[0]?.actions as Array<{
      key: string;
      label: string;
      onPress: () => void;
    }>;

    expect(actions).toEqual([
      expect.objectContaining({
        key: "open-settings",
        label: "Open Settings",
      }),
    ]);

    actions[0]?.onPress();
    expect(mocks.openSettings).toHaveBeenCalledOnce();
  });

  it("AddServerScreen and ConnectEnrollScreen guard iOS Cancel toolbar button with router.canGoBack()", async () => {
    process.env.EXPO_OS = "ios";
    mocks.captureActionSheetProps = null;
    const { AddServerScreen } = await import("./AddServerScreen");

    const { ConnectEnrollScreen } =
      await import("../connect/ConnectEnrollScreen");

    mocks.canGoBack = true;
    expect(
      collectElements(AddServerScreen()).some(
        (el) =>
          el.type === "MockToolbarButton" &&
          el.props?.accessibilityLabel === "Cancel",
      ),
    ).toBe(true);
    expect(
      collectElements(ConnectEnrollScreen()).some(
        (el) =>
          el.type === "MockToolbarButton" &&
          el.props?.accessibilityLabel === "Cancel",
      ),
    ).toBe(true);

    mocks.canGoBack = false;
    expect(
      collectElements(AddServerScreen()).some(
        (el) =>
          el.type === "MockToolbarButton" &&
          el.props?.accessibilityLabel === "Cancel",
      ),
    ).toBe(false);
    expect(
      collectElements(ConnectEnrollScreen()).some(
        (el) =>
          el.type === "MockToolbarButton" &&
          el.props?.accessibilityLabel === "Cancel",
      ),
    ).toBe(false);

    const savedProfiles = mocks.profiles;

    try {
      mocks.profiles = [];
      mocks.canGoBack = true;
      expect(
        collectElements(AddServerScreen()).some(
          (el) =>
            el.type === "MockToolbarButton" &&
            el.props?.accessibilityLabel === "Cancel",
        ),
      ).toBe(false);
    } finally {
      mocks.profiles = savedProfiles;
    }
  });
});

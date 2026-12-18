import { isValidElement, type ReactElement } from "react";
import type {
  AccountServerWithUrl,
  MobileAccountSession,
} from "@omnyo/connect-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;

  return {
    canGoBack: true,
    push: vi.fn(),
    replace: vi.fn(),
    dismissTo: vi.fn(),
    dismissAll: vi.fn(),
    routes: [{ name: "welcome" }] as Array<{ name: string }>,
    profiles: [] as Array<Record<string, unknown>>,
    addProfile: vi.fn(),
    setActiveProfile: vi.fn(async () => {}),
    signInConnectAccount: vi.fn(),
    signOutConnectAccount: vi.fn(),
    listAccountServersForSession: vi.fn(),
    setPhase: vi.fn(),
  };
});

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();

  return {
    ...react,
    useState: (initial: unknown) => [
      typeof initial === "function" ? (initial as () => unknown)() : initial,
      mocks.setPhase,
    ],
  };
});

vi.mock("@omnyo/connect-client", () => ({
  listAccountServersForSession: mocks.listAccountServersForSession,
}));

vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { omnyoMobileVariant: "public" } } },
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
    useNavigation: () => ({ getState: () => ({ routes: mocks.routes }) }),
    useRouter: () => ({
      canGoBack: () => mocks.canGoBack,
      push: mocks.push,
      replace: mocks.replace,
      dismissTo: mocks.dismissTo,
      dismissAll: mocks.dismissAll,
    }),
  };
});

vi.mock("react-native", () => ({
  Image: "MockImage",
  ScrollView: "MockScrollView",
  View: "View",
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock("../../../assets/splash-logo.png", () => ({ default: "logo" }));

vi.mock("../../../assets/splash-logo-dark.png", () => ({
  default: "logo-dark",
}));

vi.mock("../../../assets/splash-logo-dev.png", () => ({ default: "logo-dev" }));

vi.mock("@/app-shell", () => ({
  useProfiles: () => ({
    profiles: mocks.profiles,
    addProfile: mocks.addProfile,
    setActiveProfile: mocks.setActiveProfile,
    signInConnectAccount: mocks.signInConnectAccount,
    signOutConnectAccount: mocks.signOutConnectAccount,
  }),
}));

vi.mock("@/data/connect", () => ({
  accountOnlyServerProfile: (srv: AccountServerWithUrl) => ({
    mode: "connect",
    label: srv.name,
    serverUrl: srv.url,
    handle: srv.handle,
  }),
  resolveDefaultConnectApexUrl: () => "https://omnyo.link",
}));

vi.mock("@/lib/haptics", () => ({ iosHaptic: vi.fn() }));

vi.mock("@/theme", () => ({
  useTheme: () => ({ mode: "light", tokens: { foreground: "#000000" } }),
}));

vi.mock("@/ui", () => ({
  Button: "MockButton",
  GroupedRow: "GroupedRow",
  Icon: "Icon",
  Spinner: "Spinner",
  Text: "MockText",
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("../settings/GroupedScreen", () => ({
  GroupedScreen: "GroupedScreen",
}));

vi.mock("../settings/PrivacyPolicyRow", () => ({
  PrivacyPolicyRow: "PrivacyPolicyRow",
}));

vi.mock("../settings/SettingsRows", () => ({
  SettingsSection: "SettingsSection",
}));

vi.mock("../settings/settings-badges", () => ({
  useBadgeColors: () => ({
    blue: "#007aff",
    gray: "#8e8e93",
    green: "#30d158",
  }),
}));

import {
  accountLabelForSession,
  resolvePostSignInOutcome,
} from "./account-sign-in";
import { WelcomeScreen } from "./WelcomeScreen";

type Element = ReactElement<Record<string, unknown>>;

function collectElements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(collectElements);

  if (!isValidElement<Record<string, unknown>>(node)) return [];

  return [node, ...collectElements(node.props.children)];
}

function makeSession(
  overrides: Partial<MobileAccountSession["user"]> = {},
): MobileAccountSession {
  return {
    sessionId: "sess_1",
    sessionToken: "tok_owner",
    expiresAt: Date.now() + 60_000,
    user: {
      id: "usr_owner",
      name: "Alex",
      email: "owner@example.com",
      githubLogin: null,
      ...overrides,
    },
  };
}

const SAWYER: AccountServerWithUrl = {
  handle: "sawyer",
  name: "Sawyer",
  url: "https://sawyer.omnyo.link",
  live: true,
};

const OTHER: AccountServerWithUrl = {
  handle: "other",
  name: "Other",
  url: "https://other.omnyo.link",
  live: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canGoBack = true;
  mocks.routes = [{ name: "welcome" }];
  mocks.profiles = [];
  mocks.addProfile.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: "prof_1",
      createdAt: 0,
      ...input,
    }),
  );
});

describe("account sign-in helpers", () => {
  it("formats account labels using GitHub login first, then email/name", () => {
    expect(accountLabelForSession(makeSession({ githubLogin: "alexb" }))).toBe(
      "@alexb",
    );
    expect(accountLabelForSession(makeSession())).toBe("owner@example.com");
    expect(
      accountLabelForSession(makeSession({ email: "", name: "Owner" })),
    ).toBe("Owner");
  });

  it("resolves post-sign-in outcomes across single, existing, multiple, empty, and reauth", () => {
    expect(
      resolvePostSignInOutcome({
        profiles: [],
        servers: [SAWYER],
        reauthProfileId: null,
        firstRun: true,
      }),
    ).toEqual({ kind: "add-and-open", server: SAWYER });

    expect(
      resolvePostSignInOutcome({
        profiles: [
          {
            id: "prof_existing",
            label: "Sawyer",
            serverUrl: "https://sawyer.omnyo.link",
            mode: "connect",
            handle: "sawyer",
            createdAt: 0,
          },
        ],
        servers: [SAWYER],
        reauthProfileId: null,
        firstRun: true,
      }),
    ).toEqual({ kind: "open-existing", profileId: "prof_existing" });

    expect(
      resolvePostSignInOutcome({
        profiles: [],
        servers: [SAWYER, OTHER],
        reauthProfileId: null,
        firstRun: true,
      }),
    ).toEqual({ kind: "choose-server" });

    expect(
      resolvePostSignInOutcome({
        profiles: [],
        servers: [],
        reauthProfileId: null,
        firstRun: true,
      }),
    ).toEqual({ kind: "choose-server" });

    expect(
      resolvePostSignInOutcome({
        profiles: [],
        servers: [SAWYER, OTHER],
        reauthProfileId: "prof_reauth",
        firstRun: false,
      }),
    ).toEqual({ kind: "open-existing", profileId: "prof_reauth" });
  });
});

describe("WelcomeScreen", () => {
  it("renders account sign-in as primary with LAN URL and pairing code secondary and never renders Cancel", () => {
    const elements = collectElements(WelcomeScreen());

    expect(elements.some((el) => el.props?.testID === "welcome-screen")).toBe(
      true,
    );

    const signIn = elements.find(
      (el) => el.props?.testID === "welcome-sign-in",
    );

    expect(signIn?.props?.children).toBe("Sign in with Omnyo account");
    expect(elements.some((el) => el.props?.testID === "welcome-lan-url")).toBe(
      true,
    );
    expect(
      elements.some((el) => el.props?.testID === "welcome-pair-code"),
    ).toBe(true);
    expect(elements.some((el) => el.type === "PrivacyPolicyRow")).toBe(true);
    expect(
      elements.some(
        (el) =>
          el.type === "MockToolbarButton" &&
          el.props?.accessibilityLabel === "Cancel",
      ),
    ).toBe(false);
  });

  it("navigates to LAN URL and pairing code screens from secondary rows", () => {
    const elements = collectElements(WelcomeScreen());

    const lanRow = elements.find(
      (el) => el.props?.testID === "welcome-lan-url",
    );

    const pairRow = elements.find(
      (el) => el.props?.testID === "welcome-pair-code",
    );

    expect(lanRow?.props?.onPress).toBeTypeOf("function");
    expect(pairRow?.props?.onPress).toBeTypeOf("function");
    (lanRow!.props.onPress as () => void)();
    (pairRow!.props.onPress as () => void)();

    expect(mocks.push).toHaveBeenNthCalledWith(1, "/settings/servers/add");
    expect(mocks.push).toHaveBeenNthCalledWith(2, { pathname: "/connect" });
  });

  it("signs in, auto-adds the single account server, and opens the shell without pairing", async () => {
    mocks.signInConnectAccount.mockResolvedValue({
      status: "signed-in",
      apexUrl: "https://omnyo.link",
      session: makeSession(),
    });
    mocks.listAccountServersForSession.mockResolvedValue([SAWYER]);

    const elements = collectElements(WelcomeScreen());

    const signIn = elements.find(
      (el) => el.props?.testID === "welcome-sign-in",
    );

    expect(signIn?.props?.onPress).toBeTypeOf("function");
    (signIn!.props.onPress as () => void)();
    await vi.waitFor(() => {
      expect(mocks.dismissTo).toHaveBeenCalledWith({ pathname: "/webview" });
    });

    expect(mocks.signInConnectAccount).toHaveBeenCalledWith(
      "https://omnyo.link",
    );
    expect(mocks.listAccountServersForSession).toHaveBeenCalledWith({
      apexUrl: "https://omnyo.link",
      sessionToken: "tok_owner",
    });
    expect(mocks.addProfile).toHaveBeenCalledWith({
      mode: "connect",
      label: "Sawyer",
      serverUrl: "https://sawyer.omnyo.link",
      handle: "sawyer",
    });
    expect(mocks.setActiveProfile).toHaveBeenCalledWith("prof_1");
  });

  it("returns to welcome cleanly when account sign-in is cancelled", async () => {
    mocks.signInConnectAccount.mockResolvedValue({ status: "cancelled" });

    const elements = collectElements(WelcomeScreen());

    const signIn = elements.find(
      (el) => el.props?.testID === "welcome-sign-in",
    );

    expect(signIn?.props?.onPress).toBeTypeOf("function");
    (signIn!.props.onPress as () => void)();
    await vi.waitFor(() => {
      expect(mocks.setPhase).toHaveBeenLastCalledWith({ kind: "welcome" });
    });

    expect(mocks.addProfile).not.toHaveBeenCalled();
    expect(mocks.dismissTo).not.toHaveBeenCalled();
  });
});

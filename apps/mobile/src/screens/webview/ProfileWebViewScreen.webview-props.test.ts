import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const capturedProps = vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;

  return {
    mode: "direct" as "direct" | "connect",
    lastWebViewProps: null as Record<string, unknown> | null,
    extra: { omnyoMobileVariant: "production", omnyoQaInspectable: false },
  };
});

vi.mock("@omnyo/client-core/mobile-bridge", () => ({
  MOBILE_BRIDGE_VERSION: 1,
  buildBridgeInjectionScript: JSON.stringify,
  parseAppPath: () => "/webview",
}));

vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1.0.0", extra: capturedProps.extra } },
}));

vi.mock("expo-application", () => ({
  nativeApplicationVersion: "1.0.0",
  nativeBuildVersion: "1",
}));

vi.mock("@react-native-cookies/cookies", () => ({ default: {} }));

vi.mock("expo-router", () => ({
  Redirect: () => null,
  useFocusEffect: () => {},
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ profileId: "p1", path: "/projects" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();

  return {
    ...react,
    useCallback: (cb: unknown) => cb,
    useEffect: () => {},
    useEffectEvent: (cb: unknown) => cb,
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => [
      typeof initial === "function" ? (initial as () => unknown)() : initial,
      vi.fn(),
    ],
  };
});

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
  BackHandler: { addEventListener: () => ({ remove: vi.fn() }) },
  Linking: { openURL: vi.fn() },
  Platform: { OS: "ios" },
  View: "View",
  useWindowDimensions: () => ({ fontScale: 1.941 }),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock("./WebViewKeyboardFrame", () => ({
  WebViewKeyboardFrame: ({ children }: { children?: unknown }) => children,
}));

vi.mock("react-native-webview", () => ({
  WebView: "MockWebView",
}));

vi.mock("@/app-shell", () => ({
  revealApp: vi.fn(),
  useProfiles: () => ({
    profiles: [
      {
        id: "p1",
        label: "Local",
        mode: capturedProps.mode,
        serverUrl: "https://omnyo.example.test",
      },
    ],
    activeProfile: {
      id: "p1",
      label: "Local",
      mode: capturedProps.mode,
      serverUrl: "https://omnyo.example.test",
    },
    connection: null,
  }),
}));

vi.mock("@/lib/native/read-grant", () => ({
  nativeReadGrantRequest: vi.fn(async () => null),
  clearNativeReadGrant: vi.fn(async () => {}),
  subscribeNativeReadGrantRevocation: vi.fn(() => () => {}),
}));

vi.mock("@/lib/native", () => ({
  nativeSessionCache: { read: vi.fn(), write: vi.fn() },
}));

vi.mock("@/lib/shell", () => ({
  SHELL_ORIGIN_WHITELIST: ["https://*"],
  buildShellUrl: () => "https://omnyo.example.test/projects",
  clearWebsiteData: vi.fn(async () => {}),
  decideShellNavigation: () => "load",
  isRedundantLoadingOpen: () => false,
  joinInjectedScripts: (scripts: readonly (string | null)[]) =>
    scripts.join("\n"),
  resolveShellLoadPath: () => "/projects",
  resolveShellOpen: () => ({ kind: "profile" }),
  resolveShellScreenState: () => ({ kind: "ready", serverErrorStatus: null }),
  revealsShellFailure: () => false,
  shellPathFromUrl: () => "/projects",
  shouldReloadForSession: () => false,
  subscribeToShellCommands: () => () => {},
}));

vi.mock("@/screens/shell/hrefs", () => ({
  connectEnrollHref: () => "/connect",
  firstParam: (v: unknown) => (Array.isArray(v) ? v[0] : v) ?? null,
  settingsSectionHref: () => "/settings/device",
}));

vi.mock("@/theme", () => ({
  useTheme: () => ({
    tokens: { background: "#0f1116" },
  }),
}));

vi.mock("@/ui", () => ({
  Button: "Button",
  EmptyStatePanel: "EmptyStatePanel",
  Spinner: "Spinner",
  Text: "Text",
  toast: { error: vi.fn(), message: vi.fn() },
}));

vi.mock("./useShellBridge", () => ({
  useShellBridge: () => ({
    handshake: { version: 1, capabilities: [] },
    injectScript: "",
    onMessage: vi.fn(),
    sendNavigation: vi.fn(),
  }),
}));

import { ProfileWebViewScreen } from "./ProfileWebViewScreen";

function collectElements(
  node: unknown,
  out: ReactElement[] = [],
): ReactElement[] {
  if (!node || typeof node !== "object") return out;

  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, out);

    return out;
  }

  const el = node as ReactElement & { props?: { children?: unknown } };

  if (typeof el.type === "function") {
    try {
      const rendered = (el.type as (p: unknown) => unknown)(el.props);
      collectElements(rendered, out);
    } catch {
      void 0;
    }
  } else if (el.type) {
    out.push(el);
  }

  if (el.props?.children) {
    collectElements(el.props.children, out);
  }

  return out;
}

describe("ProfileWebViewScreen ShellWebView native props (ENG-06)", () => {
  it.each([
    ["connect", true],
    ["direct", false],
  ] as const)(
    "advertises the local read grant for a %s profile",
    (mode, expected) => {
      capturedProps.mode = mode;

      try {
        const view = collectElements(ProfileWebViewScreen({ tab: null })).find(
          (el) => el.type === "MockWebView",
        );

        const script = (
          view?.props as { injectedJavaScriptBeforeContentLoaded?: string }
        )?.injectedJavaScriptBeforeContentLoaded;

        expect(script).toContain('"read-replica-scope"');
        expect(script?.includes('"read-replica-grant"')).toBe(expected);
      } finally {
        capturedProps.mode = "direct";
      }
    },
  );

  it("sets decelerationRate='normal', transparent WebView style, and opaque containerStyle", () => {
    const tree = ProfileWebViewScreen({ tab: null });
    const elements = collectElements(tree);
    const webView = elements.find((el) => el.type === "MockWebView");
    expect(webView).toBeDefined();

    capturedProps.lastWebViewProps = webView!.props as Record<string, unknown>;
    expect(capturedProps.lastWebViewProps.decelerationRate).toBe("normal");
    expect(
      capturedProps.lastWebViewProps.injectedJavaScriptBeforeContentLoaded,
    ).toContain('"fontScale":1.941');
    expect(capturedProps.lastWebViewProps.style).toEqual({
      backgroundColor: "transparent",
    });
    expect(capturedProps.lastWebViewProps.containerStyle).toEqual({
      backgroundColor: "#0f1116",
    });
  });
});

it("enables WebView inspection only for explicitly flagged private QA builds", () => {
  const inspectable = () => {
    const view = collectElements(ProfileWebViewScreen({ tab: null })).find(
      (el) => el.type === "MockWebView",
    );

    if (!view) throw new Error("Expected the native WebView");

    return (view.props as { webviewDebuggingEnabled?: boolean })
      .webviewDebuggingEnabled;
  };

  (globalThis as Record<string, unknown>).__DEV__ = false;
  capturedProps.extra.omnyoMobileVariant = "production";
  capturedProps.extra.omnyoQaInspectable = false;
  expect(inspectable()).toBe(false);
  capturedProps.extra.omnyoQaInspectable = true;
  expect(inspectable()).toBe(false);
  capturedProps.extra.omnyoMobileVariant = "private";
  expect(inspectable()).toBe(true);
  capturedProps.extra.omnyoQaInspectable = false;
  expect(inspectable()).toBe(false);
  capturedProps.extra.omnyoMobileVariant = "production";
  (globalThis as Record<string, unknown>).__DEV__ = true;
});

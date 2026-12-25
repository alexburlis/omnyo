import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { NativeShellApi } from "@omnyo/client-core/mobile-bridge";
import { createProfileClientRegistry } from "@/lib/sdk";
import { createFakeSocketFactory } from "../../../test/helpers/fake-socket";
import {
  CONNECT_PROFILE,
  DIRECT_PROFILE,
  okJsonResponse,
} from "../../../test/helpers/mobile-kit";

const capturedProps = vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;

  return {
    connection: null as {
      profile: typeof CONNECT_PROFILE | typeof DIRECT_PROFILE;
      client: unknown;
      session: { status: string };
    } | null,
    lastWebViewProps: null as Record<string, unknown> | null,
    isFocused: true,
    loadKind: "loading" as "loading" | "ready",
    captureEffects: false,
    effects: [] as Array<() => void | (() => void)>,
    keyboardListeners: new Map<
      string,
      Array<(event: { height: number; duration: number }) => void>
    >(),
  };
});

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardEvents: {
    addListener: (
      name: string,
      cb: (event: { height: number; duration: number }) => void,
    ) => {
      const list = capturedProps.keyboardListeners.get(name) ?? [];
      list.push(cb);
      capturedProps.keyboardListeners.set(name, list);

      return {
        remove: () => {
          const current = capturedProps.keyboardListeners.get(name) ?? [];
          capturedProps.keyboardListeners.set(
            name,
            current.filter((item) => item !== cb),
          );
        },
      };
    },
  },
}));

vi.mock("expo-file-system", () => ({}));

vi.mock("expo", () => ({}));

vi.mock("@/lib/haptics", () => ({}));

vi.mock("@/notifications/AppBadgeSync", () => ({}));

vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1.0.0" } },
}));

vi.mock("expo-application", () => ({
  nativeApplicationVersion: "1.0.0",
  nativeBuildVersion: "1",
}));

vi.mock("@react-native-cookies/cookies", () => ({ default: {} }));

vi.mock("expo-router", () => ({
  Redirect: () => null,
  useFocusEffect: () => {},
  useIsFocused: () => capturedProps.isFocused,
  useLocalSearchParams: () => ({ profileId: "p1", path: "/projects" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();

  return {
    ...react,
    useCallback: (cb: unknown) => cb,
    useEffect: (effect: () => void | (() => void)) => {
      if (capturedProps.captureEffects) capturedProps.effects.push(effect);
    },
    useEffectEvent: (cb: unknown) => cb,
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => {
      const value =
        typeof initial === "function" ? (initial as () => unknown)() : initial;

      if (
        capturedProps.loadKind === "ready" &&
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        (value as { kind: string }).kind === "loading"
      ) {
        return [{ kind: "ready" }, vi.fn()];
      }

      return [value, vi.fn()];
    },
  };
});

const mockPlatform = vi.hoisted(() => ({ OS: "ios" as "ios" | "android" }));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
  BackHandler: { addEventListener: () => ({ remove: vi.fn() }) },
  Linking: { openURL: vi.fn() },
  Platform: mockPlatform,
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
  useProfiles: () => {
    const activeProfile = capturedProps.connection?.profile ?? DIRECT_PROFILE;

    return {
      profiles: [activeProfile],
      activeProfile,
      connection: capturedProps.connection,
      signInConnectAccount: vi.fn(),
    };
  },
}));

vi.mock("@/lib/native", () => ({
  nativeCookieManager: { clearAll: vi.fn(async () => true) },
  nativeSessionCache: { read: vi.fn(), write: vi.fn() },
}));

vi.mock("@/lib/shell", async () => ({
  ...(await import("@/lib/shell/shell-url")),
  ...(await import("@/lib/shell/shell-zoom")),
  SHELL_ORIGIN_WHITELIST: ["https://*"],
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
  it("sets decelerationRate='normal' on iOS, transparent WebView style, and opaque containerStyle", () => {
    mockPlatform.OS = "ios";
    const tree = ProfileWebViewScreen({ tab: null });
    const elements = collectElements(tree);
    const webView = elements.find((el) => el.type === "MockWebView");
    expect(webView).toBeDefined();

    capturedProps.lastWebViewProps = webView!.props as Record<string, unknown>;
    expect(capturedProps.lastWebViewProps.decelerationRate).toBe("normal");
    expect(
      capturedProps.lastWebViewProps.injectedJavaScriptBeforeContentLoaded,
    ).toContain('"fontScale":1.941');
    expect(
      capturedProps.lastWebViewProps.injectedJavaScriptBeforeContentLoaded,
    ).toContain("__omnyoDisableZoomInstalled");
    expect(capturedProps.lastWebViewProps.setBuiltInZoomControls).toBe(false);
    expect(capturedProps.lastWebViewProps.setDisplayZoomControls).toBe(false);
    expect(capturedProps.lastWebViewProps.style).toEqual({
      backgroundColor: "transparent",
    });
    expect(capturedProps.lastWebViewProps.containerStyle).toEqual({
      backgroundColor: "#0f1116",
    });
  });

  it("omits string decelerationRate on Android so Fabric RNCWebViewManagerDelegate does not throw ClassCastException", () => {
    mockPlatform.OS = "android";
    const tree = ProfileWebViewScreen({ tab: null });
    const elements = collectElements(tree);
    const webView = elements.find((el) => el.type === "MockWebView");
    expect(webView).toBeDefined();
    expect(
      (webView!.props as Record<string, unknown>).decelerationRate,
    ).toBeUndefined();
  });

  it("advertises keyboard capability and forwards native keyboard lifecycle events when ready and focused", () => {
    mockPlatform.OS = "ios";
    capturedProps.isFocused = true;
    capturedProps.loadKind = "ready";
    capturedProps.captureEffects = true;
    capturedProps.effects = [];
    capturedProps.keyboardListeners.clear();

    const cleanups: Array<() => void> = [];

    try {
      const elements = collectElements(ProfileWebViewScreen({ tab: null }));
      const webView = elements.find((el) => el.type === "MockWebView");
      expect(webView).toBeDefined();

      const props = webView!.props as {
        ref: { current: { injectJavaScript(script: string): void } };
        injectedJavaScriptBeforeContentLoaded: string;
      };

      expect(props.injectedJavaScriptBeforeContentLoaded).toContain(
        '"keyboard"',
      );

      const injected: string[] = [];
      props.ref.current = {
        injectJavaScript: (script) => {
          injected.push(script);
        },
      };

      for (const effect of capturedProps.effects) {
        const cleanup = effect();

        if (typeof cleanup === "function") cleanups.push(cleanup);
      }

      const emit = (name: string, height: number, duration: number) => {
        for (const listener of capturedProps.keyboardListeners.get(name) ??
          []) {
          listener({ height, duration });
        }
      };

      emit("keyboardWillShow", 302.4, 250.2);
      emit("keyboardDidShow", 302.4, 0);
      emit("keyboardWillHide", 0, 220.4);
      emit("keyboardDidHide", 0, 0);

      expect(injected).toHaveLength(4);
      expect(injected[0]).toContain(
        '"type":"keyboard","phase":"will-show","height":302,"durationMs":250',
      );
      expect(injected[1]).toContain(
        '"type":"keyboard","phase":"did-show","height":302,"durationMs":0',
      );
      expect(injected[2]).toContain(
        '"type":"keyboard","phase":"will-hide","height":0,"durationMs":220',
      );
      expect(injected[3]).toContain(
        '"type":"keyboard","phase":"did-hide","height":0,"durationMs":0',
      );

      for (const cleanup of cleanups.splice(0)) cleanup();

      capturedProps.isFocused = false;
      capturedProps.effects = [];

      const unfocusedElements = collectElements(
        ProfileWebViewScreen({ tab: null }),
      );

      const unfocusedWebView = unfocusedElements.find(
        (el) => el.type === "MockWebView",
      );

      const unfocusedProps = unfocusedWebView!.props as {
        ref: { current: { injectJavaScript(script: string): void } };
      };

      const unfocusedInjected: string[] = [];
      unfocusedProps.ref.current = {
        injectJavaScript: (script) => {
          unfocusedInjected.push(script);
        },
      };

      for (const effect of capturedProps.effects) {
        const cleanup = effect();

        if (typeof cleanup === "function") cleanups.push(cleanup);
      }

      emit("keyboardWillShow", 302, 250);
      expect(unfocusedInjected).toHaveLength(0);
    } finally {
      for (const cleanup of cleanups) cleanup();
      capturedProps.captureEffects = false;
      capturedProps.effects = [];
      capturedProps.isFocused = true;
      capturedProps.loadKind = "loading";
      capturedProps.keyboardListeners.clear();
    }
  });
});

function openWebView() {
  const elements = collectElements(ProfileWebViewScreen({ tab: null }));
  const view = elements.find((el) => el.type === "MockWebView");

  const props = view?.props as {
    ref: { current: { injectJavaScript(script: string): void } };
    sharedCookiesEnabled: boolean;
    injectedJavaScriptBeforeContentLoaded: string;
    source: { uri: string };
    onMessage(event: { nativeEvent: { data: string; url: string } }): void;
  };

  expect(props.sharedCookiesEnabled).toBe(true);

  const page = {
    ReactNativeWebView: {
      postMessage(data: string) {
        props.onMessage({ nativeEvent: { data, url: props.source.uri } });
      },
    },
    omnyo: {} as { native: NativeShellApi },
  };

  const injectJavaScript = (script: string) =>
    new Function("window", script)(page);

  props.ref.current = { injectJavaScript };
  injectJavaScript(props.injectedJavaScriptBeforeContentLoaded);
  expect(page.omnyo.native.capabilities).toContain("bot-access");

  if (capturedProps.connection?.profile.mode === "connect") {
    expect(page.omnyo.native.capabilities).toContain("connect-sign-in");
  } else {
    expect(page.omnyo.native.capabilities).not.toContain("connect-sign-in");
  }

  return (id: string) => page.omnyo.native.request("bot-access", { id });
}

it.each([DIRECT_PROFILE, CONNECT_PROFILE])(
  "rechecks the same $mode review session via the native cookie jar on reload",
  async (profile) => {
    const id = "b9ac8391-896f-4663-878a-57505c930452";

    const current = {
      id,
      tier: "review",
      device: "Phone",
      expiresAt: Date.now() + 60_000,
    };

    const state = {
      account: "Owner",
      installation: "Home",
      adminRoute: null,
      status: "confirmed",
      current,
      requests: [],
      sessions: [],
    };

    const request = vi.fn<typeof fetch>(async () => okJsonResponse(state));

    const registry = createProfileClientRegistry({
      sdk: {
        fetch: request,
        realtime: {
          socketFactory: createFakeSocketFactory(),
          onInvalidMessage: () => {},
        },
      },
    });

    const client = registry.getClientForProfile({
      ...profile,
      ...(profile.mode === "direct" ? { localAuthToken: "fixture" } : {}),
    });

    capturedProps.connection = {
      profile,
      client,
      session: { status: "authenticated" },
    };

    try {
      const verify = openWebView();
      await expect(verify(id)).resolves.toEqual({ verified: true });
      await expect(
        verify("d8befc1f-6ba6-489a-9b90-a304d8dfe5a9"),
      ).resolves.toEqual({ verified: false });
      current.tier = "admin";
      await expect(verify(id)).resolves.toEqual({ verified: false });
      current.tier = "review";
      current.expiresAt = Date.now();
      await expect(verify(id)).resolves.toEqual({ verified: false });
      current.expiresAt += 60_000;
      state.status = "revoked";
      const reloaded = openWebView();
      await expect(reloaded(id)).resolves.toEqual({ verified: false });
      request.mockResolvedValueOnce(new Response(null, { status: 401 }));
      await expect(reloaded(id)).resolves.toEqual({ verified: false });

      expect(request).toHaveBeenCalledTimes(6);

      for (const [url, init] of request.mock.calls) {
        expect(url).toBe(`${profile.serverUrl}/api/v1/system/bot-access`);
        expect(init).toMatchObject({
          credentials: "include",
          method: "POST",
          body: '{"action":"status"}',
        });
        expect(init?.headers).toEqual({
          "content-type": "application/json",
          origin: profile.serverUrl,
          "x-omnyo-app-surface": "mobile",
        });
      }
    } finally {
      capturedProps.connection = null;
      registry.disposeAll();
    }
  },
);

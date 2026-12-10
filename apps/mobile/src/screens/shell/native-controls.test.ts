import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  version: 26,
  kind: "connecting" as "connecting" | "reconnecting",
  layout: [] as Array<[string, unknown]>,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
  useEffect: () => {},
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
}));

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Platform: {
    get Version() {
      return mocks.version;
    },
  },
  Pressable: "Pressable",
  View: "View",
  ScrollView: "ScrollView",
  StyleSheet: { hairlineWidth: 1 },
  Easing: { bezier: () => "ease-out" },
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));

vi.mock("react-native-reanimated", () => {
  const chain = {
    mass: (value: number) => {
      mocks.layout.push(["mass", value]);

      return chain;
    },
    stiffness: (value: number) => {
      mocks.layout.push(["stiffness", value]);

      return chain;
    },
    damping: (value: number) => {
      mocks.layout.push(["damping", value]);

      return chain;
    },
    reduceMotion: (value: string) => {
      mocks.layout.push(["reduceMotion", value]);

      return chain;
    },
  };

  return {
    default: { View: "AnimatedView" },
    LayoutAnimationConfig: "LayoutAnimationConfig",
    LinearTransition: {
      springify: () => {
        mocks.layout.push(["springify", true]);

        return chain;
      },
    },
    ReduceMotion: { System: "system" },
    FadeInUp: { duration: (value: number) => ({ entering: value }) },
    FadeOutUp: { duration: (value: number) => ({ exiting: value }) },
  };
});

vi.mock("expo-router", () => ({
  Stack: Object.assign(() => null, { Screen: "Screen" }),
  ThemeProvider: "NavigationThemeProvider",
  DarkTheme: { colors: {} },
  DefaultTheme: { colors: {} },
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/theme", () => ({
  useTheme: () => ({
    mode: "light",
    tokens: {
      background: "#ffffff",
      foreground: "#000000",
      primary: "#007aff",
      warningText: "#664400",
    },
  }),
}));

vi.mock("@/app-shell", () => ({
  useConnectionBanner: () => mocks.kind,
  useProfiles: () => ({
    activeProfile: { label: "My server", mode: "direct" },
  }),
}));

vi.mock("@/lib/haptics", () => ({ haptic: vi.fn() }));

vi.mock("@/ui", async () => ({
  ...(await import("../../ui/motion")),
  Icon: "Icon",
  Spinner: "Spinner",
  Text: "Text",
}));

type Element = ReactElement<Record<string, unknown>>;

function collect(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(collect);

  if (!isValidElement<Record<string, unknown>>(node)) return [];

  const rendered =
    typeof node.type === "function"
      ? (node.type as (props: unknown) => unknown)(node.props)
      : null;

  return [node, ...collect(rendered), ...collect(node.props.children)];
}

beforeEach(() => {
  mocks.layout = [];
});

describe("native shell controls", () => {
  it.each([
    ["ios", 26],
    ["ios", 18],
    ["android", 26],
  ] as const)(
    "%s %i uses its system header contract",
    async (platform, version) => {
      process.env.EXPO_OS = platform;
      mocks.version = version;
      vi.resetModules();
      const { RootNavigator } = await import("./RootNavigator");
      const elements = collect(RootNavigator());

      const stack = elements.find(
        (element) => element.props.screenOptions !== undefined,
      );

      const options = stack?.props.screenOptions;
      expect(options).toMatchObject(
        platform === "ios"
          ? { headerTransparent: true }
          : { headerStyle: { backgroundColor: "#ffffff" } },
      );

      if (platform === "ios" && version < 26)
        expect(options).toHaveProperty(
          "headerBlurEffect",
          "systemChromeMaterial",
        );
      else expect(options).not.toHaveProperty("headerBlurEffect");

      for (const property of [
        "headerBackground",
        "headerLargeStyle",
        "scrollEdgeEffects",
      ])
        expect(options).not.toHaveProperty(property);

      const list = elements.find(
        (element) => element.props.name === "settings/device",
      );

      expect(list?.props.options).toMatchObject({
        headerLargeTitleEnabled: true,
      });
      expect(list?.props.options).not.toHaveProperty("headerBlurEffect");
      expect(
        elements.some(
          (element) => element.props.name === "settings/appearance",
        ),
      ).toBe(false);
    },
  );

  it("connecting uses an activity indicator and the reduced-motion spring while fade timing stays fixed", async () => {
    mocks.kind = "connecting";
    const { ConnectionBanner } = await import("./ConnectionBanner");
    const elements = collect(ConnectionBanner());
    expect(
      elements.filter((element) => element.type === "Spinner"),
    ).toHaveLength(1);
    expect(elements.filter((element) => element.type === "Icon")).toHaveLength(
      0,
    );
    expect(
      elements.some(
        (element) => element.props.children === "Connecting to My server…",
      ),
    ).toBe(true);
    expect(mocks.layout).toEqual([
      ["springify", true],
      ["mass", 1],
      ["stiffness", 322],
      ["damping", 35.9],
      ["reduceMotion", "system"],
    ]);

    const animated = elements.find(
      (element) => element.type === "AnimatedView",
    );

    expect(animated?.props.entering).toEqual({ entering: 250 });
    expect(animated?.props.exiting).toEqual({ exiting: 150 });
    mocks.kind = "reconnecting";
    const reconnecting = collect(ConnectionBanner());
    expect(
      reconnecting.some(
        (element) =>
          element.type === "Icon" &&
          element.props.name === "ArrowReloadHorizontal",
      ),
    ).toBe(true);
  });

  it("grouped settings uses the same system-reduced spring", async () => {
    const { GroupedScreen } = await import("../settings/GroupedScreen");
    GroupedScreen({ children: "Settings" });
    expect(mocks.layout).toEqual([
      ["springify", true],
      ["mass", 1],
      ["stiffness", 322],
      ["damping", 35.9],
      ["reduceMotion", "system"],
    ]);
  });
});

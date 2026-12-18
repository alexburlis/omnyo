import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerProfile } from "@/lib/profiles";

const mocks = vi.hoisted(() => ({
  present: vi.fn(),
  dismiss: vi.fn(),
  confirm: vi.fn(),
  remove: vi.fn(async () => ({ sessionCleared: true })),
  rename: vi.fn(),
  update: vi.fn(async () => {}),
  haptic: vi.fn(),
  push: vi.fn(),
}));

const hookState = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hookState.cursor++;

    if (!(index in hookState.values)) hookState.values[index] = initial;

    const setState = (next: unknown) => {
      hookState.values[index] =
        typeof next === "function"
          ? (next as (prev: unknown) => unknown)(hookState.values[index])
          : next;
    };

    return [hookState.values[index], setState];
  },
}));

vi.mock("react-native", () => ({
  Alert: { prompt: mocks.rename },
  Linking: { openURL: vi.fn(async () => {}) },
  Pressable: "Pressable",
  View: "View",
  useWindowDimensions: () => ({ fontScale: 1 }),
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: mocks.push }),
  useNavigation: () => ({}),
}));

vi.mock("@/app-shell", () => ({
  useProfiles: () => ({
    activeProfile: { id: "server-1" },
    setActiveProfile: vi.fn(async () => {}),
    updateProfile: mocks.update,
    removeProfile: mocks.remove,
  }),
}));

vi.mock("@/data/connect", () => ({
  connectDashboardUrl: () => "https://omnyo.link",
}));

vi.mock("@/lib/haptics", () => ({ haptic: mocks.haptic, iosHaptic: vi.fn() }));

vi.mock("../shell/dismiss-to-shell", () => ({ dismissToShell: vi.fn() }));

vi.mock("@/theme", () => ({
  useTheme: () => ({
    mode: "light",
    tokens: { primary: "#007aff", mutedForeground: "#777777" },
  }),
}));

vi.mock("@/ui", () => ({
  ActionSheet: "ActionSheet",
  GroupedRow: "GroupedRow",
  Icon: "Icon",
  confirmDestructive: mocks.confirm,
  toast: { error: vi.fn(), success: vi.fn() },
  useSheet: () => ({ present: mocks.present, dismiss: mocks.dismiss }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  hookState.values = [];
  hookState.cursor = 0;

  if (process.env.EXPO_OS !== "ios") process.env.EXPO_OS = "ios";
});

vi.mock("../../ui/Icon", () => ({ Icon: "Icon", isIconName: () => false }));

vi.mock("../../ui/Text", () => ({ Text: "Text" }));

vi.mock("../../ui/ListRow", () => ({
  DisclosureChevron: "Chevron",
  SelectedCheck: "Check",
  LIST_ROW_ICON_SIZE: 20,
}));

vi.mock("../../ui/Separator", () => ({ Separator: "Separator" }));

vi.mock("@/theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: { foreground: "#000000" } }),
}));

vi.mock("@expo/ui/swift-ui", () => ({
  Host: "Host",
  Menu: "Menu",
  Button: "NativeButton",
  RNHostView: "RNHostView",
  ContextMenu: Object.assign(() => null, {
    Trigger: "ContextTrigger",
    Items: "ContextItems",
  }),
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityLabel: (value: string) => ({ accessibilityLabel: value }),
  buttonStyle: (value: string) => ({ buttonStyle: value }),
  disabled: (value: boolean) => ({ disabled: value }),
  frame: (value: unknown) => ({ frame: value }),
  tint: (value: string) => ({ tint: value }),
}));

const profile: ServerProfile = {
  id: "server-1",
  label: "My server",
  serverUrl: "https://example.test",
  createdAt: 0,
  mode: "connect",
  credential: "test-credential",
  handle: "test",
};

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

function press(element: Element | undefined) {
  expect(element).toBeDefined();
  const onPress = element?.props.onPress;
  expect(typeof onPress).toBe("function");

  if (typeof onPress === "function") onPress();
}

describe("server options platform adapters", () => {
  it("a current server row keeps VoiceOver actions without a press or long-press handler", async () => {
    const { GroupedRow } = await import("../../ui/Grouped");
    const onAccessibilityAction = vi.fn();
    const accessibilityActions = [{ name: "remove", label: "Remove" }];

    const row = GroupedRow({
      title: "My server",
      accessibilityActions,
      onAccessibilityAction,
    });

    expect(row.type).toBe("Pressable");
    expect(row.props.onPress).toBeUndefined();
    expect(row.props.onLongPress).toBeUndefined();
    expect(row.props.onAccessibilityAction).toBe(onAccessibilityAction);
    expect(row.props.accessibilityActions).toBe(accessibilityActions);
  });

  it("iOS uses the same real actions in its pull-down and context menu and confirms before removal", async () => {
    process.env.EXPO_OS = "ios";
    vi.resetModules();
    const { useServerActions } = await import("./useServerActions");

    const { ServerOptionsButton, ServerOptionsRow, ServerOptionsSheet } =
      await import("./ServerOptions.ios");

    const server = useServerActions();
    const actions = server.actionsFor(profile);

    const button = collect(
      ServerOptionsButton({
        label: profile.label,
        actions,
        onPress: vi.fn(),
        testID: "options",
      }),
    );

    const menu = button.find((element) => element.type === "Menu");
    expect(menu?.props.systemImage).toBe("info.circle");
    expect(menu?.props.modifiers).toContainEqual({
      accessibilityLabel: "Options for My server",
    });
    const buttons = button.filter((element) => element.type === "NativeButton");
    expect(buttons.map((element) => element.props.label)).toEqual([
      "Use this server",
      "Rename",
      "Sign in again",
      "Remove",
    ]);
    expect(buttons[0]?.props.modifiers).toEqual([{ disabled: true }]);
    press(buttons.find((element) => element.props.label === "Rename"));
    expect(mocks.rename).toHaveBeenCalledWith(
      "Rename server",
      undefined,
      expect.any(Array),
      "plain-text",
      profile.label,
    );
    press(buttons.find((element) => element.props.label === "Sign in again"));
    expect(mocks.push).toHaveBeenCalledWith({
      pathname: "/connect",
      params: { profileId: profile.id },
    });
    const rowActions = server.rowActions(profile);

    const row = collect(
      ServerOptionsRow({ title: profile.label, actions, ...rowActions }),
    );

    expect(rowActions.onLongPress).toBeUndefined();
    expect(row.some((element) => element.type === "ContextTrigger")).toBe(true);
    expect(
      row
        .filter((element) => element.type === "NativeButton")
        .map((element) => element.props.label),
    ).toEqual(buttons.map((element) => element.props.label));

    const remove = row.find(
      (element) =>
        element.type === "NativeButton" && element.props.label === "Remove",
    );

    expect(remove?.props.role).toBe("destructive");
    press(remove);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Remove My server?",
        actionLabel: "Remove",
      }),
    );
    mocks.confirm.mock.calls[0]?.[0].onConfirm();
    await Promise.resolve();
    expect(mocks.remove).toHaveBeenCalledWith(profile.id);
    expect(ServerOptionsSheet()).toBeNull();
    expect(mocks.present).not.toHaveBeenCalled();
  });

  it("Android keeps its sheet, row long-press and existing actions", async () => {
    process.env.EXPO_OS = "android";
    vi.resetModules();
    const { useServerActions } = await import("./useServerActions");

    const { ServerOptionsButton, ServerOptionsSheet } =
      await import("./ServerOptions");

    const server = useServerActions();
    const actions = server.actionsFor(profile);
    expect(actions.map((action) => action.key)).toEqual(["reauth", "remove"]);

    const elements = collect(
      ServerOptionsButton({
        label: profile.label,
        actions,
        onPress: () => server.openOptions(profile),
      }),
    );

    press(elements.find((element) => element.type === "Pressable"));
    expect(mocks.present).toHaveBeenCalledOnce();
    server.rowActions(profile).onLongPress?.();
    expect(mocks.present).toHaveBeenCalledTimes(2);
    expect(mocks.haptic).toHaveBeenCalledWith("impact-heavy");

    const sheet = ServerOptionsSheet({
      controller: { present: mocks.present, dismiss: mocks.dismiss } as never,
      actions,
    });

    expect(sheet.props.actions).toBe(actions);
  });

  it("tracks pending server removal and ignores duplicate remove requests", async () => {
    process.env.EXPO_OS = "ios";
    vi.resetModules();

    let resolveRemoval!: (value: { sessionCleared: boolean }) => void;
    mocks.remove.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRemoval = resolve;
        }),
    );

    const { useServerActions } = await import("./useServerActions");

    const initialServer = useServerActions();
    expect(initialServer.isPending(profile.id)).toBe(false);

    const initialRemove = initialServer
      .actionsFor(profile)
      .find((action) => action.key === "remove");

    initialRemove?.onPress();
    mocks.confirm.mock.calls[0]?.[0].onConfirm();

    expect(mocks.remove).toHaveBeenCalledTimes(1);

    hookState.cursor = 0;
    const pendingServer = useServerActions();
    expect(pendingServer.isPending(profile.id)).toBe(true);

    const pendingActions = pendingServer.actionsFor(profile);
    expect(pendingActions.every((action) => action.disabled === true)).toBe(
      true,
    );
    expect(
      pendingActions.find((action) => action.key === "remove")?.label,
    ).toBe("Removing…");

    mocks.confirm.mock.calls[0]?.[0].onConfirm();
    expect(mocks.remove).toHaveBeenCalledTimes(1);

    resolveRemoval({ sessionCleared: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    hookState.cursor = 0;
    const settledServer = useServerActions();
    expect(settledServer.isPending(profile.id)).toBe(false);
  });
});

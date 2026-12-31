// @vitest-environment jsdom

import type { GroupProps, Layout, PanelProps } from "react-resizable-panels";
import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { setCompactSidebarDrawerShowing } from "@/components/ui/sidebar-mobile-drawer-visibility";
import {
  PaneContext,
  type PaneContextValue,
  type PaneRightPanelState,
} from "@/views/thread-detail/PaneContext";
import {
  CHAT_WITH_PANEL_MIN_WIDTH_PX,
  SecondaryPanelLayout,
  type SecondaryPanelRenderArgs,
} from "./SecondaryPanelLayout";

const jotaiState = vi.hoisted(() => ({
  persistedWidthPercent: 40,
}));

function layout(main: number, secondary: number): Layout {
  return {
    "test-main-panel": main,
    "thread-detail-secondary-panel": secondary,
  };
}

const panelGroupState = vi.hoisted(() => ({
  getLayout: vi.fn(() => layout(60, 40)),
  setLayout: vi.fn((layout: Layout) => layout),
}));

vi.mock("@/lib/browser-view-bounds-sync", () => ({
  dispatchBrowserViewBoundsSync: vi.fn(),
}));

vi.mock("jotai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("jotai")>()),
  useAtomValue: () => jotaiState.persistedWidthPercent,
}));

vi.mock("react-resizable-panels", async () => {
  const React = await import("react");

  function Group({
    children,
    groupRef,
    ...props
  }: GroupProps & { "data-split-resize-grid-root"?: string }) {
    React.useImperativeHandle(groupRef, () => panelGroupState, []);

    return (
      <div
        data-testid="panel-group"
        data-split-resize-grid-root={props["data-split-resize-grid-root"]}
      >
        {children}
      </div>
    );
  }

  const Panel = ({ children, defaultSize, id, minSize }: PanelProps) => (
    <div
      data-testid="main-panel"
      id={String(id)}
      data-default-size={defaultSize}
      data-min-size={minSize}
    >
      {children}
    </div>
  );

  return { Panel, Group };
});

const shelfMockState = vi.hoisted(() => ({
  onDragOpenStart: undefined as (() => void) | undefined,
}));

vi.mock("./CompactSecondaryPanelShelf", async () => {
  const React = await import("react");

  const CompactSecondaryPanelShelf = ({
    children,
    onDragOpenStart,
    open,
  }: {
    children?: ReactNode;
    onDragOpenStart?: () => void;
    open: boolean;
  }) => {
    shelfMockState.onDragOpenStart = onDragOpenStart;

    return React.createElement(
      "div",
      {
        "data-open": String(open),
        "data-testid": "responsive-drawer-shell",
      },
      children,
    );
  };

  return { CompactSecondaryPanelShelf };
});

interface QueuedAnimationFrames {
  cancelAnimationFrame: ReturnType<typeof vi.spyOn>;
  flushAll: () => void;
  requestAnimationFrame: ReturnType<typeof vi.spyOn>;
  size: () => number;
}

interface SplitPaneArgs {
  isFocused: boolean;
  isSplitPane?: boolean;
  reportRightPanel?: (state: PaneRightPanelState | null) => void;
}

interface RenderLayoutArgs {
  collapseActive?: boolean;
  isCompactViewport: boolean;
  mainHeader?: ReactNode;
  onClose?: () => void;
  onPreloadPanel?: () => void;
  onToggle?: () => void;
  reportToPane?: boolean;
  splitPane?: SplitPaneArgs;
  open: boolean;
  panelGroupKey?: string;
  renderPanel: (args: SecondaryPanelRenderArgs) => ReactNode;
  resetKey: string;
}

const noop = () => {};

function withSplitPane(
  children: ReactNode,
  splitPane: SplitPaneArgs | undefined,
): ReactNode {
  if (splitPane === undefined) {
    return children;
  }

  const isSplitPane = splitPane.isSplitPane ?? true;

  const value: PaneContextValue = {
    paneId: "pane-test",
    isFocused: splitPane.isFocused,
    isSplitPane,
    reportRightPanel: splitPane.reportRightPanel,
    onRequestClose: noop,
    isMaximized: false,
    onToggleMaximize: noop,
    isBoundedPane: isSplitPane,
    isTopRow: true,
    ownsWindowTopLeft: true,
    navigateInPane: noop,
  };

  return <PaneContext.Provider value={value}>{children}</PaneContext.Provider>;
}

function renderLayout(args: RenderLayoutArgs) {
  let renderArgs = args;

  const renderContent = () =>
    withSplitPane(
      <CompactViewportOverrideProvider
        isCompactViewport={renderArgs.isCompactViewport}
      >
        <SecondaryPanelLayout
          open={renderArgs.open}
          onToggle={renderArgs.onToggle ?? noop}
          onClose={renderArgs.onClose ?? noop}
          onPreloadPanel={renderArgs.onPreloadPanel}
          panelGroupKey={renderArgs.panelGroupKey}
          widthThreadId={renderArgs.resetKey}
          resetKey={renderArgs.resetKey}
          reportToPane={renderArgs.reportToPane}
          drawerLabel="Details"
          drawerFallback={<div data-testid="drawer-fallback" />}
          mainPanelId="test-main-panel"
          mainHeader={renderArgs.mainHeader}
          main={<main data-testid="main-content" />}
          collapse={
            renderArgs.collapseActive === undefined
              ? undefined
              : { active: renderArgs.collapseActive, onToggle: noop }
          }
          renderPanel={renderArgs.renderPanel}
        />
      </CompactViewportOverrideProvider>,
      renderArgs.splitPane,
    );

  const view = render(renderContent());

  return {
    ...view,
    rerenderWith(nextArgs: Partial<RenderLayoutArgs>) {
      renderArgs = { ...renderArgs, ...nextArgs };
      view.rerender(renderContent());
    },
  };
}

function createPanelRenderer(order?: string[]) {
  return vi.fn((args: SecondaryPanelRenderArgs) => {
    order?.push(`render:${String(args.canShowNativeBrowserView)}`);

    return (
      <section
        data-can-show-native-browser-view={String(
          args.canShowNativeBrowserView,
        )}
        data-is-main-collapsed={String(args.isMainCollapsed)}
        data-resizable-panel-id={args.resizablePanelId}
        data-testid={`${args.presentation}-secondary-panel`}
      />
    );
  });
}

function installAnimationFrameQueue(order?: string[]): QueuedAnimationFrames {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextFrameId = 1;

  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: noop,
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: noop,
  });

  const requestAnimationFrame = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback) => {
      const frameId = nextFrameId;
      nextFrameId += 1;
      callbacks.set(frameId, callback);
      order?.push("requestAnimationFrame");

      return frameId;
    });

  const cancelAnimationFrame = vi
    .spyOn(window, "cancelAnimationFrame")
    .mockImplementation((frameId) => {
      callbacks.delete(frameId);
    });

  return {
    cancelAnimationFrame,
    flushAll() {
      const pendingCallbacks = [...callbacks.values()];
      callbacks.clear();

      for (const callback of pendingCallbacks) {
        callback(performance.now());
      }
    },
    requestAnimationFrame,
    size: () => callbacks.size,
  };
}

function expectNativeBrowserVisibility(visible: boolean) {
  expect(
    screen
      .getByTestId("drawer-secondary-panel")
      .getAttribute("data-can-show-native-browser-view"),
  ).toBe(String(visible));
}

const PRISTINE_REQUEST_ANIMATION_FRAME = window.requestAnimationFrame;

const PRISTINE_CANCEL_ANIMATION_FRAME = window.cancelAnimationFrame;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: PRISTINE_REQUEST_ANIMATION_FRAME,
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: PRISTINE_CANCEL_ANIMATION_FRAME,
  });
});

beforeEach(() => {
  jotaiState.persistedWidthPercent = 40;
  panelGroupState.getLayout.mockReset().mockReturnValue(layout(60, 40));
  panelGroupState.setLayout.mockReset();
  vi.mocked(dispatchBrowserViewBoundsSync).mockReset();
});

describe("SecondaryPanelLayout", () => {
  it("registers the thread and right panel as one two-pane resize grid", () => {
    renderLayout({
      isCompactViewport: false,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-grid",
    });

    expect(screen.getByTestId("panel-group").dataset.splitResizeGridRoot).toBe(
      "",
    );
  });

  it("preserves routed main content when the panel state identity changes", () => {
    const frames = installAnimationFrameQueue();

    const view = renderLayout({
      isCompactViewport: false,
      open: true,
      panelGroupKey: "plugin-pane-1",
      renderPanel: createPanelRenderer(),
      resetKey: "plugin-page-a",
    });

    act(() => {
      frames.flushAll();
      frames.flushAll();
    });
    const panelGroup = screen.getByTestId("panel-group");
    const mainContent = screen.getByTestId("main-content");
    expect(mainContent.parentElement?.className).not.toContain(
      "transition-opacity",
    );
    view.rerenderWith({ resetKey: "plugin-page-b" });

    expect(screen.getByTestId("panel-group")).toBe(panelGroup);
    expect(screen.getByTestId("main-content")).toBe(mainContent);
    expect(frames.size()).toBe(0);
  });

  it("switches threads without changing a custom property above the thread content", () => {
    const frames = installAnimationFrameQueue();

    const view = renderLayout({
      isCompactViewport: false,
      open: true,
      panelGroupKey: "thread-detail",
      renderPanel: createPanelRenderer(),
      resetKey: "thr_a",
    });

    act(() => frames.flushAll());
    act(() => frames.flushAll());
    const mainContent = screen.getByTestId("main-content");

    const inheritedCustomProperties = () => {
      const declarations: string[] = [];

      for (
        let element = mainContent.parentElement;
        element !== null;
        element = element.parentElement
      ) {
        for (const name of Array.from(element.style)) {
          if (name.startsWith("--")) {
            declarations.push(
              `${name}: ${element.style.getPropertyValue(name)}`,
            );
          }
        }
      }

      return declarations;
    };

    const settled = inheritedCustomProperties();

    view.rerenderWith({ resetKey: "thr_b" });
    const duringSwitch = inheritedCustomProperties();

    act(() => frames.flushAll());
    act(() => frames.flushAll());

    expect([duringSwitch, inheritedCustomProperties()]).toEqual([
      settled,
      settled,
    ]);
    expect(screen.getByTestId("main-content")).toBe(mainContent);
  });

  it("restores widths across open and closed chats without remounting the timeline", () => {
    const view = renderLayout({
      isCompactViewport: false,
      open: true,
      panelGroupKey: "thread-detail",
      renderPanel: createPanelRenderer(),
      resetKey: "thr_a",
    });

    const main = screen.getByTestId("main-content");
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(60, 40));

    jotaiState.persistedWidthPercent = 65;
    view.rerenderWith({ resetKey: "thr_b" });
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(35, 65));
    view.rerenderWith({ open: false });
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(100, 0));

    jotaiState.persistedWidthPercent = 40;
    view.rerenderWith({ resetKey: "thr_a", open: true });
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(60, 40));
    expect(screen.getByTestId("main-content")).toBe(main);
  });

  it("waits for a secondary panel before applying a two-panel layout", () => {
    panelGroupState.getLayout.mockReturnValue({ "test-main-panel": 100 });

    const view = renderLayout({
      isCompactViewport: false,
      open: false,
      renderPanel: () => null,
      resetKey: "plugin-page",
    });

    expect(panelGroupState.setLayout).not.toHaveBeenCalled();

    panelGroupState.getLayout.mockReturnValue(layout(60, 40));
    const renderPanel = createPanelRenderer();
    view.rerenderWith({ open: true, renderPanel });

    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(60, 40));
  });

  it("owns the desktop open, closed, and conversation-collapse layouts", () => {
    const renderPanel = createPanelRenderer();

    const view = renderLayout({
      collapseActive: false,
      isCompactViewport: false,
      open: false,
      renderPanel,
      resetKey: "thread-1",
    });

    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(100, 0));
    expect(renderPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ canShowNativeBrowserView: false }),
    );
    const mountedPanel = screen.getByTestId("inline-secondary-panel");

    panelGroupState.setLayout.mockClear();
    view.rerenderWith({ open: true });
    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(60, 40));
    expect(renderPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ canShowNativeBrowserView: true }),
    );

    panelGroupState.setLayout.mockClear();
    view.rerenderWith({ collapseActive: true });
    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(0, 100));
    expect(
      screen.getByTestId("main-content").closest("[inert]"),
    ).not.toBeNull();
    expect(
      screen
        .getByTestId("inline-secondary-panel")
        .getAttribute("data-is-main-collapsed"),
    ).toBe("true");
    expect(screen.getByTestId("inline-secondary-panel")).toBe(mountedPanel);

    panelGroupState.setLayout.mockClear();
    view.rerenderWith({ collapseActive: false });
    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(layout(60, 40));
  });

  it("hosts a split pane's panel inline and gates native content on pane focus", () => {
    const renderPanel = createPanelRenderer();

    panelGroupState.getLayout.mockReturnValue({
      "thread-detail-secondary-panel-pane-test": 40,
      "test-main-panel-pane-test": 60,
    });

    const view = renderLayout({
      collapseActive: true,
      isCompactViewport: false,
      splitPane: { isFocused: true },
      open: true,
      renderPanel,
      resetKey: "thread-1",
    });

    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith({
      "test-main-panel-pane-test": 0,
      "thread-detail-secondary-panel-pane-test": 100,
    });
    expect(screen.getByTestId("panel-group")).not.toBeNull();
    expect(screen.getByTestId("inline-secondary-panel")).not.toBeNull();
    expect(screen.getByTestId("main-panel").id).toBe(
      "test-main-panel-pane-test",
    );
    expect(
      screen.getByTestId("main-content").closest("[data-split-pane-id]"),
    ).toBeNull();
    expect(renderPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        presentation: "inline",
        canShowNativeBrowserView: true,
        isMainCollapsed: true,
        resizablePanelId: "thread-detail-secondary-panel-pane-test",
      }),
    );

    view.rerenderWith({ splitPane: { isFocused: false } });
    expect(renderPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ canShowNativeBrowserView: false }),
    );
    expect(screen.getByTestId("inline-secondary-panel")).not.toBeNull();
  });

  it("reports its panel to the pane with a stable toggle, even while unfocused", () => {
    const reportRightPanel =
      vi.fn<(state: PaneRightPanelState | null) => void>();

    const firstToggle = vi.fn();
    const secondToggle = vi.fn();

    const view = renderLayout({
      isCompactViewport: false,
      onToggle: firstToggle,
      splitPane: { isFocused: false, reportRightPanel },
      open: false,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    const closedReport = reportRightPanel.mock.lastCall?.[0];
    expect(closedReport).toMatchObject({ isOpen: false });
    closedReport?.onToggle();
    expect(firstToggle).toHaveBeenCalledTimes(1);

    view.rerenderWith({ open: true, onToggle: secondToggle });
    const openReport = reportRightPanel.mock.lastCall?.[0];
    expect(openReport).toMatchObject({ isOpen: true });
    expect(openReport?.onToggle).toBe(closedReport?.onToggle);
    openReport?.onToggle();
    expect(secondToggle).toHaveBeenCalledTimes(1);
    expect(firstToggle).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(reportRightPanel).toHaveBeenLastCalledWith(null);
  });

  it("keeps the chat beside an open panel at its minimum width", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 800,
    } as DOMRect);

    renderLayout({
      isCompactViewport: false,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    expect(screen.getByTestId("main-panel").dataset.minSize).toBe(
      `${(CHAT_WITH_PANEL_MIN_WIDTH_PX / 800) * 100}%`,
    );
    expect(screen.getByTestId("main-panel").id).toBe("test-main-panel");
  });

  it("realizes compact content before enabling the native browser view", () => {
    const order: string[] = [];
    const frames = installAnimationFrameQueue(order);
    vi.mocked(dispatchBrowserViewBoundsSync).mockImplementation(() => {
      order.push("dispatchBrowserViewBoundsSync");
    });
    const renderPanel = createPanelRenderer(order);

    const view = renderLayout({
      isCompactViewport: true,
      open: true,
      renderPanel,
      resetKey: "thread-1",
    });

    expect(screen.queryByTestId("drawer-fallback")).toBeNull();
    expect(panelGroupState.setLayout).not.toHaveBeenCalled();
    expectNativeBrowserVisibility(false);
    expect(dispatchBrowserViewBoundsSync).not.toHaveBeenCalled();

    act(() => {
      frames.flushAll();
    });

    expectNativeBrowserVisibility(true);
    expect(order).toEqual([
      "render:false",
      "requestAnimationFrame",
      "dispatchBrowserViewBoundsSync",
      "render:true",
    ]);
    const mountedPanel = screen.getByTestId("drawer-secondary-panel");
    view.rerenderWith({ open: false });
    expect(screen.getByTestId("drawer-secondary-panel")).toBe(mountedPanel);
    view.rerenderWith({ open: true });
    expect(screen.getByTestId("drawer-secondary-panel")).toBe(mountedPanel);
  });

  it("shows compact content on the opening commit and keeps it mounted", () => {
    const frames = installAnimationFrameQueue();

    const view = renderLayout({
      isCompactViewport: true,
      open: false,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    expect(screen.queryByTestId("drawer-secondary-panel")).toBeNull();
    view.rerenderWith({ open: true });
    expectNativeBrowserVisibility(false);
    expect(screen.queryByTestId("drawer-fallback")).toBeNull();
    expect(frames.size()).toBe(1);
    view.rerenderWith({ open: false });
    expect(frames.size()).toBe(0);
    expectNativeBrowserVisibility(false);
  });

  it("cancels a pending settle frame when the content identity changes", () => {
    const frames = installAnimationFrameQueue();

    const view = renderLayout({
      isCompactViewport: true,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    view.rerenderWith({ resetKey: "thread-2" });

    expect(frames.cancelAnimationFrame).toHaveBeenCalledWith(1);
    expect(frames.size()).toBe(1);
    expect(dispatchBrowserViewBoundsSync).not.toHaveBeenCalled();
    act(() => frames.flushAll());
    expectNativeBrowserVisibility(true);
  });

  it("revokes native readiness when the drawer content identity changes", () => {
    const frames = installAnimationFrameQueue();

    const view = renderLayout({
      isCompactViewport: true,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    act(() => {
      frames.flushAll();
    });
    expectNativeBrowserVisibility(true);

    view.rerenderWith({ resetKey: "thread-2" });
    expectNativeBrowserVisibility(false);
  });

  it("cancels a pending settle frame when the drawer closes", () => {
    const frames = installAnimationFrameQueue();

    const view = renderLayout({
      isCompactViewport: true,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    view.rerenderWith({ open: false });

    expect(frames.cancelAnimationFrame).toHaveBeenCalledWith(1);
    expect(frames.size()).toBe(0);
    expect(dispatchBrowserViewBoundsSync).not.toHaveBeenCalled();
  });

  it("cancels compact settling when switching wide or unmounting", () => {
    const frames = installAnimationFrameQueue();
    const renderPanel = createPanelRenderer();

    const view = renderLayout({
      isCompactViewport: true,
      open: true,
      renderPanel,
      resetKey: "thread-1",
    });

    view.rerenderWith({ isCompactViewport: false });

    expect(frames.cancelAnimationFrame).toHaveBeenCalledWith(1);
    expect(dispatchBrowserViewBoundsSync).not.toHaveBeenCalled();
    expect(renderPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ canShowNativeBrowserView: true }),
    );

    cleanup();
    vi.clearAllMocks();
    const unmountFrames = installAnimationFrameQueue();

    const mounted = renderLayout({
      isCompactViewport: true,
      open: true,
      renderPanel,
      resetKey: "thread-2",
    });

    mounted.unmount();

    expect(unmountFrames.cancelAnimationFrame).toHaveBeenCalledWith(1);
    expect(dispatchBrowserViewBoundsSync).not.toHaveBeenCalled();
  });
});

describe("compact sidebar and right panel", () => {
  it("keeps a newly requested panel open while the sidebar is dismissing", () => {
    const onClose = vi.fn();

    const view = renderLayout({
      isCompactViewport: true,
      onClose,
      open: false,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    act(() => setCompactSidebarDrawerShowing(true));
    view.rerenderWith({ open: true });
    act(() => setCompactSidebarDrawerShowing(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("responsive-drawer-shell").dataset.open).toBe(
      "true",
    );
  });

  it("closes the right panel when the sidebar drawer opens so only one shelf is engaged", () => {
    const onClose = vi.fn();
    renderLayout({
      isCompactViewport: true,
      onClose,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    expect(onClose).not.toHaveBeenCalled();

    act(() => setCompactSidebarDrawerShowing(true));
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => setCompactSidebarDrawerShowing(false));
  });

  it("leaves a closed right panel alone when the sidebar drawer opens", () => {
    const onClose = vi.fn();
    renderLayout({
      isCompactViewport: true,
      onClose,
      open: false,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    act(() => setCompactSidebarDrawerShowing(true));
    expect(onClose).not.toHaveBeenCalled();

    act(() => setCompactSidebarDrawerShowing(false));
  });

  it("keeps the desktop panel open when the sidebar drawer flag flips", () => {
    const onClose = vi.fn();
    renderLayout({
      isCompactViewport: false,
      onClose,
      open: true,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    act(() => setCompactSidebarDrawerShowing(true));
    expect(onClose).not.toHaveBeenCalled();

    act(() => setCompactSidebarDrawerShowing(false));
  });

  it("keeps mainHeader continuous above the panel group and outside inert when collapsed", () => {
    jotaiState.persistedWidthPercent = 40;

    renderLayout({
      collapseActive: true,
      isCompactViewport: false,
      mainHeader: <header data-testid="continuous-header" />,
      open: true,
      renderPanel: createPanelRenderer(),
      splitPane: { isFocused: true, isSplitPane: false },
      resetKey: "thread-1",
    });

    const header = screen.getByTestId("continuous-header");
    const main = screen.getByTestId("main-content");
    const paneRoot = header.closest("[data-split-pane-id]");

    expect(paneRoot?.getAttribute("data-split-pane-id")).toBe("pane-test");
    expect(header.closest("[inert]")).toBeNull();
    expect(screen.getByTestId("panel-group").contains(header)).toBe(false);
    expect(main.closest("[inert]")).not.toBeNull();
  });

  it("does not emit intermediate null reports on open transitions and respects reportToPane", () => {
    const reportRightPanel =
      vi.fn<(state: PaneRightPanelState | null) => void>();

    const view = renderLayout({
      isCompactViewport: false,
      open: false,
      reportToPane: true,
      splitPane: { isFocused: true, reportRightPanel },
      renderPanel: createPanelRenderer(),
      resetKey: "thread-1",
    });

    expect(reportRightPanel).toHaveBeenCalledTimes(1);
    expect(reportRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ isOpen: false }),
    );

    view.rerenderWith({ open: true });
    expect(reportRightPanel).toHaveBeenCalledTimes(2);
    expect(reportRightPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ isOpen: true }),
    );

    view.rerenderWith({ reportToPane: false });
    expect(reportRightPanel).toHaveBeenLastCalledWith(null);

    view.unmount();
    expect(reportRightPanel).toHaveBeenLastCalledWith(null);
  });

  it("clamps a 15% stored width in a 500px pane safely above minSize instead of snapping to 0", () => {
    jotaiState.persistedWidthPercent = 15;
    panelGroupState.getLayout.mockReturnValue(layout(85, 15));
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 500,
    } as DOMRect);

    try {
      renderLayout({
        isCompactViewport: false,
        open: true,
        renderPanel: createPanelRenderer(),
        resetKey: "thread-1",
      });

      expect(screen.getByTestId("main-panel").dataset.defaultSize).toBe("52%");
      expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(
        layout(52, 48),
      );
    } finally {
      jotaiState.persistedWidthPercent = 40;
      panelGroupState.getLayout.mockReturnValue(layout(60, 40));
    }
  });

  it("forwards onPreloadPanel as onDragOpenStart without prematurely mounting drawerPanel", () => {
    const onPreloadPanel = vi.fn();
    renderLayout({
      isCompactViewport: true,
      onPreloadPanel,
      open: false,
      renderPanel: createPanelRenderer(),
      resetKey: "thread-preload",
    });

    expect(shelfMockState.onDragOpenStart).toBe(onPreloadPanel);
    act(() => {
      shelfMockState.onDragOpenStart?.();
    });
    expect(onPreloadPanel).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("drawer-secondary-panel")).toBeNull();
    expect(screen.getByTestId("drawer-fallback")).not.toBeNull();
  });

  it("skips per-pixel re-renders during in-bounds resize and clamps immediately on bounds violation", () => {
    vi.useFakeTimers();
    const frames = installAnimationFrameQueue();
    let resizeCallback: ResizeObserverCallback | undefined;

    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback;
        }
        observe() {}
        disconnect() {}
      },
    );

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1000,
    } as DOMRect);

    jotaiState.persistedWidthPercent = 40;
    panelGroupState.getLayout.mockReturnValue(layout(60, 40));

    const renderPanel = createPanelRenderer();

    try {
      renderLayout({
        isCompactViewport: false,
        open: true,
        renderPanel,
        resetKey: "resize-perf",
      });

      const initialRenderCount = renderPanel.mock.calls.length;
      panelGroupState.setLayout.mockClear();

      const notifyWidth = (width: number) => {
        act(() => {
          resizeCallback?.(
            [
              {
                borderBoxSize: [{ inlineSize: width, blockSize: 600 }],
              } as unknown as ResizeObserverEntry,
            ],
            {} as ResizeObserver,
          );
          frames.flushAll();
        });
      };

      notifyWidth(995);
      notifyWidth(990);
      notifyWidth(985);
      expect(renderPanel).toHaveBeenCalledTimes(initialRenderCount);
      expect(panelGroupState.setLayout).not.toHaveBeenCalled();

      notifyWidth(500);
      expect(panelGroupState.setLayout).toHaveBeenLastCalledWith(
        layout(52, 48),
      );
      expect(screen.getByTestId("main-panel").dataset.minSize).toBe("52%");

      panelGroupState.getLayout.mockReturnValue(layout(52, 48));
      const rendersAfterClamp = renderPanel.mock.calls.length;
      notifyWidth(1000);
      expect(renderPanel).toHaveBeenCalledTimes(rendersAfterClamp);

      act(() => {
        vi.advanceTimersByTime(120);
      });
      expect(screen.getByTestId("main-panel").dataset.minSize).toBe("36%");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

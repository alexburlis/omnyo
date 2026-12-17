// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Provider as JotaiProvider, createStore } from "jotai";
import { memo, useState } from "react";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  resetTapHapticStateForTest,
  useChatOpenHaptic,
  visibleChatIdsAtom,
} from "@/lib/visible-chat-haptics";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { APP_OVERLAY_LAYER } from "./app-overlay-layers";
import {
  SIDEBAR_MOBILE_PANEL_SLIDE_PX,
  SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS,
  SIDEBAR_MOBILE_SPRING,
  Sidebar,
  SidebarContent,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useIsMobileSidebarOpen,
  useIsSidebarFramed,
  useIsSidebarShowing,
  useOptionalIsSidebarShowing,
  useSidebarActions,
} from "./sidebar";

afterEach(() => {
  cleanup();
  resetTapHapticStateForTest();
  removeNativeShellForTest();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const MOBILE_TOGGLE_SETTLE_MS = SIDEBAR_MOBILE_SPRING.durationMs;

function settleMobileToggle() {
  act(() => {
    vi.advanceTimersByTime(MOBILE_TOGGLE_SETTLE_MS);
  });
}

function createTouch(clientX: number, clientY: number, identifier = 1): Touch {
  return { identifier, clientX, clientY } as Touch;
}

function createTouchList(...touches: Touch[]): TouchList {
  const touchList = {
    length: touches.length,
    item: (index: number) => touches[index] ?? null,
  };

  touches.forEach((touch, index) => {
    Object.defineProperty(touchList, index, { value: touch });
  });

  return touchList as unknown as TouchList;
}

function fireTouch(
  target: Element | Document | Window,
  type: "touchstart" | "touchmove",
  touch: Touch,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: createTouchList(touch) },
    changedTouches: { value: createTouchList(touch) },
  });
  fireEvent(target, event);
}

function fireTouchEnd(target: Element | Document | Window, touch: Touch) {
  const event = new Event("touchend", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: createTouchList() },
    changedTouches: { value: createTouchList(touch) },
  });
  fireEvent(target, event);
}

function firePointer(
  target: Element | Document | Window,
  type: "pointerdown" | "pointermove" | "pointerup",
  clientX: number,
  clientY: number,
  pointerId = 1,
  isPrimary = true,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: "touch" },
    isPrimary: { value: isPrimary },
    button: { value: 0 },
    buttons: { value: 1 },
    clientX: { value: clientX },
    clientY: { value: clientY },
  });
  fireEvent(target, event);
}

function renderScrollerSwipeHarness() {
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <div data-testid="scroller" style={{ overflowX: "auto" }}>
            <div data-sidebar-swipe-selectable>Wide code block</div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
  const scroller = screen.getByTestId("scroller");
  let scrollWidthReads = 0;
  Object.defineProperty(scroller, "scrollWidth", {
    get: () => {
      scrollWidthReads += 1;

      return 500;
    },
  });
  Object.defineProperty(scroller, "clientWidth", { get: () => 100 });

  return {
    prose: screen.getByText("Wide code block"),
    getScrollWidthReads: () => scrollWidthReads,
  };
}

function renderSelectableSwipeHarness() {
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <div data-sidebar-swipe-selectable>Selectable message prose</div>
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
}

function OptionalSidebarProbe() {
  const isShowing = useOptionalIsSidebarShowing();

  return <div data-sidebar-showing={String(isShowing)} />;
}

describe("useOptionalIsSidebarShowing", () => {
  it("returns null outside SidebarProvider instead of throwing", () => {
    expect(renderToString(<OptionalSidebarProbe />)).toContain(
      'data-sidebar-showing="null"',
    );
  });
});

describe("useIsSidebarShowing", () => {
  it("re-renders its reader only when the visible bit flips, not on every provider commit", () => {
    vi.useFakeTimers();
    const showingRenders: boolean[] = [];

    const ShowingReader = memo(function ShowingReader() {
      const isShowing = useIsSidebarShowing();
      showingRenders.push(isShowing);

      return <output data-testid="showing">{String(isShowing)}</output>;
    });

    function Controls() {
      const {
        openMobileSidebar,
        closeMobileSidebar,
        setSuppressMobileOpenAnimation,
      } = useSidebarActions();

      return (
        <>
          <button type="button" onClick={openMobileSidebar}>
            open
          </button>
          <button type="button" onClick={closeMobileSidebar}>
            close
          </button>
          <button
            type="button"
            onClick={() => setSuppressMobileOpenAnimation(true)}
          >
            suppress
          </button>
        </>
      );
    }

    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <ShowingReader />
          <Controls />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );
    expect(screen.getByTestId("showing").textContent).toBe("false");
    const settled = showingRenders.length;

    fireEvent.click(screen.getByRole("button", { name: "suppress" }));
    expect(showingRenders).toHaveLength(settled);

    fireEvent.click(screen.getByRole("button", { name: "open" }));
    settleMobileToggle();
    expect(screen.getByTestId("showing").textContent).toBe("true");
    const afterOpen = showingRenders.length;
    expect(afterOpen).toBe(settled + 1);

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(showingRenders).toHaveLength(afterOpen);
    settleMobileToggle();
    expect(screen.getByTestId("showing").textContent).toBe("false");
    expect(showingRenders).toHaveLength(afterOpen + 1);
  });
});

function ShowingProbe() {
  const isShowing = useIsSidebarShowing();

  return (
    <output data-testid="showing-probe" data-showing={String(isShowing)} />
  );
}

function getDesktopSidebarParts(): {
  root: HTMLElement;
  gap: HTMLElement;
  panel: HTMLElement;
} {
  const gap = document.querySelector('[data-sidebar="gap"]');
  const panel = document.querySelector('[data-sidebar="panel"]');
  const root = gap?.parentElement;

  if (
    !(gap instanceof HTMLElement) ||
    !(panel instanceof HTMLElement) ||
    !(root instanceof HTMLElement)
  ) {
    throw new Error("Expected the desktop sidebar root, gap, and panel");
  }

  return { root, gap, panel };
}

describe("collapsed desktop sidebar", () => {
  it("slides fully off canvas and gives its width back", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider defaultOpen>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarTrigger />
          <ShowingProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const { root, gap } = getDesktopSidebarParts();
    const probe = screen.getByTestId("showing-probe");
    expect(root.dataset.collapsible).toBe("");
    expect(probe.dataset.showing).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(root.dataset.state).toBe("collapsed");
    expect(root.dataset.collapsible).toBe("offcanvas");
    expect(probe.dataset.showing).toBe("false");
    expect(gap.className).toContain("group-data-[collapsible=offcanvas]:w-0");
  });
});

function FramedProbe() {
  return (
    <output data-testid="framed-probe">{String(useIsSidebarFramed())}</output>
  );
}

describe("framed desktop sidebar", () => {
  it("draws the content as one card, inset from the window edge once the sidebar hides", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider framed data-testid="wrapper" defaultOpen>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
          <SidebarTrigger />
          <FramedProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const inset = screen.getByTestId("inset");
    expect(screen.getByTestId("framed-probe").textContent).toBe("true");
    expect(screen.getByTestId("wrapper").dataset.framed).toBe("");
    expect(inset.classList.contains("rounded-2xl")).toBe(true);
    expect(inset.classList.contains("ml-(--omnyo-window-frame-lip)")).toBe(
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(inset.classList.contains("ml-(--omnyo-window-frame-lip)")).toBe(
      true,
    );
  });

  it("marks instant route transitions to suppress sidebar slide delays", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider
          framed
          data-testid="wrapper"
          open={false}
          instantTransition
        >
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const panel = document.querySelector('[data-sidebar="panel"]')!;
    const inset = screen.getByTestId("inset");

    expect(screen.getByTestId("wrapper").dataset.sidebarInstant).toBe("");

    for (const element of [panel, inset]) {
      expect(element.className).toContain(
        "group-data-[sidebar-instant]/sidebar-wrapper:transition-none!",
      );
    }
  });

  it("keeps a lip of window frame beside the card, the app footer below it and both clear of the safe area", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider framed data-testid="wrapper">
          <Sidebar data-testid="panel">Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const inset = screen.getByTestId("inset");
    expect(
      wrapper.classList.contains(
        "pr-[calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-right))]",
      ),
    ).toBe(true);
    expect(wrapper.classList.contains("pt-(--omnyo-window-frame-top)")).toBe(
      true,
    );
    expect(wrapper.className).toContain(
      "[--omnyo-window-frame-top:calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-top))]",
    );
    expect(wrapper.classList.contains("pb-(--omnyo-window-frame-bottom)")).toBe(
      true,
    );
    expect(wrapper.classList.contains("pb-(--omnyo-app-footer-height)")).toBe(
      false,
    );
    expect(wrapper.className).toContain(
      "[--omnyo-window-frame-bottom:calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-bottom))]",
    );
    expect(screen.getByTestId("panel").className).toContain(
      "var(--omnyo-shell-height)_-_env(safe-area-inset-top)_-_var(--omnyo-window-frame-bottom)",
    );

    for (const edge of ["rounded-2xl", "border-r", "border-(--card-edge)"]) {
      expect(inset.classList.contains(edge)).toBe(true);
    }
  });

  it("leaves compact viewports and unframed sidebars as they were", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider framed data-testid="wrapper">
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
          <FramedProbe />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(screen.getByTestId("framed-probe").textContent).toBe("false");
    expect(screen.getByTestId("wrapper").dataset.framed).toBeUndefined();
    expect(screen.getByTestId("inset").classList.contains("border-t")).toBe(
      false,
    );
  });
});

describe("app footer room", () => {
  it("uses full shell height without app footer subtraction on unframed desktop sidebars", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider data-testid="wrapper">
          <Sidebar data-testid="panel">Sidebar content</Sidebar>
          <SidebarInset data-testid="inset" />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const wrapper = screen.getByTestId("wrapper");
    expect(wrapper.classList.contains("pb-(--omnyo-app-footer-height)")).toBe(
      false,
    );
    expect(screen.getByTestId("panel").className).toContain(
      "h-(--omnyo-shell-height)",
    );
    expect(screen.getByTestId("panel").className).not.toContain(
      "--omnyo-app-footer-height",
    );

    for (const inFlow of [
      document.querySelector('[data-sidebar="gap"]'),
      screen.getByTestId("inset"),
    ]) {
      expect(inFlow?.parentElement?.closest('[data-testid="wrapper"]')).toBe(
        wrapper,
      );
      expect(inFlow?.classList.contains("h-full")).toBe(true);
    }
  });

  it("keeps the compact drawer at the full shell height", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarTrigger />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const drawer = document.querySelector(
      '[data-sidebar="panel"][data-vaul-drawer-direction]',
    );

    expect(drawer?.classList.contains("h-(--omnyo-shell-height)")).toBe(true);
    expect(drawer?.className).not.toContain("--omnyo-app-footer-height");
  });
});

describe("SidebarTrigger", () => {
  it("uses the shared sidebar icon on every viewport", () => {
    const markup = renderToString(
      <SidebarProvider>
        <SidebarTrigger />
      </SidebarProvider>,
    );

    expect(markup).toContain('data-icon="PanelLeft"');
    expect(markup).not.toContain('data-icon="AlignLeft"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).not.toContain('aria-pressed="');
  });
});

describe("SidebarContent", () => {
  it("owns the sidebar surface used behind transparent and sticky rows", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider framed data-testid="wrapper">
          <Sidebar>
            <SidebarContent data-testid="content">Rows</SidebarContent>
          </Sidebar>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(screen.getByTestId("wrapper").classList).toContain(
      "bg-(--window-backdrop)",
    );
    expect(screen.getByTestId("content").classList).not.toContain("bg-sidebar");
  });
});

function getMobilePanel(): HTMLElement | null {
  const panel = document.querySelector('[data-sidebar="panel"]');

  return panel instanceof HTMLElement ? panel : null;
}

const DRAWER_OPEN_TRANSLATE = "0px";

const DRAWER_CLOSED_TRANSLATE = `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`;

function getDrawerPanelTranslate(): string {
  return getMobilePanel()?.style.translate ?? "";
}

const MOBILE_REALIZE_TIMEOUT_MS = SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS;

function settleMobileRealization() {
  act(() => {
    vi.advanceTimersByTime(MOBILE_REALIZE_TIMEOUT_MS);
  });
  act(() => {
    vi.advanceTimersByTime(64);
  });
}

function renderCompactSidebarHarness() {
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <SidebarTrigger />
          Main content
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
}

describe("mobile sidebar deferred realization", () => {
  it("mounts the closed panel empty at boot and realizes it after the settle window", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();

    const closedPanel = getMobilePanel();
    expect(closedPanel).not.toBeNull();
    expect(closedPanel?.dataset.state).toBe("closed");
    expect(closedPanel?.hasAttribute("inert")).toBe(true);
    expect(closedPanel?.textContent).not.toContain("Sidebar content");

    settleMobileRealization();

    expect(getMobilePanel()).toBe(closedPanel);
    expect(closedPanel?.dataset.state).toBe("closed");
    expect(closedPanel?.textContent).toContain("Sidebar content");
  });

  it("prefers requestIdleCallback with a bounded timeout when available", () => {
    vi.useFakeTimers();
    let idleCallback: (() => void) | null = null;
    let idleTimeout: number | undefined;
    const cancelIdle = vi.fn();
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      value: (callback: () => void, options?: { timeout?: number }) => {
        idleCallback = callback;
        idleTimeout = options?.timeout;

        return 1;
      },
    });
    Object.defineProperty(window, "cancelIdleCallback", {
      configurable: true,
      value: cancelIdle,
    });

    try {
      renderCompactSidebarHarness();
      expect(idleCallback).not.toBeNull();
      expect(idleTimeout).toBe(MOBILE_REALIZE_TIMEOUT_MS);
      expect(getMobilePanel()?.textContent).not.toContain("Sidebar content");

      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(getMobilePanel()?.textContent).not.toContain("Sidebar content");

      act(() => {
        idleCallback?.();
      });
      expect(getMobilePanel()?.textContent).toContain("Sidebar content");
    } finally {
      Reflect.deleteProperty(window, "requestIdleCallback");
      Reflect.deleteProperty(window, "cancelIdleCallback");
    }
  });

  it("realizes the subtree at the start of a deferred open before idle", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    expect(getMobilePanel()?.textContent).not.toContain("Sidebar content");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const openingPanel = getMobilePanel();
    expect(openingPanel?.dataset.state).toBe("closed");
    expect(openingPanel?.textContent).toContain("Sidebar content");

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");
  });

  it("keeps the realize commit out of the open tap's synchronous flush", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });

    let panelStyledForSlideInTap = false;
    let realizedInTapFlush = true;
    act(() => {
      flushSync(() => {
        trigger.click();
      });
      const panel = getMobilePanel();
      panelStyledForSlideInTap =
        getDrawerPanelTranslate() === DRAWER_OPEN_TRANSLATE;
      realizedInTapFlush =
        panel?.textContent?.includes("Sidebar content") ?? false;
    });

    expect(panelStyledForSlideInTap).toBe(true);
    expect(realizedInTapFlush).toBe(false);
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("writes the desktop width on the gap and panel, not on the provider wrapper", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider width="333px" data-testid="wrapper">
          <Sidebar>Sidebar content</Sidebar>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const gap = document.querySelector('[data-sidebar="gap"]');
    const panel = document.querySelector('[data-sidebar="panel"]');

    if (!(gap instanceof HTMLElement) || !(panel instanceof HTMLElement)) {
      throw new Error("Expected desktop gap and panel");
    }

    expect(gap.style.getPropertyValue("--sidebar-width")).toBe("333px");
    expect(panel.style.getPropertyValue("--sidebar-width")).toBe("333px");
    expect(wrapper.style.getPropertyValue("--sidebar-width")).toBe("");
  });

  it("renders the desktop sidebar subtree synchronously", () => {
    const markup = renderToString(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(markup).toContain("Sidebar content");
  });
});

describe("mobile sidebar glass overlay stacking", () => {
  it("slides the translucent glass panel over the stationary page", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const panel = getMobilePanel();
    const sidebar = panel?.querySelector('[data-sidebar="sidebar"]');
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (
      !(inset instanceof HTMLElement) ||
      !(sidebar instanceof HTMLElement) ||
      panel === null
    ) {
      throw new Error(
        "Expected a compact panel, inner sidebar, and page inset",
      );
    }

    expect(panel.style.zIndex).toBe(
      String(APP_OVERLAY_LAYER.mobileSidebarPanel),
    );
    expect(backdrop.style.zIndex).toBe(
      String(APP_OVERLAY_LAYER.mobileSidebarBackdrop),
    );
    expect(backdrop.className).toContain("bg-(--material-drawer-scrim)");
    expect(panel.className).toContain("-translate-x-16");
    expect(panel.className).toContain("opacity-[0.001]");
    expect(panel.className).toContain("data-[state=open]:translate-x-0");
    expect(panel.className).toContain("data-[state=open]:opacity-100");
    expect(panel.className).not.toContain("rounded-r-2xl");
    expect(panel.className).not.toContain("[transition:translate_");
    expect(panel.className).toContain("bg-sidebar");
    expect(sidebar.className).not.toContain("bg-sidebar");
    expect(inset.className).not.toContain(
      "data-[sidebar-shelf=open]:translate-x-",
    );
    expect(inset.dataset.sidebarShelf).toBe("closed");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    expect(inset.dataset.sidebarShelf).toBe("open");
    expect(inset.style.translate).toBe("");
    expect(backdrop.style.translate).toBe("");
    expect(panel.style.translate).toBe("");
  });

  it("zooms the page out under a blurring backdrop while the panel fades in on a spring", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (panel === null || !(inset instanceof HTMLElement)) {
      throw new Error("Expected a compact panel and an inset");
    }

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    expect(panel.style.translate).toBe("0px");
    expect(panel.style.scale).toBe("1");
    expect(panel.style.opacity).toBe("1");
    expect(panel.style.transition).toContain(
      `translate ${SIDEBAR_MOBILE_SPRING.durationMs}ms linear(`,
    );
    const content = panel.querySelector('[data-sidebar="sidebar"]');
    const veil = document.querySelector("[data-sidebar-mobile-veil]");
    expect(content instanceof HTMLElement ? content.style.filter : null).toBe(
      "",
    );
    expect(backdrop.style.opacity).toBe("1");
    expect(backdrop.style.transition).toContain(
      `opacity ${SIDEBAR_MOBILE_SPRING.durationMs}ms linear(`,
    );
    expect(veil instanceof HTMLElement ? veil.style.translate : null).toBe(
      "0vw",
    );
    expect(veil instanceof HTMLElement ? veil.style.opacity : null).toBe("1");
    expect(veil instanceof HTMLElement ? veil.style.transition : "").toContain(
      `translate ${SIDEBAR_MOBILE_SPRING.durationMs}ms linear(`,
    );
    expect(inset.style.scale).toBe("0.96");
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);

    settleMobileToggle();

    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);

    expect(inset.dataset.sidebarShelf).toBe("open");
    expect(inset.style.scale).toBe("");
    expect(panel.style.scale).toBe("");
    expect(content instanceof HTMLElement ? content.style.filter : null).toBe(
      "",
    );
    expect(inset.className).toContain(
      "max-md:motion-safe:data-[sidebar-shelf=open]:scale-96",
    );

    fireEvent.click(backdrop);

    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);
    expect(panel.style.translate).toBe(`-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`);
    expect(panel.style.scale).toBe("0.975");
    expect(panel.style.opacity).toBe("0.001");
    expect(veil instanceof HTMLElement ? veil.style.translate : null).toBe(
      "-142vw",
    );
    expect(veil instanceof HTMLElement ? veil.style.opacity : null).toBe("0");
    expect(inset.style.scale).toBe("1");

    settleMobileToggle();

    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);

    expect(panel.dataset.state).toBe("closed");
    expect(panel.style.translate).toBe("");
    expect(panel.style.scale).toBe("");
    expect(panel.style.opacity).toBe("");
    expect(panel.style.transition).toBe("");
    expect(veil instanceof HTMLElement ? veil.style.translate : null).toBe("");
    expect(content instanceof HTMLElement ? content.style.filter : null).toBe(
      "",
    );
    expect(panel.className).toContain("opacity-[0.001]");
  });

  it("keeps the center pane square for both panels", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    expect(inset.className).not.toContain("data-[sidebar-shelf=open]:rounded");
    expect(inset.className).not.toContain("data-[panel-shelf=full]:rounded");
    expect(inset.className).not.toContain(
      "data-[sidebar-shelf=open]:overflow-hidden",
    );
    expect(inset.className).not.toContain(
      "data-[panel-shelf=full]:overflow-hidden",
    );
    expect(inset.className).not.toContain("data-[sidebar-shelf=open]:shadow");
    expect(inset.className).not.toContain("data-[panel-shelf=full]:shadow");
  });

  it("leaves the page untouched by the shelf on desktop", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>Main content</SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    expect(inset.dataset.sidebarShelf).toBeUndefined();
  });
});

describe("mobile sidebar persistence", () => {
  it("closes from an exposed-content swipe after committing the closed state", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    renderCompactSidebarHarness();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement) || panel === null) {
      throw new Error("Expected a compact panel and page inset");
    }

    const panelStatesAtDragStyleClear: string[] = [];
    const removePanelAttribute = panel.removeAttribute.bind(panel);
    vi.spyOn(panel, "removeAttribute").mockImplementation((name) => {
      if (name === "data-vaul-animate") {
        panelStatesAtDragStyleClear.push(panel.dataset.state ?? "missing");
      }

      removePanelAttribute(name);
    });
    expect(panel.dataset.state).toBe("open");

    fireTouch(backdrop, "touchstart", createTouch(360, 160));
    fireTouch(window, "touchmove", createTouch(180, 164));
    vi.advanceTimersByTime(180);
    fireTouchEnd(window, createTouch(180, 164));
    expect(panel.getAttribute("data-vaul-animate")).toBe("false");
    expect(inset.style.translate).toBe("");
    settleMobileToggle();

    expect(panel.dataset.state).toBe("closed");
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);
    expect(panelStatesAtDragStyleClear).toEqual(["closed"]);
    act(() => {
      vi.advanceTimersByTime(400);
    });
  });

  it("keeps drag quiet mid-swipe and plays one landing haptic after settle", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(30, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(90, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(160, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(210, 160));
    vi.advanceTimersByTime(4);
    fireTouchEnd(window, createTouch(206, 160));

    expect(shell.messages()).toEqual([]);

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
  });

  it("stays quiet when backing out across the open threshold and cancelling the swipe", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(30, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(160, 160));
    vi.advanceTimersByTime(40);
    fireTouch(window, "touchmove", createTouch(80, 160));
    vi.advanceTimersByTime(120);
    fireTouchEnd(window, createTouch(80, 160));

    expect(shell.messages()).toEqual([]);

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(shell.messages()).toEqual([]);
  });

  it("allows an immediate swipe-open while a close settle is still in flight", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    act(() => {
      vi.advanceTimersByTime(Math.floor(SIDEBAR_MOBILE_SPRING.durationMs / 2));
    });

    fireTouch(inset, "touchstart", createTouch(30, 160));
    fireTouch(window, "touchmove", createTouch(200, 160));
    fireTouchEnd(window, createTouch(200, 160));
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("stays open when a drawer row gesture claims the swipe's touchmoves", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>
            <div data-testid="claimed-row">Dragged row</div>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    settleMobileRealization();

    const panel = getMobilePanel();
    const row = screen.getByTestId("claimed-row");
    row.addEventListener("touchmove", (event) => event.preventDefault());

    fireTouch(row, "touchstart", createTouch(220, 160));
    fireTouch(row, "touchmove", createTouch(120, 164));
    fireTouch(row, "touchmove", createTouch(40, 168));
    fireTouchEnd(row, createTouch(40, 168));
    settleMobileToggle();

    expect(panel?.dataset.state).toBe("open");
  });

  it("closes from the rightmost screen pixel", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const startX = window.innerWidth - 1;

    fireTouch(backdrop, "touchstart", createTouch(startX, 160));
    fireTouch(window, "touchmove", createTouch(startX - 180, 164));
    fireTouchEnd(window, createTouch(startX - 180, 164));
    settleMobileToggle();

    expect(panel?.dataset.state).toBe("closed");
  });

  it("keeps closed drawer content mounted, inert, and offscreen", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    const closedPanel = getMobilePanel();
    expect(closedPanel).not.toBeNull();
    expect(closedPanel?.textContent).toContain("Sidebar content");
    expect(closedPanel?.dataset.state).toBe("closed");
    expect(closedPanel?.hasAttribute("inert")).toBe(true);
    expect(closedPanel?.className).not.toContain("invisible");

    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    expect(inset.hasAttribute("inert")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const openingPanel = getMobilePanel();
    expect(getDrawerPanelTranslate()).toBe(DRAWER_OPEN_TRANSLATE);
    expect(inset.style.translate).toBe("");

    act(() => {
      vi.advanceTimersByTime(40);
    });
    expect(openingPanel?.dataset.state).toBe("closed");

    settleMobileToggle();

    const openPanel = getMobilePanel();
    expect(openPanel?.dataset.state).toBe("open");
    expect(openPanel?.hasAttribute("inert")).toBe(false);
    expect(openPanel?.style.translate).toBe("");

    const panelParent = openPanel?.parentElement;
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");

    for (const sibling of panelParent?.children ?? []) {
      expect(sibling.hasAttribute("inert")).toBe(false);
    }

    expect(inset.hasAttribute("inert")).toBe(false);

    fireEvent.click(backdrop);
    const closingPanel = getMobilePanel();
    expect(closingPanel?.dataset.state).toBe("open");
    expect(getDrawerPanelTranslate()).toBe(DRAWER_CLOSED_TRANSLATE);
    expect(inset.style.translate).toBe("");

    settleMobileToggle();

    const reclosedPanel = getMobilePanel();
    expect(reclosedPanel?.dataset.state).toBe("closed");
    expect(reclosedPanel?.hasAttribute("inert")).toBe(true);
    expect(reclosedPanel?.textContent).toContain("Sidebar content");
    expect(inset?.hasAttribute("inert")).toBe(false);
  });

  it("blocks tap-through with the backdrop during the deferred open", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            Main content
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(backdrop.style.pointerEvents).toBe("auto");

    fireEvent.click(backdrop);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(backdrop.style.pointerEvents).toBe("");

    fireEvent.click(backdrop);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(backdrop.style.pointerEvents).not.toBe("auto");
  });

  it("settles toggles without waiting for the slide when reduced motion is requested", () => {
    vi.useFakeTimers();
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            Main content
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getMobilePanel()?.hasAttribute("inert")).toBe(false);

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("keeps the pinned trigger interactive and closes on a second press", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>Main content</SidebarInset>
          {}
          <div data-testid="trigger-overlay">
            <SidebarTrigger />
          </div>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    const overlay = screen.getByTestId("trigger-overlay");

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(overlay.hasAttribute("inert")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(trigger);
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getDrawerPanelTranslate()).toBe(DRAWER_CLOSED_TRANSLATE);

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(getMobilePanel()?.hasAttribute("inert")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("traps Tab between the trigger and the open drawer", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>
            <button type="button">Sidebar row</button>
          </Sidebar>
          <SidebarInset>
            <button type="button">Inset action</button>
          </SidebarInset>
          <div data-testid="trigger-overlay">
            <SidebarTrigger />
          </div>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    const insetAction = screen.getByRole("button", { name: "Inset action" });

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    const row = screen.getByRole("button", { name: "Sidebar row" });

    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "Tab" });
    expect(document.activeElement).toBe(row);

    fireEvent.keyDown(row, { key: "Tab" });
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(row);

    act(() => insetAction.focus());
    fireEvent.keyDown(insetAction, { key: "Tab" });
    expect(document.activeElement).toBe(trigger);
  });

  it("moves focus only when a focus-visible trigger opens the drawer", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            Main content
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    const panel = getMobilePanel();

    if (!panel) throw new Error("Expected mobile sidebar panel");
    const focusSpy = vi.spyOn(panel, "focus");

    fireEvent.click(trigger);
    settleMobileToggle();
    expect(focusSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    settleMobileToggle();
    trigger.focus();
    const matches = trigger.matches.bind(trigger);
    vi.spyOn(trigger, "matches").mockImplementation((selector) =>
      selector === '[data-sidebar="trigger"]:focus-visible'
        ? true
        : matches(selector),
    );
    fireEvent.click(trigger);
    settleMobileToggle();

    expect(focusSpy).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(panel);
  });
});

describe("mobile sidebar swipe-open touch listener scoping", () => {
  function touchMoveRegistrations(spy: {
    mock: { calls: readonly (readonly unknown[])[] };
  }) {
    return spy.mock.calls.filter(([type]) => type === "touchmove");
  }

  it.each([40, 120])(
    "claims non-passive horizontal swipes anywhere across the viewport (startX=%s)",
    (startX) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      const addSpy = vi.spyOn(window, "addEventListener");

      fireTouch(prose, "touchstart", createTouch(startX, 160));

      const registrations = touchMoveRegistrations(addSpy);
      expect(registrations).toHaveLength(1);
      expect(registrations[0]?.[2]).toEqual({ passive: false });

      const move = new Event("touchmove", { bubbles: true, cancelable: true });
      Object.defineProperties(move, {
        touches: { value: createTouchList(createTouch(startX + 140, 164)) },
        changedTouches: {
          value: createTouchList(createTouch(startX + 140, 164)),
        },
      });
      fireEvent(window, move);
      expect(move.defaultPrevented).toBe(true);
      expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
      expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);

      fireTouchEnd(window, createTouch(startX + 140, 164));
      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it("never calls preventDefault and detaches cleanly on vertical scrolling", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    fireTouch(prose, "touchstart", createTouch(120, 160));

    const verticalMove = new Event("touchmove", {
      bubbles: true,
      cancelable: true,
    });

    Object.defineProperties(verticalMove, {
      touches: { value: createTouchList(createTouch(122, 220)) },
      changedTouches: { value: createTouchList(createTouch(122, 220)) },
    });
    fireEvent(window, verticalMove);

    expect(verticalMove.defaultPrevented).toBe(false);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBeNull();
    expect(removeSpy.mock.calls.some(([type]) => type === "touchmove")).toBe(
      true,
    );

    const lateHorizontalMove = new Event("touchmove", {
      bubbles: true,
      cancelable: true,
    });

    Object.defineProperties(lateHorizontalMove, {
      touches: { value: createTouchList(createTouch(280, 220)) },
      changedTouches: { value: createTouchList(createTouch(280, 220)) },
    });
    fireEvent(window, lateHorizontalMove);
    expect(lateHorizontalMove.defaultPrevented).toBe(false);
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBeNull();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });
});

describe("mobile sidebar interrupted swipe sessions", () => {
  it.each(["touch", "pointer"] as const)(
    "finishes a %s swipe whose touched node remounts mid-drag",
    (kind) => {
      vi.useFakeTimers();

      const harness = (version: number) => (
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider>
            <Sidebar>Sidebar content</Sidebar>
            <SidebarInset>
              <div key={version} data-sidebar-swipe-selectable>
                Selectable message prose
              </div>
            </SidebarInset>
          </SidebarProvider>
        </CompactViewportOverrideProvider>
      );

      const { rerender } = render(harness(1));
      const prose = screen.getByText("Selectable message prose");
      const inset = document.querySelector('[data-sidebar="inset"]');

      if (!(inset instanceof HTMLElement)) {
        throw new Error("Expected a page inset");
      }

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        firePointer(window, "pointermove", 60, 160);
      }

      rerender(harness(2));
      expect(prose.isConnected).toBe(false);

      if (kind === "touch") {
        fireTouch(prose, "touchmove", createTouch(190, 160));
        fireTouchEnd(prose, createTouch(190, 160));
      } else {
        firePointer(prose, "pointermove", 190, 160);
        firePointer(prose, "pointerup", 190, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
      expect(inset.style.translate).toBe("");
    },
  );

  it.each(["touch", "pointer"] as const)(
    "recovers a %s swipe after an earlier drag loses its end event",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      const inset = document.querySelector('[data-sidebar="inset"]');

      if (!(inset instanceof HTMLElement)) {
        throw new Error("Expected a page inset");
      }

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
        fireTouch(prose, "touchstart", createTouch(40, 160, 2));
        fireTouch(window, "touchmove", createTouch(190, 160, 2));
        fireTouchEnd(window, createTouch(190, 160, 2));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        firePointer(window, "pointermove", 60, 160);
        firePointer(prose, "pointerdown", 40, 160, 2);
        firePointer(window, "pointermove", 190, 160, 2);
        firePointer(window, "pointerup", 190, 160, 2);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
      expect(inset.style.translate).toBe("");
    },
  );

  it("recovers a dragged pointer session when the next iOS gesture emits pointer and touch starts", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    firePointer(prose, "pointerdown", 40, 160);
    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(60, 160));

    firePointer(prose, "pointerdown", 40, 160, 2);
    fireTouch(prose, "touchstart", createTouch(40, 160, 2));
    fireTouch(window, "touchmove", createTouch(190, 160, 2));
    fireTouchEnd(window, createTouch(190, 160, 2));

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(inset.style.translate).toBe("");
  });

  it.each(["touch", "pointer"] as const)(
    "opens when a %s swipe travels most of its distance before release",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        fireTouch(window, "touchmove", createTouch(60, 160));
        fireTouchEnd(window, createTouch(190, 160));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        firePointer(window, "pointermove", 60, 160);
        firePointer(window, "pointerup", 190, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it.each(["touch", "pointer"] as const)(
    "opens from a short %s flick released without further movement",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "touch") {
        fireTouch(prose, "touchstart", createTouch(40, 160));
        vi.advanceTimersByTime(16);
        fireTouch(window, "touchmove", createTouch(60, 160));
        vi.advanceTimersByTime(16);
        fireTouch(window, "touchmove", createTouch(110, 160));
        vi.advanceTimersByTime(8);
        fireTouchEnd(window, createTouch(110, 160));
      } else {
        firePointer(prose, "pointerdown", 40, 160);
        vi.advanceTimersByTime(16);
        firePointer(window, "pointermove", 60, 160);
        vi.advanceTimersByTime(16);
        firePointer(window, "pointermove", 110, 160);
        vi.advanceTimersByTime(8);
        firePointer(window, "pointerup", 110, 160);
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it("closes a short swipe that pauses before release", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(60, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(110, 160));
    vi.advanceTimersByTime(300);
    fireTouchEnd(window, createTouch(110, 160));

    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(shell.messages()).toEqual([]);
  });

  it("keeps tracking when another finger ends during the swipe", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(80, 160));

    const otherFingerEnd = new Event("touchend", {
      bubbles: true,
      cancelable: true,
    });

    Object.defineProperties(otherFingerEnd, {
      touches: { value: createTouchList(createTouch(80, 160)) },
      changedTouches: { value: createTouchList(createTouch(200, 160, 2)) },
    });
    fireEvent(window, otherFingerEnd);

    fireTouch(window, "touchmove", createTouch(190, 160));
    fireTouchEnd(window, createTouch(190, 160));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it.each([1, 2])(
    "opens after Send detaches the touch target with next identifier %s",
    (identifier) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      const send = document.createElement("button");
      prose.parentElement?.append(send);
      send.addEventListener("pointerdown", (event) => event.preventDefault());
      send.addEventListener("pointerup", () => send.remove());

      firePointer(send, "pointerdown", 320, 600);
      fireTouch(send, "touchstart", createTouch(320, 600));
      firePointer(send, "pointerup", 320, 600);
      fireTouchEnd(send, createTouch(320, 600));
      expect(send.isConnected).toBe(false);

      firePointer(prose, "pointerdown", 120, 160, identifier);
      fireTouch(prose, "touchstart", createTouch(120, 160, identifier));
      fireTouch(window, "touchmove", createTouch(260, 164, identifier));
      expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
      expect(getDrawerPanelTranslate()).not.toBe("");
      expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);
      fireTouchEnd(window, createTouch(260, 164, identifier));
      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it.each(["pointer", "touch"] as const)(
    "replaces a %s session when its terminal event never arrives",
    (kind) => {
      vi.useFakeTimers();
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");

      if (kind === "pointer") {
        firePointer(prose, "pointerdown", 320, 600);
        firePointer(prose, "pointerdown", 120, 160, 2);
        firePointer(window, "pointermove", 260, 164, 2);
        firePointer(window, "pointerup", 260, 164, 2);
      } else {
        fireTouch(prose, "touchstart", createTouch(320, 600));
        fireTouch(prose, "touchstart", createTouch(120, 160, 2));
        fireTouch(window, "touchmove", createTouch(260, 164, 2));
        fireTouchEnd(window, createTouch(260, 164, 2));
      }

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );

  it("allows vertical scrolling after replacing an interrupted touch", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    fireTouch(prose, "touchstart", createTouch(320, 600));
    fireTouch(prose, "touchstart", createTouch(120, 160, 2));
    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperties(move, {
      touches: { value: createTouchList(createTouch(124, 240, 2)) },
      changedTouches: { value: createTouchList(createTouch(124, 240, 2)) },
    });
    fireEvent(window, move);
    expect(move.defaultPrevented).toBe(false);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
    fireTouch(prose, "touchstart", createTouch(120, 160, 3));
    fireTouch(window, "touchmove", createTouch(260, 164, 3));
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
    expect(getDrawerPanelTranslate()).not.toBe("");
    expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);
    fireTouchEnd(window, createTouch(260, 164, 3));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("keeps the primary pointer session when a second finger lands", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    firePointer(prose, "pointerdown", 120, 160);
    firePointer(prose, "pointerdown", 320, 600, 2, false);
    firePointer(window, "pointermove", 260, 164);
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
    expect(getDrawerPanelTranslate()).not.toBe("");
    expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);
    firePointer(window, "pointerup", 260, 164);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });
});

describe("mobile sidebar text-selection arbitration", () => {
  it("opens from a right swipe that starts over selectable message prose", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(120, 160));
    fireTouch(window, "touchmove", createTouch(260, 164));
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
    expect(getDrawerPanelTranslate()).not.toBe("");
    expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);
    fireTouchEnd(window, createTouch(260, 164));
    settleMobileToggle();

    expect(getMobilePanel()?.dataset.state).toBe("open");
    expect(getMobilePanel()?.textContent).toContain("Sidebar content");
  });

  it("defers the horizontal-scroll-region probe until horizontal intent", () => {
    const { prose, getScrollWidthReads } = renderScrollerSwipeHarness();

    fireTouch(prose, "touchstart", createTouch(120, 160));

    expect(getScrollWidthReads()).toBe(0);

    fireTouch(window, "touchmove", createTouch(260, 164));
    fireTouch(window, "touchmove", createTouch(280, 164));

    expect(getScrollWidthReads()).toBe(1);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("defers the probe on the pointer path as well", () => {
    const { prose, getScrollWidthReads } = renderScrollerSwipeHarness();

    firePointer(prose, "pointerdown", 120, 160);

    expect(getScrollWidthReads()).toBe(0);

    firePointer(window, "pointermove", 260, 164);
    firePointer(window, "pointermove", 280, 164);

    expect(getScrollWidthReads()).toBe(1);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("cancels a swipe whose start target detached before the probe", () => {
    const { prose, getScrollWidthReads } = renderScrollerSwipeHarness();

    fireTouch(prose, "touchstart", createTouch(120, 160));
    prose.remove();
    fireTouch(window, "touchmove", createTouch(260, 164));

    expect(getScrollWidthReads()).toBe(0);
    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("cancels a pending prose swipe when native text selection begins", () => {
    let hasSelection = false;
    let selectionNode: Node | null = null;
    vi.spyOn(document, "getSelection").mockImplementation(() =>
      hasSelection
        ? ({
            anchorNode: selectionNode,
            focusNode: selectionNode,
            isCollapsed: false,
          } as Selection)
        : null,
    );
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    selectionNode = prose.firstChild;

    fireTouch(prose, "touchstart", createTouch(120, 160));
    hasSelection = true;
    fireEvent(document, new Event("selectionchange"));
    fireTouch(window, "touchmove", createTouch(260, 164));

    expect(getMobilePanel()?.dataset.state).toBe("closed");
  });

  it("clears an active drag when native text selection begins", () => {
    vi.useFakeTimers();
    let hasSelection = false;
    let selectionNode: Node | null = null;
    vi.spyOn(document, "getSelection").mockImplementation(() =>
      hasSelection
        ? ({
            anchorNode: selectionNode,
            focusNode: selectionNode,
            isCollapsed: false,
          } as Selection)
        : null,
    );
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (!(inset instanceof HTMLElement)) {
      throw new Error("Expected a page inset");
    }

    selectionNode = prose.firstChild;

    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(60, 160));
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
    expect(getDrawerPanelTranslate()).not.toBe("");
    expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);
    hasSelection = true;
    fireEvent(document, new Event("selectionchange"));

    expect(getMobilePanel()?.dataset.state).toBe("closed");
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBeNull();
    expect(getDrawerPanelTranslate()).toBe("");
    expect(inset.style.translate).toBe("");

    hasSelection = false;
    fireTouch(prose, "touchstart", createTouch(40, 160, 2));
    fireTouch(window, "touchmove", createTouch(190, 160, 2));
    fireTouchEnd(window, createTouch(190, 160, 2));
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });
});

describe("iPhone tab sidebar swipe", () => {
  afterEach(() => {
    delete document.documentElement.dataset.nativeTabBar;
    vi.unstubAllGlobals();
  });

  it("leaves the left edge for Back and immediately follows swipes inside the page in both directions", () => {
    vi.useFakeTimers();
    vi.stubGlobal("innerWidth", 390);
    document.documentElement.dataset.nativeTabBar = "chats";
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");

    fireTouch(prose, "touchstart", createTouch(10, 160));
    fireTouch(window, "touchmove", createTouch(170, 160));
    fireTouchEnd(window, createTouch(170, 160));
    expect(getMobilePanel()?.dataset.state).toBe("closed");

    fireTouch(prose, "touchstart", createTouch(60, 160, 2));
    fireTouch(window, "touchmove", createTouch(220, 160, 2));
    expect(getDrawerPanelTranslate()).not.toBe("");
    expect(getDrawerPanelTranslate()).not.toBe(DRAWER_CLOSED_TRANSLATE);
    const content = getMobilePanel()?.querySelector('[data-sidebar="sidebar"]');

    if (!(content instanceof HTMLElement))
      throw new Error("Expected drawer content");
    expect(content.style.filter).toBe("");
    fireTouchEnd(window, createTouch(220, 160, 2));
    settleMobileToggle();
    const panel = getMobilePanel();

    if (panel === null) throw new Error("Expected the drawer to open");
    expect(panel.dataset.state).toBe("open");

    fireTouch(panel, "touchstart", createTouch(250, 160, 3));
    fireTouch(window, "touchmove", createTouch(90, 160, 3));
    expect(getDrawerPanelTranslate()).not.toBe("");
    expect(getDrawerPanelTranslate()).not.toBe(DRAWER_OPEN_TRANSLATE);
    fireTouchEnd(window, createTouch(90, 160, 3));
    settleMobileToggle();
    expect(panel.dataset.state).toBe("closed");
  });
});

describe("full-width sidebar swipe", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([0, 0.5, 0.9, 0.96])(
    "opens from viewport fraction %s with an on-screen drag",
    (fraction) => {
      vi.useFakeTimers();
      vi.stubGlobal("innerWidth", 390);
      renderSelectableSwipeHarness();
      const prose = screen.getByText("Selectable message prose");
      const x = Math.floor(window.innerWidth * fraction);
      const end = Math.min(x + 180, window.innerWidth - 1);
      fireTouch(prose, "touchstart", createTouch(x, 160));
      fireTouch(window, "touchmove", createTouch(end, 164));
      vi.advanceTimersByTime(200);
      fireTouchEnd(window, createTouch(end, 164));
      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");
    },
  );
});

describe("drawer and row swipe ownership", () => {
  it.each(["row", "header", "empty", "scrim"] as const)(
    "reserves a %s swipe for its surface",
    (surface) => {
      vi.useFakeTimers();
      render(
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider>
            <Sidebar>
              <div data-sidebar-row-swipe="">
                <button type="button">Swipeable thread</button>
              </div>
              <div>Drawer header</div>
              <div>Drawer empty space</div>
            </Sidebar>
            <SidebarInset>
              <SidebarTrigger />
            </SidebarInset>
          </SidebarProvider>
        </CompactViewportOverrideProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
      settleMobileToggle();
      settleMobileRealization();

      const target =
        surface === "row"
          ? screen.getByRole("button", { name: "Swipeable thread" })
          : surface === "header"
            ? screen.getByText("Drawer header")
            : surface === "empty"
              ? screen.getByText("Drawer empty space")
              : screen.getByTestId("sidebar-mobile-backdrop");

      fireTouch(target, "touchstart", createTouch(220, 160));
      fireTouch(target, "touchmove", createTouch(120, 164));
      fireTouch(target, "touchmove", createTouch(40, 168));
      fireTouchEnd(target, createTouch(40, 168));
      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe(
        surface === "row" ? "open" : "closed",
      );
    },
  );
  it("keeps a pointer swipe on a swipeable row away from the drawer", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>
            <div data-sidebar-row-swipe="">Swipeable pointer row</div>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    settleMobileRealization();
    const row = screen.getByText("Swipeable pointer row");
    firePointer(row, "pointerdown", 220, 160);
    firePointer(window, "pointermove", 40, 164);
    firePointer(window, "pointerup", 40, 164);
    settleMobileToggle();
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });
});

describe("mobile sidebar swipe performance and responsiveness", () => {
  it("triggers zero React re-renders during swipe drag and zero total on a cancelled peek swipe", () => {
    vi.useFakeTimers();
    const mobileOpenRenders: boolean[] = [];

    const MobileOpenReader = memo(function MobileOpenReader() {
      const openMobile = useIsMobileSidebarOpen();
      mobileOpenRenders.push(openMobile);

      return (
        <output data-testid="mobile-open-probe">{String(openMobile)}</output>
      );
    });

    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>Sidebar content</Sidebar>
          <SidebarInset>
            <MobileOpenReader />
            <div data-sidebar-swipe-selectable>Selectable message prose</div>
          </SidebarInset>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );
    settleMobileRealization();

    const prose = screen.getByText("Selectable message prose");
    const afterBoot = mobileOpenRenders.length;

    fireTouch(prose, "touchstart", createTouch(40, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(80, 160));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(90, 160));
    expect(mobileOpenRenders).toHaveLength(afterBoot);
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");

    vi.advanceTimersByTime(150);
    fireTouchEnd(window, createTouch(90, 160));
    settleMobileToggle();
    expect(mobileOpenRenders).toHaveLength(afterBoot);
    expect(getMobilePanel()?.dataset.state).toBe("closed");

    fireTouch(prose, "touchstart", createTouch(40, 160, 2));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(120, 160, 2));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(200, 160, 2));
    expect(mobileOpenRenders).toHaveLength(afterBoot);

    fireTouchEnd(window, createTouch(200, 160, 2));
    expect(mobileOpenRenders).toHaveLength(afterBoot);
    expect(getMobilePanel()?.getAttribute("data-vaul-animate")).toBe("false");
    expect(getMobilePanel()?.dataset.state).toBe("closed");

    act(() => {
      vi.advanceTimersByTime(40);
    });
    expect(mobileOpenRenders).toHaveLength(afterBoot);
    settleMobileToggle();
    expect(mobileOpenRenders).toHaveLength(afterBoot + 1);
    expect(getMobilePanel()?.dataset.state).toBe("open");
  });

  it("responds immediately past the 6px intent threshold with zero dead-zone lag", () => {
    renderSelectableSwipeHarness();
    const prose = screen.getByText("Selectable message prose");
    const panel = getMobilePanel();

    if (panel === null) throw new Error("Expected mobile sidebar panel");

    fireTouch(prose, "touchstart", createTouch(120, 160));
    fireTouch(window, "touchmove", createTouch(128, 160));

    expect(panel.getAttribute("data-vaul-animate")).toBe("false");
    expect(Number.parseFloat(panel.style.translate)).toBeGreaterThan(
      -SIDEBAR_MOBILE_PANEL_SLIDE_PX,
    );
    expect(Number.parseFloat(panel.style.opacity)).toBeGreaterThan(0);
    expect(Number.parseFloat(panel.style.scale)).toBeGreaterThan(0.975);
  });

  it("never writes offscreen filter on sidebar content during drag", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    settleMobileRealization();

    const panel = getMobilePanel();
    const content = panel?.querySelector('[data-sidebar="sidebar"]');
    const prose = screen.getByText("Selectable message prose");

    if (!(content instanceof HTMLElement)) {
      throw new Error("Expected sidebar content");
    }

    const filterWrites: string[] = [];
    const rawStyle = content.style;

    const styleProxy = new Proxy(rawStyle, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);

        return typeof value === "function" ? value.bind(target) : value;
      },
      set(target, prop, value) {
        if (prop === "filter") {
          filterWrites.push(String(value));
        }

        return Reflect.set(target, prop, value, target);
      },
    });

    Object.defineProperty(content, "style", {
      configurable: true,
      get: () => styleProxy,
    });

    try {
      fireTouch(prose, "touchstart", createTouch(40, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(60, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(220, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(300, 160));

      expect(content.style.filter).toBe("");
      expect(filterWrites).toHaveLength(0);
    } finally {
      Reflect.deleteProperty(content, "style");
    }
  });

  it("coalesces burst drag moves with leading-edge rAF scheduling", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();

    const prose = screen.getByText("Selectable message prose");
    const panel = getMobilePanel();

    if (panel === null) throw new Error("Expected mobile sidebar panel");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(80, 160));

    const afterLeadingTranslate = panel.style.translate;
    expect(afterLeadingTranslate).not.toBe("");
    expect(afterLeadingTranslate).not.toBe(DRAWER_CLOSED_TRANSLATE);

    fireTouch(window, "touchmove", createTouch(120, 160));
    fireTouch(window, "touchmove", createTouch(160, 160));
    expect(panel.style.translate).toBe(afterLeadingTranslate);

    act(() => {
      vi.advanceTimersByTime(20);
    });

    expect(Number.parseFloat(panel.style.translate)).toBeGreaterThan(
      Number.parseFloat(afterLeadingTranslate),
    );
  });

  it("performs zero cleanup DOM writes or getAnimations calls on aborted taps and vertical scrolls", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    settleMobileRealization();

    const prose = screen.getByText("Selectable message prose");
    const panel = getMobilePanel();

    if (panel === null) throw new Error("Expected mobile sidebar panel");

    const getAnimationsSpy = vi.fn(() => []);
    panel.getAnimations = getAnimationsSpy;
    const removeAttrSpy = vi.spyOn(panel, "removeAttribute");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouchEnd(window, createTouch(40, 160));

    fireTouch(prose, "touchstart", createTouch(120, 160, 2));
    fireTouch(window, "touchmove", createTouch(122, 220, 2));
    fireTouchEnd(window, createTouch(122, 220, 2));

    expect(getAnimationsSpy).not.toHaveBeenCalled();
    expect(
      removeAttrSpy.mock.calls.some(([attr]) => attr === "data-vaul-animate"),
    ).toBe(false);
  });

  it("uses the 100ms spring settle and restyles the panel only once the slide is over", () => {
    vi.useFakeTimers();
    renderCompactSidebarHarness();
    settleMobileRealization();

    expect(SIDEBAR_MOBILE_SPRING.durationMs).toBe(100);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

    const panel = getMobilePanel();
    const content = panel?.querySelector('[data-sidebar="sidebar"]');

    if (panel === null || !(content instanceof HTMLElement)) {
      throw new Error("Expected mobile sidebar panel and content");
    }

    expect(panel.style.scale).toBe("1");
    expect(panel.style.transition).toContain("100ms linear(");
    expect(content.style.filter).toBe("");
    expect(
      screen.getByTestId("sidebar-mobile-backdrop").style.pointerEvents,
    ).toBe("auto");

    act(() => {
      vi.advanceTimersByTime(40);
    });
    expect(panel.dataset.state).toBe("closed");
    expect(panel.style.pointerEvents).toBe("");

    settleMobileToggle();
    expect(panel.dataset.state).toBe("open");
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(panel.style.scale).toBe("");
    expect(content.style.filter).toBe("");
  });

  it.each([
    { flick: "hyper fast", distance: 40, elapsedMs: 4, settleMs: 50 },
    { flick: "tiny fast", distance: 24, elapsedMs: 4, settleMs: 56 },
    { flick: "fast", distance: 80, elapsedMs: 20, settleMs: 70 },
    { flick: "gentle", distance: 180, elapsedMs: 300, settleMs: 100 },
  ])(
    "closes a $flick swipe at the finger's speed even when its events arrive together",
    ({ distance, elapsedMs, settleMs }) => {
      vi.useFakeTimers();
      renderCompactSidebarHarness();
      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
      settleMobileToggle();

      const panel = getMobilePanel();

      if (panel === null) throw new Error("Expected mobile sidebar panel");

      const fireAt = (
        target: Element | Window,
        type: "touchstart" | "touchmove" | "touchend",
        x: number,
        timeStamp: number,
      ) => {
        const touch = createTouch(x, 160);
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: {
            value:
              type === "touchend" ? createTouchList() : createTouchList(touch),
          },
          changedTouches: { value: createTouchList(touch) },
          timeStamp: { value: timeStamp },
        });
        fireEvent(target, event);
      };

      fireAt(panel, "touchstart", 300, 1000);
      fireAt(window, "touchmove", 300 - distance, 1000 + elapsedMs);
      fireAt(window, "touchend", 300 - distance, 1001 + elapsedMs);

      expect(panel.style.transition).toContain(`translate ${settleMs}ms`);
      act(() => {
        vi.advanceTimersByTime(settleMs);
      });
      expect(panel.dataset.state).toBe("closed");
    },
  );

  it("drives tap-open via WAAPI animations without synchronous getComputedStyle reflows and cancels cleanly on interruption", () => {
    vi.useFakeTimers();

    const originalAnimateDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );

    const animateCalls: Array<{
      target: HTMLElement;
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
      options: number | KeyframeAnimationOptions | undefined;
      cancel: ReturnType<typeof vi.fn>;
    }> = [];

    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value(
        this: HTMLElement,
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions,
      ) {
        const cancel = vi.fn();
        animateCalls.push({ target: this, keyframes, options, cancel });

        return {
          cancel,
          playState: "running",
        } as unknown as Animation;
      },
    });

    try {
      renderCompactSidebarHarness();
      settleMobileRealization();

      const panel = getMobilePanel();
      const content = panel?.querySelector('[data-sidebar="sidebar"]');
      const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
      const veil = document.querySelector("[data-sidebar-mobile-veil]");
      const inset = document.querySelector('[data-sidebar="inset"]');

      if (
        panel === null ||
        !(content instanceof HTMLElement) ||
        !(veil instanceof HTMLElement) ||
        !(inset instanceof HTMLElement)
      ) {
        throw new Error("Expected mobile sidebar elements");
      }

      const getComputedStyleSpy = vi.spyOn(window, "getComputedStyle");

      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

      const overlayTargets = new Set<Element>([panel, content, backdrop, veil]);

      expect(
        getComputedStyleSpy.mock.calls.filter(([el]) => overlayTargets.has(el)),
      ).toHaveLength(0);
      expect(panel.style.translate).toBe("0px");
      expect(panel.style.scale).toBe("1");
      expect(panel.style.opacity).toBe("1");
      expect(content.style.filter).toBe("");
      expect(backdrop.style.opacity).toBe("1");
      expect(backdrop.style.pointerEvents).toBe("auto");
      expect(veil.style.translate).toBe("0vw");
      expect(veil.style.opacity).toBe("1");
      expect(inset.style.scale).toBe("0.96");

      const animatedTargets = animateCalls.map((call) => call.target);
      expect(animatedTargets).toEqual([panel, backdrop, veil, inset]);

      for (const call of animateCalls) {
        expect(call.options).toEqual({
          duration: SIDEBAR_MOBILE_SPRING.durationMs,
        });
        expect(JSON.stringify(call.keyframes)).not.toContain("easing");
      }

      const panelKeyframes = animateCalls[0]?.keyframes;

      if (!Array.isArray(panelKeyframes)) {
        throw new Error("Expected sampled spring keyframes");
      }

      expect(panelKeyframes.length).toBeGreaterThan(10);
      expect(panelKeyframes[0]).toMatchObject({
        translate: `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`,
        opacity: "0.001",
      });
      expect(panelKeyframes.at(-1)).toMatchObject({
        translate: "0px",
        scale: "1",
        opacity: "1",
      });

      const initialBatch = animateCalls.slice();
      expect(
        initialBatch.every((call) => call.cancel.mock.calls.length === 0),
      ).toBe(true);

      settleMobileToggle();
      expect(panel.dataset.state).toBe("open");
      expect(panel.hasAttribute("inert")).toBe(false);
      expect(
        initialBatch.every((call) => call.cancel.mock.calls.length === 0),
      ).toBe(true);

      fireTouch(backdrop, "touchstart", createTouch(360, 160));
      fireTouch(window, "touchmove", createTouch(180, 164));
      expect(
        initialBatch.every((call) => call.cancel.mock.calls.length === 1),
      ).toBe(true);

      fireTouchEnd(window, createTouch(180, 164));
      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");

      animateCalls.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
      expect(panel.dataset.state).toBe("closed");
      fireTouch(inset, "touchstart", createTouch(40, 160));
      fireTouch(window, "touchmove", createTouch(180, 160));
      fireTouchEnd(window, createTouch(48, 160));
      act(() => {
        vi.advanceTimersByTime(40);
      });
      expect(panel.dataset.state).toBe("closed");
      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");
    } finally {
      if (originalAnimateDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "animate",
          originalAnimateDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "animate");
      }
    }
  });

  it("primes frosted-glass and drawer layers once after realization with zero idle cost and cancels on early swipe", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();

    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const veil = document.querySelector("[data-sidebar-mobile-veil]");
    const inset = document.querySelector('[data-sidebar="inset"]');

    if (
      panel === null ||
      !(veil instanceof HTMLElement) ||
      !(inset instanceof HTMLElement)
    ) {
      throw new Error("Expected mobile sidebar elements");
    }

    act(() => {
      vi.advanceTimersByTime(MOBILE_REALIZE_TIMEOUT_MS);
    });

    const content = panel.querySelector('[data-sidebar="sidebar"]');

    if (!(content instanceof HTMLElement)) {
      throw new Error("Expected realized sidebar content");
    }

    expect(backdrop.getAttribute("data-vaul-animate")).toBe("false");
    expect(backdrop.style.opacity).toBe("0.001");
    expect(backdrop.style.pointerEvents).toBe("none");
    expect(panel.style.opacity).toBe("0.001");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(content.style.filter).toBe("");

    act(() => {
      vi.advanceTimersByTime(64);
    });

    expect(backdrop.getAttribute("data-vaul-animate")).toBeNull();
    expect(backdrop.style.opacity).toBe("");
    expect(backdrop.style.pointerEvents).toBe("");
    expect(veil.getAttribute("data-vaul-animate")).toBeNull();
    expect(veil.style.translate).toBe("");
    expect(panel.getAttribute("data-vaul-animate")).toBeNull();
    expect(panel.style.opacity).toBe("");
    expect(panel.style.translate).toBe("");
    expect(panel.style.scale).toBe("");
    expect(content.style.filter).toBe("");
    expect(inset.style.scale).toBe("");

    cleanup();
    renderSelectableSwipeHarness();

    const secondPanel = getMobilePanel();
    const secondProse = screen.getByText("Selectable message prose");

    if (secondPanel === null) {
      throw new Error("Expected second mobile sidebar panel");
    }

    act(() => {
      vi.advanceTimersByTime(MOBILE_REALIZE_TIMEOUT_MS + 16);
    });
    expect(secondPanel.style.opacity).toBe("0.001");

    fireTouch(secondProse, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(220, 160));

    expect(secondPanel.getAttribute("data-vaul-animate")).toBe("false");
    expect(Number.parseFloat(secondPanel.style.opacity)).toBeGreaterThan(0.5);

    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(secondPanel.getAttribute("data-vaul-animate")).toBe("false");
    expect(Number.parseFloat(secondPanel.style.opacity)).toBeGreaterThan(0.5);

    fireTouchEnd(window, createTouch(220, 160));
    settleMobileToggle();
    expect(secondPanel.dataset.state).toBe("open");
  });

  it("never writes inline willChange, whose layer change would repaint the list mid-swipe", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    settleMobileRealization();

    const panel = getMobilePanel();
    const content = panel?.querySelector('[data-sidebar="sidebar"]');
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
    const veil = document.querySelector("[data-sidebar-mobile-veil]");
    const inset = document.querySelector('[data-sidebar="inset"]');
    const prose = screen.getByText("Selectable message prose");

    if (
      panel === null ||
      !(content instanceof HTMLElement) ||
      !(veil instanceof HTMLElement) ||
      !(inset instanceof HTMLElement)
    ) {
      throw new Error("Expected mobile sidebar elements");
    }

    expect(panel.className).toContain(
      "motion-safe:will-change-[translate,scale,opacity]",
    );

    const trackWillChange = (el: HTMLElement) => {
      const writes: string[] = [];
      const raw = el.style;

      const proxy = new Proxy(raw, {
        get(target, prop) {
          const val = Reflect.get(target, prop, target);

          return typeof val === "function" ? val.bind(target) : val;
        },
        set(target, prop, val) {
          if (prop === "willChange") {
            writes.push(String(val));
          }

          return Reflect.set(target, prop, val, target);
        },
      });

      Object.defineProperty(el, "style", {
        configurable: true,
        get: () => proxy,
      });

      return writes;
    };

    const panelWrites = trackWillChange(panel);
    const backdropWrites = trackWillChange(backdrop);
    const veilWrites = trackWillChange(veil);
    const insetWrites = trackWillChange(inset);
    const contentWrites = trackWillChange(content);

    try {
      fireTouch(prose, "touchstart", createTouch(40, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(60, 160));

      expect(contentWrites).toHaveLength(0);
      expect(panelWrites).toHaveLength(0);
      expect(backdropWrites).toHaveLength(0);
      expect(veilWrites).toHaveLength(0);
      expect(insetWrites).toHaveLength(0);

      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(240, 160));
      expect(content.style.filter).toBe("");
      expect(contentWrites).toHaveLength(0);

      fireTouchEnd(window, createTouch(240, 160));
      settleMobileToggle();
      expect(panel.dataset.state).toBe("open");

      fireTouch(backdrop, "touchstart", createTouch(320, 160, 2));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(260, 160, 2));
      expect(content.style.filter).toBe("");
      expect(contentWrites).toHaveLength(0);

      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(40, 160, 2));
      expect(contentWrites).toHaveLength(0);

      fireTouchEnd(window, createTouch(40, 160, 2));
      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");
      expect(contentWrites).toHaveLength(0);
      expect(panelWrites).toHaveLength(0);
      expect(backdropWrites).toHaveLength(0);
      expect(veilWrites).toHaveLength(0);
      expect(insetWrites).toHaveLength(0);
    } finally {
      Reflect.deleteProperty(panel, "style");
      Reflect.deleteProperty(backdrop, "style");
      Reflect.deleteProperty(veil, "style");
      Reflect.deleteProperty(inset, "style");
      Reflect.deleteProperty(content, "style");
    }
  });

  it("settles swipe-open past 35% via WAAPI without animating static backdrop or content filter, and skips double drag writes on touchend", () => {
    vi.useFakeTimers();

    const originalAnimateDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );

    const animateCalls: Array<{
      target: HTMLElement;
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
      options: number | KeyframeAnimationOptions | undefined;
    }> = [];

    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value(
        this: HTMLElement,
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions,
      ) {
        animateCalls.push({ target: this, keyframes, options });

        return {
          cancel: vi.fn(),
          playState: "running",
        } as unknown as Animation;
      },
    });

    try {
      renderSelectableSwipeHarness();
      settleMobileRealization();

      const panel = getMobilePanel();
      const content = panel?.querySelector('[data-sidebar="sidebar"]');
      const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
      const veil = document.querySelector("[data-sidebar-mobile-veil]");
      const inset = document.querySelector('[data-sidebar="inset"]');
      const prose = screen.getByText("Selectable message prose");

      if (
        panel === null ||
        !(content instanceof HTMLElement) ||
        !(veil instanceof HTMLElement) ||
        !(inset instanceof HTMLElement)
      ) {
        throw new Error("Expected mobile sidebar elements");
      }

      fireTouch(prose, "touchstart", createTouch(40, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(240, 160));
      expect(content.style.filter).toBe("");

      const translateWritesOnRelease: string[] = [];
      const rawPanelStyle = panel.style;

      const panelStyleProxy = new Proxy(rawPanelStyle, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);

          return typeof value === "function" ? value.bind(target) : value;
        },
        set(target, prop, value) {
          if (prop === "translate") {
            translateWritesOnRelease.push(String(value));
          }

          return Reflect.set(target, prop, value, target);
        },
      });

      Object.defineProperty(panel, "style", {
        configurable: true,
        get: () => panelStyleProxy,
      });

      try {
        animateCalls.length = 0;
        fireTouchEnd(window, createTouch(245, 160));

        expect(translateWritesOnRelease).toEqual(["0px"]);
      } finally {
        Reflect.deleteProperty(panel, "style");
      }

      expect(panel.dataset.state).toBe("closed");
      expect(content.style.filter).toBe("");
      expect(animateCalls.map((call) => call.target)).toEqual([
        panel,
        veil,
        inset,
      ]);

      settleMobileToggle();
      expect(panel.dataset.state).toBe("open");
      expect(content.style.filter).toBe("");

      act(() => {
        vi.advanceTimersByTime(50);
      });

      animateCalls.length = 0;
      fireEvent.click(backdrop);

      expect(animateCalls.map((call) => call.target)).toEqual([
        panel,
        backdrop,
        veil,
        inset,
      ]);

      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");
      expect(content.style.filter).toBe("");
    } finally {
      if (originalAnimateDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "animate",
          originalAnimateDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "animate");
      }
    }
  });

  it("starts the close spring in the tap itself, ahead of the route commit that shares its first frame", () => {
    vi.useFakeTimers();

    const originalAnimateDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );

    const insetTextsDuringCloseAnimate: Array<string | null> = [];

    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value(this: HTMLElement) {
        const inset = document.querySelector('[data-sidebar="inset"]');
        insetTextsDuringCloseAnimate.push(inset?.textContent ?? null);

        return {
          cancel: vi.fn(),
          playState: "running",
        } as unknown as Animation;
      },
    });

    function RouteCloseHarness() {
      const [view, setView] = useState("Old view");
      const { closeMobileSidebar } = useSidebarActions();

      return (
        <>
          <Sidebar>
            <button
              type="button"
              onClick={() => {
                setView("New chat");
                closeMobileSidebar();
              }}
            >
              Open chat
            </button>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            <span data-testid="inset-view">{view}</span>
          </SidebarInset>
        </>
      );
    }

    try {
      render(
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider>
            <RouteCloseHarness />
          </SidebarProvider>
        </CompactViewportOverrideProvider>,
      );

      settleMobileRealization();
      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("open");

      insetTextsDuringCloseAnimate.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "Open chat" }));

      expect(screen.getByTestId("inset-view").textContent).toBe("New chat");
      expect(insetTextsDuringCloseAnimate.length).toBeGreaterThan(0);
      expect(
        insetTextsDuringCloseAnimate.every((text) =>
          text?.includes("Old view"),
        ),
      ).toBe(true);
      expect(getMobilePanel()?.dataset.state).toBe("open");

      settleMobileToggle();
      expect(getMobilePanel()?.dataset.state).toBe("closed");
    } finally {
      if (originalAnimateDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "animate",
          originalAnimateDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "animate");
      }
    }
  });

  it.each(["Close drawer", "Toggle Sidebar"])(
    "reverses an opening drawer at once when %s is tapped mid-slide",
    (closeButton) => {
      vi.useFakeTimers();

      function CloseableHarness() {
        const { closeMobileSidebar } = useSidebarActions();

        return (
          <>
            <Sidebar>
              <button type="button" onClick={closeMobileSidebar}>
                Close drawer
              </button>
            </Sidebar>
            <SidebarInset>
              <SidebarTrigger />
              Main content
            </SidebarInset>
          </>
        );
      }

      render(
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider>
            <CloseableHarness />
          </SidebarProvider>
        </CompactViewportOverrideProvider>,
      );

      settleMobileRealization();

      const panel = getMobilePanel();

      if (panel === null) throw new Error("Expected mobile sidebar panel");

      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
      act(() => {
        vi.advanceTimersByTime(40);
      });

      fireEvent.click(
        screen.getByRole("button", { name: closeButton, hidden: true }),
      );
      expect(getDrawerPanelTranslate()).toBe(DRAWER_CLOSED_TRANSLATE);
      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");
      expect(panel.hasAttribute("inert")).toBe(true);
      expect(panel.style.translate).toBe("");
    },
  );

  it("maintains steady rAF pacing across consecutive frames without synchronous phase beating", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();

    const prose = screen.getByText("Selectable message prose");
    const panel = getMobilePanel();

    if (panel === null) throw new Error("Expected mobile sidebar panel");

    fireTouch(prose, "touchstart", createTouch(40, 160));
    fireTouch(window, "touchmove", createTouch(80, 160));

    const afterLeadingTranslate = panel.style.translate;

    fireTouch(window, "touchmove", createTouch(120, 160));
    fireTouch(window, "touchmove", createTouch(160, 160));
    expect(panel.style.translate).toBe(afterLeadingTranslate);

    act(() => {
      vi.advanceTimersByTime(20);
    });

    const afterFrame1Translate = panel.style.translate;
    expect(Number.parseFloat(afterFrame1Translate)).toBeGreaterThan(
      Number.parseFloat(afterLeadingTranslate),
    );

    vi.advanceTimersByTime(1);
    fireTouch(window, "touchmove", createTouch(210, 160));
    expect(panel.style.translate).toBe(afterFrame1Translate);

    act(() => {
      vi.advanceTimersByTime(20);
    });

    expect(Number.parseFloat(panel.style.translate)).toBeGreaterThan(
      Number.parseFloat(afterFrame1Translate),
    );
  });

  it("skips redundant closing-attribute and saturated backdrop writes on later drag frames", () => {
    vi.useFakeTimers();
    renderSelectableSwipeHarness();
    settleMobileRealization();

    const prose = screen.getByText("Selectable message prose");
    const panel = getMobilePanel();
    const backdrop = screen.getByTestId("sidebar-mobile-backdrop");

    if (panel === null) throw new Error("Expected mobile sidebar panel");

    fireTouch(prose, "touchstart", createTouch(30, 160));
    fireTouch(window, "touchmove", createTouch(170, 160));
    expect(backdrop.style.opacity).toBe("1");

    const removeAttrSpy = vi.spyOn(panel, "removeAttribute");
    const opacityWrites: string[] = [];
    const originalStyle = backdrop.style;

    const trackedStyle = new Proxy(originalStyle, {
      set(target, prop, value, receiver) {
        if (prop === "opacity") {
          opacityWrites.push(String(value));
        }

        return Reflect.set(target, prop, value, receiver);
      },
    });

    Object.defineProperty(backdrop, "style", {
      configurable: true,
      get: () => trackedStyle,
    });

    try {
      act(() => {
        vi.advanceTimersByTime(20);
      });

      fireTouch(window, "touchmove", createTouch(220, 160));

      act(() => {
        vi.advanceTimersByTime(20);
      });

      fireTouch(window, "touchmove", createTouch(280, 160));

      act(() => {
        vi.advanceTimersByTime(20);
      });

      expect(
        removeAttrSpy.mock.calls.some(
          ([attr]) => attr === "data-sidebar-mobile-closing",
        ),
      ).toBe(false);
      expect(opacityWrites).toHaveLength(0);
    } finally {
      Reflect.deleteProperty(backdrop, "style");
    }
  });

  it("waits for WAAPI finished promises before committing open and firing landing haptic", async () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();

    const originalAnimateDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );

    const pendingFinishedResolvers: Array<() => void> = [];

    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value(this: HTMLElement) {
        const finished = new Promise<void>((resolve) => {
          pendingFinishedResolvers.push(resolve);
        });

        return {
          cancel: vi.fn(),
          playState: "running",
          finished,
        } as unknown as Animation;
      },
    });

    try {
      renderSelectableSwipeHarness();
      settleMobileRealization();

      const prose = screen.getByText("Selectable message prose");
      const panel = getMobilePanel();

      if (panel === null) throw new Error("Expected mobile sidebar panel");

      fireTouch(prose, "touchstart", createTouch(30, 160));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(210, 160));
      vi.advanceTimersByTime(8);
      fireTouchEnd(window, createTouch(210, 160));

      expect(pendingFinishedResolvers.length).toBeGreaterThan(0);

      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");
      expect(shell.messages()).toEqual([]);

      await act(async () => {
        for (const resolve of pendingFinishedResolvers.splice(0)) {
          resolve();
        }

        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(panel.dataset.state).toBe("open");
      expect(shell.messages()).toEqual([
        { type: "haptic", kind: "impact-light" },
      ]);

      act(() => {
        vi.advanceTimersByTime(50);
      });

      pendingFinishedResolvers.length = 0;
      fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
      settleMobileToggle();

      await act(async () => {
        for (const resolve of pendingFinishedResolvers.splice(0)) {
          resolve();
        }

        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(panel.dataset.state).toBe("closed");

      pendingFinishedResolvers.length = 0;
      fireTouch(prose, "touchstart", createTouch(30, 160, 2));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(210, 160, 2));
      vi.advanceTimersByTime(8);
      fireTouchEnd(window, createTouch(210, 160, 2));

      const interruptedResolvers = pendingFinishedResolvers.splice(0);
      expect(interruptedResolvers.length).toBeGreaterThan(0);

      fireTouch(prose, "touchstart", createTouch(30, 160, 3));
      vi.advanceTimersByTime(16);
      fireTouch(window, "touchmove", createTouch(45, 160, 3));
      vi.advanceTimersByTime(120);
      fireTouchEnd(window, createTouch(45, 160, 3));

      await act(async () => {
        for (const resolve of [
          ...interruptedResolvers,
          ...pendingFinishedResolvers.splice(0),
        ]) {
          resolve();
        }

        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      settleMobileToggle();
      expect(panel.dataset.state).toBe("closed");
      expect(shell.messages()).toEqual([
        { type: "haptic", kind: "impact-light" },
        { type: "haptic", kind: "impact-light" },
      ]);
    } finally {
      if (originalAnimateDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "animate",
          originalAnimateDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "animate");
      }
    }
  });

  it("fires instant haptic on thread-row touchend without double-buzzing and ignores scrolls, swipes, long-presses, and row buttons", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    const store = createStore();
    store.set(visibleChatIdsAtom, ["thr_visible"]);

    function ThreadTapHarness() {
      const { closeMobileSidebar } = useSidebarActions();
      const playChatOpenHaptic = useChatOpenHaptic();

      const openRow = (id: string) => {
        closeMobileSidebar();
        playChatOpenHaptic(id);
      };

      return (
        <>
          <Sidebar>
            <div
              data-testid="sidebar-scroller"
              style={{ overflowY: "auto", height: 200 }}
            >
              <a
                href="/threads/thr_1"
                data-sidebar-thread-id="thr_1"
                onClick={(event) => {
                  event.preventDefault();
                  openRow("thr_1");
                }}
              >
                Thread 1
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                  }}
                >
                  Menu
                </button>
              </a>
              <a
                href="/threads/thr_visible"
                data-sidebar-thread-id="thr_visible"
                onClick={(event) => {
                  event.preventDefault();
                  openRow("thr_visible");
                }}
              >
                Visible Thread
              </a>
              <a
                href="/threads/thr_click"
                data-sidebar-thread-id="thr_click"
                onClick={(event) => {
                  event.preventDefault();
                  openRow("thr_click");
                }}
              >
                Click Thread
              </a>
            </div>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
            Main content
          </SidebarInset>
        </>
      );
    }

    render(
      <JotaiProvider store={store}>
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider defaultOpenMobile>
            <ThreadTapHarness />
          </SidebarProvider>
        </CompactViewportOverrideProvider>
      </JotaiProvider>,
    );

    const threadLink = screen.getByRole("link", { name: /Thread 1/u });
    const visibleLink = screen.getByRole("link", { name: "Visible Thread" });
    const clickLink = screen.getByRole("link", { name: "Click Thread" });
    const nestedButton = screen.getByRole("button", { name: "Menu" });

    fireTouch(threadLink, "touchstart", createTouch(80, 100));
    fireTouchEnd(threadLink, createTouch(82, 101));

    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);

    fireEvent.click(threadLink);
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
    settleMobileToggle();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);

    fireTouch(visibleLink, "touchstart", createTouch(80, 140, 2));
    fireTouchEnd(visibleLink, createTouch(80, 140, 2));
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);
    fireEvent.click(visibleLink);
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);
    settleMobileToggle();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    const countBeforeIgnored = shell.messages().length;

    fireTouch(threadLink, "touchstart", createTouch(80, 100, 3));
    fireTouch(threadLink, "touchmove", createTouch(80, 124, 3));
    fireTouchEnd(threadLink, createTouch(80, 124, 3));
    expect(shell.messages()).toHaveLength(countBeforeIgnored);

    fireTouch(threadLink, "touchstart", createTouch(120, 100, 4));
    fireTouch(threadLink, "touchmove", createTouch(90, 100, 4));
    fireTouchEnd(threadLink, createTouch(90, 100, 4));
    expect(shell.messages()).toHaveLength(countBeforeIgnored);

    fireTouch(threadLink, "touchstart", createTouch(80, 100, 5));
    vi.advanceTimersByTime(460);
    fireTouchEnd(threadLink, createTouch(80, 100, 5));
    expect(shell.messages()).toHaveLength(countBeforeIgnored);

    fireTouch(nestedButton, "touchstart", createTouch(220, 100, 6));
    fireTouchEnd(nestedButton, createTouch(220, 100, 6));
    expect(shell.messages()).toHaveLength(countBeforeIgnored);

    fireEvent.click(clickLink);
    expect(shell.messages()).toHaveLength(countBeforeIgnored + 1);
  });

  it("deduplicates delayed iOS WebKit clicks up to 500ms and clears pending handoff on a new touchstart", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    const store = createStore();
    store.set(visibleChatIdsAtom, ["thr_visible"]);

    function DelayedClickTapHarness() {
      const { closeMobileSidebar } = useSidebarActions();
      const playChatOpenHaptic = useChatOpenHaptic();

      const openRow = (id: string) => {
        closeMobileSidebar();
        playChatOpenHaptic(id);
      };

      return (
        <>
          <Sidebar>
            <div data-testid="panel-body">
              <a
                href="/threads/thr_1"
                data-sidebar-thread-id="thr_1"
                onClick={(event) => {
                  event.preventDefault();
                  openRow("thr_1");
                }}
              >
                Thread 1
              </a>
              <a
                href="/threads/thr_visible"
                data-sidebar-thread-id="thr_visible"
                onClick={(event) => {
                  event.preventDefault();
                  openRow("thr_visible");
                }}
              >
                Visible Thread
              </a>
              <button type="button">Other Control</button>
            </div>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger />
          </SidebarInset>
        </>
      );
    }

    render(
      <JotaiProvider store={store}>
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider defaultOpenMobile>
            <DelayedClickTapHarness />
          </SidebarProvider>
        </CompactViewportOverrideProvider>
      </JotaiProvider>,
    );

    const threadLink = screen.getByRole("link", { name: "Thread 1" });
    const visibleLink = screen.getByRole("link", { name: "Visible Thread" });
    const otherButton = screen.getByRole("button", { name: "Other Control" });
    const toggleButton = screen.getByRole("button", { name: "Toggle Sidebar" });

    fireTouch(threadLink, "touchstart", createTouch(80, 100, 1));
    fireTouchEnd(threadLink, createTouch(80, 100, 1));
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);

    vi.advanceTimersByTime(200);
    fireEvent.click(threadLink);
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
    settleMobileToggle();

    fireEvent.click(toggleButton);
    settleMobileToggle();
    expect(shell.messages()).toHaveLength(2);

    fireTouch(visibleLink, "touchstart", createTouch(80, 140, 2));
    fireTouchEnd(visibleLink, createTouch(80, 140, 2));
    expect(shell.messages()).toHaveLength(3);

    vi.advanceTimersByTime(350);
    fireEvent.click(visibleLink);
    expect(shell.messages()).toHaveLength(3);
    settleMobileToggle();

    fireEvent.click(toggleButton);
    settleMobileToggle();
    expect(shell.messages()).toHaveLength(4);

    fireTouch(threadLink, "touchstart", createTouch(80, 100, 3));
    fireTouchEnd(threadLink, createTouch(80, 100, 3));
    expect(shell.messages()).toHaveLength(5);

    fireTouch(otherButton, "touchstart", createTouch(200, 100, 4));
    fireEvent.click(threadLink);
    expect(shell.messages()).toHaveLength(6);
    settleMobileToggle();

    fireEvent.click(toggleButton);
    settleMobileToggle();
    expect(shell.messages()).toHaveLength(7);

    fireTouch(visibleLink, "touchstart", createTouch(80, 140, 5));
    fireTouchEnd(visibleLink, createTouch(80, 140, 5));
    expect(shell.messages()).toHaveLength(8);

    vi.advanceTimersByTime(510);
    fireEvent.click(visibleLink);
    expect(shell.messages()).toHaveLength(9);
  });

  it("fires instant haptic on opt-in [data-sidebar-thread-tap] buttons, dedupes click, skips disabled ones, and marks inset pan-y", () => {
    vi.useFakeTimers();
    const shell = installNativeShellForTest();
    const store = createStore();

    function ThreadTapButtonHarness() {
      const { closeMobileSidebar } = useSidebarActions();
      const playChatOpenHaptic = useChatOpenHaptic();

      const openThreadFromButton = (id: string) => {
        closeMobileSidebar();
        playChatOpenHaptic(id);
      };

      return (
        <>
          <Sidebar>
            <div className="ctf-card-body" data-answer-card="open">
              <button
                type="button"
                data-sidebar-thread-tap=""
                onClick={() => openThreadFromButton("thr_open")}
              >
                Choose in the chat
              </button>
              <button type="button" data-sidebar-thread-tap="" disabled>
                Disabled reply
              </button>
              <button type="button">Quick answer</button>
            </div>
          </Sidebar>
          <SidebarInset>
            <div data-sidebar-swipe-selectable>Inset content</div>
          </SidebarInset>
        </>
      );
    }

    render(
      <JotaiProvider store={store}>
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider defaultOpenMobile>
            <ThreadTapButtonHarness />
          </SidebarProvider>
        </CompactViewportOverrideProvider>
      </JotaiProvider>,
    );

    const inset = document.querySelector('[data-sidebar="inset"]');
    expect(inset?.className).toContain("max-md:touch-pan-y");

    const optInBtn = screen.getByRole("button", { name: "Choose in the chat" });
    const disabledBtn = screen.getByRole("button", { name: "Disabled reply" });
    const regularBtn = screen.getByRole("button", { name: "Quick answer" });

    fireTouch(disabledBtn, "touchstart", createTouch(80, 140, 1));
    fireTouchEnd(disabledBtn, createTouch(80, 140, 1));
    expect(shell.messages()).toEqual([]);

    fireTouch(regularBtn, "touchstart", createTouch(80, 180, 2));
    fireTouchEnd(regularBtn, createTouch(80, 180, 2));
    expect(shell.messages()).toEqual([]);

    fireTouch(optInBtn, "touchstart", createTouch(80, 100, 3));
    fireTouchEnd(optInBtn, createTouch(80, 100, 3));
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);

    fireEvent.click(optInBtn);
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
    settleMobileToggle();
  });

  it("replaces an idle pointerdown swipe session on SidebarInset when touchstart follows without aborting swipe", () => {
    vi.useFakeTimers();

    renderSelectableSwipeHarness();
    settleMobileRealization();

    const prose = screen.getByText("Selectable message prose");
    const panel = getMobilePanel();
    expect(panel?.dataset.state).toBe("closed");

    firePointer(prose, "pointerdown", 30, 160, 1);
    fireTouch(prose, "touchstart", createTouch(30, 160, 7));
    vi.advanceTimersByTime(16);
    fireTouch(window, "touchmove", createTouch(210, 160, 7));
    vi.advanceTimersByTime(8);
    fireTouchEnd(window, createTouch(210, 160, 7));
    settleMobileToggle();

    expect(panel?.dataset.state).toBe("open");
  });
});

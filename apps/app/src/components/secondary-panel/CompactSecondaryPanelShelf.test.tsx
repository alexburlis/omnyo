// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import { MobilePanelTabPager } from "./MobilePanelTabPager";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import {
  getCompactSecondaryPanelPresentation,
  setCompactSecondaryPanelDragging,
} from "@/components/ui/secondary-panel-shelf-visibility";
import { setCompactSidebarDrawerShowing } from "@/components/ui/sidebar-mobile-drawer-visibility";

vi.mock("@/lib/native-shell/native-shell", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/native-shell/native-shell")>();

  return {
    ...actual,
    shellHaptic: vi.fn(),
  };
});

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
  target: Element | Window,
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  touch: Touch,
  timeStamp?: number,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: {
      value:
        type === "touchend" || type === "touchcancel"
          ? createTouchList()
          : createTouchList(touch),
    },
    changedTouches: { value: createTouchList(touch) },
    ...(timeStamp === undefined ? {} : { timeStamp: { value: timeStamp } }),
  });
  fireEvent(target, event);
}

function firePointer(
  target: Element | Window,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  clientX: number,
  clientY: number,
  options: {
    pointerId?: number;
    pointerType?: string;
    isPrimary?: boolean;
    button?: number;
    timeStamp?: number;
  } = {},
) {
  const {
    pointerId = 1,
    pointerType = "touch",
    isPrimary = true,
    button = 0,
    timeStamp,
  } = options;

  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
    isPrimary: { value: isPrimary },
    button: { value: button },
    clientX: { value: clientX },
    clientY: { value: clientY },
    ...(timeStamp === undefined ? {} : { timeStamp: { value: timeStamp } }),
  });
  fireEvent(target, event);
}

afterEach(() => {
  cleanup();
  setCompactSidebarDrawerShowing(false);
  setCompactSecondaryPanelDragging(false);
  delete document.documentElement.dataset.nativeTabBar;
  document.documentElement.style.removeProperty("--omnyo-safe-area-bottom");
  window.getSelection()?.removeAllRanges();
  vi.mocked(shellHaptic).mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderShelf(open: boolean, onClose = vi.fn()) {
  const view = render(
    <CompactSecondaryPanelShelf
      open={open}
      onClose={onClose}
      srLabel="Right panel"
    >
      <div data-testid="panel-body" />
    </CompactSecondaryPanelShelf>,
  );

  return { ...view, onClose };
}

describe("CompactSecondaryPanelShelf", () => {
  it("anchors to the right edge rather than the bottom", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.className).toContain("right-0");
    expect(shelf.className).toContain("inset-y-0");
    expect(shelf.className).not.toContain("bottom-0");
  });

  it("keeps portaled panel controls inside the device safe area", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.className).toContain("pt-[env(safe-area-inset-top)]");
    expect(shelf.className).toContain("pr-[env(safe-area-inset-right)]");
    expect(shelf.className).toContain(
      "pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))]",
    );
    expect(shelf.className).toContain("pl-[env(safe-area-inset-left)]");
  });

  it("fills the viewport without an opening transition", () => {
    const { rerender } = renderShelf(false);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.dataset.state).toBe("closed");
    expect(shelf.className).toContain("w-full");
    expect(shelf.className).toContain("translate-x-full");
    expect(shelf.className).toContain("data-[state=full]:translate-x-0");
    expect(shelf.className).not.toContain("width_");
    expect(shelf.className).not.toContain("transition:");

    rerender(
      <CompactSecondaryPanelShelf open onClose={vi.fn()} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(screen.getByTestId("secondary-panel-shelf").dataset.state).toBe(
      "full",
    );
  });

  it("stacks the full page panel above app chrome and below shared overlays", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.style.zIndex).toBe(
      String(APP_OVERLAY_LAYER.secondaryPanelFullPage),
    );
    expect(APP_OVERLAY_LAYER.secondaryPanelFullPage).toBeGreaterThan(
      APP_OVERLAY_LAYER.sidebarTrigger,
    );
    expect(APP_OVERLAY_LAYER.sharedPortaledOverlay).toBeGreaterThan(
      APP_OVERLAY_LAYER.secondaryPanelFullPage,
    );
  });

  it("finishes a closing swipe whose touched node remounts mid-drag", () => {
    const onClose = vi.fn();

    const view = (version: number) => (
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <div key={version} data-testid="panel-body" />
      </CompactSecondaryPanelShelf>
    );

    const { rerender } = render(view(1));
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", createTouch(60, 160));
    fireTouch(window, "touchmove", createTouch(100, 162));
    rerender(view(2));
    expect(body.isConnected).toBe(false);
    fireTouch(body, "touchmove", createTouch(240, 164));
    fireTouch(body, "touchend", createTouch(240, 164));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("yields a closing swipe that a nested handler claims while the touched node stays mounted", () => {
    const onClose = vi.fn();
    render(
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <div data-testid="claimer">
          <div data-testid="panel-body" />
        </div>
      </CompactSecondaryPanelShelf>,
    );
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });
    screen
      .getByTestId("claimer")
      .addEventListener("touchmove", (event) => event.preventDefault(), {
        passive: false,
      });
    const body = screen.getByTestId("panel-body");

    fireTouch(body, "touchstart", createTouch(60, 160));
    fireTouch(body, "touchmove", createTouch(240, 164));
    fireTouch(body, "touchend", createTouch(240, 164));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("navigates tab swipes without dismissing while preserving body dismissal", () => {
    const onClose = vi.fn();

    const tabs = ["README.md", "package.json", "AGENTS.md"].map((label) => ({
      id: label,
      label,
      ariaLabel: label,
      leadingVisual: null,
      onSelect: vi.fn(),
      onClose: null,
    }));

    render(
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <MobilePanelTabPager
          activeTabId="package.json"
          fixedTabs={[]}
          tabs={tabs}
          newTabControl={null}
        />
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 390 });
    const tab = screen.getByRole("button", { name: "package.json" });

    for (const endX of [280, 40]) {
      fireTouch(tab, "touchstart", createTouch(160, 20));
      fireTouch(tab, "touchmove", createTouch(endX, 20));
      fireTouch(tab, "touchend", createTouch(endX, 20));
      expect(onClose).not.toHaveBeenCalled();
    }

    expect(tabs[0].onSelect).toHaveBeenCalledOnce();
    expect(tabs[2].onSelect).toHaveBeenCalledOnce();

    const body = screen.getByTestId("panel-body");
    fireTouch(body, "touchstart", createTouch(60, 160));
    fireTouch(body, "touchmove", createTouch(240, 164));
    fireTouch(body, "touchend", createTouch(240, 164));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(["before touch", "after long press"])(
    "preserves text selection established %s instead of dismissing",
    (timing) => {
      const { onClose } = renderShelf(true);
      const shelf = screen.getByTestId("secondary-panel-shelf");
      const body = screen.getByTestId("panel-body");
      body.textContent = "Select this preview text";
      Object.defineProperty(shelf, "clientWidth", { value: 300 });

      const selectText = () => {
        const range = document.createRange();
        range.selectNodeContents(body);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        expect(document.getSelection()?.toString()).toBe(
          "Select this preview text",
        );
      };

      if (timing === "before touch") selectText();
      fireTouch(body, "touchstart", createTouch(60, 160));

      if (timing === "after long press") selectText();
      fireTouch(window, "touchmove", createTouch(240, 164));
      fireTouch(window, "touchend", createTouch(240, 164));

      expect(onClose).not.toHaveBeenCalled();
      expect(window.getSelection()?.toString()).toBe(
        "Select this preview text",
      );

      window.getSelection()?.removeAllRanges();
      fireTouch(body, "touchstart", createTouch(60, 160));
      fireTouch(window, "touchmove", createTouch(240, 164));
      fireTouch(window, "touchend", createTouch(240, 164));
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it("clears only its selected text on close so reopening restores swiping", () => {
    const onClose = vi.fn();

    const view = (open: boolean) => (
      <>
        <div data-testid="outside-selection">Outside selection</div>
        <CompactSecondaryPanelShelf
          open={open}
          onClose={onClose}
          srLabel="Right panel"
        >
          <div data-testid="panel-body">Preview selection</div>
        </CompactSecondaryPanelShelf>
      </>
    );

    const selectContents = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    };

    const { rerender } = render(view(true));

    selectContents(screen.getByTestId("outside-selection"));
    rerender(view(false));
    expect(window.getSelection()?.toString()).toBe("Outside selection");

    rerender(view(true));
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });
    selectContents(screen.getByTestId("panel-body"));
    rerender(view(false));
    expect(window.getSelection()?.isCollapsed).toBe(true);

    rerender(view(true));
    fireTouch(shelf, "touchstart", createTouch(60, 160));
    fireTouch(window, "touchmove", createTouch(240, 164));
    fireTouch(window, "touchend", createTouch(240, 164));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores a closing swipe from the left browser edge", () => {
    const { onClose } = renderShelf(true);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(shelf, "touchstart", createTouch(12, 160));
    fireTouch(window, "touchmove", createTouch(180, 164));
    fireTouch(window, "touchend", createTouch(180, 164));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("hides the closed shelf so it cannot cover the sidebar shelf", () => {
    renderShelf(false);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.dataset.state).toBe("closed");
    expect(shelf.style.zIndex).toBe(String(APP_OVERLAY_LAYER.secondaryPanel));
    expect(shelf.className).toContain("data-[state=closed]:invisible");
    expect(shelf.className).not.toContain("transition:");
  });

  it("moves the shelf with the finger and settles it with the page inset", () => {
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);
    const { onClose } = renderShelf(true);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(shelf, "touchstart", createTouch(60, 160));
    fireTouch(window, "touchmove", createTouch(210, 162));
    expect(shelf.style.translate).toBe("150px");
    expect(shelf.style.transition).toBe("none");
    expect(inset.style.translate).toBe("-150px");
    expect(inset.style.transition).toBe("none");

    fireTouch(window, "touchend", createTouch(210, 162));
    expect(onClose).toHaveBeenCalledOnce();
    expect(shelf.style.translate).toBe("300px");
    expect(inset.style.translate).toBe("0px");
    expect(shelf.style.transition).toMatch(
      /^translate \d+ms var\(--motion-ease-sheet\), visibility 0s linear \d+ms$/,
    );
    expect(inset.style.transition).toMatch(
      /^translate \d+ms var\(--motion-ease-sheet\)$/,
    );
    inset.remove();
  });

  it("marks the shelf inert while closed and interactive while open", () => {
    const { rerender } = renderShelf(false);
    expect(
      screen.getByTestId("secondary-panel-shelf").hasAttribute("inert"),
    ).toBe(true);

    rerender(
      <CompactSecondaryPanelShelf open onClose={vi.fn()} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(
      screen.getByTestId("secondary-panel-shelf").hasAttribute("inert"),
    ).toBe(false);
  });

  it("publishes the presentation so the page knows when to move aside", () => {
    const { rerender, unmount } = renderShelf(true);
    expect(getCompactSecondaryPanelPresentation()).toBe("full");

    rerender(
      <CompactSecondaryPanelShelf
        open={false}
        onClose={vi.fn()}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(getCompactSecondaryPanelPresentation()).toBe("closed");

    rerender(
      <CompactSecondaryPanelShelf open onClose={vi.fn()} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    expect(getCompactSecondaryPanelPresentation()).toBe("full");

    unmount();
    expect(getCompactSecondaryPanelPresentation()).toBe("closed");
  });

  it("closes on Escape only while open", () => {
    const { onClose, rerender } = renderShelf(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <CompactSecondaryPanelShelf open onClose={onClose} srLabel="Right panel">
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("contains focus, yields to nested overlays, and restores the trigger", () => {
    function FocusShelf() {
      const [open, setOpen] = useState(false);

      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open right panel
          </button>
          <CompactSecondaryPanelShelf
            open={open}
            onClose={() => setOpen(false)}
            srLabel="Right panel"
          >
            <button type="button">First action</button>
            <button type="button">Last action</button>
          </CompactSecondaryPanelShelf>
        </>
      );
    }

    render(<FocusShelf />);
    const trigger = screen.getByRole("button", { name: "Open right panel" });
    trigger.focus();
    fireEvent.click(trigger);
    const shelf = screen.getByRole("dialog", { name: "Right panel" });
    expect(document.activeElement).toBe(shelf);

    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "First action" }),
    );
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Last action" }),
    );

    const nestedAction = document.createElement("button");
    nestedAction.setAttribute("data-omnyo-portaled-overlay", "");
    nestedAction.addEventListener("keydown", (event) => {
      if (event.key === "Escape") event.preventDefault();
    });
    document.body.appendChild(nestedAction);
    nestedAction.focus();
    fireEvent.keyDown(nestedAction, { key: "Tab" });
    expect(document.activeElement).toBe(nestedAction);
    fireEvent.keyDown(nestedAction, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Right panel" })).not.toBeNull();
    nestedAction.remove();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(shelf.getAttribute("data-state")).toBe("closed");
    expect(shelf.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("renders outside the transformed page so it does not slide with it", () => {
    renderShelf(true);

    const shelf = screen.getByTestId("secondary-panel-shelf");
    expect(shelf.closest('[data-sidebar="inset"]')).toBeNull();
    expect(shelf.parentElement).toBe(document.body);
  });

  it("opens on a left swipe from the main inset and supports back-and-forth swipes", () => {
    vi.useFakeTimers();
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    function Harness() {
      const [open, setOpen] = useState(false);

      return (
        <CompactSecondaryPanelShelf
          canSwipeOpen={!open}
          open={open}
          onClose={() => setOpen(false)}
          onOpen={() => setOpen(true)}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
        </CompactSecondaryPanelShelf>
      );
    }

    render(<Harness />);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(130, 162));
    expect(shelf.style.visibility).toBe("visible");
    expect(shelf.dataset.secondaryPanelDragging).toBe("true");
    expect(shelf.style.zIndex).toBe(
      String(APP_OVERLAY_LAYER.secondaryPanelFullPage),
    );
    expect(shelf.style.translate).toBe("150px");
    expect(inset.style.translate).toBe("-150px");

    fireTouch(window, "touchend", createTouch(130, 162));
    expect(shelf.dataset.state).toBe("closed");

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(shelf.dataset.state).toBe("full");
    expect(shelf.style.translate).toBe("");
    expect(shelf.style.visibility).toBe("");
    expect(shelf.dataset.secondaryPanelDragging).toBeUndefined();
    expect(inset.style.translate).toBe("");

    fireTouch(shelf, "touchstart", createTouch(60, 160));
    fireTouch(window, "touchmove", createTouch(210, 162));
    fireTouch(window, "touchend", createTouch(210, 162));
    expect(shelf.dataset.state).toBe("closed");
    expect(shelf.style.translate).toBe("300px");
    expect(shelf.style.transition).toMatch(/^translate \d+ms/);

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(shelf.style.translate).toBe("");

    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(120, 162));
    fireTouch(window, "touchend", createTouch(120, 162));
    expect(shelf.dataset.state).toBe("closed");

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(shelf.dataset.state).toBe("full");
    inset.remove();
  });

  it("cancels a short open swipe and clears drag styles after settling", () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={onOpen}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(250, 162));
    fireTouch(window, "touchend", createTouch(250, 162));
    expect(onOpen).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(shelf.style.translate).toBe("");
    expect(shelf.className).toContain("data-[state=closed]:invisible");
    expect(shelf.style.zIndex).toBe(String(APP_OVERLAY_LAYER.secondaryPanel));
    expect(inset.style.translate).toBe("");
    inset.remove();
  });

  it("ignores left swipes that start on inputs, horizontal scrollers, opposite drags, open sidebars, or drawers", () => {
    const onOpen = vi.fn();
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    const input = document.createElement("input");
    const scroller = document.createElement("div");
    scroller.style.overflowX = "auto";
    Object.defineProperty(scroller, "scrollWidth", { value: 500 });
    Object.defineProperty(scroller, "clientWidth", { value: 100 });
    inset.append(input, scroller);
    document.body.appendChild(inset);

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={onOpen}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(input, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(100, 162));
    fireTouch(window, "touchend", createTouch(100, 162));
    expect(onOpen).not.toHaveBeenCalled();

    fireTouch(scroller, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(100, 162));
    fireTouch(window, "touchend", createTouch(100, 162));
    expect(onOpen).not.toHaveBeenCalled();

    fireTouch(inset, "touchstart", createTouch(180, 160));
    fireTouch(window, "touchmove", createTouch(210, 160));
    fireTouch(window, "touchmove", createTouch(40, 160));
    fireTouch(window, "touchend", createTouch(40, 160));
    expect(onOpen).not.toHaveBeenCalled();

    setCompactSidebarDrawerShowing(true);
    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(100, 162));
    fireTouch(window, "touchend", createTouch(100, 162));
    expect(onOpen).not.toHaveBeenCalled();
    setCompactSidebarDrawerShowing(false);

    const drawer = document.createElement("div");
    drawer.setAttribute("data-persistent-drawer-content", "");
    drawer.setAttribute("data-state", "open");
    document.body.appendChild(drawer);
    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(100, 162));
    fireTouch(window, "touchend", createTouch(100, 162));
    expect(onOpen).not.toHaveBeenCalled();
    drawer.remove();

    inset.remove();
  });

  it("leaks zero window listeners across repeated pointerdown and touchstart sequences", () => {
    const trackedEvents = new Set([
      "pointermove",
      "pointerup",
      "pointercancel",
      "touchmove",
      "touchend",
      "touchcancel",
      "blur",
      "pagehide",
    ]);

    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={vi.fn()}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );

    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    const countTracked = (spy: typeof addSpy) =>
      spy.mock.calls.filter(([type]) => trackedEvents.has(String(type))).length;

    const initialAdded = countTracked(addSpy);
    const initialRemoved = countTracked(removeSpy);

    for (let index = 0; index < 5; index += 1) {
      firePointer(inset, "pointerdown", 280, 160, { pointerId: index + 1 });
      fireTouch(inset, "touchstart", createTouch(280, 160, index + 1));
      fireTouch(window, "touchend", createTouch(280, 160, index + 1));
    }

    expect(countTracked(addSpy) - initialAdded).toBeGreaterThan(0);
    expect(countTracked(addSpy) - initialAdded).toBe(
      countTracked(removeSpy) - initialRemoved,
    );

    inset.remove();
  });

  it("causes zero React re-renders during drag or cancelled peek and defers open and haptic until settle", () => {
    vi.useFakeTimers();
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    const onOpen = vi.fn();
    let renders = 0;

    function Harness() {
      renders += 1;

      return (
        <CompactSecondaryPanelShelf
          canSwipeOpen
          open={false}
          onClose={vi.fn()}
          onOpen={onOpen}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
        </CompactSecondaryPanelShelf>
      );
    }

    render(<Harness />);
    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });
    const rendersAfterMount = renders;

    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(250, 162));
    fireTouch(window, "touchmove", createTouch(240, 162));
    expect(renders).toBe(rendersAfterMount);

    fireTouch(window, "touchend", createTouch(240, 162));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(renders).toBe(rendersAfterMount);
    expect(onOpen).not.toHaveBeenCalled();
    expect(shellHaptic).not.toHaveBeenCalled();

    fireTouch(inset, "touchstart", createTouch(280, 160, 2));
    fireTouch(window, "touchmove", createTouch(120, 162, 2));
    expect(renders).toBe(rendersAfterMount);

    fireTouch(window, "touchend", createTouch(120, 162, 2));
    expect(onOpen).not.toHaveBeenCalled();
    expect(shellHaptic).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onOpen).toHaveBeenCalledOnce();
    expect(shellHaptic).toHaveBeenCalledWith("impact-light");
    inset.remove();
  });

  it("coalesces burst drag moves with leading-edge rAF and skips per-move document.querySelector", () => {
    vi.useFakeTimers();
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={vi.fn()}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );

    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    const querySpy = vi.spyOn(document, "querySelector");

    fireTouch(inset, "touchstart", createTouch(280, 160));
    fireTouch(window, "touchmove", createTouch(220, 162));

    const leadingTranslate = shelf.style.translate;
    expect(leadingTranslate).toBe("240px");

    const queriesAfterStart = querySpy.mock.calls.length;

    fireTouch(window, "touchmove", createTouch(180, 162));
    fireTouch(window, "touchmove", createTouch(130, 162));
    expect(shelf.style.translate).toBe(leadingTranslate);
    expect(querySpy.mock.calls.length).toBe(queriesAfterStart);

    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(shelf.style.translate).toBe("150px");
    expect(inset.style.translate).toBe("-150px");
    expect(querySpy.mock.calls.length).toBe(queriesAfterStart);

    inset.remove();
  });

  it("runs WAAPI compositor spring animations on release and commits open when finished resolves", async () => {
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    const onOpen = vi.fn();

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={onOpen}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );

    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    let resolvePanel!: () => void;
    let resolveInset!: () => void;

    const panelFinished = new Promise<void>((resolve) => {
      resolvePanel = resolve;
    });

    const insetFinished = new Promise<void>((resolve) => {
      resolveInset = resolve;
    });

    const panelAnimate = vi.fn(() => ({
      finished: panelFinished,
      cancel: vi.fn(),
      playState: "running",
    }));

    const insetAnimate = vi.fn(() => ({
      finished: insetFinished,
      cancel: vi.fn(),
      playState: "running",
    }));

    Object.defineProperty(shelf, "animate", {
      configurable: true,
      value: panelAnimate,
    });
    Object.defineProperty(inset, "animate", {
      configurable: true,
      value: insetAnimate,
    });

    fireTouch(inset, "touchstart", createTouch(280, 160, 1));
    fireTouch(window, "touchmove", createTouch(130, 162, 1));
    fireTouch(window, "touchend", createTouch(130, 162, 1));

    expect(panelAnimate).toHaveBeenCalledOnce();
    expect(insetAnimate).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();

    await act(async () => {
      resolvePanel();
      resolveInset();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onOpen).toHaveBeenCalledOnce();
    expect(shellHaptic).toHaveBeenCalledWith("impact-light");
    inset.remove();
  });

  it("blocks swipe starts in the bottom iOS home-indicator zone and honors safe-area bottom inset", () => {
    vi.useFakeTimers();
    vi.stubGlobal("innerHeight", 800);
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    const onOpen = vi.fn();

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={onOpen}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );

    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 300 });

    fireTouch(inset, "touchstart", createTouch(280, 760));
    fireTouch(window, "touchmove", createTouch(100, 760));
    fireTouch(window, "touchend", createTouch(100, 760));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onOpen).not.toHaveBeenCalled();

    document.documentElement.style.setProperty(
      "--omnyo-safe-area-bottom",
      "34px",
    );

    fireTouch(inset, "touchstart", createTouch(280, 750, 2));
    fireTouch(window, "touchmove", createTouch(100, 750, 2));
    fireTouch(window, "touchend", createTouch(100, 750, 2));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onOpen).not.toHaveBeenCalled();

    fireTouch(inset, "touchstart", createTouch(280, 740, 3));
    fireTouch(window, "touchmove", createTouch(100, 740, 3));
    fireTouch(window, "touchend", createTouch(100, 740, 3));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onOpen).toHaveBeenCalledOnce();
    inset.remove();
  });

  it.each(["touch", "pointer"] as const)(
    "never opens when a fast %s flick ends in cancel",
    (input) => {
      vi.useFakeTimers();
      const inset = document.createElement("main");
      inset.dataset.sidebar = "inset";
      document.body.appendChild(inset);

      const onOpen = vi.fn();

      render(
        <CompactSecondaryPanelShelf
          canSwipeOpen
          open={false}
          onClose={vi.fn()}
          onOpen={onOpen}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
        </CompactSecondaryPanelShelf>,
      );

      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 300 });

      if (input === "touch") {
        fireTouch(inset, "touchstart", createTouch(320, 160), 100);
        fireTouch(window, "touchmove", createTouch(260, 160), 110);
        fireTouch(window, "touchmove", createTouch(180, 160), 120);
        fireTouch(window, "touchcancel", createTouch(180, 160), 125);
      } else {
        firePointer(inset, "pointerdown", 320, 160, { timeStamp: 100 });
        firePointer(window, "pointermove", 260, 160, { timeStamp: 110 });
        firePointer(window, "pointermove", 180, 160, { timeStamp: 120 });
        firePointer(window, "pointercancel", 180, 160, { timeStamp: 125 });
      }

      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(onOpen).not.toHaveBeenCalled();
      expect(shellHaptic).not.toHaveBeenCalled();
      expect(shelf.style.translate).toBe("");
      expect(shelf.style.visibility).toBe("");
      expect(shelf.dataset.secondaryPanelDragging).toBeUndefined();
      expect(shelf.style.zIndex).toBe(String(APP_OVERLAY_LAYER.secondaryPanel));
      expect(inset.style.translate).toBe("");
      inset.remove();
    },
  );

  it.each(["blur", "pagehide", "visibilitychange"] as const)(
    "immediately cancels an active drag on %s without opening and ignores a stray touchend",
    (eventKind) => {
      vi.useFakeTimers();
      const inset = document.createElement("main");
      inset.dataset.sidebar = "inset";
      document.body.appendChild(inset);

      const onOpen = vi.fn();

      render(
        <CompactSecondaryPanelShelf
          canSwipeOpen
          open={false}
          onClose={vi.fn()}
          onOpen={onOpen}
          srLabel="Right panel"
        >
          <div data-testid="panel-body" />
        </CompactSecondaryPanelShelf>,
      );

      const shelf = screen.getByTestId("secondary-panel-shelf");
      Object.defineProperty(shelf, "clientWidth", { value: 300 });

      fireTouch(inset, "touchstart", createTouch(320, 160), 100);
      fireTouch(window, "touchmove", createTouch(140, 160), 110);
      expect(shelf.style.visibility).toBe("visible");

      if (eventKind === "blur") {
        fireEvent(window, new Event("blur"));
      } else if (eventKind === "pagehide") {
        fireEvent(window, new Event("pagehide"));
      } else {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
        fireEvent(document, new Event("visibilitychange"));
      }

      try {
        expect(shelf.style.translate).toBe("");
        expect(shelf.style.visibility).toBe("");
        expect(shelf.dataset.secondaryPanelDragging).toBeUndefined();
        expect(inset.style.translate).toBe("");

        fireTouch(window, "touchend", createTouch(80, 160), 120);
        act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(onOpen).not.toHaveBeenCalled();
        expect(shellHaptic).not.toHaveBeenCalled();
      } finally {
        if (eventKind === "visibilitychange") {
          Object.defineProperty(document, "hidden", {
            configurable: true,
            value: false,
          });
        }
      }

      inset.remove();
    },
  );

  it("blocks right-edge swipe starts only when data-native-tab-bar is active", () => {
    vi.useFakeTimers();
    vi.stubGlobal("innerWidth", 390);
    const inset = document.createElement("main");
    inset.dataset.sidebar = "inset";
    document.body.appendChild(inset);

    const onOpen = vi.fn();

    render(
      <CompactSecondaryPanelShelf
        canSwipeOpen
        open={false}
        onClose={vi.fn()}
        onOpen={onOpen}
        srLabel="Right panel"
      >
        <div data-testid="panel-body" />
      </CompactSecondaryPanelShelf>,
    );

    const shelf = screen.getByTestId("secondary-panel-shelf");
    Object.defineProperty(shelf, "clientWidth", { value: 390 });

    document.documentElement.dataset.nativeTabBar = "chats";
    fireTouch(inset, "touchstart", createTouch(380, 160));
    fireTouch(window, "touchmove", createTouch(160, 160));
    fireTouch(window, "touchend", createTouch(160, 160));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onOpen).not.toHaveBeenCalled();

    delete document.documentElement.dataset.nativeTabBar;
    fireTouch(inset, "touchstart", createTouch(380, 160, 2));
    fireTouch(window, "touchmove", createTouch(160, 160, 2));
    fireTouch(window, "touchend", createTouch(160, 160, 2));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onOpen).toHaveBeenCalledOnce();
    inset.remove();
  });
});

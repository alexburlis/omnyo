// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, type ContextType } from "react";
import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";
import { afterEach, vi } from "vitest";
import { describe, expect, it } from "vitest";
import {
  SecondaryPanelTabStrip,
  secondaryPanelTabsToClose,
  type SecondaryPanelTabStripProps,
} from "./SecondaryPanelTabStrip";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("secondary panel tab-strip edge fades", () => {
  it("keeps the desktop tab viewport outside the window drag region", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );

    const tabStrip = (usesDesktopChrome: boolean) =>
      createElement(SecondaryPanelTabStrip, {
        activeTabId: null,
        tabs: [],
        onReorderTab: vi.fn(),
        usesDesktopChrome,
        isPanelOpen: true,
      });

    const view = render(tabStrip(true));
    const viewport = view.container.querySelector(".no-scrollbar");
    expect(viewport?.className).toContain("[app-region:no-drag]");
    expect(viewport?.className).toContain("[-webkit-app-region:no-drag]");

    view.rerender(tabStrip(false));
    expect(
      view.container.querySelector(".no-scrollbar")?.className,
    ).not.toContain("app-region");
  });

  it("enlarges coarse-pointer close targets only for file previews", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );

    const { getByRole } = render(
      createElement(SecondaryPanelTabStrip, {
        activeTabId: "file-preview",
        tabs: [
          {
            label: "preview.html",
            isPinned: false,
            leadingVisual: null,
            statusLabel: null,
            onSelect: vi.fn(),
            onClose: vi.fn(),
            renderContent: () => null,
            tab: {
              environmentId: null,
              hostId: null,
              id: "file-preview",
              kind: "host-file-preview" as const,
              lineRange: null,
              path: "preview.html",
              threadId: null,
            },
          },
          {
            label: "Browser",
            isPinned: false,
            leadingVisual: null,
            statusLabel: null,
            onSelect: vi.fn(),
            onClose: vi.fn(),
            renderContent: () => null,
            tab: { id: "browser", kind: "new-tab" as const },
          },
        ],
        onReorderTab: vi.fn(),
        usesDesktopChrome: false,
        isPanelOpen: true,
      }),
    );

    expect(
      getByRole("button", { name: "Close preview.html" }).classList.contains(
        "max-md:pointer-coarse:min-h-9",
      ),
    ).toBe(true);
    expect(
      getByRole("button", { name: "Close Browser" }).classList.contains(
        "max-md:pointer-coarse:min-h-9",
      ),
    ).toBe(false);
  });

  it("observes the intrinsic tab row so async title changes refresh overflow", () => {
    const observed: Element[] = [];
    let resizeCallback: ResizeObserverCallback | undefined;
    let animationFrameCallback: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      animationFrameCallback = callback;

      return 1;
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {}
      },
    );

    const { container } = render(
      createElement(SecondaryPanelTabStrip, {
        activeTabId: "browser",
        tabs: [
          {
            label: "Browser",
            isPinned: false,
            leadingVisual: null,
            statusLabel: null,
            onSelect: vi.fn(),
            onClose: vi.fn(),
            renderContent: () => null,
            tab: { id: "browser", kind: "new-tab" },
          },
        ],
        onReorderTab: vi.fn(),
        usesDesktopChrome: false,
        isPanelOpen: true,
      }),
    );

    const viewport = container.querySelector(".no-scrollbar");

    const content = container.querySelector(
      "[data-secondary-panel-tab-content]",
    );

    const strip = container.querySelector(
      '[data-testid="secondary-panel-tab-strip"]',
    );

    expect(content).not.toBeNull();
    expect(strip).not.toBeNull();
    expect(observed).toContain(strip);
    expect(observed).toContain(viewport);
    expect(observed).toContain(content);
    expect(resizeCallback).toBeDefined();
    expect(container.querySelectorAll("[data-overflow-fade]")).toHaveLength(2);
    expect(
      container
        .querySelector("[data-overflow-fade='left']")
        ?.classList.contains("w-6"),
    ).toBe(true);

    const leftButton = container.querySelector<HTMLButtonElement>(
      '[aria-label="Scroll tabs left"]',
    );

    const rightButton = container.querySelector<HTMLButtonElement>(
      '[aria-label="Scroll tabs right"]',
    );

    expect(leftButton?.classList.contains("w-0")).toBe(true);
    expect(rightButton?.classList.contains("w-0")).toBe(true);

    const rightFade = container.querySelector("[data-overflow-fade='right']");
    expect(rightFade?.classList.contains("opacity-0")).toBe(true);
    Object.defineProperties(viewport!, {
      clientWidth: { configurable: true, value: 120 },
      scrollWidth: { configurable: true, value: 240 },
      scrollLeft: { configurable: true, value: 0, writable: true },
    });
    Object.defineProperty(strip!, "clientWidth", {
      configurable: true,
      value: 120,
    });
    Object.defineProperty(content!, "scrollWidth", {
      configurable: true,
      value: 240,
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
      animationFrameCallback?.(0);
    });
    expect(rightFade?.classList.contains("opacity-100")).toBe(true);

    const scrollRegion = container.querySelector(
      "[data-secondary-panel-tab-scroll-region]",
    );

    expect(strip?.children[0]).toBe(leftButton);
    expect(strip?.children[1]).toBe(scrollRegion);
    expect(strip?.children[2]).toBe(rightButton);
    expect(leftButton?.classList.contains("absolute")).toBe(false);
    expect(rightButton?.classList.contains("absolute")).toBe(false);
    expect(leftButton?.classList.contains("w-5")).toBe(true);
    expect(rightButton?.classList.contains("w-5")).toBe(true);
    expect(leftButton?.classList.contains("opacity-0")).toBe(true);
    expect(leftButton?.tabIndex).toBe(-1);
    expect(rightButton?.classList.contains("opacity-100")).toBe(true);
    expect(rightButton?.tabIndex).toBe(0);
    expect(rightButton?.classList.contains("bg-sidebar")).toBe(true);
    expect(
      rightButton?.classList.contains("hover:bg-surface-raised-solid"),
    ).toBe(true);
    expect(rightButton?.classList.contains("hover:bg-state-hover")).toBe(false);

    const scrollBy = vi.fn();
    Object.defineProperty(viewport!, "scrollBy", {
      configurable: true,
      value: scrollBy,
    });
    fireEvent.click(rightButton!);
    expect(scrollBy).toHaveBeenCalledWith({ left: 140, behavior: "instant" });

    rightButton?.focus();
    expect(document.activeElement).toBe(rightButton);
    viewport!.scrollLeft = 120;
    fireEvent.scroll(viewport!);
    act(() => animationFrameCallback?.(0));
    expect(rightButton?.classList.contains("w-5")).toBe(true);
    expect(rightButton?.classList.contains("opacity-0")).toBe(true);
    expect(leftButton?.classList.contains("w-5")).toBe(true);
    expect(rightButton?.getAttribute("aria-hidden")).toBe("true");
    expect(leftButton?.getAttribute("aria-hidden")).toBe("false");
    expect(document.activeElement).toBe(leftButton);

    Object.defineProperty(content!, "scrollWidth", {
      configurable: true,
      value: 100,
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
      animationFrameCallback?.(0);
    });
    expect(leftButton?.classList.contains("w-0")).toBe(true);
    expect(rightButton?.classList.contains("w-0")).toBe(true);
    expect(document.activeElement).toBe(
      container.querySelector('button[aria-pressed="true"]'),
    );
  });
});

describe("secondary panel tab-strip narrow labels", () => {
  it("fits whole icon slots, steps by one slot and keeps focused tabs visible", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = nextFrameId++;
      frames.set(id, callback);

      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });

    const flushFrame = () => {
      const pending = [...frames.values()];
      frames.clear();
      act(() => {
        for (const callback of pending) callback(0);
      });
    };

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

    const makeTab = (id: string, label: string) => ({
      label,
      isPinned: false,
      leadingVisual: createElement("span", { "data-icon": id }),
      statusLabel: null,
      onSelect: vi.fn(),
      onClose: vi.fn(),
      renderContent: () => null,
      tab: { id, kind: "new-tab" as const },
    });

    const tabs = [
      makeTab("one", "zsh"),
      makeTab("two", "zsh 2"),
      makeTab("three", "New tab"),
    ];

    const { container } = render(
      createElement(SecondaryPanelTabStrip, {
        activeTabId: "two",
        tabs,
        onReorderTab: vi.fn(),
        usesDesktopChrome: false,
        isPanelOpen: true,
      }),
    );

    const strip = container.querySelector<HTMLElement>(
      '[data-testid="secondary-panel-tab-strip"]',
    )!;

    const content = container.querySelector<HTMLElement>(
      "[data-secondary-panel-tab-content]",
    )!;

    const viewport = content.parentElement!;

    const scrollRegion = container.querySelector<HTMLElement>(
      "[data-secondary-panel-tab-scroll-region]",
    )!;

    const leftButton = container.querySelector<HTMLButtonElement>(
      '[aria-label="Scroll tabs left"]',
    )!;

    const rightButton = container.querySelector<HTMLButtonElement>(
      '[aria-label="Scroll tabs right"]',
    )!;

    const availableWidth = 75;

    const pillWidth = (wrapper: Element) =>
      wrapper.querySelector(".sr-only") === null ? 90 : 28;

    const wrappers = Array.from(
      content.querySelectorAll("[data-secondary-panel-tab]"),
    );

    expect(wrappers).toHaveLength(3);

    const contentWidth = () =>
      wrappers.reduce(
        (total, wrapper) => total + pillWidth(wrapper),
        4 * (wrappers.length - 1),
      );

    const stripWidth = () => Math.min(contentWidth(), availableWidth);

    wrappers.forEach((wrapper, index) => {
      Object.defineProperties(wrapper, {
        offsetWidth: { configurable: true, get: () => pillWidth(wrapper) },
        offsetLeft: {
          configurable: true,
          get: () =>
            wrappers
              .slice(0, index)
              .reduce((total, item) => total + pillWidth(item) + 4, 0),
        },
      });
    });

    for (const button of [leftButton, rightButton]) {
      Object.defineProperty(button, "offsetWidth", {
        configurable: true,
        get: () => (button.classList.contains("w-5") ? 20 : 0),
      });
    }

    Object.defineProperty(content, "scrollWidth", { get: contentWidth });
    Object.defineProperty(strip, "clientWidth", { get: stripWidth });
    Object.defineProperty(container, "clientWidth", { get: () => 200 });
    Object.defineProperties(viewport, {
      scrollWidth: { configurable: true, get: contentWidth },
      clientWidth: {
        configurable: true,
        get: () =>
          Number.parseFloat(scrollRegion.style.width) ||
          stripWidth() - leftButton.offsetWidth - rightButton.offsetWidth,
      },
      scrollLeft: { configurable: true, value: 0, writable: true },
    });
    container.getBoundingClientRect = () =>
      ({ right: availableWidth }) as DOMRect;
    strip.getBoundingClientRect = () => ({ right: stripWidth() }) as DOMRect;

    const scrollIntoViewOnResize = vi.fn();
    Object.defineProperty(wrappers[1]!, "scrollIntoView", {
      configurable: true,
      value: scrollIntoViewOnResize,
    });

    act(() => resizeCallback?.([], {} as ResizeObserver));
    expect(frames.size).toBe(1);
    act(() => resizeCallback?.([], {} as ResizeObserver));
    expect(frames.size).toBe(1);
    flushFrame();
    flushFrame();
    flushFrame();

    expect(
      Array.from(content.querySelectorAll("button[aria-pressed]")).every(
        (button) => button.querySelector(".sr-only") !== null,
      ),
    ).toBe(true);
    expect(scrollRegion.style.width).toBe("28px");
    expect(viewport.scrollLeft).toBe(32);
    expect(scrollIntoViewOnResize).not.toHaveBeenCalled();
    expect(viewport.classList.contains("snap-x")).toBe(true);
    expect(viewport.classList.contains("snap-mandatory")).toBe(true);
    expect(content.classList.contains("[&>*]:snap-start")).toBe(true);
    expect(content.classList.contains("[&_button]:ring-inset")).toBe(true);
    expect(
      container
        .querySelector("[data-overflow-fade='right']")
        ?.classList.contains("opacity-0"),
    ).toBe(true);
    expect(rightButton.classList.contains("opacity-100")).toBe(true);

    const scrollBy = vi.fn();
    Object.defineProperty(viewport, "scrollBy", {
      configurable: true,
      value: scrollBy,
    });
    fireEvent.click(rightButton);
    expect(scrollBy).toHaveBeenCalledWith({ left: 32, behavior: "instant" });

    viewport.scrollLeft = 0;
    fireEvent.wheel(viewport, { deltaY: 5 });
    expect(viewport.scrollLeft).toBe(0);
    fireEvent.wheel(viewport, { deltaY: 12 });
    expect(viewport.scrollLeft).toBe(32);
    fireEvent.wheel(viewport, { deltaY: 100 });
    expect(viewport.scrollLeft).toBe(64);
    fireEvent.wheel(viewport, { deltaY: 10 });
    fireEvent.wheel(viewport, { deltaY: -10 });
    expect(viewport.scrollLeft).toBe(64);
    fireEvent.wheel(viewport, { deltaY: -20 });
    expect(viewport.scrollLeft).toBe(32);
    viewport.scrollLeft = 0;

    expect(screen.getByRole("button", { name: "Close zsh 2" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close zsh" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "zsh 2" }));
    expect(tabs[1]!.onSelect).toHaveBeenCalledTimes(1);
    expect(tabs[1]!.onClose).not.toHaveBeenCalled();

    const lastWrapper = wrappers[2]!;
    const scrollIntoView = vi.fn();
    Object.defineProperty(lastWrapper, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });

    const lastButton = screen.getByRole("button", { name: "New tab" });

    const matches = vi
      .spyOn(lastButton, "matches")
      .mockImplementation((selector) => selector === ":focus-visible");

    act(() => lastButton.focus());
    expect(scrollIntoView).toHaveBeenCalledWith({
      inline: "nearest",
      block: "nearest",
    });

    scrollIntoView.mockClear();
    matches.mockImplementation(() => false);
    act(() => lastButton.blur());
    act(() => lastButton.focus());
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("drops inactive labels, then all labels, before a tab is cut to a sliver", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = nextFrameId++;
      frames.set(id, callback);

      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });

    const flushFrame = () => {
      const pending = [...frames.values()];
      frames.clear();
      act(() => {
        for (const callback of pending) callback(0);
      });
    };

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

    const makeTab = (
      id: string,
      label: string,
      statusLabel: string | null,
    ) => ({
      label,
      isPinned: false,
      leadingVisual: createElement("span", { "data-icon": id }),
      statusLabel,
      onSelect: vi.fn(),
      onClose: vi.fn(),
      renderContent: () => null,
      tab: { id, kind: "new-tab" as const },
    });

    const terminalTab = makeTab("term", "Terminal", "exited");

    const { container } = render(
      createElement(SecondaryPanelTabStrip, {
        activeTabId: "new",
        tabs: [terminalTab, makeTab("new", "New tab", null)],
        onReorderTab: vi.fn(),
        usesDesktopChrome: false,
        isPanelOpen: true,
      }),
    );

    const strip = container.querySelector<HTMLElement>(
      '[data-testid="secondary-panel-tab-strip"]',
    )!;

    const content = container.querySelector<HTMLElement>(
      "[data-secondary-panel-tab-content]",
    )!;

    let availableWidth = 400;
    let rowWidth = 460;

    const contentWidth = () =>
      Array.from(content.querySelectorAll("button[aria-pressed]")).reduce(
        (total, button) =>
          total + (button.querySelector(".sr-only") === null ? 90 : 28),
        0,
      );

    const stripWidth = () => Math.min(contentWidth(), availableWidth);

    Object.defineProperty(content, "scrollWidth", { get: contentWidth });
    Object.defineProperty(strip, "clientWidth", { get: stripWidth });
    Object.defineProperty(container, "clientWidth", { get: () => rowWidth });
    container.getBoundingClientRect = () =>
      ({ right: availableWidth }) as DOMRect;
    strip.getBoundingClientRect = () => ({ right: stripWidth() }) as DOMRect;

    const resize = (width: number, row = width + 60) => {
      availableWidth = width;
      rowWidth = row;
      act(() => resizeCallback?.([], {} as ResizeObserver));
      flushFrame();
      flushFrame();
      flushFrame();
    };

    const terminal = () =>
      screen.getByRole("button", { name: /^Terminal ?\(exited\)$/ });

    const newTab = () => screen.getByRole("button", { name: /^New tab$/ });

    const isIconOnly = (button: HTMLElement) =>
      button.querySelector(".sr-only") !== null;

    resize(400);
    expect(isIconOnly(terminal())).toBe(false);
    expect(isIconOnly(newTab())).toBe(false);

    resize(130);
    expect(isIconOnly(terminal())).toBe(true);
    expect(terminal().getAttribute("aria-label")).toBe("Terminal (exited)");
    expect(terminal().textContent).not.toContain("(exited)");
    expect(terminal().closest("[title]")?.getAttribute("title")).toBe(
      "Terminal (exited)",
    );
    expect(isIconOnly(newTab())).toBe(false);
    expect(screen.queryByRole("button", { name: "Close Terminal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close New tab" })).toBeTruthy();

    fireEvent.click(terminal());
    expect(terminalTab.onSelect).toHaveBeenCalledTimes(1);
    expect(terminalTab.onClose).not.toHaveBeenCalled();

    fireEvent(
      terminal(),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(terminalTab.onClose).toHaveBeenCalledTimes(1);

    resize(70);
    expect(isIconOnly(terminal())).toBe(true);
    expect(isIconOnly(newTab())).toBe(true);
    expect(newTab().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Close New tab" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close Terminal" })).toBeNull();

    resize(130);
    expect(isIconOnly(terminal())).toBe(true);
    expect(isIconOnly(newTab())).toBe(false);

    resize(190);
    expect(isIconOnly(terminal())).toBe(false);
    expect(isIconOnly(newTab())).toBe(false);
    expect(terminal().textContent).toContain("(exited)");

    resize(70);
    expect(isIconOnly(newTab())).toBe(true);

    resize(150, 300);
    expect(isIconOnly(terminal())).toBe(false);
    expect(isIconOnly(newTab())).toBe(false);
  });
});

function makeCloseMenuTabs(
  pinnedIndexes: readonly number[] = [],
): SecondaryPanelTabStripProps["tabs"] {
  return Array.from({ length: 4 }, (_, index) => ({
    label: `file-${index}.ts`,
    isPinned: pinnedIndexes.includes(index),
    leadingVisual: null,
    statusLabel: null,
    onSelect: vi.fn(),
    onClose: vi.fn(),
    renderContent: () => null,
    tab: { id: `tab-${index}`, kind: "new-tab" as const },
  }));
}

function closeCounts(tabs: SecondaryPanelTabStripProps["tabs"]) {
  return tabs.map((tab) => vi.mocked(tab.onClose).mock.calls.length);
}

function renderCloseMenuStrip(
  tabs: SecondaryPanelTabStripProps["tabs"],
  nativeBridge: ContextType<typeof NativeMenuBridgeContext> = null,
) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  render(
    createElement(
      NativeMenuBridgeContext.Provider,
      { value: nativeBridge },
      createElement(SecondaryPanelTabStrip, {
        activeTabId: "tab-3",
        tabs,
        onReorderTab: vi.fn(),
        usesDesktopChrome: false,
        isPanelOpen: true,
      }),
    ),
  );
}

describe("secondary panel tab close menu", () => {
  it("selects other tabs and tabs to the right, skipping pinned tabs", () => {
    const tabs = makeCloseMenuTabs([0, 3]);

    const closeIds = (tabId: string, scope: "self" | "others" | "right") =>
      secondaryPanelTabsToClose(tabs, tabId, scope).map((tab) => tab.tab.id);

    expect(closeIds("tab-1", "others")).toEqual(["tab-2"]);
    expect(closeIds("tab-1", "right")).toEqual(["tab-2"]);
    expect(closeIds("tab-0", "self")).toEqual([]);
    expect(closeIds("missing", "others")).toEqual([]);
  });

  it("keeps the app accessible while the tab menu is open", () => {
    renderCloseMenuStrip(makeCloseMenuTabs());

    fireEvent.contextMenu(screen.getByRole("button", { name: "file-2.ts" }));

    expect(screen.getByRole("menuitem", { name: "Close tab" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "file-1.ts" })).toBeTruthy();
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("closes the right-clicked tab", () => {
    const tabs = makeCloseMenuTabs();
    renderCloseMenuStrip(tabs);

    fireEvent.contextMenu(screen.getByRole("button", { name: "file-2.ts" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close tab" }));

    expect(closeCounts(tabs)).toEqual([0, 0, 1, 0]);
  });

  it("closes tabs to the right and selects the clicked tab when the active tab closes", () => {
    const tabs = makeCloseMenuTabs();
    renderCloseMenuStrip(tabs);

    fireEvent.contextMenu(screen.getByRole("button", { name: "file-1.ts" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Close tabs to the right" }),
    );

    expect(tabs[1]?.onSelect).toHaveBeenCalledTimes(1);
    expect(closeCounts(tabs)).toEqual([0, 0, 1, 1]);
  });

  it("closes other tabs and disables close-to-the-right on the last tab", () => {
    const tabs = makeCloseMenuTabs();
    renderCloseMenuStrip(tabs);

    fireEvent.contextMenu(screen.getByRole("button", { name: "file-3.ts" }));
    expect(
      screen
        .getByRole("menuitem", { name: "Close tabs to the right" })
        .getAttribute("data-disabled"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Close other tabs" }));

    expect(tabs[3]?.onSelect).not.toHaveBeenCalled();
    expect(closeCounts(tabs)).toEqual([1, 1, 1, 0]);
  });
});

it("collects the real tab context menu and closes only eligible other tabs natively", async () => {
  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const tabs = makeCloseMenuTabs([0, 3]);
  const reportError = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    expect(
      items.filter((item) => item.type === "item").map((item) => item.label),
    ).toEqual(["Close tab", "Close other tabs", "Close tabs to the right"]);
    expect(
      items.find(
        (item) =>
          item.type === "item" && item.label === "Close tabs to the right",
      ),
    ).toMatchObject({ enabled: false });

    return (
      items.find(
        (item) => item.type === "item" && item.label === "Close other tabs",
      )?.id ?? null
    );
  });

  renderCloseMenuStrip(tabs, { show, navigate: vi.fn(), reportError });
  fireEvent.contextMenu(screen.getByRole("button", { name: "file-2.ts" }));
  await waitFor(() => expect(closeCounts(tabs)).toEqual([0, 1, 0, 0]));
  expect(show).toHaveBeenCalledOnce();
  expect(reportError).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});

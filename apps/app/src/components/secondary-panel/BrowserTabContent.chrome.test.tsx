// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  OmnyoDesktopBrowserApi,
  OmnyoDesktopBrowserState,
} from "@omnyo/desktop-contract";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOmnyoDesktopApi,
  createNoopDesktopBrowserApi,
} from "@/test/omnyo-desktop-test-utils";
import { BrowserTabContent } from "./BrowserTabContent";

const desktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos" as const,
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

interface BrowserChromeHarness {
  api: OmnyoDesktopBrowserApi;
  emitState: (state: OmnyoDesktopBrowserState) => void;
  emitNativeFocus: (tabId: string) => void;
  focus: ReturnType<typeof vi.fn>;
  goBack: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function createBrowserChromeHarness(): BrowserChromeHarness {
  const stateListeners = new Set<(state: OmnyoDesktopBrowserState) => void>();
  const focusListeners = new Set<(tabId: string) => void>();
  const focus = vi.fn();
  const goBack = vi.fn();
  const stop = vi.fn();

  const api: OmnyoDesktopBrowserApi = {
    ...createNoopDesktopBrowserApi(),
    goBack,
    focus,
    stop,
    onState(listener) {
      stateListeners.add(listener);

      return () => stateListeners.delete(listener);
    },
    onFocus(listener) {
      focusListeners.add(listener);

      return () => focusListeners.delete(listener);
    },
  };

  return {
    api,
    emitState(state) {
      for (const listener of stateListeners) listener(state);
    },
    emitNativeFocus(tabId) {
      for (const listener of focusListeners) listener(tabId);
    },
    focus,
    goBack,
    stop,
  };
}

function browserState(
  overrides: Partial<OmnyoDesktopBrowserState> = {},
): OmnyoDesktopBrowserState {
  return {
    tabId: "browser:test",
    url: "https://example.com/docs",
    title: "Example docs",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    errorText: null,
    ...overrides,
  };
}

function renderBrowserChrome(
  harness: BrowserChromeHarness,
  initialUrl = "",
  options: {
    canHandleBrowserCommands?: boolean;
    canShowNativeBrowserView?: boolean;
    onNativeFocus?: () => void;
  } = {},
) {
  window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, harness.api);

  return render(
    <TooltipProvider>
      <BrowserTabContent
        tabId="browser:test"
        initialUrl={initialUrl}
        addressFocusRequest={null}
        canHandleBrowserCommands={options.canHandleBrowserCommands}
        canShowNativeBrowserView={options.canShowNativeBrowserView ?? false}
        onNativeFocus={options.onNativeFocus}
        visibilityCoordinator={null}
        environmentId={null}
        threadId="thread-1"
        onUpdate={() => {}}
      />
    </TooltipProvider>,
  );
}

describe("BrowserTabContent persistent navigation", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    delete window.omnyoDesktop;
  });

  it("keeps navigation visible while loading and preserves the stop action", () => {
    const harness = createBrowserChromeHarness();
    renderBrowserChrome(harness, "https://example.com/docs");

    act(() => harness.emitState(browserState({ isLoading: true })));

    const stopButton = screen.getByRole("button", { name: "Stop loading" });
    fireEvent.click(stopButton);
    expect(harness.stop).toHaveBeenCalledWith("browser:test");
  });

  it("reports host focus inside the browser so the desktop reloads the tab", () => {
    const harness = createBrowserChromeHarness();
    const setHostFocus = vi.fn();
    harness.api.setHostFocus = setHostFocus;
    const outside = document.createElement("button");
    document.body.append(outside);
    const view = renderBrowserChrome(harness, "https://example.com/docs");

    const address = screen.getByRole("textbox", {
      name: /Address and search bar/,
    });

    const reload = screen.getByRole("button", { name: /Reload/ });

    act(() => address.focus());
    act(() => reload.focus());
    expect(document.activeElement).toBe(reload);
    expect(setHostFocus.mock.calls).toEqual([
      ["browser:test"],
      ["browser:test"],
    ]);

    act(() => outside.focus());
    expect(setHostFocus).toHaveBeenLastCalledWith(null);

    act(() => address.focus());
    setHostFocus.mockClear();
    view.unmount();
    expect(setHostFocus).toHaveBeenCalledWith(null);
    outside.remove();
  });

  it("preserves browser navigation actions", () => {
    const harness = createBrowserChromeHarness();
    renderBrowserChrome(harness, "https://example.com/docs");

    act(() => harness.emitState(browserState({ canGoBack: true })));
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(harness.goBack).toHaveBeenCalledWith("browser:test");
  });

  it.each(["", "https://example.com/docs"])(
    "moves focus from the address bar to the page after submitting from %s",
    async (initialUrl) => {
      const harness = createBrowserChromeHarness();
      const navigate = vi.spyOn(harness.api, "navigate");
      renderBrowserChrome(harness, initialUrl, {
        canHandleBrowserCommands: true,
        canShowNativeBrowserView: true,
      });

      const address = screen.getByRole("textbox", {
        name: /Address and search bar/,
      });

      act(() => address.focus());
      fireEvent.change(address, { target: { value: "google.com" } });
      fireEvent.submit(address.closest("form")!);

      expect(navigate).toHaveBeenCalledWith({
        tabId: "browser:test",
        url: "https://google.com",
      });
      expect(document.activeElement).not.toBe(address);
      await waitFor(() =>
        expect(harness.focus).toHaveBeenCalledWith("browser:test"),
      );
    },
  );

  it.each(["End control", "Take over"])(
    "releases native control with %s",
    async (action) => {
      const harness = createBrowserChromeHarness();
      const releaseControl = vi.fn();
      harness.api.releaseControl = releaseControl;
      harness.api.getControl = async () => ({
        tabId: "browser:test",
        threadId: "thread-1",
        control: {
          leaseId: "lease-1",
          controllerLabel: "Browser agent",
          expiresAt: Date.now() + 60_000,
        },
      });
      renderBrowserChrome(harness, "https://example.com/docs");

      const button = await screen.findByRole("button", {
        name: action,
      });

      harness.focus.mockClear();
      fireEvent.click(button);
      expect(releaseControl).toHaveBeenCalledWith("browser:test");

      if (action === "Take over")
        expect(harness.focus).toHaveBeenCalledWith("browser:test");
      else expect(harness.focus).not.toHaveBeenCalled();
    },
  );

  it("restores a browser without taking focus and still reports explicit page focus", async () => {
    const harness = createBrowserChromeHarness();
    const onNativeFocus = vi.fn();
    renderBrowserChrome(harness, "https://example.com/docs", {
      canHandleBrowserCommands: true,
      canShowNativeBrowserView: true,
      onNativeFocus,
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Address and search bar")).not.toBeNull(),
    );
    expect(harness.focus).not.toHaveBeenCalled();
    act(() => harness.emitNativeFocus("browser:other"));
    expect(onNativeFocus).not.toHaveBeenCalled();
    act(() => harness.emitNativeFocus("browser:test"));
    expect(onNativeFocus).toHaveBeenCalledTimes(1);
  });

  it("coalesces ResizeObserver and window resize bounds syncs into one rAF and cancels on unmount", () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;

    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;

    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        const id = nextRafId;
        nextRafId += 1;
        rafCallbacks.set(id, callback);

        return id;
      });

    const cancelSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation((id) => {
        rafCallbacks.delete(id);
      });

    try {
      const harness = createBrowserChromeHarness();
      const setBounds = vi.spyOn(harness.api, "setBounds");

      const view = renderBrowserChrome(harness, "https://example.com/docs", {
        canHandleBrowserCommands: true,
        canShowNativeBrowserView: true,
      });

      const content = view.container.querySelector(
        "[data-app-browser] > div:last-child",
      ) as HTMLElement;

      let left = 100;
      content.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: left, y: 50, width: 400, height: 300 });

      setBounds.mockClear();
      left = 140;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }

        window.dispatchEvent(new Event("resize"));
        window.dispatchEvent(new Event("resize"));
      });

      expect(setBounds).not.toHaveBeenCalled();
      expect(rafCallbacks.size).toBe(1);

      act(() => {
        const entries = [...rafCallbacks.entries()];
        rafCallbacks.clear();

        for (const [, callback] of entries) {
          callback(16);
        }
      });

      expect(setBounds).toHaveBeenCalledTimes(1);
      expect(setBounds).toHaveBeenLastCalledWith({
        tabId: "browser:test",
        bounds: { x: 140, y: 50, width: 400, height: 300 },
      });

      setBounds.mockClear();
      left = 180;
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(rafCallbacks.size).toBe(1);
      view.unmount();
      expect(cancelSpy).toHaveBeenCalled();
      expect(rafCallbacks.size).toBe(0);
      expect(setBounds).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });
});

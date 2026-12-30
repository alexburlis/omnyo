// @vitest-environment jsdom

import { createElement } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeptThreadLifecycleScope } from "@/lib/kept-thread-lifecycle";
import {
  applyPluginCss,
  isPluginCssLoading,
  resetPluginCssForTest,
  useAllPluginCssSettled,
  usePluginCss,
  usePluginCssStatus,
  warmPluginCss,
} from "./plugin-css";

const DEMO_STYLESHEET = 'link[data-omnyo-plugin-css="demo"]';

function dispatchLinkEvent(
  selector: string,
  type: "load" | "error",
  parsed = true,
): void {
  if (type === "load" && parsed) mockParsedStylesheet();

  act(() => {
    document.head.querySelector(selector)?.dispatchEvent(new Event(type));
  });
}

function mockParsedStylesheet() {
  vi.spyOn(HTMLLinkElement.prototype, "sheet", "get").mockReturnValue(
    new CSSStyleSheet(),
  );
}

function useMountedPluginCssReady(pluginId: string): boolean {
  usePluginCss(pluginId);

  return usePluginCssStatus(pluginId) === "ready";
}

afterEach(() => {
  cleanup();
  resetPluginCssForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("usePluginCssStatus", () => {
  it("holds a plugin until its stylesheet loads", () => {
    applyPluginCss("demo", "/demo.css?h=1");
    const { result } = renderHook(() => useMountedPluginCssReady("demo"));

    expect(result.current).toBe(false);
    dispatchLinkEvent(DEMO_STYLESHEET, "load");
    expect(result.current).toBe(true);
  });

  it.each(["load", "error"] as const)(
    "keeps the active stylesheet attached after a late %s event on the link",
    (event) => {
      applyPluginCss("demo", "/demo.css?h=1");
      const { result } = renderHook(() => useMountedPluginCssReady("demo"));
      dispatchLinkEvent(DEMO_STYLESHEET, "load");
      const active = document.head.querySelector(DEMO_STYLESHEET);

      dispatchLinkEvent(DEMO_STYLESHEET, event);

      expect(active).not.toBeNull();
      expect(document.head.querySelector(DEMO_STYLESHEET)).toBe(active);
      expect(result.current).toBe(true);
    },
  );

  it("drops a pending stylesheet whose URL was superseded by the active one", () => {
    applyPluginCss("demo", "/demo.css?h=1");
    const { result } = renderHook(() => useMountedPluginCssReady("demo"));
    dispatchLinkEvent(DEMO_STYLESHEET, "load");
    const active = document.head.querySelector(DEMO_STYLESHEET);

    act(() => applyPluginCss("demo", "/demo.css?h=2"));

    const superseded = document.head.querySelector(
      `${DEMO_STYLESHEET}[href="/demo.css?h=2"]`,
    );

    expect(superseded).not.toBeNull();

    act(() => applyPluginCss("demo", "/demo.css?h=1"));
    act(() => superseded?.dispatchEvent(new Event("load")));
    act(() => superseded?.dispatchEvent(new Event("error")));

    expect(document.head.querySelectorAll(DEMO_STYLESHEET)).toHaveLength(1);
    expect(document.head.querySelector(DEMO_STYLESHEET)).toBe(active);
    expect(result.current).toBe(true);
  });

  it("retries a stylesheet that failed to load before showing the slot", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    applyPluginCss("demo", "/demo.css?h=1");
    const { result } = renderHook(() => useMountedPluginCssReady("demo"));

    expect(result.current).toBe(false);
    dispatchLinkEvent(DEMO_STYLESHEET, "error");
    expect(result.current).toBe(false);
    dispatchLinkEvent(DEMO_STYLESHEET, "load");
    expect(result.current).toBe(true);
  });

  it("keeps a plugin hidden when a load event has no attached stylesheet", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    applyPluginCss("demo", "/demo.css?h=1");
    const { result } = renderHook(() => useMountedPluginCssReady("demo"));

    dispatchLinkEvent(DEMO_STYLESHEET, "load", false);

    expect(result.current).toBe(false);
    expect(document.head.querySelector(DEMO_STYLESHEET)).not.toBeNull();
    dispatchLinkEvent(DEMO_STYLESHEET, "load");
    expect(result.current).toBe(true);
  });

  it("is ready at once for a plugin without a stylesheet", () => {
    const { result } = renderHook(() => useMountedPluginCssReady("plain"));

    expect(result.current).toBe(true);
  });

  it("reuses the same parsed stylesheet synchronously after an inactive period", async () => {
    vi.useFakeTimers();
    applyPluginCss("demo", "/demo.css?h=1");
    const first = renderHook(() => useMountedPluginCssReady("demo"));
    dispatchLinkEvent(DEMO_STYLESHEET, "load");

    const sheet =
      document.head.querySelector<HTMLLinkElement>(DEMO_STYLESHEET)!;

    first.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(sheet.media).toBe("not all");

    const second = renderHook(() => useMountedPluginCssReady("demo"));

    expect(second.result.current).toBe(true);
    expect(document.head.querySelector(DEMO_STYLESHEET)).toBe(sheet);
    expect(sheet.media).toBe("all");
  });

  it("keeps a mounted plugin ready while its replacement stylesheet loads", () => {
    applyPluginCss("demo", "/demo.css?h=1");
    const { result } = renderHook(() => useMountedPluginCssReady("demo"));
    dispatchLinkEvent(DEMO_STYLESHEET, "load");

    act(() => applyPluginCss("demo", "/demo.css?h=2"));

    expect(result.current).toBe(true);
  });
});

describe("useAllPluginCssSettled", () => {
  it("waits until every plugin stylesheet has applied, preloaded or failed", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    applyPluginCss("mounted", "/mounted.css");
    applyPluginCss("idle", "/idle.css");
    applyPluginCss("broken", "/broken.css");

    const { result } = renderHook(() => {
      usePluginCss("mounted");

      return useAllPluginCssSettled();
    });

    expect(result.current).toBe(false);
    dispatchLinkEvent('link[data-omnyo-plugin-css="mounted"]', "load");
    expect(result.current).toBe(false);
    dispatchLinkEvent('link[data-omnyo-plugin-css-preload="idle"]', "load");
    expect(result.current).toBe(false);
    dispatchLinkEvent('link[data-omnyo-plugin-css-preload="broken"]', "error");
    expect(result.current).toBe(true);
  });
});

describe("warmPluginCss", () => {
  it("pre-parses stylesheet with media='not all' and activates synchronously when mounted", () => {
    applyPluginCss("demo", "/demo.css?h=warm");
    expect(isPluginCssLoading("demo")).toBe(true);

    act(() => warmPluginCss("demo"));

    const sheet =
      document.head.querySelector<HTMLLinkElement>(DEMO_STYLESHEET)!;

    expect(sheet).not.toBeNull();
    expect(sheet.media).toBe("not all");

    dispatchLinkEvent(DEMO_STYLESHEET, "load");
    expect(isPluginCssLoading("demo")).toBe(false);
    expect(sheet.media).toBe("not all");

    const { result } = renderHook(() => useMountedPluginCssReady("demo"));
    expect(result.current).toBe(true);
    expect(sheet.media).toBe("all");
  });

  it("upgrades an in-flight warmed stylesheet to media='all' if mounted mid-load", () => {
    applyPluginCss("demo", "/demo.css?h=mid");
    act(() => warmPluginCss("demo"));

    const sheet =
      document.head.querySelector<HTMLLinkElement>(DEMO_STYLESHEET)!;

    expect(sheet.media).toBe("not all");

    const { result } = renderHook(() => useMountedPluginCssReady("demo"));
    expect(sheet.media).toBe("all");
    expect(result.current).toBe(false);

    dispatchLinkEvent(DEMO_STYLESHEET, "load");
    expect(result.current).toBe(true);
    expect(sheet.media).toBe("all");
  });

  it("keeps a kept thread plugin stylesheet active across Activity hide/show until scope eviction", async () => {
    vi.useFakeTimers();
    applyPluginCss("demo", "/demo.css?h=kept");

    function Probe({ pluginId }: { pluginId: string }) {
      usePluginCss(pluginId);

      return null;
    }

    function Harness({
      mounted,
      visible,
    }: {
      mounted: boolean;
      visible: boolean;
    }) {
      return mounted
        ? createElement(KeptThreadLifecycleScope, {
            visible,
            children: createElement(Probe, { pluginId: "demo" }),
          })
        : null;
    }

    const view = render(
      createElement(Harness, { mounted: true, visible: true }),
    );

    dispatchLinkEvent(DEMO_STYLESHEET, "load");

    const sheet =
      document.head.querySelector<HTMLLinkElement>(DEMO_STYLESHEET)!;

    expect(sheet).not.toBeNull();
    expect(sheet.media).toBe("all");

    view.rerender(createElement(Harness, { mounted: true, visible: false }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(document.head.querySelector(DEMO_STYLESHEET)).toBe(sheet);
    expect(sheet.media).toBe("all");

    view.rerender(createElement(Harness, { mounted: true, visible: true }));
    expect(document.head.querySelector(DEMO_STYLESHEET)).toBe(sheet);
    expect(sheet.media).toBe("all");

    view.rerender(createElement(Harness, { mounted: false, visible: false }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(sheet.media).toBe("not all");
  });

  it("keeps deferred appOverlay stylesheets at media='not all' until inline or portal content mounts", async () => {
    vi.useFakeTimers();
    applyPluginCss("overlay", "/overlay.css?h=1");

    const ref = { current: null as HTMLDivElement | null };

    function DeferredOverlay({ children }: { children?: React.ReactNode }) {
      usePluginCss("overlay", { deferUntilContent: true, rootRef: ref });

      return createElement(
        "div",
        { ref, "data-omnyo-plugin": "overlay" },
        children,
      );
    }

    const view = render(createElement(DeferredOverlay));
    dispatchLinkEvent('link[data-omnyo-plugin-css="overlay"]', "load");

    const sheet = document.head.querySelector<HTMLLinkElement>(
      'link[data-omnyo-plugin-css="overlay"]',
    )!;

    expect(sheet.media).toBe("not all");

    view.rerender(
      createElement(DeferredOverlay, null, createElement("span", null, "hi")),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(sheet.media).toBe("all");

    view.rerender(createElement(DeferredOverlay));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(sheet.media).toBe("not all");

    const portal = document.createElement("div");
    portal.setAttribute("data-omnyo-plugin", "overlay");
    await act(async () => {
      document.body.appendChild(portal);
      await Promise.resolve();
    });
    expect(sheet.media).toBe("all");

    await act(async () => {
      portal.remove();
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(sheet.media).toBe("not all");
  });
});

// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePanelBrowser } from "./usePanelBrowser";

const desktop = vi.hoisted(() => ({
  scopedOpenTab: null as
    | null
    | ((event: { tabId: string; url: string }) => void),
  openTab: null as null | ((event: { url: string }) => void),
  scoped: true,
}));

const external = vi.hoisted(() => vi.fn());

vi.mock("@/lib/omnyo-desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/omnyo-desktop")>()),
  getDesktopBrowserApi: () => ({
    onScopedOpenTab: desktop.scoped
      ? (listener: (event: { tabId: string; url: string }) => void) => {
          desktop.scopedOpenTab = listener;

          return () => undefined;
        }
      : undefined,
    onOpenTab: (listener: (event: { url: string }) => void) => {
      desktop.openTab = listener;

      return () => undefined;
    },
  }),
}));

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: external,
}));

interface SurfaceCase {
  name: string;
  available: boolean;
}

const SURFACES: readonly SurfaceCase[] = [
  { name: "thread view", available: true },
  { name: "New chat screen without a thread", available: false },
  { name: "plugin page", available: true },
];

function renderSurface(surface: SurfaceCase, isFocused = true) {
  const openTab = vi.fn(({ url }: { url?: string }) => ({
    id: `browser:${url ?? ""}`,
    kind: "browser",
  }));

  const reveal = vi.fn();

  const { result } = renderHook(() =>
    usePanelBrowser({
      available: surface.available,
      browserTabs: [{ id: "browser:mine" }],
      isFocused,
      openTab: (request) =>
        openTab(request.kind === "browser" ? request : { url: undefined }),
      reveal,
    }),
  );

  return { openTab, result, reveal };
}

afterEach(() => {
  cleanup();
  external.mockReset();
  desktop.scopedOpenTab = null;
  desktop.openTab = null;
  desktop.scoped = true;
});

describe.each(SURFACES)("panel browser on the $name", (surface) => {
  it("opens a blank tab with address focus only when available", () => {
    const { openTab, result, reveal } = renderSurface(surface);
    expect(result.current.open === null).toBe(!surface.available);

    if (result.current.open === null) return;

    act(() => result.current.open?.());

    expect(openTab).toHaveBeenCalledWith({ kind: "browser", url: "" });
    expect(reveal).toHaveBeenCalledTimes(1);
    const request = result.current.addressFocusRequest;
    expect(request?.tabId).toBe("browser:");
    act(() => {
      if (request !== null)
        result.current.handleAddressFocusRequestConsumed(request);
    });
    expect(result.current.addressFocusRequest).toBeNull();
  });

  it("routes desktop new-tab requests through the link preference", () => {
    const { openTab } = renderSurface(surface);

    act(() =>
      desktop.scopedOpenTab?.({
        tabId: "browser:other",
        url: "https://a.test",
      }),
    );
    expect(openTab).not.toHaveBeenCalled();
    expect(external).not.toHaveBeenCalled();

    act(() =>
      desktop.scopedOpenTab?.({ tabId: "browser:mine", url: "https://a.test" }),
    );

    if (surface.available) {
      expect(openTab).toHaveBeenCalledWith({
        kind: "browser",
        url: "https://a.test",
        reuseExisting: false,
      });
      expect(external).not.toHaveBeenCalled();
    } else {
      expect(openTab).not.toHaveBeenCalled();
      expect(external).toHaveBeenCalledWith("https://a.test");
    }
  });

  it("reuses existing tabs for open and openUrl when available", () => {
    const { openTab, result, reveal } = renderSurface(surface);

    act(() => {
      result.current.open?.("https://a.test");
      result.current.openUrl("https://b.test");
    });

    if (surface.available) {
      expect(openTab).toHaveBeenNthCalledWith(1, {
        kind: "browser",
        url: "https://a.test",
      });
      expect(openTab).toHaveBeenNthCalledWith(2, {
        kind: "browser",
        url: "https://b.test",
      });
      expect(reveal).toHaveBeenCalledTimes(2);
    } else {
      expect(openTab).not.toHaveBeenCalled();
      expect(external).toHaveBeenCalledWith("https://b.test");
    }
  });

  it("opens unscoped desktop new-tab requests as fresh tabs when focused", () => {
    desktop.scoped = false;
    const { openTab } = renderSurface(surface, true);

    act(() => {
      desktop.openTab?.({ url: "https://a.test" });
    });

    if (surface.available) {
      expect(openTab).toHaveBeenCalledWith({
        kind: "browser",
        url: "https://a.test",
        reuseExisting: false,
      });
      expect(external).not.toHaveBeenCalled();
    } else {
      expect(openTab).not.toHaveBeenCalled();
      expect(external).toHaveBeenCalledWith("https://a.test");
    }
  });

  it("listens to unscoped desktop requests only while focused", () => {
    desktop.scoped = false;
    renderSurface(surface, false);
    expect(desktop.openTab).toBeNull();

    cleanup();
    renderSurface(surface, true);
    expect(desktop.openTab).not.toBeNull();
  });
});

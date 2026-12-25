// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  OmnyoDesktopInfo,
  OmnyoDesktopTheme,
} from "@omnyo/desktop-contract";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";

const desktopInfo: OmnyoDesktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

function installColorSchemeMediaQuery(initialDark: boolean): {
  setDark(dark: boolean): void;
} {
  let dark = initialDark;
  const listeners = new Set<EventListenerOrEventListenerObject>();

  const mediaQuery: MediaQueryList = {
    get matches() {
      return dark;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener(
      _type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      listeners.add(listener);
    },
    removeEventListener(
      _type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      listeners.delete(listener);
    },
    dispatchEvent(event) {
      for (const listener of listeners) {
        if (typeof listener === "function") {
          listener.call(mediaQuery, event);
        } else {
          listener.handleEvent(event);
        }
      }

      return true;
    },
  };

  window.matchMedia = vi.fn(() => mediaQuery);

  return {
    setDark(nextDark) {
      dark = nextDark;
      mediaQuery.dispatchEvent(new Event("change"));
    },
  };
}

afterEach(() => {
  cleanup();
  delete window.omnyoDesktop;
  window.localStorage.clear();
  document.getElementById("omnyo-app-theme")?.remove();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("data-app-palette");
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("desktop theme synchronization", () => {
  it("keeps a preview override independent of the system theme", async () => {
    installColorSchemeMediaQuery(false);

    const { PreferredThemeOverride, usePreferredTheme } =
      await import("./useTheme");

    document.documentElement.classList.add("dark");

    const { result } = renderHook(usePreferredTheme, {
      wrapper: ({ children }) => (
        <PreferredThemeOverride value="dark">{children}</PreferredThemeOverride>
      ),
    });

    expect(result.current).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.matchMedia).not.toHaveBeenCalledWith(
      "(prefers-color-scheme: dark)",
    );
  });

  it("syncs preview colors, alpha, OS changes and stops after unmount", async () => {
    const media = installColorSchemeMediaQuery(true);
    const desktopApi = createOmnyoDesktopApi(desktopInfo);
    const send = vi.fn();
    desktopApi.setWindowPalette = send;
    window.omnyoDesktop = desktopApi;

    let red = 25;

    const context = {
      fillStyle: "",
      fillRect: vi.fn(),
      getImageData: (_x: number, _y: number, width: number) => ({
        data: new Uint8ClampedArray(
          Array.from({ length: width }, () => [red, 2, 235, 32]).flat(),
        ),
      }),
    };

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    const { useDesktopThemeSync } = await import("./useDesktopThemeSync");

    const { previewAppThemeCss, clearAppThemePreview } =
      await import("@/lib/themes");

    const { unmount } = renderHook(useDesktopThemeSync);

    const palette = (scheme: string, value: string) =>
      expect.objectContaining({
        scheme,
        colors: expect.objectContaining({
          popover: value,
          "state-hover": value,
        }),
      });

    expect(send).toHaveBeenLastCalledWith(palette("dark", "#1902eb20"));
    red = 51;
    act(() => previewAppThemeCss(":root { --popover: red }"));
    expect(send).toHaveBeenLastCalledWith(palette("dark", "#3302eb20"));
    red = 25;
    act(() => clearAppThemePreview());
    expect(send).toHaveBeenLastCalledWith(palette("dark", "#1902eb20"));
    await act(async () => media.setDark(false));
    expect(send).toHaveBeenLastCalledWith(palette("light", "#1902eb20"));
    unmount();
    send.mockClear();
    await act(async () => {
      media.setDark(true);
      previewAppThemeCss(":root { --popover: blue }");
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps Electron on system while the resolved theme follows OS changes", async () => {
    const colorScheme = installColorSchemeMediaQuery(true);
    const setThemeCalls: OmnyoDesktopTheme[] = [];
    const desktopApi = createOmnyoDesktopApi(desktopInfo);
    desktopApi.setTheme = (theme) => setThemeCalls.push(theme);
    window.omnyoDesktop = desktopApi;

    const { useDesktopThemeSync } = await import("./useDesktopThemeSync");
    const { usePreferredTheme } = await import("./useTheme");

    const { result } = renderHook(() => {
      useDesktopThemeSync();

      return usePreferredTheme();
    });

    expect(result.current).toBe("dark");
    expect(setThemeCalls).toEqual(["system"]);

    act(() => colorScheme.setDark(false));

    expect(result.current).toBe("light");
    expect(setThemeCalls).toEqual(["system"]);
  });
});

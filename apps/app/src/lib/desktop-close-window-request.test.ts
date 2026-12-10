// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { OmnyoDesktopCloseWindowRequestHandler } from "@omnyo/desktop-contract";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { onDesktopCloseWindowRequest } from "./desktop-close-window-request";

const desktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos" as const,
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

function installDesktopCloseRequests(): Set<OmnyoDesktopCloseWindowRequestHandler> {
  const handlers = new Set<OmnyoDesktopCloseWindowRequestHandler>();

  window.omnyoDesktop = {
    ...createOmnyoDesktopApi(desktopInfo),
    onCloseWindowRequest(listener) {
      handlers.add(listener);

      return () => handlers.delete(listener);
    },
  };

  return handlers;
}

function requestClose(
  handlers: Set<OmnyoDesktopCloseWindowRequestHandler>,
): boolean {
  let handled = false;

  for (const handler of handlers) handled = handler() || handled;

  return handled;
}

afterEach(() => {
  delete window.omnyoDesktop;
});

describe("onDesktopCloseWindowRequest", () => {
  it("asks fallbacks only when no primary listener handled the request", () => {
    const handlers = installDesktopCloseRequests();
    let panelHasTab = true;

    const closePanelTab = vi.fn(() => {
      const handled = panelHasTab;
      panelHasTab = false;

      return handled;
    });

    const closeFallbackTarget = vi.fn(() => true);
    const stopPrimary = onDesktopCloseWindowRequest(closePanelTab);

    const stopFallback = onDesktopCloseWindowRequest(closeFallbackTarget, {
      fallback: true,
    });

    expect(handlers.size).toBe(1);
    expect(requestClose(handlers)).toBe(true);
    expect(closeFallbackTarget).not.toHaveBeenCalled();

    expect(requestClose(handlers)).toBe(true);
    expect(closeFallbackTarget).toHaveBeenCalledTimes(1);

    stopFallback();
    expect(requestClose(handlers)).toBe(false);

    stopPrimary();
    expect(handlers.size).toBe(0);
  });

  it("does nothing outside the desktop app", () => {
    const listener = vi.fn(() => true);

    expect(() => onDesktopCloseWindowRequest(listener)()).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});

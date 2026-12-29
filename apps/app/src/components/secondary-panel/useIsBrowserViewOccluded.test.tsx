// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import {
  observeNativeViewOcclusion,
  useIsBrowserViewOccluded,
} from "./useIsBrowserViewOccluded";

function placeAt(
  element: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
): void {
  element.getBoundingClientRect = () =>
    DOMRect.fromRect({
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    });
}

function mountOverlay(
  rect: { left: number; top: number; width: number; height: number },
  role?: string,
): HTMLElement {
  const portal = document.createElement("div");
  const overlay = document.createElement("div");
  overlay.setAttribute("data-omnyo-portaled-overlay", "");

  if (role !== undefined) {
    const hidden = document.createElement("span");
    hidden.setAttribute("role", role);
    overlay.append(hidden);
  }

  placeAt(overlay, rect);
  portal.append(overlay);
  document.body.append(portal);

  return portal;
}

async function flushChecks(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

describe("useIsBrowserViewOccluded", () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  function renderWithContent() {
    const content = document.createElement("div");
    placeAt(content, { left: 400, top: 0, width: 600, height: 800 });
    document.body.append(content);

    return renderHook(() =>
      useIsBrowserViewOccluded({ current: content }, true),
    );
  }

  it("hides the page while a popover overlaps it and restores it on close", async () => {
    vi.useFakeTimers();
    const { result } = renderWithContent();
    expect(result.current).toBe(false);

    const portal = mountOverlay({
      left: 700,
      top: 600,
      width: 320,
      height: 220,
    });

    await flushChecks();
    expect(result.current).toBe(true);

    portal.remove();
    await flushChecks();
    expect(result.current).toBe(false);
  });

  it("exempts the compact shelf only for its own browser and still sees nested panels", async () => {
    vi.useFakeTimers();

    const view = render(
      <CompactSecondaryPanelShelf open onClose={vi.fn()} srLabel="Browser">
        <div data-testid="browser-content" />
      </CompactSecondaryPanelShelf>,
    );

    const shelf = view.getByTestId("secondary-panel-shelf");
    const content = view.getByTestId("browser-content");
    placeAt(shelf, { left: 0, top: 0, width: 390, height: 600 });
    placeAt(content, { left: 0, top: 70, width: 390, height: 530 });
    const ref = { current: content };
    const { result } = renderHook(() => useIsBrowserViewOccluded(ref, true));
    expect(result.current).toBe(false);

    const find = vi.fn();

    const stop = observeNativeViewOcclusion(
      () => new DOMRect(30, 48, 344, 48),
      find,
    );

    stop();
    expect(find).toHaveBeenCalledWith(true);

    const menu = mountOverlay({ left: 10, top: 100, width: 200, height: 90 });
    shelf.append(menu);
    await flushChecks();
    expect(result.current).toBe(true);
    menu.remove();
    await flushChecks();
    expect(result.current).toBe(false);
  });

  it("honors a disjoint window modal only while presented", async () => {
    vi.useFakeTimers();
    const { result } = renderWithContent();
    const host = mountOverlay({ left: 30, top: 40, width: 200, height: 100 });
    const panel = host.firstElementChild;
    panel?.setAttribute("aria-modal", "true");
    panel?.setAttribute("data-omnyo-native-occlusion", "window");
    await flushChecks();
    expect(result.current).toBe(true);
    host.setAttribute("data-omnyo-retention-hidden", "");
    await flushChecks();
    expect(result.current).toBe(false);
    host.removeAttribute("data-omnyo-retention-hidden");
    await flushChecks();
    expect(result.current).toBe(true);
    panel?.setAttribute("data-state", "closed");
    await flushChecks();
    expect(result.current).toBe(false);
  });

  it("suppresses a passive image preview until pinning and releases the view at exit", async () => {
    vi.useFakeTimers();
    const { result } = renderWithContent();

    const preview = mountOverlay({
      left: 540,
      top: 80,
      width: 240,
      height: 180,
    });

    const card = preview.firstElementChild;
    card?.setAttribute("data-omnyo-native-occlusion", "passive");
    await flushChecks();
    expect(result.current).toBe(false);
    expect(card?.hasAttribute("data-omnyo-native-overlap")).toBe(true);
    card?.removeAttribute("data-omnyo-native-occlusion");
    await flushChecks();
    expect(result.current).toBe(true);
    expect(card?.hasAttribute("data-omnyo-native-overlap")).toBe(false);
    card?.setAttribute("data-state", "closed");
    await flushChecks();
    expect(result.current).toBe(false);
  });

  it("detects the browser moving behind a previously clear overlay", async () => {
    vi.useFakeTimers();
    const content = document.createElement("div");
    document.body.append(content);
    const ref = { current: content };
    placeAt(content, { left: 600, top: 0, width: 300, height: 500 });
    mountOverlay({ left: 300, top: 0, width: 280, height: 200 });
    const { result } = renderHook(() => useIsBrowserViewOccluded(ref, true));
    await flushChecks();
    expect(result.current).toBe(false);
    placeAt(content, { left: 400, top: 0, width: 300, height: 500 });
    dispatchBrowserViewBoundsSync();
    await flushChecks();
    expect(result.current).toBe(true);
  });

  it("keeps a dialog above the browser even when it contains a tooltip", async () => {
    vi.useFakeTimers();
    const { result } = renderWithContent();

    const portal = mountOverlay(
      { left: 500, top: 10, width: 280, height: 240 },
      "tooltip",
    );

    portal.firstElementChild?.setAttribute("role", "dialog");
    await flushChecks();
    expect(result.current).toBe(true);
    portal.remove();
    await flushChecks();
    expect(result.current).toBe(false);
  });

  it("tracks nested insertion, motion without resizing, and retention", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const { result } = renderWithContent();
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    placeAt(dialog, { left: 30, top: 40, width: 200, height: 100 });
    host.append(dialog);
    await flushChecks();
    expect(result.current).toBe(false);
    placeAt(dialog, { left: 300, top: 40, width: 200, height: 100 });
    host.dispatchEvent(new Event("scroll"));
    await flushChecks();
    expect(result.current).toBe(true);
    host.setAttribute("data-omnyo-retention-hidden", "");
    await flushChecks();
    expect(result.current).toBe(false);
    host.removeAttribute("data-omnyo-retention-hidden");
    await flushChecks();
    expect(result.current).toBe(true);
    host.replaceChildren();
    await flushChecks();
    expect(result.current).toBe(false);
  });

  it("keeps the page visible for popovers elsewhere and for tooltips", async () => {
    vi.useFakeTimers();
    const { result } = renderWithContent();

    mountOverlay({ left: 0, top: 600, width: 320, height: 200 });

    const hint = mountOverlay(
      { left: 500, top: 10, width: 80, height: 24 },
      "tooltip",
    );

    await flushChecks();
    const element = hint.firstElementChild;
    expect(element?.hasAttribute("data-omnyo-native-overlap")).toBe(true);
    expect(result.current).toBe(false);
    element?.setAttribute("role", "dialog");
    await flushChecks();
    expect(result.current).toBe(true);
    expect(element?.hasAttribute("data-omnyo-native-overlap")).toBe(false);
    element?.removeAttribute("role");
    await flushChecks();
    expect(result.current).toBe(false);
    expect(element?.hasAttribute("data-omnyo-native-overlap")).toBe(true);
    hint.remove();
    await flushChecks();
    expect(element?.hasAttribute("data-omnyo-native-overlap")).toBe(false);
    expect(result.current).toBe(false);
  });

  it("does not poll animation frames when no native view bounds exist", async () => {
    vi.useFakeTimers();
    const portal = mountOverlay({ left: 0, top: 0, width: 300, height: 200 });
    const overlay = portal.firstElementChild as HTMLElement;

    const getAnimations = vi.fn(() => [
      {
        playState: "running",
        effect: { getTiming: () => ({ iterations: 1 }) },
      } as unknown as Animation,
    ]);

    overlay.getAnimations = getAnimations;
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const publish = vi.fn();

    const stop = observeNativeViewOcclusion(() => undefined, publish);

    await flushChecks();
    expect(getAnimations).not.toHaveBeenCalled();
    expect(rafSpy).not.toHaveBeenCalled();
    stop();
    rafSpy.mockRestore();
  });

  it("skips bounds, getAnimations, and getComputedStyle scans when no overlays are present", async () => {
    vi.useFakeTimers();

    const bounds = vi.fn(() =>
      DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 }),
    );

    const getComputedStyleSpy = vi.spyOn(window, "getComputedStyle");
    const publish = vi.fn();

    const stop = observeNativeViewOcclusion(bounds, publish);
    await flushChecks();

    window.dispatchEvent(new Event("resize"));
    await flushChecks();

    expect(bounds).not.toHaveBeenCalled();
    expect(getComputedStyleSpy).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(false);

    stop();
    getComputedStyleSpy.mockRestore();
  });
});

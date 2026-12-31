// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OmnyoDesktopToastOverlayEvent,
  OmnyoDesktopToastOverlayState,
} from "@omnyo/desktop-contract";
import { DesktopToastOverlayBridge } from "./DesktopToastOverlayBridge";
import { registerLiveBrowserView } from "./secondary-panel/liveBrowserViewRegistry";

const { getToasts, dismiss } = vi.hoisted(() => ({
  getToasts: vi.fn(
    () =>
      [] as Array<{ id: string | number; title?: unknown; position?: string }>,
  ),
  dismiss: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { getToasts, dismiss },
}));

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

async function flushFrame(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

describe("DesktopToastOverlayBridge", () => {
  let setToastOverlay: ReturnType<
    typeof vi.fn<(state: OmnyoDesktopToastOverlayState | null) => void>
  >;

  let emitEvent: ((event: OmnyoDesktopToastOverlayEvent) => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    getToasts.mockReturnValue([]);
    dismiss.mockReset();
    setToastOverlay = vi.fn();
    emitEvent = undefined;

    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1280,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 800,
    });

    (window as unknown as Record<string, unknown>).omnyoDesktop = {
      setToastOverlay,
      onToastOverlayEvent: (
        listener: (event: OmnyoDesktopToastOverlayEvent) => void,
      ) => {
        emitEvent = listener;

        return () => {
          emitEvent = undefined;
        };
      },
    };
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    delete (window as unknown as Record<string, unknown>).omnyoDesktop;
    vi.useRealTimers();
  });

  it("mirrors overlapping app and sonner toasts, ignores disjoint ones, and forwards events", async () => {
    const browser = document.body.appendChild(document.createElement("div"));
    placeAt(browser, { left: 700, top: 60, width: 560, height: 700 });
    const unregister = registerLiveBrowserView(browser);

    const toaster = document.body.appendChild(document.createElement("ol"));
    toaster.dataset.sonnerToaster = "";
    toaster.dataset.yPosition = "top";
    toaster.dataset.xPosition = "right";

    const pluginToast = toaster.appendChild(document.createElement("li"));
    pluginToast.className = "omnyo-chat-toast";
    pluginToast.dataset.sonnerToast = "";
    pluginToast.dataset.yPosition = "top";
    pluginToast.dataset.mounted = "true";
    pluginToast.dataset.visible = "true";
    pluginToast.dataset.index = "0";
    placeAt(pluginToast, { left: 900, top: 80, width: 320, height: 72 });
    const title = pluginToast.appendChild(document.createElement("div"));
    title.dataset.title = "";
    title.textContent = "Check overflow";
    const description = pluginToast.appendChild(document.createElement("div"));
    description.dataset.description = "";
    description.textContent = "Merged in 1.0.400";
    const actionBtn = pluginToast.appendChild(document.createElement("button"));
    actionBtn.dataset.button = "";
    actionBtn.dataset.action = "";
    actionBtn.textContent = "Open chat";
    const onAction = vi.fn();
    actionBtn.addEventListener("click", onAction);

    const disjoint = toaster.appendChild(document.createElement("li"));
    disjoint.dataset.sonnerToast = "";
    disjoint.dataset.yPosition = "top";
    disjoint.dataset.mounted = "true";
    disjoint.dataset.visible = "true";
    placeAt(disjoint, { left: 40, top: 80, width: 320, height: 64 });

    const onMouseOver = vi.fn();
    const onMouseOut = vi.fn();
    toaster.addEventListener("mouseover", onMouseOver);
    toaster.addEventListener("mouseout", onMouseOut);

    const { unmount } = render(<DesktopToastOverlayBridge />);
    await flushFrame();

    const state = setToastOverlay.mock.calls.at(-1)?.[0];
    expect(state).not.toBeNull();
    expect(state?.bounds).toEqual({ x: 888, y: 68, width: 344, height: 96 });
    expect(state?.items).toHaveLength(1);
    expect(state?.items[0]).toMatchObject({
      variant: "sonner",
      tone: "default",
      title: "Check overflow",
      description: "Merged in 1.0.400",
      actions: [{ index: 0, label: "Open chat", emphasis: "card" }],
      x: 12,
      y: 12,
      width: 320,
      height: 72,
    });
    expect(pluginToast.hasAttribute("data-omnyo-native-toast-mirrored")).toBe(
      true,
    );
    expect(disjoint.hasAttribute("data-omnyo-native-toast-mirrored")).toBe(
      false,
    );

    const key = state!.items[0]!.key;
    getToasts.mockReturnValue([
      { id: "p1", title: "Check overflow", position: "top-right" },
    ]);

    act(() => {
      emitEvent?.({ type: "hover", hovered: true });
      emitEvent?.({ type: "action", key, actionIndex: 0 });
      emitEvent?.({ type: "dismiss", key });
    });

    expect(onMouseOver).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith("p1");

    const blocker = document.body.appendChild(document.createElement("div"));
    blocker.setAttribute("data-omnyo-portaled-overlay", "");
    blocker.setAttribute("role", "dialog");
    placeAt(blocker, { left: 850, top: 60, width: 300, height: 200 });
    await flushFrame();

    expect(setToastOverlay.mock.calls.at(-1)?.[0]).toBeNull();
    expect(onMouseOut).toHaveBeenCalledTimes(1);
    expect(pluginToast.hasAttribute("data-omnyo-native-toast-mirrored")).toBe(
      false,
    );

    blocker.remove();
    await flushFrame();
    expect(setToastOverlay.mock.calls.at(-1)?.[0]?.items).toHaveLength(1);

    // INVARIANT: The card ends at 152. Keep its shadow above the browser until it clears the pane.
    const moveBrowser = async (top: number) => {
      placeAt(browser, { left: 700, top, width: 560, height: 800 - top });
      window.dispatchEvent(new Event("resize"));
      await flushFrame();
    };

    await moveBrowser(158);
    expect(setToastOverlay.mock.calls.at(-1)?.[0]?.items).toHaveLength(1);
    await moveBrowser(164);
    expect(setToastOverlay.mock.calls.at(-1)?.[0]).toBeNull();
    await moveBrowser(60);
    expect(setToastOverlay.mock.calls.at(-1)?.[0]?.items).toHaveLength(1);

    unregister();
    await flushFrame();
    expect(setToastOverlay.mock.calls.at(-1)?.[0]).toBeNull();

    unmount();
  });

  it("extracts app toast variant, tone, actions, and close button", async () => {
    const browser = document.body.appendChild(document.createElement("div"));
    placeAt(browser, { left: 700, top: 0, width: 580, height: 800 });
    const unregister = registerLiveBrowserView(browser);

    const toaster = document.body.appendChild(document.createElement("ol"));
    toaster.dataset.sonnerToaster = "";
    const toastEl = toaster.appendChild(document.createElement("li"));
    toastEl.dataset.sonnerToast = "";
    toastEl.dataset.yPosition = "top";
    toastEl.dataset.mounted = "true";
    toastEl.dataset.visible = "true";
    placeAt(toastEl, { left: 920, top: 64, width: 320, height: 88 });

    const surface = toastEl.appendChild(document.createElement("div"));
    surface.dataset.appToastSurface = "";
    surface.dataset.appToastTone = "warning";
    placeAt(surface, { left: 920, top: 64, width: 320, height: 88 });
    const title = surface.appendChild(document.createElement("div"));
    title.dataset.testid = "app-toast-title";
    title.textContent = "Desktop 1.2.3 ready";
    const desc = surface.appendChild(document.createElement("div"));
    desc.dataset.testid = "app-toast-description";
    desc.innerHTML =
      'Chats keep running.<span class="sr-only">Screen reader details</span>';
    const install = surface.appendChild(document.createElement("button"));
    install.dataset.appToastAction = "soft";
    install.textContent = "Install now";
    const later = surface.appendChild(document.createElement("button"));
    later.dataset.appToastAction = "ghost";
    later.textContent = "Later";
    const close = surface.appendChild(document.createElement("button"));
    close.dataset.appToastClose = "";
    const onClose = vi.fn();
    close.addEventListener("click", onClose);

    const { unmount } = render(<DesktopToastOverlayBridge />);
    await flushFrame();

    const state = setToastOverlay.mock.calls.at(-1)?.[0];
    expect(state?.items[0]).toMatchObject({
      variant: "app",
      tone: "warning",
      title: "Desktop 1.2.3 ready",
      description: "Chats keep running.",
      hasCloseButton: true,
      actions: [
        { index: 0, label: "Install now", emphasis: "soft" },
        { index: 1, label: "Later", emphasis: "ghost" },
      ],
    });

    act(() => {
      emitEvent?.({ type: "close", key: state!.items[0]!.key });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    unregister();
  });

  it("reflows siblings from native measurements and keeps the archive link separate from Undo", async () => {
    Object.assign(window.omnyoDesktop!, { supportsMeasuredToasts: true });
    const browser = document.body.appendChild(document.createElement("div"));
    placeAt(browser, { left: 700, top: 0, width: 580, height: 800 });
    const unregister = registerLiveBrowserView(browser);
    const toaster = document.body.appendChild(document.createElement("ol"));
    toaster.dataset.sonnerToaster = "";

    function addToast(top: number, index: number) {
      const row = toaster.appendChild(document.createElement("li"));
      Object.assign(row.dataset, {
        sonnerToast: "",
        mounted: "true",
        visible: "true",
        index: String(index),
      });
      const surface = row.appendChild(document.createElement("div"));
      surface.dataset.appToastSurface = "";
      placeAt(surface, { left: 900, top, width: 320, height: 60 });

      return surface;
    }

    const first = addToast(64, 0);
    first.innerHTML = '<div data-testid="app-toast-title">Finished</div>';
    const archive = addToast(132, 1);
    archive.innerHTML =
      '<div data-testid="app-toast-description"><button data-toast-link title="Plan">Plan</button><span data-toast-badge aria-hidden="true">+1</span><span class="sr-only"> and 1 child thread</span></div><button data-app-toast-action="soft">Undo</button>';
    const open = vi.fn();
    const undo = vi.fn();
    archive.querySelector("[data-toast-link]")!.addEventListener("click", open);
    archive
      .querySelector("[data-app-toast-action]")!
      .addEventListener("click", undo);

    const { unmount } = render(<DesktopToastOverlayBridge />);

    try {
      await flushFrame();
      const state = () => setToastOverlay.mock.calls.at(-1)![0]!;
      const [plugin, thread] = state().items;
      expect(thread).toMatchObject({
        description: "Plan",
        descriptionLink: {
          index: 1,
          badge: "+1",
          accessibleSuffix: "and 1 child thread",
        },
      });
      emitEvent?.({ type: "action", key: thread!.key, actionIndex: 1 });
      expect(open).toHaveBeenCalledOnce();
      expect(undo).not.toHaveBeenCalled();
      emitEvent?.({ type: "action", key: thread!.key, actionIndex: 0 });
      expect(undo).toHaveBeenCalledOnce();

      const initialHeight = state().bounds.height;

      const resize = async (height: number, width = 320) => {
        emitEvent?.({ type: "size", key: plugin!.key, height, width });
        await flushFrame();
      };

      await resize(106);
      expect(state().items[1]!.y).toBe(thread!.y + 46);
      expect(state().bounds.height).toBe(initialHeight + 46);
      await resize(64, 280);
      expect(state().bounds.height).toBe(initialHeight + 46);
      await resize(52);
      expect(state().items[1]!.y).toBe(thread!.y - 8);
      expect(state().bounds.height).toBe(initialHeight - 8);
    } finally {
      unmount();
      unregister();
    }
  });

  it("attaches no body observers or scroll listeners when no live browser view exists and avoids subtree body observation", async () => {
    const observeCalls: Array<{
      target: Node;
      options: MutationObserverInit | undefined;
    }> = [];

    const originalObserve = MutationObserver.prototype.observe;

    const observeSpy = vi
      .spyOn(MutationObserver.prototype, "observe")
      .mockImplementation(function (
        this: MutationObserver,
        target: Node,
        options?: MutationObserverInit,
      ) {
        observeCalls.push({ target, options });
        originalObserve.call(this, target, options);
      });

    const addListenerSpy = vi.spyOn(window, "addEventListener");
    const removeListenerSpy = vi.spyOn(window, "removeEventListener");

    try {
      const { unmount } = render(<DesktopToastOverlayBridge />);
      await flushFrame();

      expect(
        observeCalls.filter((call) => call.target === document.body),
      ).toHaveLength(0);
      expect(
        addListenerSpy.mock.calls.filter(([type]) => type === "scroll"),
      ).toHaveLength(0);

      const browser = document.body.appendChild(document.createElement("div"));
      placeAt(browser, { left: 700, top: 0, width: 580, height: 800 });
      const unregister = registerLiveBrowserView(browser);
      await flushFrame();

      const bodyCalls = observeCalls.filter(
        (call) => call.target === document.body,
      );

      expect(bodyCalls.length).toBeGreaterThan(0);

      for (const call of bodyCalls) {
        expect(call.options?.subtree).not.toBe(true);
        expect(call.options?.characterData).not.toBe(true);
        expect(call.options?.attributes).not.toBe(true);
      }

      expect(
        addListenerSpy.mock.calls.filter(
          ([type, , capture]) => type === "scroll" && capture === true,
        ),
      ).toHaveLength(1);

      unregister();
      await flushFrame();

      expect(
        removeListenerSpy.mock.calls.filter(
          ([type, , capture]) => type === "scroll" && capture === true,
        ),
      ).toHaveLength(1);

      unmount();
    } finally {
      observeSpy.mockRestore();
      addListenerSpy.mockRestore();
      removeListenerSpy.mockRestore();
    }
  });

  it("short-circuits before reading browser rects when zero toasts exist, reuses rects on attach, and skips JSON.stringify", async () => {
    const browser = document.body.appendChild(document.createElement("div"));

    const browserRectSpy = vi.fn(() =>
      DOMRect.fromRect({ x: 700, y: 60, width: 560, height: 700 }),
    );

    browser.getBoundingClientRect = browserRectSpy;
    const unregister = registerLiveBrowserView(browser);

    const stringifySpy = vi.spyOn(JSON, "stringify");

    try {
      const { unmount } = render(<DesktopToastOverlayBridge />);
      await flushFrame();

      browserRectSpy.mockClear();
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      await flushFrame();
      expect(browserRectSpy).not.toHaveBeenCalled();

      unregister();
      await flushFrame();

      const toaster = document.body.appendChild(document.createElement("ol"));
      toaster.dataset.sonnerToaster = "";
      const toastEl = toaster.appendChild(document.createElement("li"));
      toastEl.dataset.sonnerToast = "";
      toastEl.dataset.yPosition = "top";
      toastEl.dataset.mounted = "true";
      toastEl.dataset.visible = "true";
      placeAt(toastEl, { left: 900, top: 80, width: 320, height: 72 });
      const title = toastEl.appendChild(document.createElement("div"));
      title.dataset.title = "";
      title.textContent = "Saved";

      browserRectSpy.mockClear();
      const unregisterWithToast = registerLiveBrowserView(browser);
      await flushFrame();

      expect(browserRectSpy).toHaveBeenCalledTimes(1);
      expect(setToastOverlay).toHaveBeenCalledTimes(1);
      expect(stringifySpy).not.toHaveBeenCalled();

      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      await flushFrame();
      expect(setToastOverlay).toHaveBeenCalledTimes(1);
      expect(stringifySpy).not.toHaveBeenCalled();

      unregisterWithToast();
      unmount();
    } finally {
      stringifySpy.mockRestore();
    }
  });
});

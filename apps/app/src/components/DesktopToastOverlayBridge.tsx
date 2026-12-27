import { useEffect } from "react";
import { toast, type ToastT } from "sonner";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS,
  OMNYO_DESKTOP_TOAST_OVERLAY_MAX_DESCRIPTION_LENGTH,
  OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ITEMS,
  OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
  OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH,
  type OmnyoDesktopToastOverlayAction,
  type OmnyoDesktopToastOverlayEvent,
  type OmnyoDesktopToastOverlayItem,
  type OmnyoDesktopToastOverlayState,
  type OmnyoDesktopToastOverlayTone,
} from "@omnyo/desktop-contract";
import { BROWSER_VIEW_BOUNDS_SYNC_EVENT } from "@/lib/browser-view-bounds-sync";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import {
  getLiveBrowserViewElements,
  getLiveBrowserViewRects,
  subscribeLiveBrowserViews,
} from "./secondary-panel/liveBrowserViewRegistry";
import {
  NON_TOAST_OVERLAY_SELECTOR,
  isHigherOverlayCoveringRect,
  rectsIntersect,
} from "./secondary-panel/useIsBrowserViewOccluded";

const TOAST_SELECTOR = "[data-sonner-toast]";

const MIRRORED_ATTR = "data-omnyo-native-toast-mirrored";

const SHADOW_BLEED_PX = 4;

const OVERLAY_PAD_PX = 12;

const APP_TOAST_TONES = new Set<OmnyoDesktopToastOverlayTone>([
  "message",
  "success",
  "warning",
  "error",
  "loading",
]);

interface MirroredToastRecord {
  toastEl: HTMLElement;
  item: OmnyoDesktopToastOverlayItem;
  actionButtons: HTMLButtonElement[];
  closeButton: HTMLButtonElement | null;
}

const toastKeys = new WeakMap<HTMLElement, string>();

let nextToastKey = 0;

function keyForToast(element: HTMLElement): string {
  const existing = toastKeys.get(element);

  if (existing !== undefined) return existing;
  nextToastKey += 1;
  const created = `toast-${nextToastKey}`;
  toastKeys.set(element, created);

  return created;
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function expandRect(rect: DOMRect, pad: number): DOMRect {
  return DOMRect.fromRect({
    x: rect.left - pad,
    y: rect.top - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  });
}

function parseTone(
  raw: string | undefined,
  fallback: OmnyoDesktopToastOverlayTone,
): OmnyoDesktopToastOverlayTone {
  if (raw === "info") return "message";

  if (
    raw !== undefined &&
    APP_TOAST_TONES.has(raw as OmnyoDesktopToastOverlayTone)
  ) {
    return raw as OmnyoDesktopToastOverlayTone;
  }

  return fallback;
}

function extractToastEntry(
  toastEl: HTMLElement,
): { record: MirroredToastRecord; rect: DOMRect } | null {
  const appSurface = toastEl.querySelector<HTMLElement>(
    "[data-app-toast-surface]",
  );

  const key = keyForToast(toastEl);
  const computedOpacity = Number.parseFloat(getComputedStyle(toastEl).opacity);

  const opacity = Number.isFinite(computedOpacity)
    ? Math.min(1, Math.max(0, computedOpacity))
    : 1;

  const dismissible = toastEl.dataset.dismissible !== "false";

  if (appSurface !== null) {
    const rect = appSurface.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) return null;

    const title = truncate(
      appSurface
        .querySelector('[data-testid="app-toast-title"]')
        ?.textContent?.trim() ?? "",
      OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH,
    );

    const rawDescription = appSurface
      .querySelector('[data-testid="app-toast-description"]')
      ?.textContent?.trim();

    const description =
      rawDescription && rawDescription.length > 0
        ? truncate(
            rawDescription,
            OMNYO_DESKTOP_TOAST_OVERLAY_MAX_DESCRIPTION_LENGTH,
          )
        : null;

    const actionButtons = Array.from(
      appSurface.querySelectorAll<HTMLButtonElement>("[data-app-toast-action]"),
    ).slice(0, OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS);

    const actions: OmnyoDesktopToastOverlayAction[] = actionButtons.map(
      (button, index) => ({
        index,
        label: truncate(
          button.textContent?.trim() || "Action",
          OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
        ),
        emphasis: button.dataset.appToastAction === "ghost" ? "ghost" : "soft",
      }),
    );

    const closeButton = appSurface.querySelector<HTMLButtonElement>(
      "[data-app-toast-close]",
    );

    const item: OmnyoDesktopToastOverlayItem = {
      key,
      variant: "app",
      tone: parseTone(appSurface.dataset.appToastTone, "message"),
      title,
      description,
      actions,
      dismissible,
      hasCloseButton: closeButton !== null,
      x: 0,
      y: 0,
      width: rect.width,
      height: rect.height,
      opacity,
    };

    return {
      record: { toastEl, item, actionButtons, closeButton },
      rect,
    };
  }

  const rect = toastEl.getBoundingClientRect();

  if (rect.width <= 0 || rect.height <= 0) return null;

  const title = truncate(
    toastEl.querySelector("[data-title]")?.textContent?.trim() ?? "",
    OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH,
  );

  const rawDescription = toastEl
    .querySelector("[data-description]")
    ?.textContent?.trim();

  const description =
    rawDescription && rawDescription.length > 0
      ? truncate(
          rawDescription,
          OMNYO_DESKTOP_TOAST_OVERLAY_MAX_DESCRIPTION_LENGTH,
        )
      : null;

  const actionButtons = Array.from(
    toastEl.querySelectorAll<HTMLButtonElement>("[data-button]"),
  ).slice(0, OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS);

  const actions: OmnyoDesktopToastOverlayAction[] = actionButtons.map(
    (button, index) => ({
      index,
      label: truncate(
        button.textContent?.trim() || "Action",
        OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
      ),
      emphasis: button.hasAttribute("data-cancel") ? "ghost" : "soft",
    }),
  );

  const closeButton = toastEl.querySelector<HTMLButtonElement>(
    "[data-close-button]",
  );

  const item: OmnyoDesktopToastOverlayItem = {
    key,
    variant: "sonner",
    tone: parseTone(toastEl.dataset.type, "default"),
    title,
    description,
    actions,
    dismissible,
    hasCloseButton: closeButton !== null,
    x: 0,
    y: 0,
    width: rect.width,
    height: rect.height,
    opacity,
  };

  return {
    record: { toastEl, item, actionButtons, closeButton },
    rect,
  };
}

function dismissSonnerToastByRecord(record: MirroredToastRecord): void {
  if (record.closeButton !== null) {
    record.closeButton.click();

    return;
  }

  const toaster = record.toastEl.closest<HTMLElement>("[data-sonner-toaster]");

  const position =
    toaster !== null
      ? `${toaster.dataset.yPosition ?? ""}-${toaster.dataset.xPosition ?? ""}`
      : "";

  const active = toast
    .getToasts()
    .filter((entry): entry is ToastT => !("dismiss" in entry))
    .filter((entry) => !entry.position || entry.position === position)
    .reverse();

  const index = Number.parseInt(record.toastEl.dataset.index ?? "-1", 10);
  const byIndex = index >= 0 ? active[index] : undefined;

  if (
    byIndex !== undefined &&
    (typeof byIndex.title !== "string" ||
      byIndex.title.trim() === record.item.title)
  ) {
    toast.dismiss(byIndex.id);

    return;
  }

  const byTitle = active.find(
    (entry) =>
      typeof entry.title === "string" &&
      entry.title.trim() === record.item.title,
  );

  if (byTitle !== undefined) {
    toast.dismiss(byTitle.id);
  }
}

export function DesktopToastOverlayBridge() {
  useEffect(() => {
    const desktop = getOmnyoDesktopInfo();
    const setToastOverlay = desktop?.setToastOverlay?.bind(desktop);

    if (setToastOverlay === undefined) {
      return;
    }

    let frame: number | undefined;
    let lastSerialized: string | null = null;
    let lastHovered = false;
    let hoveredToaster: HTMLElement | null = null;
    let mirroredElements = new Set<HTMLElement>();
    let recordsByKey = new Map<string, MirroredToastRecord>();
    let observedToasts = new Set<Element>();

    const setHoverState = (hovered: boolean, target?: HTMLElement | null) => {
      if (lastHovered === hovered) return;
      lastHovered = hovered;

      if (hovered) {
        const toaster =
          target ??
          document.querySelector<HTMLElement>("[data-sonner-toaster]");

        hoveredToaster = toaster;
        toaster?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

        return;
      }

      const toaster = hoveredToaster;
      hoveredToaster = null;
      toaster?.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    };

    const unmirrorAll = () => {
      for (const element of mirroredElements) {
        element.removeAttribute(MIRRORED_ATTR);
      }

      mirroredElements = new Set();
      recordsByKey = new Map();
    };

    const clearOverlay = () => {
      unmirrorAll();
      setHoverState(false);

      if (lastSerialized !== null) {
        lastSerialized = null;
        setToastOverlay(null);
      }
    };

    const syncObservedToasts = (toasts: readonly HTMLElement[]) => {
      const next = new Set<Element>(toasts);

      for (const element of toasts) {
        const toaster = element.closest("[data-sonner-toaster]");

        if (toaster !== null) next.add(toaster);
      }

      for (const element of observedToasts) {
        if (!next.has(element)) {
          resizeObserver.unobserve(element);
        }
      }

      for (const element of next) {
        if (!observedToasts.has(element)) {
          resizeObserver.observe(element);
        }
      }

      observedToasts = next;
    };

    const sync = () => {
      frame = undefined;

      const browserRects = getLiveBrowserViewRects();
      const browserElements = getLiveBrowserViewElements();

      const allToasts = Array.from(
        document.querySelectorAll<HTMLElement>(TOAST_SELECTOR),
      );

      syncObservedToasts(allToasts);

      if (browserRects.length === 0 || allToasts.length === 0) {
        clearOverlay();

        return;
      }

      let moving = false;

      const overlapping: Array<{
        toastEl: HTMLElement;
        yPosition: string;
        index: number;
        record: MirroredToastRecord;
        rect: DOMRect;
      }> = [];

      for (const toastEl of allToasts) {
        if (
          toastEl.dataset.visible !== "true" ||
          toastEl.dataset.mounted !== "true" ||
          toastEl.dataset.removed === "true" ||
          toastEl.closest("[hidden], [inert], [data-omnyo-retention-hidden]")
        ) {
          continue;
        }

        if (
          !mirroredElements.has(toastEl) &&
          getComputedStyle(toastEl).visibility !== "visible"
        ) {
          continue;
        }

        const extracted = extractToastEntry(toastEl);

        if (extracted === null) continue;

        const hitRect = expandRect(extracted.rect, SHADOW_BLEED_PX);

        if (!browserRects.some((rect) => rectsIntersect(hitRect, rect))) {
          continue;
        }

        if (
          toastEl
            .getAnimations?.()
            .some(
              (animation) =>
                animation.playState === "running" &&
                animation.effect?.getTiming().iterations !== Infinity,
            )
        ) {
          moving = true;
        }

        overlapping.push({
          toastEl,
          yPosition: toastEl.dataset.yPosition ?? "top",
          index: Number.parseInt(toastEl.dataset.index ?? "0", 10) || 0,
          record: extracted.record,
          rect: extracted.rect,
        });
      }

      if (overlapping.length === 0) {
        clearOverlay();

        return;
      }

      overlapping.sort((a, b) => a.index - b.index);
      const activeYPosition = overlapping[0]?.yPosition ?? "top";

      const stackEntries = overlapping
        .filter((entry) => entry.yPosition === activeYPosition)
        .slice(0, OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ITEMS);

      let minLeft = Infinity;
      let minTop = Infinity;
      let maxRight = -Infinity;
      let maxBottom = -Infinity;

      for (const entry of stackEntries) {
        minLeft = Math.min(minLeft, entry.rect.left);
        minTop = Math.min(minTop, entry.rect.top);
        maxRight = Math.max(maxRight, entry.rect.right);
        maxBottom = Math.max(maxBottom, entry.rect.bottom);
      }

      const x = Math.max(0, Math.floor(minLeft - OVERLAY_PAD_PX));
      const y = Math.max(0, Math.floor(minTop - OVERLAY_PAD_PX));

      const right = Math.min(
        window.innerWidth,
        Math.ceil(maxRight + OVERLAY_PAD_PX),
      );

      const bottom = Math.min(
        window.innerHeight,
        Math.ceil(maxBottom + OVERLAY_PAD_PX),
      );

      const width = Math.max(0, right - x);
      const height = Math.max(0, bottom - y);

      if (width <= 0 || height <= 0) {
        clearOverlay();

        return;
      }

      const unionRect = DOMRect.fromRect({ x, y, width, height });

      if (isHigherOverlayCoveringRect(unionRect, browserElements)) {
        clearOverlay();

        return;
      }

      const nextMirrored = new Set<HTMLElement>();
      const nextRecords = new Map<string, MirroredToastRecord>();
      const items: OmnyoDesktopToastOverlayItem[] = [];

      for (const entry of stackEntries) {
        const positioned: OmnyoDesktopToastOverlayItem = {
          ...entry.record.item,
          x: Math.round((entry.rect.left - x) * 100) / 100,
          y: Math.round((entry.rect.top - y) * 100) / 100,
          width: Math.round(entry.rect.width * 100) / 100,
          height: Math.round(entry.rect.height * 100) / 100,
        };

        nextMirrored.add(entry.toastEl);
        nextRecords.set(positioned.key, {
          ...entry.record,
          item: positioned,
        });
        items.push(positioned);
      }

      for (const element of mirroredElements) {
        if (!nextMirrored.has(element)) {
          element.removeAttribute(MIRRORED_ATTR);
        }
      }

      for (const element of nextMirrored) {
        if (!element.hasAttribute(MIRRORED_ATTR)) {
          element.setAttribute(MIRRORED_ATTR, "");
        }
      }

      mirroredElements = nextMirrored;
      recordsByKey = nextRecords;

      const state: OmnyoDesktopToastOverlayState = {
        bounds: { x, y, width, height },
        items,
      };

      const serialized = JSON.stringify(state);

      if (serialized !== lastSerialized) {
        lastSerialized = serialized;
        setToastOverlay(state);
      }

      if (moving) schedule();
    };

    const schedule = () => {
      frame ??= requestAnimationFrame(sync);
    };

    const resizeObserver = new ResizeObserver(schedule);
    const unsubscribeViews = subscribeLiveBrowserViews(schedule);
    const unsubscribeZoom = desktop?.onZoomChange?.(schedule);

    const unsubscribeEvents = desktop?.onToastOverlayEvent?.(
      (event: OmnyoDesktopToastOverlayEvent) => {
        if (event.type === "hover") {
          const first = mirroredElements.values().next().value;

          const toaster =
            first instanceof HTMLElement
              ? first.closest<HTMLElement>("[data-sonner-toaster]")
              : null;

          setHoverState(event.hovered, toaster);

          return;
        }

        const record = recordsByKey.get(event.key);

        if (record === undefined) return;

        if (event.type === "action") {
          record.actionButtons[event.actionIndex]?.click();

          return;
        }

        if (event.type === "close") {
          if (record.closeButton !== null) {
            record.closeButton.click();
          } else {
            dismissSonnerToastByRecord(record);
          }

          return;
        }

        dismissSonnerToastByRecord(record);
      },
    );

    const touchesRelevantNode = (nodes: NodeList): boolean => {
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];

        if (
          node instanceof Element &&
          (node.matches(TOAST_SELECTOR) ||
            node.querySelector(TOAST_SELECTOR) !== null ||
            node.matches(NON_TOAST_OVERLAY_SELECTOR) ||
            node.querySelector(NON_TOAST_OVERLAY_SELECTOR) !== null)
        ) {
          return true;
        }
      }

      return false;
    };

    const mutationObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          if (
            record.attributeName === MIRRORED_ATTR ||
            !(record.target instanceof Element)
          ) {
            continue;
          }

          if (
            record.target.matches(TOAST_SELECTOR) ||
            record.target.closest(TOAST_SELECTOR) !== null ||
            record.target.matches(NON_TOAST_OVERLAY_SELECTOR) ||
            record.target.closest(NON_TOAST_OVERLAY_SELECTOR) !== null
          ) {
            schedule();

            return;
          }

          continue;
        }

        if (
          touchesRelevantNode(record.addedNodes) ||
          touchesRelevantNode(record.removedNodes) ||
          (record.target instanceof Element &&
            record.target.closest(TOAST_SELECTOR) !== null)
        ) {
          schedule();

          return;
        }
      }
    });

    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
      attributeFilter: [
        "data-visible",
        "data-mounted",
        "data-removed",
        "data-y-position",
        "data-index",
        "data-type",
        "data-dismissible",
        "data-omnyo-portaled-overlay",
        "data-omnyo-native-occlusion",
        "data-omnyo-retention-hidden",
        "aria-modal",
        "open",
        "popover",
        "hidden",
        "inert",
        "style",
        "class",
        "data-state",
      ],
    });

    const onAnimationEvent = (event: Event) => {
      if (
        event.target instanceof Element &&
        (event.target.matches(TOAST_SELECTOR) ||
          event.target.closest(TOAST_SELECTOR) !== null ||
          event.target.matches(NON_TOAST_OVERLAY_SELECTOR))
      ) {
        schedule();
      }
    };

    const windowEvents = [
      "resize",
      "scroll",
      "toggle",
      BROWSER_VIEW_BOUNDS_SYNC_EVENT,
    ];

    const animationEvents = [
      "transitionrun",
      "transitionend",
      "animationstart",
      "animationend",
    ];

    for (const type of windowEvents) {
      window.addEventListener(type, schedule, true);
    }

    for (const type of animationEvents) {
      window.addEventListener(type, onAnimationEvent, true);
    }

    sync();

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      unsubscribeViews();
      unsubscribeZoom?.();
      unsubscribeEvents?.();

      for (const type of windowEvents) {
        window.removeEventListener(type, schedule, true);
      }

      for (const type of animationEvents) {
        window.removeEventListener(type, onAnimationEvent, true);
      }

      clearOverlay();
    };
  }, []);

  return null;
}

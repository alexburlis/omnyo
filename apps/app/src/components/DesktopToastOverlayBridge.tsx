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

// INVARIANT: Both toast shadows must fade inside this inset. Mirror even when only the shadow overlaps a native browser.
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

/** Mirrored originals have visibility:hidden, so innerText cannot filter their descendants. */
function toastText(element: Element | null): string {
  if (!element) return "";
  const hidden = ".sr-only,[hidden]";

  if (!element.querySelector(hidden)) return element.textContent?.trim() ?? "";
  const copy = element.cloneNode(true) as Element;

  for (const node of copy.querySelectorAll(hidden)) node.remove();

  return copy.textContent?.trim() ?? "";
}

function extractToastEntry(
  toastEl: HTMLElement,
  measured: boolean,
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
      toastText(appSurface.querySelector('[data-testid="app-toast-title"]')),
      OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH,
    );

    const detail = appSurface.querySelector(
      '[data-testid="app-toast-description"]',
    );

    const link = detail?.querySelector<HTMLButtonElement>(
      "button[data-toast-link]",
    );

    const badge = toastText(
      detail?.querySelector("[data-toast-badge]") ?? null,
    );

    const linkText = link?.title || toastText(link ?? null);

    const rawDescription = link
      ? [linkText, badge].filter(Boolean).join(" ")
      : toastText(detail);

    const actionButtons = Array.from(
      appSurface.querySelectorAll<HTMLButtonElement>("[data-app-toast-action]"),
    ).slice(0, OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS);

    const actions: OmnyoDesktopToastOverlayAction[] = actionButtons.map(
      (button, index) => ({
        index,
        label: truncate(
          toastText(button) || "Action",
          OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
        ),
        emphasis: button.dataset.appToastAction === "ghost" ? "ghost" : "soft",
      }),
    );

    const closeButton = appSurface.querySelector<HTMLButtonElement>(
      "[data-app-toast-close]",
    );

    const descriptionLink =
      measured &&
      link &&
      linkText &&
      actionButtons.length < OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS
        ? {
            index: actionButtons.length,
            badge: truncate(
              badge,
              OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
            ),
            accessibleSuffix: truncate(
              detail?.querySelector(".sr-only")?.textContent?.trim() ?? "",
              OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
            ),
          }
        : null;

    if (descriptionLink && link) actionButtons.push(link);

    const item: OmnyoDesktopToastOverlayItem = {
      key,
      variant: "app",
      tone: parseTone(appSurface.dataset.appToastTone, "message"),
      title,
      description:
        truncate(
          descriptionLink ? linkText : rawDescription,
          OMNYO_DESKTOP_TOAST_OVERLAY_MAX_DESCRIPTION_LENGTH,
        ) || null,
      ...(descriptionLink && { descriptionLink }),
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
    toastText(toastEl.querySelector("[data-title]")),
    OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH,
  );

  const rawDescription = toastText(toastEl.querySelector("[data-description]"));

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
        toastText(button) || "Action",
        OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH,
      ),
      emphasis:
        toastEl.classList.contains("omnyo-chat-toast") &&
        actionButtons.length === 1 &&
        button.hasAttribute("data-action")
          ? "card"
          : button.hasAttribute("data-cancel")
            ? "ghost"
            : "soft",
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

function toastOverlayStatesEqual(
  a: OmnyoDesktopToastOverlayState | null,
  b: OmnyoDesktopToastOverlayState,
): boolean {
  if (a === null) return false;

  if (
    a.bounds.x !== b.bounds.x ||
    a.bounds.y !== b.bounds.y ||
    a.bounds.width !== b.bounds.width ||
    a.bounds.height !== b.bounds.height ||
    a.items.length !== b.items.length
  ) {
    return false;
  }

  for (let index = 0; index < a.items.length; index += 1) {
    const left = a.items[index]!;
    const right = b.items[index]!;

    if (
      left.key !== right.key ||
      left.variant !== right.variant ||
      left.tone !== right.tone ||
      left.title !== right.title ||
      left.description !== right.description ||
      left.descriptionLink?.index !== right.descriptionLink?.index ||
      left.descriptionLink?.badge !== right.descriptionLink?.badge ||
      left.descriptionLink?.accessibleSuffix !==
        right.descriptionLink?.accessibleSuffix ||
      left.dismissible !== right.dismissible ||
      left.hasCloseButton !== right.hasCloseButton ||
      left.x !== right.x ||
      left.y !== right.y ||
      left.width !== right.width ||
      left.height !== right.height ||
      left.opacity !== right.opacity ||
      left.actions.length !== right.actions.length
    ) {
      return false;
    }

    for (
      let actionIndex = 0;
      actionIndex < left.actions.length;
      actionIndex += 1
    ) {
      const leftAction = left.actions[actionIndex]!;
      const rightAction = right.actions[actionIndex]!;

      if (
        leftAction.index !== rightAction.index ||
        leftAction.label !== rightAction.label ||
        leftAction.emphasis !== rightAction.emphasis
      ) {
        return false;
      }
    }
  }

  return true;
}

export function DesktopToastOverlayBridge() {
  useEffect(() => {
    const desktop = getOmnyoDesktopInfo();
    const setToastOverlay = desktop?.setToastOverlay?.bind(desktop);

    if (setToastOverlay === undefined) {
      return;
    }

    // INVARIANT: Older desktop builds reject unknown fields on the strict overlay contract.
    const measured = desktop?.supportsMeasuredToasts === true;
    const sizes = new WeakMap<HTMLElement, { width: number; height: number }>();
    let active = false;
    let frame: number | undefined;
    let lastState: OmnyoDesktopToastOverlayState | null = null;
    let lastHovered = false;
    let hoveredToaster: HTMLElement | null = null;
    let mirroredElements = new Set<HTMLElement>();
    let recordsByKey = new Map<string, MirroredToastRecord>();
    let observedToasts = new Set<Element>();
    let observedToasters = new Set<Element>();
    let observedOverlayRoots = new Set<Element>();
    let unsubscribeZoom: (() => void) | undefined;

    const TOAST_ATTR_FILTER = [
      "data-visible",
      "data-mounted",
      "data-removed",
      "data-y-position",
      "data-index",
      "data-type",
      "data-dismissible",
      "data-omnyo-retention-hidden",
      "hidden",
      "inert",
      "style",
      "class",
      "data-state",
    ];

    const OVERLAY_ATTR_FILTER = [
      "data-omnyo-portaled-overlay",
      "data-omnyo-native-occlusion",
      "data-omnyo-retention-hidden",
      "aria-modal",
      "open",
      "popover",
      "hidden",
      "inert",
      "data-state",
    ];

    const isAppRootElement = (element: Element): boolean =>
      element.id === "root";

    const touchesRelevantNode = (nodes: NodeList): boolean => {
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];

        if (
          node instanceof Element &&
          (node.matches(TOAST_SELECTOR) ||
            node.matches("[data-sonner-toaster]") ||
            node.querySelector("[data-sonner-toaster]") !== null ||
            node.querySelector(TOAST_SELECTOR) !== null ||
            node.matches(NON_TOAST_OVERLAY_SELECTOR) ||
            node.querySelector(NON_TOAST_OVERLAY_SELECTOR) !== null)
        ) {
          return true;
        }
      }

      return false;
    };

    const syncToasterObservers = () => {
      const nextToasters = new Set<Element>(
        document.querySelectorAll("[data-sonner-toaster]"),
      );

      let changed = nextToasters.size !== observedToasters.size;

      if (!changed) {
        for (const toaster of nextToasters) {
          if (!observedToasters.has(toaster)) {
            changed = true;
            break;
          }
        }
      }

      if (!changed) return;

      toasterObserver.disconnect();
      observedToasters = nextToasters;

      for (const toaster of observedToasters) {
        toasterObserver.observe(toaster, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
          attributeFilter: TOAST_ATTR_FILTER,
        });
      }
    };

    const syncOverlayRootObservers = () => {
      const nextRoots = new Set<Element>();

      for (const child of document.body.children) {
        if (isAppRootElement(child) || child.matches("[data-sonner-toaster]")) {
          continue;
        }

        if (
          child.matches(NON_TOAST_OVERLAY_SELECTOR) ||
          child.querySelector(NON_TOAST_OVERLAY_SELECTOR) !== null ||
          child.querySelector("[data-sonner-toaster]") !== null ||
          child.children.length === 0
        ) {
          nextRoots.add(child);
        }
      }

      let changed = nextRoots.size !== observedOverlayRoots.size;

      if (!changed) {
        for (const root of nextRoots) {
          if (!observedOverlayRoots.has(root)) {
            changed = true;
            break;
          }
        }
      }

      if (!changed) return;

      overlayObserver.disconnect();
      observedOverlayRoots = nextRoots;

      for (const root of observedOverlayRoots) {
        overlayObserver.observe(root, {
          childList: true,
          attributes: true,
          attributeFilter: OVERLAY_ATTR_FILTER,
        });
      }
    };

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

      if (lastState !== null) {
        lastState = null;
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

    const sync = (precomputedBrowserRects?: DOMRect[]) => {
      frame = undefined;

      const allToasts = Array.from(
        document.querySelectorAll<HTMLElement>(TOAST_SELECTOR),
      );

      if (allToasts.length === 0) {
        if (observedToasts.size > 0) {
          syncObservedToasts([]);
        }

        clearOverlay();

        return;
      }

      const browserRects = precomputedBrowserRects ?? getLiveBrowserViewRects();
      const browserElements = getLiveBrowserViewElements();

      if (browserRects.length === 0) {
        detachObservers();

        return;
      }

      syncToasterObservers();
      syncOverlayRootObservers();
      syncObservedToasts(allToasts);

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

        const extracted = extractToastEntry(toastEl, measured);

        if (extracted === null) continue;

        const hitRect = expandRect(extracted.rect, OVERLAY_PAD_PX);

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

      // INVARIANT: Keep Sonner's anchor and gaps. Each measured height changes the offset of subsequent cards, including the region checked for higher overlays.
      let shift = 0;
      const direction = activeYPosition === "bottom" ? -1 : 1;

      for (const entry of stackEntries) {
        const { rect, toastEl } = entry;
        const size = sizes.get(toastEl);

        const height =
          size && Math.abs(size.width - rect.width) < 1
            ? size.height
            : rect.height;

        const delta = height - rect.height;
        entry.rect = DOMRect.fromRect({
          x: rect.left,
          y: rect.top + shift - (direction < 0 ? delta : 0),
          width: rect.width,
          height,
        });
        shift += direction * delta;
      }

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
        ...(measured && { measure: true as const }),
        bounds: { x, y, width, height },
        items,
      };

      if (!toastOverlayStatesEqual(lastState, state)) {
        lastState = state;
        setToastOverlay(state);
      }

      if (moving) schedule();
    };

    const schedule = () => {
      if (!active) return;
      frame ??= requestAnimationFrame(() => sync());
    };

    const resizeObserver = new ResizeObserver(schedule);

    const toasterObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.type === "attributes" &&
          record.attributeName === MIRRORED_ATTR
        ) {
          continue;
        }

        schedule();

        return;
      }
    });

    const overlayObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          if (record.target instanceof Element) {
            schedule();

            return;
          }

          continue;
        }

        if (
          touchesRelevantNode(record.addedNodes) ||
          touchesRelevantNode(record.removedNodes)
        ) {
          syncToasterObservers();
          syncOverlayRootObservers();
          schedule();

          return;
        }
      }
    });

    const bodyChildObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.addedNodes.length > 0 || record.removedNodes.length > 0) {
          syncToasterObservers();
          syncOverlayRootObservers();
          schedule();

          return;
        }
      }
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

    const attachObservers = (initialBrowserRects?: DOMRect[]) => {
      if (active) return;
      active = true;
      unsubscribeZoom = desktop?.onZoomChange?.(schedule);

      bodyChildObserver.observe(document.body, {
        childList: true,
      });
      syncToasterObservers();
      syncOverlayRootObservers();

      for (const type of windowEvents) {
        window.addEventListener(type, schedule, true);
      }

      for (const type of animationEvents) {
        window.addEventListener(type, onAnimationEvent, true);
      }

      sync(initialBrowserRects);
    };

    const detachObservers = () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }

      if (active) {
        active = false;
        bodyChildObserver.disconnect();
        toasterObserver.disconnect();
        overlayObserver.disconnect();
        resizeObserver.disconnect();
        observedToasts = new Set();
        observedToasters = new Set();
        observedOverlayRoots = new Set();
        unsubscribeZoom?.();
        unsubscribeZoom = undefined;

        for (const type of windowEvents) {
          window.removeEventListener(type, schedule, true);
        }

        for (const type of animationEvents) {
          window.removeEventListener(type, onAnimationEvent, true);
        }
      }

      clearOverlay();
    };

    const onViewsChanged = () => {
      if (getLiveBrowserViewElements().length === 0) {
        detachObservers();

        return;
      }

      if (!active) {
        const rects = getLiveBrowserViewRects();

        if (rects.length === 0) {
          detachObservers();

          return;
        }

        attachObservers(rects);

        return;
      }

      schedule();
    };

    const unsubscribeViews = subscribeLiveBrowserViews(onViewsChanged);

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

        if (event.type === "size") {
          if (measured && Math.abs(event.width - record.item.width) < 1) {
            sizes.set(record.toastEl, event);
            schedule();
          }

          return;
        }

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

    onViewsChanged();

    return () => {
      unsubscribeViews();
      unsubscribeEvents?.();
      detachObservers();
    };
  }, []);

  return null;
}

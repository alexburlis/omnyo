import { type RefObject, useEffect, useState } from "react";
import { BROWSER_VIEW_BOUNDS_SYNC_EVENT } from "@/lib/browser-view-bounds-sync";

export const NON_TOAST_OVERLAY_SELECTOR =
  '[data-omnyo-portaled-overlay], [aria-modal="true"], dialog[open], [popover]';

/** More than one native child can overlap the same passive hint. */
const hiddenByViews = new WeakMap<HTMLElement, number>();

function markHint(element: HTMLElement, hidden: boolean) {
  const count = (hiddenByViews.get(element) ?? 0) + (hidden ? 1 : -1);

  if (count > 0) hiddenByViews.set(element, count);
  else hiddenByViews.delete(element);
  element.toggleAttribute("data-omnyo-native-overlap", count > 0);
}

export function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.left < b.right &&
    b.left < a.right &&
    a.top < b.bottom &&
    b.top < a.bottom
  );
}

export function isPassiveNativeHint(element: HTMLElement): boolean {
  const mode = element.dataset.omnyoNativeOcclusion;

  return (
    mode === "passive" ||
    (!element.matches(
      '[role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [role="toolbar"]',
    ) &&
      (element.matches('[role="tooltip"]') ||
        element.querySelector(':scope > [role="tooltip"]') !== null))
  );
}

export function isHigherOverlayCoveringRect(
  rect: DOMRect,
  ownContents: readonly HTMLElement[] = [],
): boolean {
  const elements = document.querySelectorAll<HTMLElement>(
    NON_TOAST_OVERLAY_SELECTOR,
  );

  if (elements.length === 0) {
    return false;
  }

  for (const element of elements) {
    if (
      ownContents.some((content) => element.contains(content)) ||
      element.dataset.state === "closed" ||
      element.closest("[hidden], [inert], [data-omnyo-retention-hidden]")
    ) {
      continue;
    }

    if (isPassiveNativeHint(element)) {
      continue;
    }

    const mode = element.dataset.omnyoNativeOcclusion;
    const box = element.getBoundingClientRect();

    if (
      mode !== "window" &&
      (box.width <= 0 || box.height <= 0 || !rectsIntersect(rect, box))
    ) {
      continue;
    }

    if (
      hiddenByViews.has(element) ||
      getComputedStyle(element).visibility === "visible"
    ) {
      return true;
    }
  }

  return false;
}

export function observeNativeViewOcclusion(
  bounds: () => DOMRect | undefined,
  publish: (occluded: boolean) => void,
  content?: HTMLElement | null,
) {
  let frame: number | undefined;
  let previous: boolean | undefined;
  let overlays = new Set<HTMLElement>();
  let observedOverlayAttrs = new Set<Element>();
  let dirty = true;
  let hiddenHints = new Set<HTMLElement>();

  const OVERLAY_ATTR_FILTER = [
    "data-omnyo-native-occlusion",
    "data-omnyo-retention-hidden",
    "hidden",
    "inert",
    "style",
    "class",
    "data-state",
    "role",
  ];

  const ANCESTOR_ATTR_FILTER = [
    "data-omnyo-retention-hidden",
    "hidden",
    "inert",
    "style",
    "class",
    "data-state",
  ];

  const overlayAttrObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.attributeName === "role") {
          const parent = record.target.parentNode;

          if (
            (record.target instanceof HTMLElement &&
              overlays.has(record.target)) ||
            (parent instanceof HTMLElement && overlays.has(parent))
          ) {
            schedule();

            return;
          }

          continue;
        }

        schedule();

        return;
      }

      if (record.target instanceof HTMLElement && overlays.has(record.target)) {
        syncOverlayAttrObserver();
        schedule();

        return;
      }
    }
  });

  function syncOverlayAttrObserver(): void {
    overlayAttrObserver.disconnect();
    observedOverlayAttrs = new Set();

    for (const overlay of overlays) {
      observedOverlayAttrs.add(overlay);
      overlayAttrObserver.observe(overlay, {
        attributes: true,
        childList: true,
        attributeFilter: OVERLAY_ATTR_FILTER,
      });

      for (const child of overlay.children) {
        if (!observedOverlayAttrs.has(child)) {
          observedOverlayAttrs.add(child);
          overlayAttrObserver.observe(child, {
            attributes: true,
            attributeFilter: ["role"],
          });
        }
      }

      let ancestor = overlay.parentElement;

      while (ancestor !== null && ancestor !== document.documentElement) {
        if (!observedOverlayAttrs.has(ancestor)) {
          observedOverlayAttrs.add(ancestor);
          overlayAttrObserver.observe(ancestor, {
            attributes: true,
            attributeFilter: ANCESTOR_ATTR_FILTER,
          });
        }

        ancestor = ancestor.parentElement;
      }
    }
  }

  function check() {
    frame = undefined;

    if (dirty) {
      const current = new Set(
        document.querySelectorAll<HTMLElement>(NON_TOAST_OVERLAY_SELECTOR),
      );

      let changed = current.size !== overlays.size;

      for (const element of overlays) {
        if (!current.has(element)) {
          resize.unobserve(element);
          changed = true;
        }
      }

      for (const element of current) {
        if (!overlays.has(element)) {
          resize.observe(element);
          changed = true;
        }
      }

      overlays = current;
      dirty = false;

      if (changed) syncOverlayAttrObserver();
    }

    const hints = new Set<HTMLElement>();
    let covered = false;
    let moving = false;

    if (overlays.size > 0) {
      const rect = bounds();

      if (rect && rect.width > 0 && rect.height > 0) {
        for (const element of overlays) {
          // INVARIANT: The hosting shelf cannot occlude its own native child.
          if (
            (content && element.contains(content)) ||
            element.dataset.state === "closed" ||
            element.closest("[hidden], [inert], [data-omnyo-retention-hidden]")
          )
            continue;

          if (
            element
              .getAnimations?.()
              .some(
                (animation) =>
                  animation.playState === "running" &&
                  animation.effect?.getTiming().iterations !== Infinity,
              )
          )
            moving = true;

          const box = element.getBoundingClientRect();

          if (box.width <= 0 || box.height <= 0) continue;

          const intersects = rectsIntersect(rect, box);
          const mode = element.dataset.omnyoNativeOcclusion;

          // INVARIANT: A passive hint must not hide a browser or interrupt media.
          if (isPassiveNativeHint(element)) {
            if (intersects) hints.add(element);
            continue;
          }

          // INVARIANT: Pane dialogs only own their bounds. A window modal owns all native input.
          if (
            (intersects || mode === "window") &&
            (hiddenByViews.has(element) ||
              getComputedStyle(element).visibility === "visible")
          )
            covered = true;
        }
      }
    }

    for (const hint of hints) if (!hiddenHints.has(hint)) markHint(hint, true);

    for (const hint of hiddenHints) if (!hints.has(hint)) markHint(hint, false);
    hiddenHints = hints;

    if (previous !== covered) {
      previous = covered;
      publish(covered);
    }

    if (moving) schedule();
  }

  function schedule() {
    if (content != null && !content.isConnected) return;

    if (!dirty && overlays.size === 0 && hiddenHints.size === 0) return;
    frame ??= requestAnimationFrame(check);
  }

  const resize = new ResizeObserver(schedule);

  if (content) resize.observe(content);

  function touchesOverlayNode(nodes: NodeList): boolean {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];

      if (
        node instanceof Element &&
        (node.matches(NON_TOAST_OVERLAY_SELECTOR) ||
          node.querySelector(NON_TOAST_OVERLAY_SELECTOR) !== null ||
          (content != null && node.contains(content)))
      ) {
        return true;
      }
    }

    return false;
  }

  const PORTAL_OBSERVER_INIT: MutationObserverInit = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-omnyo-portaled-overlay",
      "aria-modal",
      "open",
      "popover",
    ],
  };

  const portalObservers = new Map<Element, MutationObserver>();

  const onMutations = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === "attributes") {
        dirty = true;
        schedule();

        return;
      }

      if (
        touchesOverlayNode(record.addedNodes) ||
        touchesOverlayNode(record.removedNodes)
      ) {
        dirty = true;
        schedule();

        return;
      }
    }
  };

  function isPortalRootCandidate(node: Node): node is Element {
    return (
      node instanceof Element &&
      node.id !== "root" &&
      node !== content &&
      (content == null || !node.contains(content)) &&
      node.querySelector("[data-app-content-shell]") === null
    );
  }

  function observePortalRoot(root: Element): void {
    if (portalObservers.has(root)) return;
    const observer = new MutationObserver(onMutations);
    observer.observe(root, PORTAL_OBSERVER_INIT);
    portalObservers.set(root, observer);
  }

  function unobservePortalRoot(root: Node): void {
    if (!(root instanceof Element)) return;
    const observer = portalObservers.get(root);

    if (observer === undefined) return;
    observer.disconnect();
    portalObservers.delete(root);
  }

  const mutations = new MutationObserver((records) => {
    let changed = false;

    for (const record of records) {
      for (const node of record.addedNodes) {
        if (isPortalRootCandidate(node)) {
          observePortalRoot(node);
        }
      }

      for (const node of record.removedNodes) {
        unobservePortalRoot(node);
      }

      if (
        touchesOverlayNode(record.addedNodes) ||
        touchesOverlayNode(record.removedNodes)
      ) {
        changed = true;
      }
    }

    if (changed) {
      dirty = true;
      schedule();
    }
  });

  mutations.observe(document.body, {
    childList: true,
    subtree: false,
  });

  const shelf =
    content?.closest('[data-testid="secondary-panel-shelf"]') ?? null;

  if (shelf !== null && shelf !== document.body) {
    mutations.observe(shelf, {
      childList: true,
      subtree: false,
    });
  }

  for (const child of document.body.children) {
    if (isPortalRootCandidate(child)) {
      observePortalRoot(child);
    }
  }

  for (const takeover of document.querySelectorAll(
    "[data-pane-takeover], [data-scroll-takeover]",
  )) {
    observePortalRoot(takeover);
  }

  const onFilteredAnimationEvent = (event: Event) => {
    if (
      overlays.size === 0 ||
      (content != null && !content.isConnected) ||
      !(event.target instanceof Node)
    ) {
      return;
    }

    for (const overlay of overlays) {
      if (event.target.contains(overlay) || overlay.contains(event.target)) {
        schedule();

        return;
      }
    }
  };

  const onFilteredScrollEvent = (event: Event) => {
    const target = event.target;

    if (target === document || target === window) {
      schedule();

      return;
    }

    if (!(target instanceof Node)) return;

    if (content != null && target.contains(content)) {
      schedule();

      return;
    }

    for (const overlay of overlays) {
      if (target.contains(overlay)) {
        schedule();

        return;
      }
    }
  };

  const alwaysEvents = ["resize", "toggle", BROWSER_VIEW_BOUNDS_SYNC_EVENT];

  const animationEvents = [
    "transitionrun",
    "transitionend",
    "animationstart",
    "animationend",
  ];

  for (const type of alwaysEvents)
    window.addEventListener(type, schedule, true);

  for (const type of animationEvents) {
    window.addEventListener(type, onFilteredAnimationEvent, true);
  }

  window.addEventListener("scroll", onFilteredScrollEvent, true);
  check();

  return () => {
    mutations.disconnect();

    for (const observer of portalObservers.values()) observer.disconnect();
    portalObservers.clear();
    overlayAttrObserver.disconnect();
    observedOverlayAttrs.clear();

    for (const hint of hiddenHints) markHint(hint, false);
    resize.disconnect();

    for (const type of alwaysEvents) {
      window.removeEventListener(type, schedule, true);
    }

    for (const type of animationEvents) {
      window.removeEventListener(type, onFilteredAnimationEvent, true);
    }

    window.removeEventListener("scroll", onFilteredScrollEvent, true);

    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

export function useIsBrowserViewOccluded(
  contentRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const [occluded, setOccluded] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setOccluded(false);

      return;
    }

    return observeNativeViewOcclusion(
      () => contentRef.current?.getBoundingClientRect(),
      setOccluded,
      contentRef.current,
    );
  }, [contentRef, enabled]);

  return enabled && occluded;
}

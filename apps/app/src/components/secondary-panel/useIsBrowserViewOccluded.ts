import { type RefObject, useEffect, useState } from "react";
import { BROWSER_VIEW_BOUNDS_SYNC_EVENT } from "@/lib/browser-view-bounds-sync";

const selector =
  '[data-omnyo-portaled-overlay], [aria-modal="true"], dialog[open], [popover]';

/** More than one native child can overlap the same passive hint. */
const hiddenByViews = new WeakMap<HTMLElement, number>();

function markHint(element: HTMLElement, hidden: boolean) {
  const count = (hiddenByViews.get(element) ?? 0) + (hidden ? 1 : -1);

  if (count > 0) hiddenByViews.set(element, count);
  else hiddenByViews.delete(element);
  element.toggleAttribute("data-omnyo-native-overlap", count > 0);
}

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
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

export function observeNativeViewOcclusion(
  bounds: () => DOMRect | undefined,
  publish: (occluded: boolean) => void,
  content?: HTMLElement | null,
) {
  let frame: number | undefined;
  let previous: boolean | undefined;
  let overlays = new Set<HTMLElement>();
  let dirty = true;
  let hiddenHints = new Set<HTMLElement>();

  function check() {
    frame = undefined;

    if (dirty) {
      const current = new Set(document.querySelectorAll<HTMLElement>(selector));

      for (const element of overlays)
        if (!current.has(element)) resize.unobserve(element);

      for (const element of current)
        if (!overlays.has(element)) resize.observe(element);
      overlays = current;
      dirty = false;
    }

    const rect = bounds();
    const hints = new Set<HTMLElement>();
    let covered = false;
    let moving = false;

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

      if (!rect || box.width <= 0 || box.height <= 0) continue;

      const intersects = rectsIntersect(rect, box);
      const mode = element.dataset.omnyoNativeOcclusion;

      // INVARIANT: A passive hint must not hide a browser or interrupt media.
      if (
        mode === "passive" ||
        (!element.matches(
          '[role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [role="toolbar"]',
        ) &&
          (element.matches('[role="tooltip"]') ||
            element.querySelector(':scope > [role="tooltip"]')))
      ) {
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
    frame ??= requestAnimationFrame(check);
  }

  const resize = new ResizeObserver(schedule);

  if (content) resize.observe(content);

  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        if (
          record.attributeName === "data-omnyo-portaled-overlay" ||
          record.attributeName === "aria-modal" ||
          record.attributeName === "open" ||
          record.attributeName === "popover"
        )
          dirty = true;
        else if (
          ![...overlays].some(
            (overlay) =>
              record.target.contains(overlay) ||
              (record.attributeName === "role" &&
                overlay === record.target.parentNode),
          )
        )
          continue;
      } else {
        const touchesOverlay = (node: Node) =>
          node instanceof Element &&
          (node.matches(selector) ||
            node.querySelector(selector) !== null ||
            (content != null && node.contains(content)));

        if ([...record.addedNodes, ...record.removedNodes].some(touchesOverlay))
          dirty = true;
        else if (
          !(record.target instanceof HTMLElement && overlays.has(record.target))
        )
          continue;
      }

      schedule();
    }
  });

  mutations.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-omnyo-portaled-overlay",
      "data-omnyo-native-occlusion",
      "aria-modal",
      "role",
      "popover",
      "open",
      "data-omnyo-retention-hidden",
      "hidden",
      "inert",
      "style",
      "class",
      "data-state",
    ],
  });

  const events = [
    "scroll",
    "resize",
    "toggle",
    "transitionrun",
    "transitionend",
    "animationstart",
    "animationend",
    BROWSER_VIEW_BOUNDS_SYNC_EVENT,
  ];

  for (const type of events) window.addEventListener(type, schedule, true);
  check();

  return () => {
    mutations.disconnect();

    for (const hint of hiddenHints) markHint(hint, false);
    resize.disconnect();

    for (const type of events) window.removeEventListener(type, schedule, true);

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

import { TIMELINE_ROW_ID_SELECTOR } from "./bottom-anchored-scroll-snapshot.js";

const TIMELINE_LIST_SELECTOR = '[data-timeline-row-list="top-level"]';

const ACTIVE_ROW_CONTENT_SELECTOR = [
  '[aria-expanded="true"]',
  '[data-state="open"]',
  '[contenteditable="true"]',
  "[data-sent-message-inline-editor-host]",
  "[data-streaming-block-enter]",
  "[data-streaming-word]",
  "[data-detail-scroll]",
  "[data-history-spacer]",
  "details[open]",
  "input",
  "textarea",
  "video",
  "audio",
  "iframe",
].join(", ");

const RELEASE_FROZEN_ROWS_EVENTS = [
  "pointerdown",
  "wheel",
  "touchstart",
  "keydown",
  "focusin",
  "selectionchange",
] as const;

const RESIZE_IDLE_MS = 140;

export function trackTimelineWidth(
  viewport: HTMLElement,
  onRestored: () => void,
) {
  let previousWidth: number | undefined;
  let idleTimer: number | undefined;
  let restore: (() => void) | undefined;

  const finish = () => {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    restore?.();
    restore = undefined;
  };

  return {
    get active() {
      return idleTimer !== undefined;
    },
    resize(width: number) {
      const previous = previousWidth;
      previousWidth = width;

      if (!width || !previous || previous === width) return;

      if (idleTimer === undefined) restore = freezeDistantRows(viewport);
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        const hadFrozenRows = restore !== undefined;
        finish();

        if (hadFrozenRows) onRestored();
      }, RESIZE_IDLE_MS);
    },
    finish,
  };
}

export function freezeSplitTimelines(previous: HTMLElement, next: HTMLElement) {
  const cleanups = [previous, next].flatMap((root) =>
    Array.from(
      root.querySelectorAll<HTMLElement>(
        "[data-page-scroll-viewport].thread-scrollbar",
      ),
      freezeDistantRows,
    ),
  );

  return () => {
    for (const cleanup of cleanups) cleanup?.();
  };
}

function freezeDistantRows(viewport: HTMLElement) {
  const lists = viewport.querySelectorAll(TIMELINE_LIST_SELECTOR);

  if (!lists.length) return;
  const bounds = viewport.getBoundingClientRect();
  const overscan = bounds.height;

  if (overscan <= 0) return;
  const activeElement = document.activeElement;
  const selection = document.getSelection();

  const selectedRanges =
    selection && !selection.isCollapsed
      ? Array.from({ length: selection.rangeCount }, (_, index) =>
          selection.getRangeAt(index),
        )
      : [];

  const frozenRows = new Map<Element, () => void>();
  const candidates: { row: HTMLElement; height: number }[] = [];

  for (const list of lists) {
    if (
      list.closest('[aria-hidden="true"]') ||
      list.parentElement?.closest(TIMELINE_ROW_ID_SELECTOR)
    )
      continue;

    for (const row of list.children) {
      if (
        !(row instanceof HTMLElement) ||
        !row.matches(TIMELINE_ROW_ID_SELECTOR) ||
        row.contains(activeElement) ||
        row.style.contentVisibility === "hidden"
      )
        continue;
      const rect = row.getBoundingClientRect();

      if (
        rect.height <= 0 ||
        (rect.bottom >= bounds.top - overscan &&
          rect.top <= bounds.bottom + overscan) ||
        row.querySelector(ACTIVE_ROW_CONTENT_SELECTOR) ||
        selectedRanges.some((range) => range.intersectsNode(row))
      )
        continue;
      candidates.push({ row, height: rect.height });
    }
  }

  if (!candidates.length) return;

  const observer =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (entries, source) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              frozenRows.get(entry.target)?.();
              frozenRows.delete(entry.target);
              source.unobserve(entry.target);
            }
          },
          { root: viewport, rootMargin: `${overscan / 2}px 0px` },
        );

  const releaseRows = () => {
    for (const event of RELEASE_FROZEN_ROWS_EVENTS) {
      document.removeEventListener(event, releaseRows, true);
    }

    observer?.disconnect();

    for (const restore of frozenRows.values()) restore();
    frozenRows.clear();
  };

  for (const { row, height } of candidates) {
    const { style } = row;
    const property = "contain-intrinsic-block-size";
    const originalSize = style.getPropertyValue(property);
    const originalSizePriority = style.getPropertyPriority(property);
    const originalVisibility = style.contentVisibility;

    const originalVisibilityPriority =
      style.getPropertyPriority("content-visibility");

    style.setProperty(property, `${height}px`);
    style.setProperty("content-visibility", "hidden");
    frozenRows.set(row, () => {
      style.setProperty(property, originalSize, originalSizePriority);
      style.setProperty(
        "content-visibility",
        originalVisibility,
        originalVisibilityPriority,
      );
    });

    observer?.observe(row);
  }

  for (const event of RELEASE_FROZEN_ROWS_EVENTS) {
    document.addEventListener(event, releaseRows, {
      capture: true,
      passive: true,
    });
  }

  return releaseRows;
}

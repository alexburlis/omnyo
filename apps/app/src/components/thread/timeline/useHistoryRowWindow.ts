import { useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { findFirstVisibleRow } from "@/components/ui/bottom-anchored-scroll-snapshot";

type ObservedHeights = ReadonlyMap<string, number | null>;

const HISTORY_LEADING_ROWS = 6;

const HISTORY_MARGIN = 1200;

export function historyRowSpacerHeight(
  rowId: string,
  index: number,
  heights: ObservedHeights,
): number | null {
  if (index < HISTORY_LEADING_ROWS) return null;

  return heights.get(rowId) ?? null;
}

export function useHistoryRowWindow(
  listRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  const [heights, setHeights] = useState<ObservedHeights | null>(null);

  useEffect(() => {
    const list = listRef.current;

    if (!enabled || !list || typeof IntersectionObserver === "undefined") {
      setHeights(null);

      return;
    }

    let active = true;
    const root = list.closest<HTMLElement>(".thread-scrollbar");

    const apply = (changes: ObservedHeights) => {
      setHeights((current) => {
        let next: Map<string, number | null> | undefined;

        for (const [id, height] of changes) {
          if ((current?.get(id) ?? null) === height) continue;
          next ??= new Map(current);

          if (height === null) next.delete(id);
          else next.set(id, height);
        }

        return next ?? current;
      });
    };

    // INVARIANT: IntersectionObserver runs after paint. A jump past its margin

    let lastTop = root?.scrollTop ?? 0;

    const onScroll = () => {
      if (!root) return;
      const top = root.scrollTop;
      const distance = Math.abs(top - lastTop);
      lastTop = top;

      if (distance < HISTORY_MARGIN / 2) return;

      const rect = root.getBoundingClientRect();
      let row = findFirstVisibleRow(list.children, rect.top)?.element ?? null;
      const restore = new Map<string, null>();

      while (row && row.getBoundingClientRect().top < rect.bottom) {
        const id = row.getAttribute("data-timeline-row-id");

        if (id && row.firstElementChild?.hasAttribute("data-history-spacer"))
          restore.set(id, null);
        row = row.nextElementSibling;
      }

      if (restore.size > 0) flushSync(() => apply(restore));
    };

    root?.addEventListener("scroll", onScroll, { passive: true });

    const observer = new IntersectionObserver(
      (entries) => {
        if (!active) return;
        const changes = new Map<string, number | null>();

        for (const entry of entries) {
          const row = entry.target;
          const id = row.getAttribute("data-timeline-row-id");

          if (!id || row.parentElement !== list) continue;

          if (entry.isIntersecting) {
            changes.set(id, null);
          } else if (
            entry.boundingClientRect.height > 0 &&
            !row.contains(document.activeElement) &&
            !row.querySelector(
              '[aria-expanded="true"], [contenteditable="true"], textarea, video, audio, iframe',
            ) &&
            !window.getSelection()?.containsNode(row, true)
          ) {
            changes.set(id, entry.boundingClientRect.height);
          }
        }

        apply(changes);
      },
      { root, rootMargin: `${HISTORY_MARGIN}px 0px` },
    );

    for (const row of list.children) {
      if (row.hasAttribute("data-timeline-row-id")) observer.observe(row);
    }

    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement) observer.unobserve(node);
        }

        for (const node of record.addedNodes) {
          if (
            node instanceof HTMLElement &&
            node.hasAttribute("data-timeline-row-id")
          )
            observer.observe(node);
        }
      }
    });

    mutations.observe(list, { childList: true });

    return () => {
      root?.removeEventListener("scroll", onScroll);
      mutations.disconnect();
      active = false;
      observer.disconnect();
    };
  }, [enabled, listRef]);

  return enabled ? heights : null;
}

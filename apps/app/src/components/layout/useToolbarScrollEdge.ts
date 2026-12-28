import { isNativeIosShell } from "@/lib/native-shell/native-shell";
import { createContext, useLayoutEffect, useRef, useState } from "react";

export function usesToolbarScrollUnder(isCompactViewport: boolean): boolean {
  return (
    isCompactViewport &&
    (isNativeIosShell() ||
      document.documentElement.dataset.nativePlatform === "ios")
  );
}

export const ToolbarScrollEdgeContext = createContext(false);

export const TOOLBAR_SCROLL_EDGE_SYNC_EVENT = "omnyo:toolbar-scroll-edge-sync";

export function notifyToolbarScrollEdge(element: HTMLElement): void {
  element.dispatchEvent(new Event(TOOLBAR_SCROLL_EDGE_SYNC_EVENT));
}

function isViewportHidden(viewport: HTMLElement, root: HTMLElement): boolean {
  let current: HTMLElement | null = viewport;

  while (current !== null && current !== root) {
    if (
      current.hidden ||
      current.style.display === "none" ||
      current.getAttribute("aria-hidden") === "true" ||
      current.style.contentVisibility === "hidden"
    ) {
      return true;
    }

    current = current.parentElement;
  }

  return false;
}

export function useToolbarScrollEdge(
  root: HTMLElement | null,
  pathname: string,
): boolean {
  const [scrolled, setScrolled] = useState(false);
  const knownVisibleViewports = useRef<ReadonlySet<HTMLElement>>(new Set());
  useLayoutEffect(() => {
    if (!root) {
      setScrolled(false);
      knownVisibleViewports.current = new Set();

      return;
    }

    root.removeAttribute("data-toolbar-scrolled");
    const active = new Set<HTMLElement>();
    let wasScrolled = false;

    const sync = () => {
      if (active.size === 0 && !wasScrolled) return;

      for (const element of active)
        if (
          !root.contains(element) ||
          isViewportHidden(element, root) ||
          element.scrollTop <= 0
        )
          active.delete(element);
      const next = active.size > 0;

      if (next === wasScrolled) return;
      wasScrolled = next;
      root.toggleAttribute("data-toolbar-scrolled", next);
      setScrolled(next);
    };

    const known = new Set<HTMLElement>();

    for (const viewport of knownVisibleViewports.current) {
      if (root.contains(viewport) && !isViewportHidden(viewport, root))
        known.add(viewport);
    }

    knownVisibleViewports.current = known;

    const onScroll = (event: Event) => {
      const target = event.target;

      if (
        !(target instanceof HTMLElement) ||
        !target.hasAttribute("data-toolbar-scroll-edge")
      )
        return;

      if (isViewportHidden(target, root)) {
        known.delete(target);
        active.delete(target);
        sync();

        return;
      }

      known.add(target);

      if (target.scrollTop > 0) active.add(target);
      else active.delete(target);
      sync();
    };

    root.addEventListener("scroll", onScroll, { capture: true, passive: true });
    root.addEventListener(TOOLBAR_SCROLL_EDGE_SYNC_EVENT, onScroll, {
      capture: true,
      passive: true,
    });

    const registerViewport = (viewport: HTMLElement): boolean => {
      if (isViewportHidden(viewport, root)) {
        known.delete(viewport);

        return false;
      }

      if (known.has(viewport)) return false;
      known.add(viewport);

      if (viewport.scrollTop > 0) {
        active.add(viewport);

        return true;
      }

      return false;
    };

    const readAllViewports = () => {
      const current = root.querySelectorAll<HTMLElement>(
        "[data-toolbar-scroll-edge]",
      );

      for (const viewport of current) registerViewport(viewport);

      const initialScrolled = active.size > 0;
      wasScrolled = initialScrolled;
      root.toggleAttribute("data-toolbar-scrolled", initialScrolled);
      setScrolled(initialScrolled);
    };

    const onMutations = (records: MutationRecord[]) => {
      let addedActive = false;
      let removedElement = false;

      for (const record of records) {
        if (
          record.addedNodes.length === 0 &&
          record.removedNodes.length === 0
        ) {
          continue;
        }

        const targetElement =
          record.target instanceof HTMLElement ? record.target : null;

        if (
          targetElement !== null &&
          targetElement.closest(
            "[data-timeline-row-id], [data-markdown-preview]",
          ) !== null
        ) {
          continue;
        }

        const insideKnownViewport =
          targetElement !== null &&
          (() => {
            const nearest = targetElement.closest<HTMLElement>(
              "[data-toolbar-scroll-edge]",
            );

            return nearest !== null && known.has(nearest);
          })();

        if (insideKnownViewport) {
          let touchesViewportNode = false;

          for (const node of record.addedNodes) {
            if (
              node instanceof HTMLElement &&
              node.hasAttribute("data-toolbar-scroll-edge")
            ) {
              touchesViewportNode = true;
              break;
            }
          }

          if (!touchesViewportNode) {
            for (const node of record.removedNodes) {
              if (
                node instanceof HTMLElement &&
                (known.has(node) ||
                  node.hasAttribute("data-toolbar-scroll-edge"))
              ) {
                touchesViewportNode = true;
                break;
              }
            }
          }

          if (!touchesViewportNode) continue;
        }

        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;

          if (
            node.hasAttribute("data-toolbar-scroll-edge") &&
            registerViewport(node)
          )
            addedActive = true;

          if (node.firstElementChild === null) continue;

          for (const descendant of node.querySelectorAll<HTMLElement>(
            "[data-toolbar-scroll-edge]",
          )) {
            if (registerViewport(descendant)) addedActive = true;
          }
        }

        if (known.size > 0) {
          for (const node of record.removedNodes) {
            if (!(node instanceof HTMLElement)) continue;

            if (
              known.has(node) ||
              node.hasAttribute("data-toolbar-scroll-edge")
            ) {
              removedElement = true;
              continue;
            }

            if (node.firstElementChild === null) continue;

            for (const viewport of known) {
              if (node.contains(viewport)) {
                removedElement = true;
                break;
              }
            }
          }
        }
      }

      if (removedElement) {
        for (const viewport of known) {
          if (!root.contains(viewport) || isViewportHidden(viewport, root))
            known.delete(viewport);
        }
      }

      if (addedActive || (removedElement && active.size > 0)) sync();
    };

    readAllViewports();
    const observer = new MutationObserver(onMutations);
    observer.observe(root, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", onScroll, true);
      root.removeEventListener(TOOLBAR_SCROLL_EDGE_SYNC_EVENT, onScroll, true);
      root.removeAttribute("data-toolbar-scrolled");
    };
  }, [root, pathname]);

  return scrolled;
}

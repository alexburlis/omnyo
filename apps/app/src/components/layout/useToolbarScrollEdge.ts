import { createContext, useLayoutEffect, useRef, useState } from "react";

export const ToolbarScrollEdgeContext = createContext(false);

export function useToolbarScrollEdge(
  root: HTMLElement | null,
  pathname: string,
): boolean {
  const [scrolled, setScrolled] = useState(false);
  const knownViewports = useRef<ReadonlySet<HTMLElement>>(new Set());
  useLayoutEffect(() => {
    setScrolled(false);

    if (!root) {
      knownViewports.current = new Set();

      return;
    }

    root.removeAttribute("data-toolbar-scrolled");
    const active = new Set<HTMLElement>();
    let wasScrolled = false;

    const sync = () => {
      if (active.size === 0 && !wasScrolled) return;

      for (const element of active)
        if (!root.contains(element) || element.scrollTop <= 0)
          active.delete(element);
      const next = active.size > 0;

      if (next === wasScrolled) return;
      wasScrolled = next;
      root.toggleAttribute("data-toolbar-scrolled", next);
      setScrolled(next);
    };

    const onScroll = (event: Event) => {
      const target = event.target;

      if (
        !(target instanceof HTMLElement) ||
        !target.hasAttribute("data-toolbar-scroll-edge")
      )
        return;

      if (target.scrollTop > 0) active.add(target);
      else active.delete(target);
      sync();
    };

    root.addEventListener("scroll", onScroll, { capture: true, passive: true });

    const known = new Set<HTMLElement>();

    for (const viewport of knownViewports.current) {
      if (root.contains(viewport)) known.add(viewport);
    }

    knownViewports.current = known;

    const registerViewport = (viewport: HTMLElement): boolean => {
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

      sync();
    };

    const onMutations = (records: MutationRecord[]) => {
      let addedActive = false;
      let removedElement = false;

      for (const record of records) {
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

        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement) removedElement = true;
        }
      }

      if (removedElement) {
        for (const viewport of known) {
          if (!root.contains(viewport)) known.delete(viewport);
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
      root.removeAttribute("data-toolbar-scrolled");
    };
  }, [root, pathname]);

  return scrolled;
}

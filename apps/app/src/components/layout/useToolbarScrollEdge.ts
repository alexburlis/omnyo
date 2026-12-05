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

    const readNewViewports = () => {
      const current = new Set(
        root.querySelectorAll<HTMLElement>("[data-toolbar-scroll-edge]"),
      );

      for (const viewport of current)
        if (!knownViewports.current.has(viewport) && viewport.scrollTop > 0)
          active.add(viewport);
      knownViewports.current = current;
      sync();
    };

    readNewViewports();
    const observer = new MutationObserver(readNewViewports);
    observer.observe(root, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", onScroll, true);
      root.removeAttribute("data-toolbar-scrolled");
    };
  }, [root, pathname]);

  return scrolled;
}

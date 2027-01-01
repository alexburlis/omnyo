/** Self-contained so native WebContents can run the exact same probe. Never read text, input values, URLs, IDs or class names. */
export function describeBlockedPoint(
  target: Element,
  x: number,
  y: number,
  paintCover?: Element,
  clipped = false,
) {
  const page = target.ownerDocument;
  const view = page.defaultView!;

  const state = view as Window & {
    __overlaySites?: Record<string, string>;
    __onBlocked?: (report: unknown) => void;
  };

  function box(el: Element) {
    const { left, top, right, bottom } = el.getBoundingClientRect();

    return { left, top, right, bottom };
  }

  function describe(el: Element | null) {
    if (!el) return null;
    const path: string[] = [];
    const stacking = [];
    const clips = [];
    let source;

    for (let node: Element | null = el; node; node = node.parentElement) {
      const css = view.getComputedStyle(node);

      const index = node.parentElement
        ? Array.prototype.indexOf.call(node.parentElement.children, node) + 1
        : 1;

      const name = node.localName + ":nth-child(" + index + ")";
      path.unshift(name);

      for (const attr of node.getAttributeNames()) {
        source ??= state.__overlaySites?.[attr];
      }

      if (
        css.zIndex !== "auto" ||
        css.position === "fixed" ||
        css.position === "sticky" ||
        css.transform !== "none" ||
        Number(css.opacity) < 1 ||
        css.isolation === "isolate"
      ) {
        stacking.push({
          name,
          position: css.position,
          z: css.zIndex,
          opacity: css.opacity,
          transform: css.transform !== "none",
        });
      }

      if (
        css.overflowX !== "visible" ||
        css.overflowY !== "visible" ||
        css.clipPath !== "none"
      )
        clips.push({
          name,
          bounds: box(node),
          x: css.overflowX,
          y: css.overflowY,
          clipPath: css.clipPath !== "none",
        });
    }

    return {
      path: path.join(">"),
      source,
      bounds: box(el),
      stacking,
      clips,
      pointerEvents: view.getComputedStyle(el).pointerEvents,
    };
  }

  const hit = page.elementFromPoint(x, y);
  const a = box(target);
  const blocker = paintCover ?? hit;
  const b = blocker && box(blocker);

  const amount = b
    ? {
        width: Math.max(
          0,
          Math.min(a.right, b.right) - Math.max(a.left, b.left),
        ),
        height: Math.max(
          0,
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
        ),
      }
    : null;

  const report = {
    cause: paintCover
      ? "paint-only"
      : !clipped && hit && !hit.contains(target) && !target.contains(hit)
        ? "intercepted"
        : "clipped-or-outside",
    point: { x, y },
    target: describe(target),
    hit: describe(hit),
    cover: paintCover ? describe(paintCover) : undefined,
    overlap: amount,
    focus: describe(page.activeElement),
    viewport: {
      width: view.innerWidth,
      height: view.innerHeight,
      dpr: view.devicePixelRatio,
      scale: view.visualViewport?.scale ?? 1,
    },
  };

  state.__onBlocked?.(report);

  return report;
}

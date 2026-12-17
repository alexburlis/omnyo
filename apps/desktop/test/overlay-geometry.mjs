export function inspectGeometry(root = document.body) {
  const started = performance.now();
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;

  const bounds = {
    left,
    top,
    right: left + (viewport?.width ?? window.innerWidth),
    bottom: top + (viewport?.height ?? window.innerHeight),
  };

  const issues = [];

  const surfaces =
    "[data-omnyo-portaled-overlay],dialog[open],[popover]:popover-open,[aria-modal=true]";

  const controls =
    'button,a[href],input,select,textarea,[role="button"],[role="menuitem"],[role="option"]';

  const range = document.createRange();
  let texts = 0;
  let actions = 0;
  let panels = 0;
  let scrollable = 0;
  let ellipses = 0;

  function record(kind, node, rect, clip) {
    const element = node instanceof Element ? node : node.parentElement;
    const path = [];

    for (let el = element; el && el !== document.body; el = el.parentElement) {
      path.push(
        el.localName +
          ":nth-child(" +
          (Array.prototype.indexOf.call(el.parentElement.children, el) + 1) +
          ")",
      );
    }

    issues.push({
      kind,
      path: path.reverse().join(">"),
      excess: Math.max(
        0,
        clip.left - rect.left,
        rect.right - clip.right,
        clip.top - rect.top,
        rect.bottom - clip.bottom,
      ),
    });
  }

  function check(kind, node, rect, clip) {
    if (!rect.width || !rect.height) return false;

    for (const axis of ["x", "y"]) {
      const min = axis === "x" ? "left" : "top";
      const max = axis === "x" ? "right" : "bottom";

      if (rect[min] < clip[min] - 1 || rect[max] > clip[max] + 1) {
        if (
          clip[axis] &&
          rect[min] >= clip[axis].start - 1 &&
          rect[max] <= clip[axis].end + 1
        ) {
          scrollable++;
          continue;
        }

        record(kind, node, rect, clip);

        return false;
      }
    }

    return (
      rect.left >= clip.left &&
      rect.right <= clip.right &&
      rect.top >= clip.top &&
      rect.bottom <= clip.bottom
    );
  }

  function visit(el, parent, inPanel) {
    if (
      !(el instanceof HTMLElement) ||
      el.matches("script,style,template,noscript,[hidden],[inert],.sr-only")
    )
      return;
    const style = getComputedStyle(el);

    if (
      style.display === "none" ||
      style.visibility !== "visible" ||
      style.opacity === "0"
    )
      return;
    const rect = el.getBoundingClientRect();

    if (rect.width <= 1 && rect.height <= 1 && style.overflow === "hidden")
      return;
    const panel = el.matches(surfaces);
    const clip = el.matches(":modal,:popover-open") ? bounds : parent;

    if (panel && rect.width && rect.height) {
      panels++;
      check("clipped-panel", el, rect, clip);
    }

    if (
      (inPanel || panel) &&
      el.matches(controls) &&
      !el.matches(":disabled") &&
      style.pointerEvents !== "none"
    ) {
      actions++;

      if (check("clipped-control", el, rect, clip)) {
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );

        if (!el.contains(hit)) record("covered-control", el, rect, clip);
      }
    }

    const next = { ...clip };

    for (const axis of ["x", "y"]) {
      const horizontal = axis === "x";
      const overflow = horizontal ? style.overflowX : style.overflowY;

      if (
        overflow === "visible" ||
        style.display === "contents" ||
        style.display === "inline"
      )
        continue;
      const min = horizontal ? "left" : "top";
      const max = horizontal ? "right" : "bottom";
      const start = rect[min] + (horizontal ? el.clientLeft : el.clientTop);
      const size = horizontal ? el.clientWidth : el.clientHeight;
      next[min] = Math.max(clip[min], start);
      next[max] = Math.min(clip[max], start + size);
      const extent = horizontal ? el.scrollWidth : el.scrollHeight;

      if (
        start >= clip[min] - 1 &&
        start + size <= clip[max] + 1 &&
        (overflow === "auto" || overflow === "scroll") &&
        extent > size
      ) {
        const origin = start - (horizontal ? el.scrollLeft : el.scrollTop);
        next[axis] = { start: origin, end: origin + extent };
      } else if (overflow === "hidden" || overflow === "clip") {
        delete next[axis];
      }
    }

    for (const child of el.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        visit(child, next, inPanel || panel);
      } else if (child.nodeType === Node.TEXT_NODE && child.data.trim()) {
        range.selectNodeContents(child);

        for (const line of range.getClientRects()) {
          if (!line.width || !line.height) continue;
          texts++;

          if (
            style.textOverflow === "ellipsis" &&
            line.right > next.right + 1
          ) {
            ellipses++;
            continue;
          }

          if (
            check("clipped-text", child, line, next) &&
            (panel || inPanel) &&
            style.pointerEvents !== "none"
          ) {
            const hit = document.elementFromPoint(
              line.left + line.width / 2,
              line.top + line.height / 2,
            );

            if (!el.contains(hit)) record("covered-text", child, line, next);
          }
        }
      }
    }
  }

  visit(root, bounds, false);

  return {
    texts,
    panels,
    actions,
    scrollable,
    ellipses,
    issues,
    ms: performance.now() - started,
  };
}

import { describeBlockedPoint } from "../../../packages/plugin-sdk/src/testing/interaction.ts";
import { markers } from "../../app/tests/overlay-registry.mjs";

export function geometrySource() {
  const sources = Object.fromEntries(
    [...markers].map(([key, name]) => ["data-" + name, key]),
  );

  return (
    "(() => {window.__overlaySites=" +
    JSON.stringify(sources) +
    "; const probe=(" +
    describeBlockedPoint.toString() +
    "); return (root,observe,viewport)=>(" +
    inspectGeometry.toString() +
    ")(root,observe,viewport,probe);})()"
  );
}

export function inspectGeometry(
  root = document.body,
  observe = window.__overlayObserve,
  viewport = window.visualViewport,
  probe = describeBlockedPoint,
) {
  const started = performance.now();
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;

  const bounds = {
    left,
    top,
    right: left + (viewport?.width ?? window.innerWidth),
    bottom: top + (viewport?.height ?? window.innerHeight),
  };

  const issues = [];
  const passiveCovers = new Set();
  const paintSamples = [];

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

  function pathFor(element) {
    const path = [];

    for (let el = element; el && el !== document.body; el = el.parentElement) {
      path.push(
        el.localName +
          ":nth-child(" +
          (Array.prototype.indexOf.call(el.parentElement.children, el) + 1) +
          ")",
      );
    }

    return path.reverse().join(">");
  }

  function record(kind, node, rect, clip, point, cover) {
    const element = node instanceof Element ? node : node.parentElement;

    const evidence =
      issues.length === 0 && !viewport?.deliberate
        ? probe(
            element,
            ...(point ?? [
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            ]),
            cover,
            kind.startsWith("clipped-"),
          )
        : undefined;

    issues.push({
      kind,
      path: pathFor(element),
      evidence,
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
          rect[max] <= clip[axis].end + 1 &&
          (kind !== "clipped-control" ||
            rect[max] - rect[min] <= clip[axis].size + 1)
        ) {
          scrollable++;
          continue;
        }

        record(kind, node, rect, clip);

        return false;
      }
    }

    return true;
  }

  /** Probe inset midlines to avoid rounded corners. Scroll fixtures reveal the remaining points. */
  function sampleCoverage(kind, el, rect, clip, interactive) {
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const dx = Math.min(4, rect.width / 4);
    const dy = Math.min(4, rect.height / 4);

    const points = [
      [x, y],
      [rect.left + dx, y],
      [rect.right - dx, y],
      [x, rect.top + dy],
      [x, rect.bottom - dy],
    ].filter(
      ([px, py]) =>
        px >= clip.left &&
        px < clip.right &&
        py >= clip.top &&
        py < clip.bottom,
    );

    if (!points.length) return;

    const missed =
      interactive &&
      points.find(
        ([px, py]) => !el.contains(document.elementFromPoint(px, py)),
      );

    if (missed) {
      record(kind, el, rect, clip, missed);

      return;
    }

    paintSamples.push({ kind, el, rect, clip, points, interactive });
  }

  /** Check solid, opaque DOM covers within the inspected subtree. Images, filters and pseudo-elements need pixel tests. */
  function checkPassiveCovers() {
    if (!passiveCovers.size || !paintSamples.length) return;
    const reveal = new Set(passiveCovers);

    for (const { el, interactive } of paintSamples) {
      if (!interactive) reveal.add(el);
    }

    const selectors = Array.from(reveal, (el) => "body>" + pathFor(el));
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      selectors.join(",") + " { pointer-events: auto !important; }",
    );

    // INVARIANT: Restore hit testing synchronously, before any application code can receive input.
    const blocked = [];
    document.adoptedStyleSheets.push(sheet);

    try {
      for (const { kind, el, rect, clip, points } of paintSamples) {
        points.some(([x, y]) => {
          for (const hit of document.elementsFromPoint(x, y)) {
            if (el.contains(hit) || hit.contains(el)) break;

            if (passiveCovers.has(hit)) {
              blocked.push([kind, el, rect, clip, [x, y], hit]);

              return true;
            }
          }

          return false;
        });
      }
    } finally {
      document.adoptedStyleSheets.pop();
    }

    for (const issue of blocked) record(...issue);
  }

  function visibleTextRect(el, style, rect, line) {
    if (
      style.textOverflow !== "ellipsis" ||
      !["hidden", "clip"].includes(style.overflowX) ||
      !el.clientWidth
    )
      return line;

    const start = rect.left + el.clientLeft;
    const end = start + el.clientWidth;
    const rtl = style.direction === "rtl";

    if (rtl ? line.left >= start - 1 : line.right <= end + 1) return line;
    ellipses++;

    // INVARIANT: Ellipsis only explains horizontal overflow at the element's own edge.
    const left = rtl ? start : line.left;
    const right = rtl ? line.right : end;

    return new DOMRect(left, line.top, Math.max(0, right - left), line.height);
  }

  function visit(el, parent, inPanel, opaque) {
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
    const solid = opaque && style.opacity === "1";

    if (
      solid &&
      el !== document.body &&
      style.pointerEvents === "none" &&
      style.backgroundColor !== "transparent" &&
      !style.backgroundColor.startsWith("rgba(") &&
      !style.backgroundColor.includes("/")
    )
      passiveCovers.add(el);
    const marked = rect.width && rect.height && observe?.(el, style);
    const panel = marked || el.matches(surfaces);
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

      if (check("clipped-control", el, rect, clip))
        sampleCoverage("covered-control", el, rect, clip, true);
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
        next[axis] = { start: origin, end: origin + extent, size };
      } else if (clip[axis] && (overflow === "hidden" || overflow === "clip")) {
        // INVARIANT: Scrolling can reveal a label, but cannot undo its own clipping.
        const scroll = clip[axis];
        next[axis] = {
          start: Math.max(scroll.start, start),
          end: Math.min(scroll.end, start + size),
          size: scroll.size,
        };
      }
    }

    for (const child of el.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        visit(child, next, inPanel || panel, solid);
      } else if (child.nodeType === Node.TEXT_NODE && child.data.trim()) {
        range.selectNodeContents(child);

        for (const line of range.getClientRects()) {
          if (!line.width || !line.height) continue;
          texts++;

          const visible = visibleTextRect(el, style, rect, line);

          if (check("clipped-text", child, visible, next) && (panel || inPanel))
            sampleCoverage(
              "covered-text",
              el,
              visible,
              next,
              style.pointerEvents !== "none",
            );
        }
      }
    }
  }

  visit(root, bounds, false, true);
  checkPassiveCovers();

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

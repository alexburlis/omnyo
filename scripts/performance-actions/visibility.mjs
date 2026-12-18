export function installActionVisibility(scope = window) {
  const clientBox = (node) => {
    const rect = node.getBoundingClientRect();
    const left = rect.left + node.clientLeft;
    const top = rect.top + node.clientTop;

    return {
      left,
      top,
      right: left + node.clientWidth,
      bottom: top + node.clientHeight,
    };
  };

  scope.actionVisible = (
    node,
    { fully = false, unobstructed = false, rects, footer } = {},
  ) => {
    if (
      !node?.isConnected ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return false;

    const root = scope.document.documentElement;

    const clipping = [
      {
        left: 0,
        top: 0,
        right: root.clientWidth,
        bottom: root.clientHeight,
      },
    ];

    // INVARIANT: Absolute popups escape overflow between themselves and their containing block.
    const clipParent = (child) =>
      scope.getComputedStyle(child).position === "absolute" &&
      child.offsetParent
        ? child.offsetParent
        : child.parentElement;

    for (let parent = clipParent(node); parent; parent = clipParent(parent)) {
      const style = scope.getComputedStyle(parent);

      if (style.display === "contents") continue;

      const clipsX = style.overflowX !== "visible";
      const clipsY = style.overflowY !== "visible";

      if (!clipsX && !clipsY) continue;

      const box = clientBox(parent);
      clipping.push({
        left: clipsX ? box.left : -Infinity,
        right: clipsX ? box.right : Infinity,
        top: clipsY ? box.top : -Infinity,
        bottom: clipsY ? box.bottom : Infinity,
      });
    }

    const footerBox = footer?.getBoundingClientRect();

    const visible = (rect) => {
      let { left, top, right, bottom } = rect;

      if (right <= left || bottom <= top) return false;

      for (const clip of clipping) {
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
        top = Math.max(top, clip.top);
        bottom = Math.min(bottom, clip.bottom);
      }

      if (
        footerBox?.width > 0 &&
        footerBox.height > 0 &&
        left < footerBox.right &&
        right > footerBox.left &&
        top < footerBox.bottom
      )
        bottom = Math.min(bottom, footerBox.top);

      if (right <= left || bottom <= top) return false;

      // INVARIANT: Layout client edges are rounded to whole CSS pixels.
      const tolerance = 0.5;

      if (
        fully &&
        (left - rect.left > tolerance ||
          rect.right - right > tolerance ||
          top - rect.top > tolerance ||
          rect.bottom - bottom > tolerance)
      )
        return false;

      if (!unobstructed) return true;

      const xInset = Math.min(1, (right - left) / 2);
      const yInset = Math.min(1, (bottom - top) / 2);

      const points = [
        [(left + right) / 2, (top + bottom) / 2],
        [left + xInset, top + yInset],
        [right - xInset, top + yInset],
        [left + xInset, bottom - yInset],
        [right - xInset, bottom - yInset],
      ];

      return points.every(([x, y]) => {
        const hit = scope.document.elementFromPoint(x, y);

        return (
          hit &&
          (node.contains(hit) ||
            (hit.contains(node) &&
              scope.getComputedStyle(node).pointerEvents === "none"))
        );
      });
    };

    const boxes = rects ?? [node.getBoundingClientRect()];

    return (
      boxes.length > 0 && (fully ? boxes.every(visible) : boxes.some(visible))
    );
  };

  scope.findActionThread = (text) => {
    const shell = scope.document.querySelector(
      '[data-testid="app-layout-content-shell"]',
    );

    const viewportSelector = "[data-page-scroll-viewport].thread-scrollbar";
    const editorSelector = '[data-promptbox] [contenteditable="true"]';

    const viewports =
      shell?.querySelectorAll(`[data-thread-window] ${viewportSelector}`) ?? [];

    const matches = [];

    for (const viewport of viewports) {
      if (
        viewport.closest(
          '[data-pane-inactive-content], [data-split-pane-id][data-focused="false"]',
        )
      )
        continue;

      const footer = viewport.querySelector(
        ":scope > div > [data-scroll-footer]",
      );

      const editor = footer?.querySelector(editorSelector);

      if (!scope.actionVisible(editor, { fully: true, unobstructed: true }))
        continue;

      for (const column of viewport.querySelectorAll("[data-message-column]")) {
        if (
          column.closest(viewportSelector) !== viewport ||
          !column.textContent.includes(text)
        )
          continue;

        const walker = scope.document.createTreeWalker(
          column,
          scope.NodeFilter.SHOW_TEXT,
        );

        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent.trim() !== text) continue;
          const range = scope.document.createRange();
          range.selectNodeContents(node);
          const rects = Array.from(range.getClientRects());

          if (
            scope.actionVisible(node.parentElement, {
              fully: true,
              unobstructed: true,
              rects,
              footer,
            })
          )
            matches.push({ viewport, footer, editor });
        }
      }
    }

    return matches.length === 1 ? matches[0] : null;
  };
}

export function threadReady(
  { threadPath, answerText, latest = false },
  scope = window,
) {
  if (scope.location.pathname !== threadPath) return false;
  const match = scope.findActionThread(answerText);

  if (!match) return false;
  const { viewport } = match;

  return (
    !latest ||
    viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4
  );
}

export function observeThreadFrame(input, scope = window) {
  return scope.confirmActionFrame(() => scope.threadReady(input));
}

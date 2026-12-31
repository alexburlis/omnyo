import type { Glyph, Match, Page, Tile } from "./pdf-protocol";

type Box = Pick<Glyph, "x" | "y" | "right" | "bottom">;

export function hit(
  glyphs: Glyph[],
  x: number,
  y: number,
  width: number,
  height: number,
) {
  let nearest = -1;
  let distance = 9;

  for (const [index, g] of glyphs.entries()) {
    if (!g.text.trim() || g.right <= g.x || g.bottom <= g.y) continue;

    const d = Math.hypot(
      Math.max(g.x - x, x - g.right, 0) * width,
      Math.max(g.y - y, y - g.bottom, 0) * height,
    );

    if (d < distance) {
      nearest = index;
      distance = d;

      if (d === 0) break;
    }
  }

  return nearest;
}

/** Join adjacent glyphs but never bridge a column gutter or a line break. */
export function boxes(
  glyphs: Glyph[],
  range: Match,
  width: number,
  height: number,
) {
  const result: Box[] = [];
  let last: Box | undefined;

  for (const g of glyphs.slice(range.start, range.end)) {
    if (!g.text.trim()) {
      if (/[\n\r]/.test(g.text)) last = undefined;
      continue;
    }

    if (g.right <= g.x || g.bottom <= g.y) continue;

    if (last) {
      const dx = Math.max(g.x - last.right, last.x - g.right);
      const dy = Math.max(g.y - last.bottom, last.y - g.bottom);
      const h = Math.min(last.bottom - last.y, g.bottom - g.y);
      const w = Math.min(last.right - last.x, g.right - g.x);

      if (
        (dy < -0.3 * h && dx * width < h * height) ||
        (dx < -0.3 * w && dy * height < w * width)
      ) {
        last.x = Math.min(last.x, g.x);
        last.y = Math.min(last.y, g.y);
        last.right = Math.max(last.right, g.right);
        last.bottom = Math.max(last.bottom, g.bottom);
        continue;
      }
    }

    last = { x: g.x, y: g.y, right: g.right, bottom: g.bottom };
    result.push(last);
  }

  return result;
}

export function visibleTile(
  info: Page,
  width: number,
  height: number,
  viewport: HTMLElement,
  sheet: HTMLElement,
): Tile {
  const area = viewport.getBoundingClientRect();
  const bounds = sheet.getBoundingClientRect();
  const left = Math.max(0, area.left - bounds.left - 48);
  const top = Math.max(0, area.top - bounds.top - 48);
  const w = Math.min(width, viewport.clientWidth + 96);
  const h = Math.min(height, viewport.clientHeight + 96);

  const scale = Math.min(
    window.devicePixelRatio || 1,
    Math.sqrt(2400000 / (w * h)),
    8192 / w,
    8192 / h,
  );

  const fullW = Math.max(1, Math.round(width * scale));
  const fullH = Math.max(1, Math.round(height * scale));
  const x = Math.min(fullW - 1, Math.floor(left * scale));
  const y = Math.min(fullH - 1, Math.floor(top * scale));

  return {
    page: info.page,
    rotation: info.rotation,
    width: fullW,
    height: fullH,
    x,
    y,
    w: Math.min(fullW - x, Math.max(1, Math.floor(w * scale))),
    h: Math.min(fullH - y, Math.max(1, Math.floor(h * scale))),
  };
}

import type { Rect, Viewport } from "./layout.ts";

export interface SpatialIndex {
  coords: Float64Array;
  ids: readonly string[];
  count: number;
}

export function buildSpatialIndex(rects: ReadonlyMap<string, Rect>): SpatialIndex {
  const count = rects.size;
  const coords = new Float64Array(count * 4);
  const ids: string[] = [];
  let offset = 0;

  for (const [id, rect] of rects) {
    ids.push(id);
    coords[offset] = rect.x;
    coords[offset + 1] = rect.y;
    coords[offset + 2] = rect.x + rect.width;
    coords[offset + 3] = rect.y + rect.height;
    offset += 4;
  }

  return { coords, ids, count };
}

export function querySpatialIndex(
  index: SpatialIndex,
  window: Rect,
  out: Set<string> = new Set(),
): Set<string> {
  out.clear();
  const minX = window.x;
  const minY = window.y;
  const maxX = window.x + window.width;
  const maxY = window.y + window.height;
  const coords = index.coords;
  const ids = index.ids;
  const count = index.count;

  for (let i = 0; i < count; i += 1) {
    const base = i * 4;
    const rx0 = coords[base] ?? 0;
    const ry0 = coords[base + 1] ?? 0;
    const rx1 = coords[base + 2] ?? 0;
    const ry1 = coords[base + 3] ?? 0;

    if (rx0 < maxX && rx1 > minX && ry0 < maxY && ry1 > minY) {
      const id = ids[i];

      if (id !== undefined) out.add(id);
    }
  }

  return out;
}

export function rectContains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function bufferedWorldWindow(
  viewport: Viewport,
  size: { width: number; height: number },
  overscanScreens: number,
  minPadWorld = 0,
): Rect | null {
  if (size.width <= 0 || size.height <= 0 || viewport.zoom <= 0) return null;

  const x = -viewport.x / viewport.zoom;
  const y = -viewport.y / viewport.zoom;
  const width = size.width / viewport.zoom;
  const height = size.height / viewport.zoom;
  const padX = Math.max(width * overscanScreens, minPadWorld);
  const padY = Math.max(height * overscanScreens, minPadWorld);

  return {
    x: x - padX,
    y: y - padY,
    width: width + padX * 2,
    height: height + padY * 2,
  };
}

export function mergeVisibleWithHysteresis(
  rects: ReadonlyMap<string, Rect>,
  enterWindow: Rect | null,
  exitWindow: Rect | null,
  previous: ReadonlySet<string>,
): Set<string> {
  if (enterWindow === null) return new Set(rects.keys());

  const next = new Set<string>();
  const ex0 = enterWindow.x;
  const ey0 = enterWindow.y;
  const ex1 = enterWindow.x + enterWindow.width;
  const ey1 = enterWindow.y + enterWindow.height;

  const ox0 = exitWindow ? exitWindow.x : ex0;
  const oy0 = exitWindow ? exitWindow.y : ey0;
  const ox1 = exitWindow ? exitWindow.x + exitWindow.width : ex1;
  const oy1 = exitWindow ? exitWindow.y + exitWindow.height : ey1;

  for (const [id, rect] of rects) {
    const rx0 = rect.x;
    const ry0 = rect.y;
    const rx1 = rect.x + rect.width;
    const ry1 = rect.y + rect.height;

    if (rx0 < ex1 && rx1 > ex0 && ry0 < ey1 && ry1 > ey0) {
      next.add(id);
      continue;
    }

    if (previous.has(id) && rx0 < ox1 && rx1 > ox0 && ry0 < oy1 && ry1 > oy0) {
      next.add(id);
    }
  }

  return next;
}

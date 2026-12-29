import { activeGridOctaves } from "../lib/grid";
import type { Viewport } from "../lib/layout";

export function supportsCanvas2d(): boolean {
  return typeof Path2D !== "undefined";
}

export const CANVAS_BACKING_BUCKET_PX = 128;

export function quantizeCanvasBackingDimension(px: number): number {
  return Math.max(1, Math.ceil(px / CANVAS_BACKING_BUCKET_PX) * CANVAS_BACKING_BUCKET_PX);
}

interface TileCacheEntry {
  tile: HTMLCanvasElement;
  pattern: CanvasPattern | null;
  tilePx: number;
  pitch: number;
  opacity: number;
  color: string;
  dpr: number;
}

function readRootThemeKey(): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;

  return `${root.className}\0${root.getAttribute("style") ?? ""}\0${root.getAttribute("data-theme") ?? ""}`;
}

export class GridCanvasRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private tiles: TileCacheEntry[] = [];
  private cachedThemeKey = "";
  private cachedColor = "#888888";
  private lastBackingWidth = 0;
  private lastBackingHeight = 0;
  private lastCssWidth = 0;
  private lastCssHeight = 0;
  private lastDpr = 0;
  private hasDrawn = false;
  private lastDrawX = Number.NaN;
  private lastDrawY = Number.NaN;
  private lastDrawZoom = Number.NaN;
  private lastDrawThemeKey = "";

  private clearTiles(): void {
    for (const entry of this.tiles) {
      entry.tile.width = 0;
      entry.tile.height = 0;
    }

    this.tiles = [];
  }

  release(): void {
    this.clearTiles();

    if (this.canvas !== null) {
      this.canvas.width = 0;
      this.canvas.height = 0;
    }

    this.canvas = null;
    this.ctx = null;
    this.lastBackingWidth = 0;
    this.lastBackingHeight = 0;
    this.lastCssWidth = 0;
    this.lastCssHeight = 0;
    this.lastDpr = 0;
    this.hasDrawn = false;
    this.lastDrawX = Number.NaN;
    this.lastDrawY = Number.NaN;
    this.lastDrawZoom = Number.NaN;
    this.lastDrawThemeKey = "";
  }

  attach(canvas: HTMLCanvasElement | null): void {
    if (this.canvas === canvas) return;

    if (this.canvas !== null) {
      this.release();
    } else {
      this.clearTiles();
    }

    this.canvas = canvas;
    this.ctx = canvas !== null && supportsCanvas2d() ? canvas.getContext("2d") : null;
    this.lastBackingWidth = 0;
    this.lastBackingHeight = 0;
    this.lastCssWidth = 0;
    this.lastCssHeight = 0;
    this.lastDpr = 0;
    this.hasDrawn = false;
    this.lastDrawX = Number.NaN;
    this.lastDrawY = Number.NaN;
    this.lastDrawZoom = Number.NaN;
    this.lastDrawThemeKey = "";
  }

  invalidateTheme(): void {
    this.cachedThemeKey = "";
    this.lastDrawThemeKey = "";
    this.hasDrawn = false;
    this.clearTiles();
  }

  private resolveColor(): string {
    const key = readRootThemeKey();

    if (key === this.cachedThemeKey && this.cachedThemeKey !== "") return this.cachedColor;

    this.cachedThemeKey = key;

    if (this.canvas !== null && typeof getComputedStyle !== "undefined") {
      const style = getComputedStyle(this.canvas);
      const value = style.color || style.getPropertyValue("--foreground").trim();

      if (value !== "") this.cachedColor = value;
    }

    return this.cachedColor;
  }

  private ensureTile(
    index: number,
    ctx: CanvasRenderingContext2D,
    pitch: number,
    opacity: number,
    color: string,
    dpr: number,
  ): TileCacheEntry {
    const tilePx = Math.max(2, Math.round(pitch * dpr));
    const existing = this.tiles[index];

    if (
      existing !== undefined &&
      existing.tilePx === tilePx &&
      existing.opacity === opacity &&
      existing.color === color &&
      existing.dpr === dpr
    ) {
      return existing;
    }

    const tile = existing?.tile ?? document.createElement("canvas");
    tile.width = tilePx;
    tile.height = tilePx;
    const tileCtx = tile.getContext("2d");

    if (tileCtx !== null) {
      tileCtx.clearRect(0, 0, tilePx, tilePx);
      tileCtx.globalAlpha = opacity / 100;
      tileCtx.fillStyle = color;
      const center = tilePx / 2;
      const radius = Math.max(0.75, dpr);
      tileCtx.beginPath();
      tileCtx.arc(center, center, radius, 0, Math.PI * 2);
      tileCtx.fill();
    }

    const pattern = ctx.createPattern(tile, "repeat");

    const entry: TileCacheEntry = {
      tile,
      pattern,
      tilePx,
      pitch,
      opacity,
      color,
      dpr,
    };

    this.tiles[index] = entry;

    return entry;
  }

  draw(viewport: Viewport, size: { width: number; height: number }): void {
    const canvas = this.canvas;
    const ctx = this.ctx;

    if (canvas === null || ctx === null) return;

    if (size.width <= 0 || size.height <= 0) return;

    const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const dpr = Math.min(2.5, Math.max(1, rawDpr));
    const pixelWidth = Math.max(1, Math.round(size.width * dpr));
    const pixelHeight = Math.max(1, Math.round(size.height * dpr));
    const backingWidth = quantizeCanvasBackingDimension(pixelWidth);
    const backingHeight = quantizeCanvasBackingDimension(pixelHeight);
    const themeKey = readRootThemeKey();

    if (
      this.hasDrawn &&
      size.width === this.lastCssWidth &&
      size.height === this.lastCssHeight &&
      backingWidth === this.lastBackingWidth &&
      backingHeight === this.lastBackingHeight &&
      dpr === this.lastDpr &&
      canvas.width === backingWidth &&
      canvas.height === backingHeight &&
      viewport.x === this.lastDrawX &&
      viewport.y === this.lastDrawY &&
      viewport.zoom === this.lastDrawZoom &&
      themeKey === this.lastDrawThemeKey &&
      this.cachedThemeKey !== ""
    ) {
      return;
    }

    if (
      backingWidth !== this.lastBackingWidth ||
      backingHeight !== this.lastBackingHeight ||
      dpr !== this.lastDpr ||
      canvas.width !== backingWidth ||
      canvas.height !== backingHeight
    ) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
      this.lastBackingWidth = backingWidth;
      this.lastBackingHeight = backingHeight;
      this.lastDpr = dpr;
    }

    this.lastCssWidth = size.width;
    this.lastCssHeight = size.height;

    const scaleCssX = backingWidth / size.width;
    const scaleCssY = backingHeight / size.height;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, backingWidth, backingHeight);

    const color = this.resolveColor();
    const octaves = activeGridOctaves(viewport.zoom);

    for (let i = 0; i < octaves.length; i += 1) {
      const octave = octaves[i];

      if (octave === undefined) continue;

      const entry = this.ensureTile(i, ctx, octave.pitch, octave.opacity, color, dpr);

      if (entry.pattern === null) continue;

      const periodX = octave.pitch * scaleCssX;
      const periodY = octave.pitch * scaleCssY;
      const scaleX = periodX / entry.tilePx;
      const scaleY = periodY / entry.tilePx;
      const ox = viewport.x * scaleCssX - periodX / 2;
      const oy = viewport.y * scaleCssY - periodY / 2;
      const modX = (((ox % periodX) + periodX) % periodX) - periodX;
      const modY = (((oy % periodY) + periodY) % periodY) - periodY;

      if (typeof DOMMatrix !== "undefined" && entry.pattern.setTransform !== undefined) {
        entry.pattern.setTransform(new DOMMatrix().translate(modX, modY).scale(scaleX, scaleY));
        ctx.fillStyle = entry.pattern;
        ctx.fillRect(0, 0, backingWidth, backingHeight);
      } else {
        ctx.save();
        ctx.translate(modX, modY);
        ctx.scale(scaleX, scaleY);
        ctx.fillStyle = entry.pattern;
        ctx.fillRect(-modX / scaleX, -modY / scaleY, backingWidth / scaleX, backingHeight / scaleY);
        ctx.restore();
      }
    }

    this.hasDrawn = true;
    this.lastDrawX = viewport.x;
    this.lastDrawY = viewport.y;
    this.lastDrawZoom = viewport.zoom;
    this.lastDrawThemeKey = themeKey;
  }
}

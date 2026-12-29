import { createContext, useContext } from "react";
import type { CanvasEdge } from "../contract";
import {
  edgeGeometry,
  type BoardLayout,
  type EdgeGeometry,
  type Rect,
  type Viewport,
} from "../lib/layout";
import { quantizeCanvasBackingDimension, supportsCanvas2d } from "./grid-canvas";

export interface RegisteredEdgeLayer {
  edges: readonly CanvasEdge[];
  layout: BoardLayout;
  geometries: readonly EdgeGeometry[];
  offsetX: number;
  offsetY: number;
}

export interface EdgeLayerRegistrar {
  setLayer(
    layerId: string,
    edges: readonly CanvasEdge[],
    layout: BoardLayout,
    geometries: readonly EdgeGeometry[],
    offset?: { x: number; y: number },
  ): void;
  removeLayer(layerId: string): void;
}

export const EdgeLayerContext = createContext<EdgeLayerRegistrar | null>(null);

export function useEdgeLayerRegistrar(): EdgeLayerRegistrar | null {
  return useContext(EdgeLayerContext);
}

function readRootThemeKey(): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;

  return `${root.className}\0${root.getAttribute("style") ?? ""}\0${root.getAttribute("data-theme") ?? ""}`;
}

export class EdgeCanvasRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly layers = new Map<string, RegisteredEdgeLayer>();
  private lastBackingWidth = 0;
  private lastBackingHeight = 0;
  private lastCssWidth = 0;
  private lastCssHeight = 0;
  private lastDpr = 0;
  private hasDrawn = false;
  private layersRevision = 0;
  private lastDrawLayersRevision = -1;
  private lastDrawX = Number.NaN;
  private lastDrawY = Number.NaN;
  private lastDrawZoom = Number.NaN;
  private lastDrawThemeKey = "";
  private lastDrawOverridesSize = 0;
  private cachedThemeKey = "";
  private strokeColor = "rgba(128, 128, 128, 0.35)";
  private labelColor = "#71717a";

  release(): void {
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
    this.lastDrawLayersRevision = -1;
    this.lastDrawX = Number.NaN;
    this.lastDrawY = Number.NaN;
    this.lastDrawZoom = Number.NaN;
    this.lastDrawThemeKey = "";
    this.lastDrawOverridesSize = 0;
  }

  attach(canvas: HTMLCanvasElement | null): void {
    if (this.canvas === canvas) return;

    if (this.canvas !== null) {
      this.release();
    }

    this.canvas = canvas;
    this.ctx = canvas !== null && supportsCanvas2d() ? canvas.getContext("2d") : null;
    this.lastBackingWidth = 0;
    this.lastBackingHeight = 0;
    this.lastCssWidth = 0;
    this.lastCssHeight = 0;
    this.lastDpr = 0;
    this.hasDrawn = false;
    this.lastDrawLayersRevision = -1;
    this.lastDrawX = Number.NaN;
    this.lastDrawY = Number.NaN;
    this.lastDrawZoom = Number.NaN;
    this.lastDrawThemeKey = "";
    this.lastDrawOverridesSize = 0;
  }

  setLayer(
    layerId: string,
    edges: readonly CanvasEdge[],
    layout: BoardLayout,
    geometries: readonly EdgeGeometry[],
    offset?: { x: number; y: number },
  ): void {
    if (edges.length === 0) {
      if (this.layers.delete(layerId)) this.layersRevision += 1;

      return;
    }

    this.layers.set(layerId, {
      edges,
      layout,
      geometries,
      offsetX: offset?.x ?? 0,
      offsetY: offset?.y ?? 0,
    });
    this.layersRevision += 1;
  }

  removeLayer(layerId: string): void {
    if (this.layers.delete(layerId)) this.layersRevision += 1;
  }

  hasEdges(): boolean {
    return this.layers.size > 0;
  }

  invalidateTheme(): void {
    this.cachedThemeKey = "";
    this.lastDrawThemeKey = "";
    this.lastDrawLayersRevision = -1;
  }

  private resolveColors(): void {
    const key = readRootThemeKey();

    if (key === this.cachedThemeKey && this.cachedThemeKey !== "") return;

    this.cachedThemeKey = key;

    if (this.canvas === null || typeof getComputedStyle === "undefined") return;

    const style = getComputedStyle(this.canvas);
    const fg = style.color || style.getPropertyValue("--foreground").trim();
    const muted = style.getPropertyValue("--muted-foreground").trim();

    if (fg !== "") this.strokeColor = `color-mix(in oklab, ${fg} 35%, transparent)`;

    if (muted !== "") this.labelColor = muted;
  }

  draw(
    viewport: Viewport,
    size: { width: number; height: number },
    dragOverrides?: ReadonlyMap<string, Rect> | null,
  ): void {
    const canvas = this.canvas;
    const ctx = this.ctx;

    if (canvas === null || ctx === null || size.width <= 0 || size.height <= 0) return;

    if (this.layers.size === 0) {
      if (this.hasDrawn) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        this.hasDrawn = false;
        this.lastDrawLayersRevision = -1;
        this.lastDrawOverridesSize = 0;
      }

      return;
    }

    const hasOverrides =
      dragOverrides !== undefined && dragOverrides !== null && dragOverrides.size > 0;

    const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const dpr = Math.min(2.5, Math.max(1, rawDpr));
    const pixelWidth = Math.max(1, Math.round(size.width * dpr));
    const pixelHeight = Math.max(1, Math.round(size.height * dpr));
    const backingWidth = quantizeCanvasBackingDimension(pixelWidth);
    const backingHeight = quantizeCanvasBackingDimension(pixelHeight);
    const themeKey = readRootThemeKey();

    if (
      this.hasDrawn &&
      !hasOverrides &&
      this.lastDrawOverridesSize === 0 &&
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
      this.layersRevision === this.lastDrawLayersRevision &&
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
    this.hasDrawn = true;
    this.resolveColors();

    const pad = 64;
    const minX = -viewport.x / viewport.zoom - pad;
    const minY = -viewport.y / viewport.zoom - pad;
    const maxX = minX + size.width / viewport.zoom + pad * 2;
    const maxY = minY + size.height / viewport.zoom + pad * 2;

    ctx.setTransform(
      scaleCssX * viewport.zoom,
      0,
      0,
      scaleCssY * viewport.zoom,
      scaleCssX * viewport.x,
      scaleCssY * viewport.y,
    );

    ctx.beginPath();
    const labels: Array<{ text: string; x: number; y: number }> = [];

    for (const layer of this.layers.values()) {
      let overriddenLayout: BoardLayout | null = null;

      if (hasOverrides) {
        let touchesLayer = false;

        for (const edge of layer.edges) {
          if (dragOverrides.has(edge.from) || dragOverrides.has(edge.to)) {
            touchesLayer = true;
            break;
          }
        }

        if (touchesLayer) {
          const mergedNodes = new Map(layer.layout.nodes);

          for (const [id, rect] of dragOverrides) {
            if (mergedNodes.has(id)) mergedNodes.set(id, rect);
          }

          overriddenLayout = { ...layer.layout, nodes: mergedNodes };
        }
      }

      const ox = layer.offsetX;
      const oy = layer.offsetY;

      if (overriddenLayout !== null) {
        for (const edge of layer.edges) {
          const geom = edgeGeometry(edge, overriddenLayout);

          if (geom === null) continue;

          if (
            geom.maxX + ox < minX ||
            geom.minX + ox > maxX ||
            geom.maxY + oy < minY ||
            geom.minY + oy > maxY
          )
            continue;

          ctx.moveTo(geom.sx + ox, geom.sy + oy);
          ctx.bezierCurveTo(
            geom.c1x + ox,
            geom.c1y + oy,
            geom.c2x + ox,
            geom.c2y + oy,
            geom.ex + ox,
            geom.ey + oy,
          );

          if (geom.label !== null)
            labels.push({ text: geom.label, x: geom.labelX + ox, y: geom.labelY + oy });
        }
      } else {
        for (const geom of layer.geometries) {
          if (
            geom.maxX + ox < minX ||
            geom.minX + ox > maxX ||
            geom.maxY + oy < minY ||
            geom.minY + oy > maxY
          )
            continue;

          ctx.moveTo(geom.sx + ox, geom.sy + oy);
          ctx.bezierCurveTo(
            geom.c1x + ox,
            geom.c1y + oy,
            geom.c2x + ox,
            geom.c2y + oy,
            geom.ex + ox,
            geom.ey + oy,
          );

          if (geom.label !== null)
            labels.push({ text: geom.label, x: geom.labelX + ox, y: geom.labelY + oy });
        }
      }
    }

    ctx.strokeStyle = this.strokeColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (labels.length > 0 && viewport.zoom > 0.25) {
      ctx.fillStyle = this.labelColor;
      ctx.font = "12px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";

      for (const entry of labels) {
        ctx.fillText(entry.text, entry.x, entry.y);
      }
    }

    this.lastDrawLayersRevision = this.layersRevision;
    this.lastDrawX = viewport.x;
    this.lastDrawY = viewport.y;
    this.lastDrawZoom = viewport.zoom;
    this.lastDrawThemeKey = themeKey;
    this.lastDrawOverridesSize = hasOverrides ? dragOverrides.size : 0;
  }
}

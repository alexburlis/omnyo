import type { CSSProperties } from "react";
import type { Viewport } from "./layout";

const gridSteps = [5.5, 11, 22, 44, 88, 176, 352];

export interface ActiveGridState {
  backgroundImage: string;
  backgroundSize: string;
  backgroundPosition: string;
  tx: number;
  ty: number;
  period: number;
}

export interface GridOctave {
  pitch: number;
  opacity: number;
}

export function activeGridOctaves(zoom: number): GridOctave[] {
  const octaves: GridOctave[] = [];

  for (const step of gridSteps) {
    const pitch = step * zoom;
    const weight = Math.max(0, 1 - Math.abs(Math.log2(pitch / 24)));
    const opacity = Math.round(14 * weight * weight * (3 - 2 * weight) * 1e6) / 1e6;

    if (opacity <= 0) continue;
    octaves.push({ pitch, opacity });
  }

  return octaves;
}

export function activeGridState(viewport: Viewport): ActiveGridState {
  const images: string[] = [];
  const sizes: string[] = [];
  const positions: string[] = [];
  let period = 24;

  for (const { pitch, opacity } of activeGridOctaves(viewport.zoom)) {
    images.push(
      `radial-gradient(color-mix(in oklab, var(--foreground) ${opacity}%, transparent) 1px, transparent 1px)`,
    );
    sizes.push(`${pitch}px ${pitch}px`);
    positions.push(`${-pitch / 2}px ${-pitch / 2}px`);
    period = pitch;
  }

  const tx = (((viewport.x % period) + period) % period) - period;
  const ty = (((viewport.y % period) + period) % period) - period;

  return {
    backgroundImage: images.join(", "),
    backgroundSize: sizes.join(", "),
    backgroundPosition: positions.join(", "),
    tx,
    ty,
    period,
  };
}

export function gridBackground(viewport: Viewport): CSSProperties {
  const layers = gridSteps.map((step) => {
    const pitch = step * viewport.zoom;
    const weight = Math.max(0, 1 - Math.abs(Math.log2(pitch / 24)));
    const opacity = Math.round(14 * weight * weight * (3 - 2 * weight) * 1e6) / 1e6;

    return {
      image: `radial-gradient(color-mix(in oklab, var(--foreground) ${opacity}%, transparent) 1px, transparent 1px)`,
      size: `${pitch}px ${pitch}px`,
      position: `${viewport.x - pitch / 2}px ${viewport.y - pitch / 2}px`,
    };
  });

  return {
    backgroundImage: layers.map((layer) => layer.image).join(", "),
    backgroundSize: layers.map((layer) => layer.size).join(", "),
    backgroundPosition: layers.map((layer) => layer.position).join(", "),
  };
}

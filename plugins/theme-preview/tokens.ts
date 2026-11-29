import { useEffect, useRef, useState, type CSSProperties } from "react";
import { COLOR_GROUPS, RADIUS_SPECIMENS } from "./taxonomy";
import { contrastRatio } from "./theme-utils";

export const v = (name: string, fallback?: string): string =>
  fallback === undefined ? `var(--${name})` : `var(--${name}, ${fallback})`;

export const SANS = v("font-sans", "ui-sans-serif, system-ui, sans-serif");

export const MONO = v(
  "font-mono",
  "ui-monospace, SFMono-Regular, Menlo, monospace",
);

export const space = (units: number): string =>
  `calc(var(--spacing, 0.25rem) * ${units})`;

export const RADIUS_MD = v("radius-md", "calc(var(--radius, 0.5rem) - 2px)");

export const RADIUS_LG = v("radius-lg", v("radius", "0.5rem"));

export const R_BUBBLE = 16;

export const R_BLOCK = 10;

export type Mode = "light" | "dark";

export const ALL_TOKENS = [
  ...COLOR_GROUPS.flatMap((group) => group.tokens),
  "warning-text",
  "destructive-text",
  "font-sans",
  "font-mono",
  "text-sm",
  "text-sm--line-height",
  "spacing",
  "tracking-normal",
  "omnyo-sidebar-row-height",
  "icon-stroke-width",
  "radius",
  "radius-sm",
  "radius-md",
  "radius-lg",
  "radius-xl",
  "shadow-x",
  "shadow-y",
  "shadow-blur",
  "shadow-spread",
  "shadow-color",
  "shadow-opacity",
  "tp-shadow-color",
  "tp-shadow-opacity-percent",
];

type ContrastSpec = {
  fgToken: string;
  fgFallbackToken?: string;
  washToken: string;
  washAlpha: number;
};

const STATUS_CONTRAST: Record<string, ContrastSpec> = {
  success: { fgToken: "success", washToken: "success", washAlpha: 0.15 },
  warning: {
    fgToken: "warning-text",
    fgFallbackToken: "warning",
    washToken: "warning",
    washAlpha: 0.15,
  },
  attention: { fgToken: "attention", washToken: "attention", washAlpha: 0.15 },
  destructive: {
    fgToken: "destructive-text",
    fgFallbackToken: "destructive",
    washToken: "destructive",
    washAlpha: 0.15,
  },
  "pr-merged": {
    fgToken: "pr-merged",
    washToken: "pr-merged",
    washAlpha: 0.15,
  },
  "diff-added": {
    fgToken: "foreground",
    washToken: "diff-added",
    washAlpha: 0.18,
  },
  "diff-removed": {
    fgToken: "foreground",
    washToken: "diff-removed",
    washAlpha: 0.18,
  },
};

function atAlpha(rgb: string, alpha: number): string {
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb);

  if (!match) return rgb;

  return `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${alpha})`;
}

export type Computed = Record<
  string,
  { value: string; hex: string; rgb: string; sidebar: string | null }
>;

export function resolveColor(color: string): { rgb: string; hex: string } {
  const match = /rgba?\(([^)]+)\)/.exec(color);
  const hexMatch = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  let channels: readonly number[] | null = null;

  if (match) {
    channels = match[1]
      .split(",")
      .map((part) => Number.parseFloat(part.trim()));
  } else if (hexMatch) {
    channels = [
      Number.parseInt(hexMatch[1].slice(0, 2), 16),
      Number.parseInt(hexMatch[1].slice(2, 4), 16),
      Number.parseInt(hexMatch[1].slice(4, 6), 16),
      hexMatch[2] ? Number.parseInt(hexMatch[2], 16) / 255 : 1,
    ];
  } else if (color) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });

    if (context) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      channels = [r, g, b, a / 255];
    }
  }

  if (
    !channels ||
    channels.length < 3 ||
    channels.some((channel) => !Number.isFinite(channel))
  )
    return { rgb: "", hex: "—" };
  const [r, g, b, a] = channels;
  const rounded = [r, g, b].map((channel) => Math.round(channel));

  const baseHex = `#${rounded.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

  const alpha = a === undefined ? 1 : a;

  return {
    rgb:
      alpha < 1
        ? `rgba(${rounded.join(", ")}, ${alpha})`
        : `rgb(${rounded.join(", ")})`,
    hex: alpha < 1 ? `${baseHex} ${Math.round(alpha * 100)}%` : baseHex,
  };
}

export function useComputedTokens(
  names: readonly string[],
  revision: string,
): Computed {
  const [out, setOut] = useState<Computed>({});
  const acceptedFingerprint = useRef<string | null>(null);
  useEffect(() => {
    const previousFingerprint = acceptedFingerprint.current;
    const deadline = Date.now() + 4_000;
    let candidateFingerprint: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const read = () => {
      const rootStyle = getComputedStyle(document.documentElement);

      const values = names.map((name) =>
        rootStyle.getPropertyValue(`--${name}`).trim(),
      );

      const fingerprint = values.join("\u0001");

      if (previousFingerprint !== null && Date.now() < deadline) {
        if (fingerprint === previousFingerprint) {
          candidateFingerprint = null;
          timer = setTimeout(read, 100);

          return;
        }

        if (candidateFingerprint !== fingerprint) {
          candidateFingerprint = fingerprint;
          timer = setTimeout(read, 100);

          return;
        }
      }

      const probe = document.createElement("div");
      probe.className = "fixed bg-sidebar";
      probe.style.cssText =
        "position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none";
      document.body.appendChild(probe);
      const sidebarStyle = getComputedStyle(probe);
      const swatch = document.createElement("span");
      swatch.style.cssText =
        "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px";
      document.body.appendChild(swatch);
      const next: Computed = {};

      for (const [index, name] of names.entries()) {
        const value = values[index] ?? "";
        const scoped = sidebarStyle.getPropertyValue(`--${name}`).trim();
        swatch.style.backgroundColor = "";
        swatch.style.backgroundColor = `var(--${name})`;
        const painted = getComputedStyle(swatch).backgroundColor;

        const authoredColor = value
          ? resolveColor(value)
          : { rgb: "", hex: "—" };

        const resolved =
          value && !authoredColor.rgb ? resolveColor(painted) : authoredColor;

        next[name] = {
          value,
          hex: resolved.hex,
          rgb: resolved.rgb,
          sidebar: scoped && scoped !== value ? scoped : null,
        };
      }

      probe.remove();
      swatch.remove();
      acceptedFingerprint.current = fingerprint;
      setOut(next);
    };

    timer = setTimeout(read, previousFingerprint === null ? 350 : 0);

    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [names, revision]);

  return out;
}

export function useResolvedRadii(revision: string): Record<string, string> {
  const [out, setOut] = useState<Record<string, string>>({});
  useEffect(() => {
    const timer = setTimeout(() => {
      const probe = document.createElement("div");
      probe.style.cssText =
        "position:fixed;left:-9999px;top:-9999px;width:10px;height:10px;pointer-events:none";
      document.body.appendChild(probe);
      const next: Record<string, string> = {};

      for (const specimen of RADIUS_SPECIMENS) {
        probe.style.borderTopLeftRadius = "";
        probe.style.borderTopLeftRadius = specimen.source;
        const resolved = getComputedStyle(probe).borderTopLeftRadius;
        next[specimen.id] = resolved
          ? `${Math.round(Number.parseFloat(resolved))}`
          : "";
      }

      probe.remove();
      setOut(next);
    }, 350);

    return () => clearTimeout(timer);
  }, [revision]);

  return out;
}

export function colorRatio(
  name: string,
  policy: string,
  computed: Computed,
): number | null {
  const color = computed[name];

  if (policy === "vs-surface") {
    const surface = name === "sidebar-foreground" ? "sidebar" : "canvas";

    if (!color?.rgb || !computed[surface]?.rgb) return null;

    return contrastRatio(
      color.rgb,
      computed[surface].rgb,
      surface === "canvas" ? undefined : computed.canvas?.rgb,
    );
  }

  if (policy === "as-painted") {
    const spec = STATUS_CONTRAST[name];

    if (!spec) return null;

    const foreground =
      computed[spec.fgToken]?.rgb ||
      (spec.fgFallbackToken ? computed[spec.fgFallbackToken]?.rgb : "");

    const wash = computed[spec.washToken]?.rgb;
    const canvas = computed.canvas?.rgb;

    return foreground && wash && canvas
      ? contrastRatio(foreground, atAlpha(wash, spec.washAlpha), canvas)
      : null;
  }

  return null;
}

export const TEXT_SECTION: CSSProperties = {
  margin: 0,
  fontSize: 14,
  lineHeight: "20px",
  fontWeight: 650,
  letterSpacing: "-0.01em",
  color: v("foreground"),
};

export const TEXT_CATEGORY: CSSProperties = {
  margin: 0,
  fontSize: 10.5,
  lineHeight: "16px",
  fontWeight: 650,
  letterSpacing: "0.065em",
  textTransform: "uppercase",
  color: v("foreground"),
};

export const TEXT_LABEL: CSSProperties = {
  fontSize: 12.5,
  lineHeight: "18px",
  fontWeight: 550,
  color: v("foreground"),
};

export const TEXT_VALUE: CSSProperties = {
  fontFamily: MONO,
  fontSize: 11.5,
  lineHeight: "17px",
  fontVariantNumeric: "tabular-nums",
  color: v("readback-foreground", v("muted-foreground")),
};

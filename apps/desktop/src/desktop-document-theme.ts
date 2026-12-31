import {
  desktopPaletteTokens,
  type OmnyoDesktopWindowPalette,
  type OmnyoDesktopWindowState,
} from "@omnyo/desktop-contract";
import { desktopDialogAccentCss } from "./desktop-dialog-accent.js";

export const DESKTOP_STARTUP_BACKGROUND = { dark: "#0e0e10", light: "#ffffff" };

export const TRANSPARENT_WINDOW_BACKGROUND = "#00000000";

export function desktopDocumentCss({
  accent = null,
  palette,
}: {
  accent?: OmnyoDesktopWindowState["systemAccent"];
  palette?: OmnyoDesktopWindowPalette;
} = {}): string {
  const rootColors = palette
    ? `color-scheme: ${palette.scheme};
      ${desktopPaletteTokens.map((key) => `--${key}: ${palette.colors[key]};`).join("\n      ")}`
    : `color-scheme: light dark;
      --background: Canvas;
      --popover: Canvas;
      --foreground: CanvasText;
      --muted-foreground: color-mix(in srgb, CanvasText 70%, transparent);
      --border: color-mix(in srgb, CanvasText 18%, transparent);
      --state-hover: color-mix(in srgb, CanvasText 10%, transparent);
      --state-active: color-mix(in srgb, CanvasText 18%, transparent);
      --primary: var(--dialog-accent);
      --primary-foreground: var(--dialog-accent-text);
      --ring: var(--primary);
      --destructive-text: light-dark(#c0392b, #ff7a6b);
      --success: light-dark(#15803d, #4ade80);`;

  return `${palette ? "" : desktopDialogAccentCss(accent)}
    :root {
      ${rootColors}
      --muted: color-mix(in srgb, var(--foreground) 6%, transparent);
      --primary-hover: color-mix(in srgb, var(--primary) 88%, var(--foreground));
      --primary-active: color-mix(in srgb, var(--primary) 92%, black);
      --panel-shadow: 0 10px 24px rgba(0, 0, 0, 0.24);
    }
    :where(button, input):focus-visible {
      outline: 2px solid var(--ring);
      outline-offset: 1px;
    }`;
}

export function desktopToastOverlayThemeCss(): string {
  return `:root {
      --warning-text: light-dark(oklch(0.52 0.14 50), oklch(0.75 0.16 50));
      --timeline-accent: light-dark(oklch(0.55 0.1 250), oklch(0.72 0.09 250));
      /* Match glass-toast.css without sampling the native browser behind the view. */
      --toast-surface: light-dark(
        var(--popover),
        color-mix(in srgb, var(--background) 60%, var(--popover))
      );
      --toast-glint: light-dark(white, rgb(255 255 255 / 45%));
      --toast-glint-soft: color-mix(in srgb, var(--toast-glint) 3%, transparent);
      --toast-glint-medium: color-mix(in srgb, var(--toast-glint) 7%, transparent);
      --toast-glint-strong: color-mix(in srgb, var(--toast-glint) 14%, transparent);
      --toast-rim: linear-gradient(
        118deg,
        color-mix(in srgb, var(--toast-glint) 24%, transparent),
        var(--toast-glint-strong) 20%,
        color-mix(in srgb, var(--toast-glint) 9%, transparent) 52%,
        var(--toast-glint-strong) 84%,
        color-mix(in srgb, var(--toast-glint) 18%, transparent)
      );
      --toast-shadow:
        inset 0 0 0 0.5px var(--toast-glint-medium),
        inset 0 1px 3px var(--toast-glint-medium),
        inset 0 -1px 1px var(--toast-glint-medium),
        0 3px 6px -2px light-dark(rgba(0, 0, 0, 0.18), rgba(0, 0, 0, 0.4)),
        0 1px 2px light-dark(rgba(0, 0, 0, 0.12), rgba(0, 0, 0, 0.3));
      --toast-action-soft-bg: color-mix(in srgb, var(--foreground) 10%, transparent);
      --toast-action-soft-hover: color-mix(in srgb, var(--foreground) 17%, transparent);
      --toast-close-hover: color-mix(in srgb, var(--foreground) 8%, transparent);
    }`;
}

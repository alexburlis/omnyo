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

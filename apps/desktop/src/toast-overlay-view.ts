import type { OmnyoDesktopWindowPalette } from "@omnyo/desktop-contract";
import {
  desktopDocumentCss,
  desktopToastOverlayThemeCss,
} from "./desktop-document-theme.js";

function renderToastOverlayView(palette?: OmnyoDesktopWindowPalette): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  />
  <title>Notifications</title>
  <style>
    ${desktopDocumentCss({ palette })}
    ${desktopToastOverlayThemeCss()}

    * {
      box-sizing: border-box;
    }

    html,
    body {
      background: transparent;
      color: var(--foreground);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text",
        "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
      font-size: 14px;
      height: 100%;
      margin: 0;
      overflow: hidden;
      padding: 0;
      user-select: none;
      width: 100%;
    }

    body {
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    #omnyo-toast-overlay-root {
      height: 100%;
      position: relative;
      width: 100%;
    }

    .toast-card {
      background:
        linear-gradient(180deg, var(--toast-glint-soft), transparent 1.75rem),
        linear-gradient(
          125deg,
          var(--toast-glint-soft),
          transparent 34% 78%,
          var(--toast-glint-soft)
        ),
        var(--toast-surface);
      border-radius: 18px;
      box-shadow: var(--toast-shadow);
      color: var(--foreground);
      isolation: isolate;
      overflow: hidden;
      position: absolute;
      padding: 10px 6px 10px 10px;
      touch-action: pan-y;
    }

    @supports (mask-composite: exclude) or (-webkit-mask-composite: xor) {
      .toast-card::after {
        background: var(--toast-rim);
        border-radius: 18px;
        content: "";
        inset: 0;
        mask:
          linear-gradient(currentColor 0 0) content-box,
          linear-gradient(currentColor 0 0);
        mask-composite: exclude;
        padding: 1px;
        pointer-events: none;
        position: absolute;
        -webkit-mask:
          linear-gradient(currentColor 0 0) content-box,
          linear-gradient(currentColor 0 0);
        -webkit-mask-composite: xor;
        z-index: 1;
      }
    }

    .app-row {
      align-items: flex-start;
      display: flex;
      gap: 10px;
      min-width: 0;
    }

    .tone-tile {
      align-items: center;
      border-radius: 10px;
      box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 10%, transparent);
      display: grid;
      flex: 0 0 auto;
      height: 30px;
      margin-top: 2px;
      place-items: center;
      width: 30px;
    }

    .tone-tile svg {
      height: 18px;
      width: 18px;
    }

    .tone-message,
    .tone-loading {
      background: color-mix(in srgb, var(--timeline-accent) 12%, transparent);
      color: var(--timeline-accent);
    }

    .tone-success {
      background: color-mix(in srgb, var(--success) 15%, transparent);
      color: var(--success);
    }

    .tone-warning {
      background: color-mix(in srgb, var(--warning-text) 15%, transparent);
      color: var(--warning-text);
    }

    .tone-error {
      background: color-mix(in srgb, var(--destructive-text) 15%, transparent);
      color: var(--destructive-text);
    }

    .tone-default {
      background: var(--toast-action-soft-bg);
      color: var(--foreground);
    }

    .app-body {
      align-items: center;
      column-gap: 8px;
      display: flex;
      flex: 1 1 auto;
      flex-wrap: wrap;
      min-height: 34px;
      min-width: 0;
      row-gap: 6px;
    }

    .app-text {
      flex: 1 1 auto;
      max-height: 10rem;
      min-width: 0;
      overflow-wrap: anywhere;
      overflow-y: auto;
      overscroll-behavior: contain;
      white-space: pre-wrap;
    }

    .app-title {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
      line-height: 1.375;
    }

    .app-description {
      color: var(--muted-foreground);
      font-size: 12px;
      line-height: 1.35;
      margin-top: 2px;
    }

    .app-description:has(.description-link) {
      align-items: baseline;
      display: flex;
      gap: 4px;
      white-space: nowrap;
    }

    .description-link {
      background: none;
      border: 0;
      color: inherit;
      cursor: pointer;
      font: inherit;
      min-width: 0;
      overflow: hidden;
      padding: 0;
      text-overflow: ellipsis;
    }

    .description-link:hover {
      text-decoration: underline;
    }

    .description-link:focus-visible {
      outline-offset: -2px;
    }

    .toast-card[data-variant="sonner"] .app-description {
      white-space: pre-line;
      max-height: 3lh;
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-width: 100%;
    }

    .actions[data-wrap="true"] {
      flex-basis: 100%;
    }

    .action-btn {
      align-items: center;
      border: 0;
      border-radius: 9999px;
      cursor: pointer;
      display: inline-flex;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      justify-content: center;
      line-height: 1.2;
      max-width: 100%;
      min-height: 28px;
      overflow-wrap: anywhere;
      padding: 4px 12px;
      white-space: normal;
    }

    .toast-card:has(> [data-toast-action="card"]) {
      padding: 0;
    }

    .toast-card > .action-btn[data-toast-action="card"] {
      display: block;
      width: 100%;
      padding: 10px 12px;
      border-radius: inherit;
      color: inherit;
      background: transparent;
      text-align: start;
      font: inherit;
      cursor: pointer;
      outline-offset: -3px;
      transition: background-color 140ms ease;
    }

    .toast-card > .action-btn[data-toast-action="card"]:hover {
      background: color-mix(in srgb, var(--foreground) 5%, transparent);
    }

    .action-btn[data-toast-action="soft"] {
      background: var(--toast-action-soft-bg);
      box-shadow:
        inset 0 0 0 0.5px var(--toast-glint-medium),
        inset 0 1px var(--toast-glint-medium);
      color: var(--foreground);
    }

    .action-btn[data-toast-action="soft"]:hover {
      background: var(--toast-action-soft-hover);
    }

    .action-btn[data-toast-action="ghost"] {
      background: transparent;
      color: var(--muted-foreground);
    }

    .action-btn[data-toast-action="ghost"]:hover {
      background: var(--toast-close-hover);
      color: var(--foreground);
    }

    .close-btn {
      align-items: center;
      background: transparent;
      border: 0;
      border-radius: 9999px;
      color: var(--muted-foreground);
      cursor: pointer;
      display: inline-flex;
      flex: 0 0 auto;
      height: 28px;
      justify-content: center;
      margin-left: -4px;
      margin-top: 3px;
      padding: 0;
      width: 28px;
    }

    .close-btn:hover {
      background: var(--toast-close-hover);
      color: var(--foreground);
    }

    .close-btn svg {
      height: 14px;
      width: 14px;
    }

    svg.icon {
      fill: none;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.75;
    }

    svg.spin {
      animation: omnyo-toast-spin 0.9s linear infinite;
    }

    @keyframes omnyo-toast-spin {
      to {
        transform: rotate(360deg);
      }
    }

    @media (prefers-reduced-transparency: reduce),
      (prefers-contrast: more),
      (forced-colors: active) {
      .toast-card {
        background: var(--popover);
      }

      .toast-card::after {
        display: none;
      }
    }

    @media (forced-colors: active) {
      .toast-card {
        outline: 1px solid CanvasText;
      }
    }
  </style>
</head>
<body>
  <main id="omnyo-toast-overlay-root" aria-live="polite"></main>
</body>
</html>`;
}

export function createToastOverlayViewUrl(
  palette?: OmnyoDesktopWindowPalette,
): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(
    renderToastOverlayView(palette),
  )}`;
}

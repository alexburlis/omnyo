import { desktopDocumentCss } from "./desktop-document-theme.js";
import {
  OMNYO_DESKTOP_MAX_FIND_TEXT_LENGTH,
  type OmnyoDesktopWindowPalette,
} from "@omnyo/desktop-contract";

export const FIND_BAR_VIEW_WIDTH = 344;

export const FIND_BAR_VIEW_HEIGHT = 48;

export const FIND_BAR_VIEW_INSET = 8;

const CHEVRON_UP_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 14.5 12 8l7 6.5"/></svg>';

const CHEVRON_DOWN_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9.5 12 16l7-6.5"/></svg>';

const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

function renderFindBarView(palette?: OmnyoDesktopWindowPalette): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  />
  <title>Find in window</title>
  <style>
    ${desktopDocumentCss({ palette })}

    * {
      box-sizing: border-box;
    }

    body {
      background: transparent;
      color: var(--foreground);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Ubuntu,
        sans-serif;
      font-size: 13px;
      margin: 0;
      overflow: hidden;
      user-select: none;
    }

    .bar {
      align-items: center;
      background: var(--popover);
      border: 1px solid var(--border);
      border-radius: 10px;
      display: flex;
      gap: 2px;
      height: ${FIND_BAR_VIEW_HEIGHT - FIND_BAR_VIEW_INSET * 2}px;
      margin: ${FIND_BAR_VIEW_INSET}px;
      padding: 0 4px 0 8px;
    }

    .bar:has(input:focus-visible) {
      border-color: var(--ring);
    }

    .field {
      align-items: center;
      display: flex;
      flex: 1 1 auto;
      gap: 6px;
      min-width: 0;
    }

    input {
      background: transparent;
      border: 0;
      color: var(--foreground);
      caret-color: var(--primary);
      flex: 1 1 auto;
      font: inherit;
      min-width: 0;
      outline: none;
      user-select: text;
    }

    input::selection {
      background: var(--primary);
      color: var(--primary-foreground);
    }

    input::placeholder {
      color: var(--muted-foreground);
    }

    .count {
      color: var(--muted-foreground);
      flex: 0 0 auto;
      font-variant-numeric: tabular-nums;
    }

    .count[data-empty="true"] {
      color: var(--destructive-text);
    }

    button {
      align-items: center;
      background: transparent;
      border: 0;
      border-radius: 6px;
      color: var(--muted-foreground);
      cursor: default;
      display: flex;
      flex: 0 0 auto;
      height: 24px;
      justify-content: center;
      padding: 0;
      width: 24px;
    }

    button:hover:not(:disabled) {
      background: var(--state-hover);
      color: var(--foreground);
    }

    button:active:not(:disabled) {
      background: var(--state-active);
    }

    button:disabled {
      color: color-mix(in srgb, var(--muted-foreground) 45%, transparent);
    }

    svg {
      fill: none;
      height: 16px;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.75;
      width: 16px;
    }
  </style>
</head>
<body>
  <div class="bar" role="search" aria-label="Find in window">
    <div class="field">
      <input
        id="omnyo-find-input"
        type="text"
        placeholder="Find in window"
        aria-label="Find in window"
        autocomplete="off"
        spellcheck="false"
        maxlength="${OMNYO_DESKTOP_MAX_FIND_TEXT_LENGTH}"
      />
      <span id="omnyo-find-count" class="count" role="status" aria-live="polite"></span>
    </div>
    <button type="button" data-step="previous" aria-label="Previous match" disabled>
      ${CHEVRON_UP_ICON}
    </button>
    <button type="button" data-step="next" aria-label="Next match" disabled>
      ${CHEVRON_DOWN_ICON}
    </button>
    <button type="button" data-action="close" aria-label="Close find bar">
      ${CLOSE_ICON}
    </button>
  </div>
</body>
</html>`;
}

export function createFindBarViewUrl(
  palette?: OmnyoDesktopWindowPalette,
): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(
    renderFindBarView(palette),
  )}`;
}

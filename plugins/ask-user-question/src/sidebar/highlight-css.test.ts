import assert from "node:assert/strict";
import { test } from "vitest";
import { HIGHLIGHT_CSS, OWNED_ROW_PRESENTATION } from "./highlight-css.js";

const ROW_CLASS = ".omnyo-sidebar-hover-actions-row";

test("every painted row selector steps aside for rows that own their presentation", () => {
  const rowSelectors = HIGHLIGHT_CSS.split(ROW_CLASS).slice(1);
  assert.ok(rowSelectors.length > 10);

  for (const rest of rowSelectors)
    assert.ok(
      rest.startsWith(`:not(${OWNED_ROW_PRESENTATION})`),
      rest.slice(0, 80),
    );
});

test("rows without the opt-out mark attention with semibold titles and dots", () => {
  for (const state of ["unread-success", "unread-failed", "needs-input"])
    assert.ok(HIGHLIGHT_CSS.includes(`[data-needs-you="${state}"]`), state);
  assert.match(HIGHLIGHT_CSS, /font-weight: 600;/u);
  assert.match(HIGHLIGHT_CSS, /background: var\(--needs-you-dot\)/u);
});

test("running and callback rows have no additional title, rail or tint treatment", () => {
  assert.doesNotMatch(HIGHLIGHT_CSS, /opacity\s*:/u);
  assert.doesNotMatch(
    HIGHLIGHT_CSS,
    /data-needs-you="(?:working|callback)"|data-needs-you-queued="waiting"|--needs-you-working-/u,
  );
});

test("attention has an eight-pixel leading dot and no rail or tint", () => {
  assert.match(
    HIGHLIGHT_CSS,
    /\[data-sidebar-row-lead\]::before\s*\{[^}]*width: 8px;[^}]*height: 8px;/u,
  );
  assert.doesNotMatch(
    HIGHLIGHT_CSS,
    /box-shadow:|border-left:|background-image:|needs-you-(?:rail|tint|working)/u,
  );
});

test("forced colors retains a visible dot and attention outline", () => {
  assert.match(
    HIGHLIGHT_CSS,
    /forced-color-adjust: none;\s*background: Highlight;/u,
  );
  assert.match(HIGHLIGHT_CSS, /outline: 2px solid Highlight;/u);
});

test("bold glyph colour steps aside for the keyboard-focused selection", () => {
  assert.ok(HIGHLIGHT_CSS.includes('html[data-needs-you-intensity="bold"]'));
  assert.ok(
    HIGHLIGHT_CSS.includes(
      ':not(html[data-window-focused="true"] [data-sidebar="content"]:focus-within .omnyo-sidebar-selected-row)',
    ),
  );
  assert.match(HIGHLIGHT_CSS, /color: var\(--needs-you-dot\);/u);
  assert.match(
    HIGHLIGHT_CSS,
    /\[data-sidebar-thread-unread\]\s*\{\s*visibility: hidden;/u,
  );
});

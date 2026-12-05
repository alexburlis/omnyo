import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowStateGlyph } from "../../../../../standalone-plugins/chat-topics/components/row-state";

describe("scoped Agents row glyphs", () => {
  it.each([
    "need",
    "run",
    "que",
    "blk",
    "done",
    "idle",
    "stop",
    "ext",
  ] as const)("leaves %s to its section header", (kind) => {
    expect(
      renderToStaticMarkup(
        <RowStateGlyph scoped failed={false}>
          <span data-dot={kind}>State</span>
        </RowStateGlyph>,
      ),
    ).toBe("");
  });
  it("keeps the failed exclamation red and accessible", () => {
    const html = renderToStaticMarkup(
      <RowStateGlyph scoped failed>
        <span>State</span>
      </RowStateGlyph>,
    );

    expect(html).toContain('aria-label="Failed"');
    expect(html).toContain("text-destructive-text");
    expect(html).toContain(">!</span>");
  });
  it("keeps the existing state glyph in All projects", () => {
    expect(
      renderToStaticMarkup(
        <RowStateGlyph scoped={false} failed={false}>
          <span data-dot="run">Working</span>
        </RowStateGlyph>,
      ),
    ).toContain('data-dot="run"');
  });
});

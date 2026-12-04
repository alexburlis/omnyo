import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./marketplace.css", import.meta.url), "utf8");

const block = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);

  if (start < 0) throw new Error(`${selector} is not declared`);

  return css.slice(start, css.indexOf("\n}\n", start));
};

describe("marketplace inverted panels", () => {
  /**
   * These panels invert the page colours. Filling them with `--fg` directly
   * turns them into near-white slabs in dark mode, so they use the panel
   * tokens that `.dark .mk` redefines.
   */
  it.each([".mk-band", ".mk-file", ".mk-tile-editions", ".mk-cli"])(
    "%s fills with the dark-aware panel token",
    (selector) => {
      expect(block(selector)).toContain("background: var(--mk-panel);");
      expect(block(selector)).not.toContain("var(--fg)");
    },
  );

  it("gives dark mode a dark panel surface", () => {
    expect(block(".dark .mk")).toMatch(
      /--mk-panel: color-mix\(in oklab, var\(--fg\) 6%, var\(--paper\)\);/u,
    );
  });
});

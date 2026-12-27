import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

describe("shared site tokens", () => {
  /**
   * landing.css and the homepage shell both import tokens.css, so its rule
   * ships in several chunks. A copy loaded after landing.css must not beat the
   * `.dark` block, or dark-mode text lands on light paper.
   */
  it("declare their light defaults with zero specificity", () => {
    const selectors = [
      ...css("./tokens.css").matchAll(/^([^\s/*][^{]*)\{/gmu),
    ].map((match) => match[1]?.trim());

    expect(selectors).toEqual([":where(:root)"]);
  });

  it("are overridden by the dark block in landing.css", () => {
    const landing = css("./landing.css");
    const dark = /^\.dark\s*\{([^}]*)\}/mu.exec(landing)?.[1];
    expect(dark).toBeDefined();

    expect(landing).toContain('@import "./tokens.css";');
    expect(dark).toMatch(/--paper:\s*rgb\(19 19 18\);/u);
  });
});

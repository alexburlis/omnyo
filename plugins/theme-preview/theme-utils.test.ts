import { describe, expect, it } from "vitest";

import { LatestRequest, contrastRatio } from "./theme-utils";
import {
  ALL_TOKENS,
  MONO,
  R_BLOCK,
  R_BUBBLE,
  RADIUS_LG,
  RADIUS_MD,
  SANS,
  space,
  v,
} from "./tokens";
import { COLOR_GROUPS } from "./taxonomy";

describe("contrastRatio", () => {
  it("composites translucent foregrounds over their comparison surface", () => {
    expect(contrastRatio("rgb(0, 0, 0)", "rgb(255, 255, 255)")).toBeCloseTo(
      21,
      5,
    );
    expect(
      contrastRatio("rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)"),
    ).toBeCloseTo(3.98, 2);
  });

  it("composites translucent surfaces over their rendered backdrop", () => {
    expect(
      contrastRatio("rgb(0, 0, 0)", "rgba(255, 255, 255, 0.5)", "rgb(0, 0, 0)"),
    ).toBeCloseTo(5.28, 2);
  });
});

describe("LatestRequest", () => {
  it("accepts only the newest request when responses arrive out of order", () => {
    const requests = new LatestRequest();
    const stale = requests.begin();
    const latest = requests.begin();
    expect(requests.isLatest(latest)).toBe(true);
    expect(requests.isLatest(stale)).toBe(false);
  });
});

describe("theme token helpers and taxonomy coverage", () => {
  it("formats CSS custom property references, spacing, and typography vars", () => {
    expect(v("accent")).toBe("var(--accent)");
    expect(v("accent", "#000")).toBe("var(--accent, #000)");
    expect(space(4)).toBe("calc(var(--spacing, 0.25rem) * 4)");
    expect(SANS).toContain("var(--font-sans");
    expect(MONO).toContain("var(--font-mono");
    expect(RADIUS_MD).toContain("var(--radius-md");
    expect(RADIUS_LG).toContain("var(--radius-lg");
    expect(R_BUBBLE).toBe(16);
    expect(R_BLOCK).toBe(10);
  });

  it("includes every taxonomy color token plus scale/typography tokens without duplicates", () => {
    const taxonomyTokens = COLOR_GROUPS.flatMap((group) => group.tokens);

    for (const token of taxonomyTokens) {
      expect(ALL_TOKENS).toContain(token);
    }

    expect(new Set(ALL_TOKENS).size).toBe(ALL_TOKENS.length);
  });

  it("handles space/slash rgba syntax, percentage channels, and unparsable colors", () => {
    expect(contrastRatio("rgb(100% 100% 100%)", "rgb(0 0 0)")).toBeCloseTo(
      21,
      5,
    );
    expect(
      contrastRatio("rgba(0, 0, 0, 50%)", "rgb(255, 255, 255)"),
    ).toBeCloseTo(3.98, 2);
    expect(contrastRatio("not-a-color", "rgb(0, 0, 0)")).toBeNull();
    expect(contrastRatio("rgb(0, 0, 0)", "invalid")).toBeNull();
    expect(
      contrastRatio("rgb(0, 0, 0)", "rgb(255, 255, 255)", "bad"),
    ).toBeNull();
    expect(contrastRatio("rgb(0, 0)", "rgb(255, 255, 255)")).toBeNull();
    expect(contrastRatio("rgb(1, 2, 3, 0.5, 9)", "rgb(0, 0, 0)")).toBeNull();
    expect(
      contrastRatio("rgba(255, 255, 255, 0)", "rgb(255, 255, 255)"),
    ).toBeCloseTo(1, 5);
    expect(
      contrastRatio("rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(0, 0, 0)"),
    ).toBeCloseTo(1, 5);
    expect(
      contrastRatio(
        "rgba(0, 0, 0, 1)",
        "rgba(0, 0, 0, 0)",
        "rgba(255, 255, 255, 0.5)",
      ),
    ).toBeCloseTo(21, 5);
    expect(v("surface-raised")).toBe("var(--surface-raised)");
    expect(space(0)).toBe("calc(var(--spacing, 0.25rem) * 0)");

    const req = new LatestRequest();
    const g1 = req.begin();
    const g2 = req.begin();
    const g3 = req.begin();

    expect(g1).toBe(1);
    expect(g2).toBe(2);
    expect(g3).toBe(3);
    expect(req.isLatest(g1)).toBe(false);
    expect(req.isLatest(g2)).toBe(false);
    expect(req.isLatest(g3)).toBe(true);
  });
});

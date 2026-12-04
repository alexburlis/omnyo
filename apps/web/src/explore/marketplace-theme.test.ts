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

const hex = (source: string, selector: string) => {
  const start = source.indexOf(`${selector} {`);
  const body = source.slice(start, source.indexOf("}", start));
  const value = /--brand:\s*#([0-9a-f]{6});/iu.exec(body)?.[1];

  if (!value) throw new Error(`${selector} declares no --brand`);

  return [0, 2, 4].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
};

const channels = (declaration: string) => {
  const match = /rgb\((\d+) (\d+) (\d+)\)/u.exec(declaration);

  if (!match) throw new Error(`${declaration} is not rgb()`);

  return match.slice(1, 4).map(Number);
};

const luminance = (rgb: number[]) => {
  const [r = 0, g = 0, b = 0] = rgb.map((value) => {
    const unit = value / 255;

    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: number[], b: number[]) => {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort(
    (x, y) => y - x,
  );

  return (high + 0.05) / (low + 0.05);
};

describe("text on the brand orange", () => {
  const ink = channels(/--mk-on-brand:\s*([^;]+);/u.exec(css)?.[1] ?? "");

  const tokens = readFileSync(
    new URL("../landing/tokens.css", import.meta.url),
    "utf8",
  );

  const landing = readFileSync(
    new URL("../landing/landing.css", import.meta.url),
    "utf8",
  );

  it.each([
    ["light", hex(tokens, ":where(:root)")],
    ["dark", hex(landing, "\n.dark")],
  ])("meets 4.5:1 in %s mode", (_mode, brand) => {
    expect(contrast(ink, brand)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ".mk .btn.mk-btn-brand",
    ".mk-kind-workflow",
    ".mk-chip-omnyo .mk-chip-mark",
    ".mk-chip-feature",
    ".mk-chip-feature .mk-chip-mark",
  ])("%s uses the dark ink", (selector) => {
    expect(block(selector)).toContain("color: var(--mk-on-brand);");
  });
});

import { describe, expect, it } from "vitest";
import { desktopDialogAccentCss } from "../src/desktop-dialog-accent.js";

describe("standalone dialog accent", () => {
  it("uses literal Multicolor colours in both appearances", () => {
    const css = desktopDialogAccentCss();

    for (const color of ["#23262d", "#fdfeff", "#606369", "#ffffff"])
      expect(css).toContain(color);
    expect(css).not.toContain("AccentColor");
  });
  it("uses the chosen accent in both appearances", () => {
    const css = desktopDialogAccentCss({
      accent: "#abcdef",
      selection: "#123456",
    });

    expect(css.match(/#abcdef/g)).toHaveLength(2);
  });
});

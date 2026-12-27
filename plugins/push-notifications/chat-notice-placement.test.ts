import { describe, expect, it } from "vitest";
import { placeChatNotices } from "./chat-notice-placement.js";

const shell = { left: 260, top: 0, width: 1600, height: 900 };

function column(left: number) {
  return { left, top: 48, width: 760, height: 852 };
}

function desktop(left: number | null) {
  return placeChatNotices({
    shell,
    column: left === null ? null : column(left),
    viewportTop: left === null ? null : 48,
    cardWidth: 312,
    compact: false,
  });
}

describe("placeChatNotices", () => {
  it("docks a persistent card beside the sidebar when the gap left of the column fits a card", () => {
    expect(desktop(680)).toEqual({
      mode: "docked",
      left: 280,
      top: 60,
      width: 312,
      compact: false,
    });
  });

  it("needs the card width plus a 20 px gutter on each side to dock", () => {
    expect(desktop(260 + 352).mode).toBe("docked");
    expect(desktop(260 + 351).mode).toBe("overlay");
  });

  it("overlays one card when it would cover the column", () => {
    expect(desktop(460)).toEqual({
      mode: "overlay",
      left: 276,
      top: 60,
      width: 312,
      compact: false,
    });
  });

  it("overlays one card below the top of the content shell when no column is on screen", () => {
    expect(desktop(null)).toEqual({
      mode: "overlay",
      left: 276,
      top: 12,
      width: 312,
      compact: false,
    });
  });

  it("centres one overlay card on compact screens even when the column leaves room", () => {
    expect(
      placeChatNotices({
        shell: { left: 0, top: 0, width: 390, height: 844 },
        column: { left: 360, top: 56, width: 30, height: 788 },
        viewportTop: 56,
        cardWidth: 312,
        compact: true,
      }),
    ).toEqual({ mode: "overlay", left: 39, top: 0, width: 312, compact: true });
  });

  it("narrows a compact card to the screen less its insets", () => {
    expect(
      placeChatNotices({
        shell: { left: 0, top: 0, width: 300, height: 640 },
        column: null,
        viewportTop: 56,
        cardWidth: 312,
        compact: true,
      }),
    ).toEqual({ mode: "overlay", left: 12, top: 0, width: 276, compact: true });
  });
});

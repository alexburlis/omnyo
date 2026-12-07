import { describe, expect, it } from "vitest";
import { historyRowSpacerHeight } from "./useHistoryRowWindow";

describe("deep history prepend", () => {
  it("never invents synthetic spacer heights for unmeasured offscreen rows", () => {
    const unseen = new Map<string, number | null>();
    expect(historyRowSpacerHeight("message", 0, unseen)).toBeNull();
    expect(historyRowSpacerHeight("message", 15, unseen)).toBeNull();
    expect(historyRowSpacerHeight("message", 36, unseen)).toBeNull();
    expect(historyRowSpacerHeight("message", 37, unseen)).toBeNull();
  });

  it("restores visible rows, keeps exact measured heights offscreen, and mounts live appends immediately", () => {
    expect(
      historyRowSpacerHeight("message", 15, new Map([["message", 187]])),
    ).toBe(187);
    expect(
      historyRowSpacerHeight("message", 15, new Map([["message", null]])),
    ).toBeNull();
    expect(
      historyRowSpacerHeight("message", 2, new Map([["message", 187]])),
    ).toBeNull();
    expect(historyRowSpacerHeight("message", 85, new Map())).toBeNull();
  });
});

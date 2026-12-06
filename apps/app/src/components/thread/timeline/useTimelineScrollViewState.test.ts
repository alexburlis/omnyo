import { describe, expect, it } from "vitest";
import { locationOwnsTimelineScroll } from "./useTimelineScrollViewState";

describe("locationOwnsTimelineScroll", () => {
  it("leaves plain chat entries to the saved position", () => {
    expect(locationOwnsTimelineScroll({ hash: "", state: null })).toBe(false);
    expect(locationOwnsTimelineScroll({ hash: "#", state: {} })).toBe(false);
  });

  it("yields to anchors, message links and search results", () => {
    expect(locationOwnsTimelineScroll({ hash: "#section", state: null })).toBe(
      true,
    );
    expect(locationOwnsTimelineScroll({ hash: "#m=12", state: null })).toBe(
      true,
    );
    expect(
      locationOwnsTimelineScroll({
        hash: "",
        state: { searchMessageSeq: 12, searchThreadId: "thr_a" },
      }),
    ).toBe(true);
  });
});

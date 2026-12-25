import { describe, expect, it } from "vitest";
import {
  COMPACT_SCROLL_TITLE_THRESHOLDS,
  INITIAL_COMPACT_SCROLL_TITLE_STATE,
  transitionCompactScrollTitle,
  type CompactScrollTitleScrollEvent,
  type CompactScrollTitleState,
} from "./compact-scroll-title-machine";

function scrollEvent(
  overrides: Partial<CompactScrollTitleScrollEvent> = {},
): CompactScrollTitleScrollEvent {
  return {
    type: "scroll",
    scrollTop: 500,
    prevScrollTop: 540,
    scrollHeight: 1600,
    prevScrollHeight: 1600,
    clientHeight: 600,
    prevClientHeight: 600,
    nowMs: 100,
    isAtBottom: false,
    isUserInitiated: true,
    isKeyboardOpen: false,
    ...overrides,
  };
}

describe("transitionCompactScrollTitle", () => {
  it("reveals on a fast upward flick exceeding distance and velocity thresholds", () => {
    const start = transitionCompactScrollTitle(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
      scrollEvent({ prevScrollTop: 540, scrollTop: 520, nowMs: 100 }),
    );

    expect(start.kind).toBe("hidden");

    const revealed = transitionCompactScrollTitle(
      start,
      scrollEvent({ prevScrollTop: 520, scrollTop: 495, nowMs: 130 }),
    );

    expect(revealed).toEqual({ kind: "visible", downAccumPx: 0 });
  });

  it("reveals on a slow sustained upward drag reaching the distance threshold", () => {
    let state: CompactScrollTitleState = INITIAL_COMPACT_SCROLL_TITLE_STATE;
    let top = 600;

    for (let step = 0; step < 10; step += 1) {
      const nextTop = top - 8;
      state = transitionCompactScrollTitle(
        state,
        scrollEvent({
          prevScrollTop: top,
          scrollTop: nextTop,
          nowMs: 100 + step * 100,
        }),
      );
      top = nextTop;
    }

    expect(state.kind).toBe("visible");
  });

  it("stays hidden for tiny micro-jitters under both thresholds", () => {
    const next = transitionCompactScrollTitle(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
      scrollEvent({ prevScrollTop: 500, scrollTop: 490, nowMs: 100 }),
    );

    expect(next.kind).toBe("hidden");
  });

  it("stays hidden when the viewport is too short to scroll meaningfully", () => {
    const next = transitionCompactScrollTitle(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
      scrollEvent({
        scrollHeight: 600 + COMPACT_SCROLL_TITLE_THRESHOLDS.minScrollablePx - 1,
        prevScrollHeight:
          600 + COMPACT_SCROLL_TITLE_THRESHOLDS.minScrollablePx - 1,
        clientHeight: 600,
        prevClientHeight: 600,
        prevScrollTop: 70,
        scrollTop: 0,
      }),
    );

    expect(next).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);
  });

  it("ignores iOS bottom rubber-band bounce oscillations", () => {
    const next = transitionCompactScrollTitle(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
      scrollEvent({
        scrollHeight: 1600,
        prevScrollHeight: 1600,
        clientHeight: 600,
        prevClientHeight: 600,
        prevScrollTop: 1040,
        scrollTop: 996,
      }),
    );

    expect(next.kind).toBe("hidden");
  });

  it("ignores top overscroll clamping to zero", () => {
    const next = transitionCompactScrollTitle(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
      scrollEvent({ prevScrollTop: -24, scrollTop: -6, nowMs: 100 }),
    );

    expect(next.kind).toBe("hidden");
  });

  it("dismisses when scrolling down past the dismiss threshold", () => {
    const visible: CompactScrollTitleState = {
      kind: "visible",
      downAccumPx: 0,
    };

    const wobble = transitionCompactScrollTitle(
      visible,
      scrollEvent({ prevScrollTop: 400, scrollTop: 410 }),
    );

    expect(wobble).toEqual({ kind: "visible", downAccumPx: 10 });

    const hidden = transitionCompactScrollTitle(
      wobble,
      scrollEvent({ prevScrollTop: 410, scrollTop: 422 }),
    );

    expect(hidden).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);
  });

  it("resets downward dismiss accumulator when reversing upward again", () => {
    const partial: CompactScrollTitleState = {
      kind: "visible",
      downAccumPx: 12,
    };

    const reversed = transitionCompactScrollTitle(
      partial,
      scrollEvent({ prevScrollTop: 420, scrollTop: 410 }),
    );

    expect(reversed).toEqual({ kind: "visible", downAccumPx: 0 });
  });

  it("ignores programmatic scrolls and layout/prepend height changes", () => {
    expect(
      transitionCompactScrollTitle(
        INITIAL_COMPACT_SCROLL_TITLE_STATE,
        scrollEvent({
          isUserInitiated: false,
          prevScrollTop: 600,
          scrollTop: 400,
        }),
      ),
    ).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);

    expect(
      transitionCompactScrollTitle(
        INITIAL_COMPACT_SCROLL_TITLE_STATE,
        scrollEvent({
          prevScrollHeight: 1400,
          scrollHeight: 1600,
          prevScrollTop: 600,
          scrollTop: 400,
        }),
      ),
    ).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);

    expect(
      transitionCompactScrollTitle(
        INITIAL_COMPACT_SCROLL_TITLE_STATE,
        scrollEvent({
          prevClientHeight: 700,
          clientHeight: 600,
          prevScrollTop: 600,
          scrollTop: 400,
        }),
      ),
    ).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);
  });

  it("hides immediately when at bottom, keyboard opens, or reset/hide fires", () => {
    const visible: CompactScrollTitleState = {
      kind: "visible",
      downAccumPx: 0,
    };

    expect(
      transitionCompactScrollTitle(visible, scrollEvent({ isAtBottom: true })),
    ).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);
    expect(
      transitionCompactScrollTitle(
        visible,
        scrollEvent({ isKeyboardOpen: true }),
      ),
    ).toEqual(INITIAL_COMPACT_SCROLL_TITLE_STATE);
    expect(transitionCompactScrollTitle(visible, { type: "reset" })).toEqual(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
    );
    expect(transitionCompactScrollTitle(visible, { type: "hide" })).toEqual(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
    );
  });

  it("does not trigger velocity from same-timestamp scroll events", () => {
    const step1 = transitionCompactScrollTitle(
      INITIAL_COMPACT_SCROLL_TITLE_STATE,
      scrollEvent({ prevScrollTop: 500, scrollTop: 480, nowMs: 200 }),
    );

    const step2 = transitionCompactScrollTitle(
      step1,
      scrollEvent({ prevScrollTop: 480, scrollTop: 460, nowMs: 200 }),
    );

    expect(step2.kind).toBe("hidden");
  });
});

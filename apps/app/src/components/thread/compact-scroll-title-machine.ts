export interface CompactScrollTitleSample {
  readonly scrollTop: number;
  readonly nowMs: number;
}

export type CompactScrollTitleState =
  | {
      readonly kind: "hidden";
      readonly upAccumPx: number;
      readonly downAccumPx: number;
      readonly samples: readonly CompactScrollTitleSample[];
    }
  | {
      readonly kind: "visible";
      readonly downAccumPx: number;
    };

export interface CompactScrollTitleScrollEvent {
  readonly type: "scroll";
  readonly scrollTop: number;
  readonly prevScrollTop: number;
  readonly scrollHeight: number;
  readonly prevScrollHeight: number;
  readonly clientHeight: number;
  readonly prevClientHeight: number;
  readonly nowMs: number;
  readonly isAtBottom: boolean;
  readonly isUserInitiated: boolean;
  readonly isKeyboardOpen: boolean;
}

export type CompactScrollTitleEvent =
  | CompactScrollTitleScrollEvent
  | { readonly type: "reset" }
  | { readonly type: "hide" };

export const COMPACT_SCROLL_TITLE_THRESHOLDS = {
  minScrollablePx: 80,
  bottomBounceZonePx: 8,
  velocityWindowMs: 120,
  flickVelocityPxPerMs: 0.45,
  flickMinDistancePx: 24,
  sustainedUpDistancePx: 72,
  dismissDownDistancePx: 18,
} as const;

export const INITIAL_COMPACT_SCROLL_TITLE_STATE: CompactScrollTitleState = {
  kind: "hidden",
  upAccumPx: 0,
  downAccumPx: 0,
  samples: [],
};

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;

  if (value > max) return max;

  return value;
}

export function transitionCompactScrollTitle(
  state: CompactScrollTitleState,
  event: CompactScrollTitleEvent,
): CompactScrollTitleState {
  if (event.type === "reset" || event.type === "hide") {
    return INITIAL_COMPACT_SCROLL_TITLE_STATE;
  }

  const {
    scrollTop,
    prevScrollTop,
    scrollHeight,
    prevScrollHeight,
    clientHeight,
    prevClientHeight,
    nowMs,
    isAtBottom,
    isUserInitiated,
    isKeyboardOpen,
  } = event;

  const maxScroll = Math.max(0, scrollHeight - clientHeight);

  if (
    isKeyboardOpen ||
    isAtBottom ||
    maxScroll < COMPACT_SCROLL_TITLE_THRESHOLDS.minScrollablePx
  ) {
    return INITIAL_COMPACT_SCROLL_TITLE_STATE;
  }

  const layoutChanged =
    scrollHeight !== prevScrollHeight || clientHeight !== prevClientHeight;

  if (!isUserInitiated || layoutChanged) {
    return state;
  }

  const clampedPrev = clamp(prevScrollTop, 0, maxScroll);
  const clampedNext = clamp(scrollTop, 0, maxScroll);

  const bounceEdge =
    maxScroll - COMPACT_SCROLL_TITLE_THRESHOLDS.bottomBounceZonePx;

  if (clampedPrev >= bounceEdge && clampedNext >= bounceEdge) {
    return state;
  }

  const delta = clampedNext - clampedPrev;

  if (delta === 0) {
    return state;
  }

  if (delta < 0) {
    const upDelta = -delta;

    if (state.kind === "visible") {
      return state.downAccumPx === 0
        ? state
        : { kind: "visible", downAccumPx: 0 };
    }

    const cutoff = nowMs - COMPACT_SCROLL_TITLE_THRESHOLDS.velocityWindowMs;
    const recent = state.samples.filter((sample) => sample.nowMs >= cutoff);

    const seed =
      recent.length === 0 ? [{ scrollTop: clampedPrev, nowMs }] : recent;

    const samples: readonly CompactScrollTitleSample[] = [
      ...seed,
      { scrollTop: clampedNext, nowMs },
    ];

    const upAccumPx = state.upAccumPx + upDelta;
    const oldest = samples[0]!;
    const elapsedMs = nowMs - oldest.nowMs;

    const velocity =
      elapsedMs > 0 ? (oldest.scrollTop - clampedNext) / elapsedMs : 0;

    const flicked =
      velocity >= COMPACT_SCROLL_TITLE_THRESHOLDS.flickVelocityPxPerMs &&
      upAccumPx >= COMPACT_SCROLL_TITLE_THRESHOLDS.flickMinDistancePx;

    const dragged =
      upAccumPx >= COMPACT_SCROLL_TITLE_THRESHOLDS.sustainedUpDistancePx;

    if (flicked || dragged) {
      return { kind: "visible", downAccumPx: 0 };
    }

    return {
      kind: "hidden",
      upAccumPx,
      downAccumPx: 0,
      samples,
    };
  }

  if (state.kind === "hidden") {
    return state.upAccumPx === 0 && state.samples.length === 0
      ? state
      : {
          kind: "hidden",
          upAccumPx: 0,
          downAccumPx: 0,
          samples: [],
        };
  }

  const downAccumPx = state.downAccumPx + delta;

  if (downAccumPx >= COMPACT_SCROLL_TITLE_THRESHOLDS.dismissDownDistancePx) {
    return INITIAL_COMPACT_SCROLL_TITLE_STATE;
  }

  return { kind: "visible", downAccumPx };
}

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import {
  STREAMING_WORD_ATTRIBUTE,
  STREAMING_WORD_LIMIT,
} from "@/components/ui/markdown-streaming-words";

const STREAMING_WORD_SELECTOR = `[${STREAMING_WORD_ATTRIBUTE}]`;

const STREAMING_WORD_FADE_MS = MOTION_DURATION_MS.base;

const STREAMING_WORD_STAGGER_MS = STREAMING_WORD_FADE_MS / STREAMING_WORD_LIMIT;

const STREAMING_WORD_START_OPACITY = 0.08;

interface StreamingReplyTailState {
  arrivals: Map<number, number>;
  frame: number | null;
  lastArrival: number;
  observed: boolean;
  tailKey: string | null;
  fading: { word: HTMLElement; arrival: number }[];
}

function streamingWordOpacity(age: number): number | null {
  if (age >= STREAMING_WORD_FADE_MS) return null;
  const progress = Math.max(0, age) / STREAMING_WORD_FADE_MS;
  const eased = 1 - (1 - progress) ** 3;

  return (
    STREAMING_WORD_START_OPACITY + (1 - STREAMING_WORD_START_OPACITY) * eased
  );
}

function paintStreamingWords(
  state: StreamingReplyTailState,
  now: number,
): boolean {
  let pending = 0;

  for (const item of state.fading) {
    const opacity = streamingWordOpacity(now - item.arrival);

    if (opacity === null) {
      item.word.style.removeProperty("opacity");
    } else {
      state.fading[pending++] = item;
      item.word.style.opacity = opacity.toFixed(3);
    }
  }

  state.fading.length = pending;

  return pending > 0;
}

function stopStreamingWordFrame(state: StreamingReplyTailState): void {
  if (state.frame === null) return;
  cancelAnimationFrame(state.frame);
  state.frame = null;
}

function scheduleStreamingWordFrame(state: StreamingReplyTailState): void {
  if (state.frame !== null) return;

  state.frame = requestAnimationFrame((now) => {
    state.frame = null;

    if (paintStreamingWords(state, now)) scheduleStreamingWordFrame(state);
  });
}

function observeStreamingWords(
  state: StreamingReplyTailState,
  container: HTMLElement,
  tailKey: string,
): void {
  if (state.tailKey !== tailKey) {
    state.arrivals.clear();
    state.lastArrival = Number.NEGATIVE_INFINITY;
    state.tailKey = tailKey;
  }

  state.fading.length = 0;

  const words = container.querySelectorAll<HTMLElement>(
    STREAMING_WORD_SELECTOR,
  );

  const hidden = typeof document !== "undefined" && document.hidden;
  const now = performance.now();
  const present = new Set<number>();

  for (const word of words) {
    const ordinal = Number(word.getAttribute(STREAMING_WORD_ATTRIBUTE));
    present.add(ordinal);

    let arrival = state.arrivals.get(ordinal);

    if (arrival === undefined) {
      arrival =
        state.observed && !hidden
          ? Math.min(
              now + STREAMING_WORD_FADE_MS / 4,
              Math.max(now, state.lastArrival + STREAMING_WORD_STAGGER_MS),
            )
          : Number.NEGATIVE_INFINITY;
      state.arrivals.set(ordinal, arrival);
      state.lastArrival = arrival;
    }

    state.fading.push({ word, arrival });
  }

  for (const ordinal of state.arrivals.keys()) {
    if (!present.has(ordinal)) state.arrivals.delete(ordinal);
  }

  state.observed = true;

  if (hidden) {
    paintStreamingWords(state, now);
    state.fading.length = 0;
    stopStreamingWordFrame(state);

    return;
  }

  if (paintStreamingWords(state, now)) {
    scheduleStreamingWordFrame(state);
  } else {
    stopStreamingWordFrame(state);
  }
}

function createStreamingReplyTailState(): StreamingReplyTailState {
  return {
    arrivals: new Map(),
    frame: null,
    lastArrival: Number.NEGATIVE_INFINITY,
    observed: false,
    tailKey: null,
    fading: [],
  };
}

function resetStreamingWords(state: StreamingReplyTailState): void {
  if (
    state.frame === null &&
    !state.observed &&
    state.arrivals.size === 0 &&
    state.tailKey === null &&
    state.fading.length === 0
  ) {
    return;
  }

  stopStreamingWordFrame(state);
  state.arrivals.clear();
  state.lastArrival = Number.NEGATIVE_INFINITY;
  state.observed = false;
  state.tailKey = null;
  state.fading.length = 0;
}

export function useStreamingReplyTail(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  tailKey: string,
  contentKey?: string,
): void {
  const [state] = useState(createStreamingReplyTailState);

  useLayoutEffect(() => {
    const container = containerRef.current;

    if (!enabled || container === null) {
      resetStreamingWords(state);

      return;
    }

    observeStreamingWords(state, container, tailKey);
  }, [containerRef, contentKey, enabled, state, tailKey]);

  useEffect(() => () => stopStreamingWordFrame(state), [state]);
}

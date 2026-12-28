import { useLayoutEffect, useState, type RefObject } from "react";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import {
  STREAMING_WORD_ATTRIBUTE,
  STREAMING_WORD_LIMIT,
} from "@/components/ui/markdown-streaming-words";

const STREAMING_WORD_SELECTOR = `[${STREAMING_WORD_ATTRIBUTE}]`;

const STREAMING_WORD_FADE_ATTRIBUTE = "data-streaming-word-fade";

const STREAMING_WORD_FADE_MS = MOTION_DURATION_MS.base;

const STREAMING_WORD_STAGGER_MS = STREAMING_WORD_FADE_MS / STREAMING_WORD_LIMIT;

const STREAMING_WORD_BURST_MIN_INTERVAL_MS = 48;

const STREAMING_WORD_BURST_MAX_WORDS = 8;

interface StreamingReplyTailState {
  arrivals: Map<number, number>;
  lastArrival: number;
  lastObserveAt: number;
  observed: boolean;
  tailKey: string | null;
}

function observeStreamingWords(
  state: StreamingReplyTailState,
  container: HTMLElement,
  tailKey: string,
): void {
  if (state.tailKey !== tailKey) {
    state.arrivals.clear();
    state.lastArrival = Number.NEGATIVE_INFINITY;
    state.lastObserveAt = Number.NEGATIVE_INFINITY;
    state.tailKey = tailKey;
  }

  const words = container.querySelectorAll<HTMLElement>(
    STREAMING_WORD_SELECTOR,
  );

  const inactive =
    typeof document !== "undefined" &&
    (document.hidden ||
      document.documentElement.dataset.windowFocused === "false");

  const now = performance.now();

  const rapidBurst =
    now - state.lastObserveAt < STREAMING_WORD_BURST_MIN_INTERVAL_MS;

  const present = new Set<number>();
  const unseen: { word: HTMLElement; ordinal: number }[] = [];

  for (const word of words) {
    const ordinal = Number(word.getAttribute(STREAMING_WORD_ATTRIBUTE));
    present.add(ordinal);

    if (state.arrivals.has(ordinal)) continue;
    unseen.push({ word, ordinal });
  }

  const animate =
    state.observed &&
    !inactive &&
    !rapidBurst &&
    unseen.length <= STREAMING_WORD_BURST_MAX_WORDS;

  for (const { word, ordinal } of unseen) {
    const arrival = animate
      ? Math.min(
          now + STREAMING_WORD_FADE_MS / 4,
          Math.max(now, state.lastArrival + STREAMING_WORD_STAGGER_MS),
        )
      : Number.NEGATIVE_INFINITY;

    state.arrivals.set(ordinal, arrival);
    state.lastArrival = arrival;

    if (arrival !== Number.NEGATIVE_INFINITY) {
      const delayMs = Math.max(0, arrival - now);
      word.style.animationDelay = `${delayMs.toFixed(1)}ms`;
      word.setAttribute(STREAMING_WORD_FADE_ATTRIBUTE, "");
    }
  }

  for (const ordinal of state.arrivals.keys()) {
    if (!present.has(ordinal)) state.arrivals.delete(ordinal);
  }

  state.lastObserveAt = now;
  state.observed = true;
}

function createStreamingReplyTailState(): StreamingReplyTailState {
  return {
    arrivals: new Map(),
    lastArrival: Number.NEGATIVE_INFINITY,
    lastObserveAt: Number.NEGATIVE_INFINITY,
    observed: false,
    tailKey: null,
  };
}

function resetStreamingWords(state: StreamingReplyTailState): void {
  if (!state.observed && state.arrivals.size === 0 && state.tailKey === null) {
    return;
  }

  state.arrivals.clear();
  state.lastArrival = Number.NEGATIVE_INFINITY;
  state.lastObserveAt = Number.NEGATIVE_INFINITY;
  state.observed = false;
  state.tailKey = null;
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
}

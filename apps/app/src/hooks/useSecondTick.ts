import { useSyncExternalStore } from "react";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";

const FAST_TICK_MS = 1_000;

const SLOW_TICK_MS = 5_000;

const SLOW_AFTER_MS = 60_000;

const listeners = new Set<() => void>();

let lastTickMs = 0;

let activeSinceMs = 0;

let timerId: ReturnType<typeof setTimeout> | null = null;

let unsubscribeVisibility: (() => void) | null = null;

let focusObserver: MutationObserver | null = null;

function currentIntervalMs(): number {
  if (
    typeof document !== "undefined" &&
    document.documentElement.dataset.windowFocused === "false"
  ) {
    return SLOW_TICK_MS;
  }

  if (activeSinceMs > 0 && Date.now() - activeSinceMs >= SLOW_AFTER_MS) {
    return SLOW_TICK_MS;
  }

  return FAST_TICK_MS;
}

function stopTimer(): void {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

function scheduleNextTick(): void {
  stopTimer();

  if (listeners.size === 0 || !isDocumentVisible()) return;

  timerId = setTimeout(() => {
    timerId = null;
    tick();
    scheduleNextTick();
  }, currentIntervalMs());
}

function tick(): void {
  lastTickMs = Date.now();

  for (const listener of listeners) listener();
}

function handleVisibilityChange(): void {
  if (!isDocumentVisible()) {
    stopTimer();

    return;
  }

  if (listeners.size > 0 && timerId === null) {
    tick();
    scheduleNextTick();
  }
}

function subscribe(listener: () => void): () => void {
  const first = listeners.size === 0;
  listeners.add(listener);

  if (first) {
    const now = Date.now();
    lastTickMs = now;
    activeSinceMs = now;
    unsubscribeVisibility = subscribeToDocumentVisibility(
      handleVisibilityChange,
    );

    if (
      typeof document !== "undefined" &&
      typeof MutationObserver !== "undefined"
    ) {
      focusObserver = new MutationObserver(() => {
        if (listeners.size > 0 && isDocumentVisible()) scheduleNextTick();
      });
      focusObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-window-focused"],
      });
    }

    scheduleNextTick();
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) {
      stopTimer();
      activeSinceMs = 0;
      unsubscribeVisibility?.();
      unsubscribeVisibility = null;
      focusObserver?.disconnect();
      focusObserver = null;
    }
  };
}

function getSnapshot(): number {
  if (lastTickMs === 0) lastTickMs = Date.now();

  return lastTickMs;
}

const skipTicks = () => () => {};

export function useSecondTick(enabled = true): number {
  return useSyncExternalStore(
    enabled ? subscribe : skipTicks,
    getSnapshot,
    getSnapshot,
  );
}

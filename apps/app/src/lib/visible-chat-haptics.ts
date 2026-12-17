import { atom, useStore } from "jotai";
import { useCallback } from "react";
import { shellHaptic } from "@/lib/native-shell/native-shell";

export const visibleChatIdsAtom = atom<readonly string[]>([]);

const TOUCH_TAP_CLICK_HANDOFF_MS = 500;

const SAME_TICK_TAP_MAX_AGE_MS = 16;

type PendingTouchTapHaptic = {
  at: number;
  consumedByClose: boolean;
  consumedByChatOpen: boolean;
};

let pendingTouchTapHaptic: PendingTouchTapHaptic | null = null;

let sameTickTapHapticAt: number | null = null;

function consumeTouchTapHaptic(consumer: "close" | "chatOpen"): boolean {
  if (pendingTouchTapHaptic === null) {
    return false;
  }

  if (
    performance.now() - pendingTouchTapHaptic.at >=
    TOUCH_TAP_CLICK_HANDOFF_MS
  ) {
    pendingTouchTapHaptic = null;

    return false;
  }

  if (consumer === "close") {
    if (pendingTouchTapHaptic.consumedByClose) {
      return false;
    }

    pendingTouchTapHaptic.consumedByClose = true;

    return true;
  }

  if (pendingTouchTapHaptic.consumedByChatOpen) {
    return false;
  }

  pendingTouchTapHaptic.consumedByChatOpen = true;

  return true;
}

function hasSameTickTapHaptic(): boolean {
  if (sameTickTapHapticAt === null) {
    return false;
  }

  if (performance.now() - sameTickTapHapticAt >= SAME_TICK_TAP_MAX_AGE_MS) {
    sameTickTapHapticAt = null;

    return false;
  }

  return true;
}

function armSameTickTapHaptic() {
  sameTickTapHapticAt = performance.now();

  void Promise.resolve().then(() => {
    sameTickTapHapticAt = null;
  });

  if (typeof queueMicrotask === "function") {
    queueMicrotask(() => {
      sameTickTapHapticAt = null;
    });
  }
}

/**
 * Fires light tap feedback immediately on `touchend` before iOS WebKit
 * synthesizes `click`, while deduplicating the follow-up `click` consumers.
 */
export function playInstantTouchTapHaptic(): void {
  pendingTouchTapHaptic = {
    at: performance.now(),
    consumedByClose: false,
    consumedByChatOpen: false,
  };

  shellHaptic("impact-light");
}

/**
 * Plays a light tap haptic for sidebar toggle/close actions unless an instant
 * touch-end haptic or same-turn chat-open haptic already fired for this tap.
 */
export function playSidebarTapHaptic(): void {
  if (consumeTouchTapHaptic("close") || hasSameTickTapHaptic()) {
    return;
  }

  armSameTickTapHaptic();
  shellHaptic("impact-light");
}

export function clearPendingTouchTapHaptic(): void {
  pendingTouchTapHaptic = null;
}

export function resetTapHapticStateForTest(): void {
  pendingTouchTapHaptic = null;
  sameTickTapHapticAt = null;
}

export function useChatOpenHaptic(): (threadId: string) => void {
  const store = useStore();

  return useCallback(
    (threadId) => {
      if (consumeTouchTapHaptic("chatOpen") || hasSameTickTapHaptic()) {
        return;
      }

      if (!store.get(visibleChatIdsAtom).includes(threadId)) {
        armSameTickTapHaptic();
        shellHaptic("impact-light");
      }
    },
    [store],
  );
}

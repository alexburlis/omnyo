import { useSyncExternalStore } from "react";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";

export const USER_ACTIVITY_WINDOW_MS = 15_000;

const listeners = new Set<() => void>();

let motionFrame: { handle: number; requestedAt: number } | undefined;

function setSlowFrames(slow: boolean) {
  const root = document.documentElement;

  if (root.hasAttribute("data-slow-frames") === slow) return;

  if (
    document.querySelector(
      '[data-state="closed"]:is([role="menu"],[role="dialog"],[role="listbox"],.omnyo-spotlight-backdrop)',
    )
  )
    return;
  root.toggleAttribute("data-slow-frames", slow);
}

function sampleInteractionFrames(): void {
  if (typeof window.requestAnimationFrame !== "function") return;

  const start = performance.now();
  const threshold = MOTION_DURATION_MS.dismiss / 2;

  if (motionFrame !== undefined) {
    if (start - motionFrame.requestedAt >= threshold) setSlowFrames(true);

    return;
  }

  const handle = window.requestAnimationFrame((first) => {
    const requestedAt = performance.now();
    const delayed = requestedAt - start >= threshold;

    if (delayed) setSlowFrames(true);

    motionFrame = {
      requestedAt,
      handle: window.requestAnimationFrame((second) => {
        motionFrame = undefined;
        const elapsed = performance.now() - requestedAt;
        setSlowFrames(
          delayed || Math.max(second - first, elapsed) >= threshold,
        );
      }),
    };
  });

  motionFrame = { handle, requestedAt: start };
}

type UserActivityState =
  | { kind: "idle" }
  | {
      kind: "active";
      lastInputAt: number;
      idleTimer: ReturnType<typeof setTimeout>;
    };

let activityState: UserActivityState = { kind: "idle" };

function transitionActivity(next: UserActivityState): void {
  const wasActive = activityState.kind === "active";
  const isActive = next.kind === "active";
  activityState = next;

  if (wasActive === isActive) return;

  for (const listener of listeners) {
    listener();
  }
}

function checkIdle(): void {
  if (activityState.kind !== "active") return;

  const remaining =
    activityState.lastInputAt + USER_ACTIVITY_WINDOW_MS - Date.now();

  if (remaining > 0) {
    const idleTimer = setTimeout(checkIdle, remaining);
    activityState = { ...activityState, idleTimer };

    return;
  }

  becomeIdle();
}

function becomeIdle(): void {
  if (activityState.kind === "active") {
    clearTimeout(activityState.idleTimer);
  }

  if (motionFrame !== undefined)
    window.cancelAnimationFrame(motionFrame.handle);
  motionFrame = undefined;
  document.documentElement.removeAttribute("data-slow-frames");
  transitionActivity({ kind: "idle" });
}

function recordInput(event?: Event): void {
  if (document.visibilityState !== "visible") return;

  if (event) sampleInteractionFrames();
  const now = Date.now();

  if (activityState.kind === "active") {
    activityState = { ...activityState, lastInputAt: now };

    return;
  }

  transitionActivity({
    kind: "active",
    lastInputAt: now,
    idleTimer: setTimeout(checkIdle, USER_ACTIVITY_WINDOW_MS),
  });
}

function recordFocusedInput(): void {
  if (document.hasFocus()) recordInput();
}

function recordPointerMove(event: PointerEvent): void {
  if (event.movementX === 0 && event.movementY === 0) return;
  recordFocusedInput();
}

function handleBlur(): void {
  setTimeout(() => {
    if (!document.hasFocus()) becomeIdle();
  }, 0);
}

function handleVisibilityChange(): void {
  if (document.visibilityState !== "visible") becomeIdle();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  const options = { capture: true, passive: true };
  window.addEventListener("keydown", recordInput, options);
  window.addEventListener("beforeinput", recordInput, options);
  window.addEventListener("pointerdown", recordInput, options);
  window.addEventListener("touchstart", recordInput, options);
  window.addEventListener("wheel", recordFocusedInput, options);
  window.addEventListener("pointermove", recordPointerMove, options);
  window.addEventListener("blur", handleBlur);
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

function subscribeToUserActivity(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function isUserActive(): boolean {
  return activityState.kind === "active";
}

const inactive = () => false;

export function useUserActive(enabled = true): boolean {
  return useSyncExternalStore(
    subscribeToUserActivity,
    enabled ? isUserActive : inactive,
    inactive,
  );
}

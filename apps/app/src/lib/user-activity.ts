import { useSyncExternalStore } from "react";

export const USER_ACTIVITY_WINDOW_MS = 15_000;

const listeners = new Set<() => void>();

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

  transitionActivity({ kind: "idle" });
}

function recordInput(): void {
  if (document.visibilityState !== "visible") return;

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

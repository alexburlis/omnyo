import { useSyncExternalStore } from "react";

export const STARTUP_SETTLE_CAP_MS = 3_000;

export const STARTUP_IDLE_TIMEOUT_MS = 1_000;

type StartupSettleState =
  | {
      kind: "waiting";
      idleRequested: boolean;
      capTimer: ReturnType<typeof setTimeout> | null;
    }
  | { kind: "settled" };

let settleState: StartupSettleState = {
  kind: "waiting",
  idleRequested: false,
  capTimer: null,
};

const listeners = new Set<() => void>();

function settle(): void {
  if (settleState.kind === "settled") return;

  if (settleState.capTimer !== null) clearTimeout(settleState.capTimer);
  settleState = { kind: "settled" };

  for (const listener of [...listeners]) listener();
}

export function markStartupChatRendered(): void {
  if (settleState.kind === "settled" || settleState.idleRequested) return;
  settleState = { ...settleState, idleRequested: true };

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(settle, { timeout: STARTUP_IDLE_TIMEOUT_MS });

    return;
  }

  setTimeout(settle, 0);
}

export function isStartupSettled(): boolean {
  return settleState.kind === "settled";
}

export function subscribeStartupSettled(listener: () => void): () => void {
  if (settleState.kind === "waiting" && settleState.capTimer === null) {
    settleState = {
      ...settleState,
      capTimer: setTimeout(settle, STARTUP_SETTLE_CAP_MS),
    };
  }

  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useStartupSettled(): boolean {
  return useSyncExternalStore(
    subscribeStartupSettled,
    isStartupSettled,
    isStartupSettled,
  );
}

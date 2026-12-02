export interface FrameScheduler {
  requestAnimationFrame: (callback: () => void) => number;
  cancelAnimationFrame: (handle: number) => void;
  setTimeout: (
    callback: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

const DEFERRED_REALIZATION_FRAMES = 2;

const DEFERRED_REALIZATION_TIMEOUT_MS = 120;

export function scheduleDeferredRealization(
  realize: () => void,
  scheduler: FrameScheduler,
): () => void {
  type RealizationState =
    | {
        kind: "pending";
        frameHandle: number | null;
        timeoutHandle: ReturnType<typeof setTimeout>;
        remaining: number;
      }
    | { kind: "settled" };

  const cancelPending = (
    pending: Extract<RealizationState, { kind: "pending" }>,
  ) => {
    if (pending.frameHandle !== null) {
      scheduler.cancelAnimationFrame(pending.frameHandle);
    }

    scheduler.clearTimeout(pending.timeoutHandle);
  };

  const finish = () => {
    if (state.kind !== "pending") return;
    const pending = state;
    state = { kind: "settled" };
    cancelPending(pending);
    realize();
  };

  const tick = () => {
    if (state.kind !== "pending") return;
    const remaining = state.remaining - 1;

    if (remaining <= 0) {
      finish();

      return;
    }

    state = {
      ...state,
      remaining,
      frameHandle: scheduler.requestAnimationFrame(tick),
    };
  };

  let state: RealizationState = {
    kind: "pending",
    frameHandle: null,
    timeoutHandle: scheduler.setTimeout(
      finish,
      DEFERRED_REALIZATION_TIMEOUT_MS,
    ),
    remaining: DEFERRED_REALIZATION_FRAMES,
  };

  state = {
    ...state,
    frameHandle: scheduler.requestAnimationFrame(tick),
  };

  return () => {
    if (state.kind !== "pending") return;
    const pending = state;
    state = { kind: "settled" };
    cancelPending(pending);
  };
}

interface PluginFrontendBootScheduleDeps {
  whenRoutePainted: () => Promise<void>;
  requestIdle: (callback: () => void) => () => void;
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  timeoutMs: number;
}

export const PLUGIN_FRONTEND_BOOT_TIMEOUT_MS = 1_500;

type BootScheduleState =
  | { kind: "waiting-paint"; timeoutId: number }
  | { kind: "waiting-idle"; timeoutId: number; cancelIdle: () => void }
  | { kind: "settled" };

export function scheduleDeferredPluginFrontendBoot(
  boot: () => void,
  deps: PluginFrontendBootScheduleDeps,
): () => void {
  const clearScheduled = () => {
    if (state.kind === "settled") return;
    deps.clearTimeout(state.timeoutId);

    if (state.kind === "waiting-idle") {
      state.cancelIdle();
    }

    state = { kind: "settled" };
  };

  const fire = () => {
    if (state.kind === "settled") return;
    clearScheduled();
    boot();
  };

  let state: BootScheduleState = {
    kind: "waiting-paint",
    timeoutId: deps.setTimeout(fire, deps.timeoutMs),
  };

  void deps.whenRoutePainted().then(() => {
    if (state.kind !== "waiting-paint") return;
    state = {
      kind: "waiting-idle",
      timeoutId: state.timeoutId,
      cancelIdle: deps.requestIdle(fire),
    };
  });

  return clearScheduled;
}

export function requestBrowserIdle(callback: () => void): () => void {
  if (
    typeof window.requestIdleCallback === "function" &&
    typeof window.cancelIdleCallback === "function"
  ) {
    const id = window.requestIdleCallback(callback, { timeout: 1_000 });

    return () => window.cancelIdleCallback(id);
  }

  let frame = window.requestAnimationFrame(() => {
    frame = window.requestAnimationFrame(callback);
  });

  return () => window.cancelAnimationFrame(frame);
}

export const ESBUILD_IDLE_STOP_MS = 10_000;

export type EsbuildModule = typeof import("esbuild");

export interface EsbuildStoppable {
  stop?: () => Promise<void> | void;
}

interface EsbuildServiceState {
  inFlight: number;
  timer: ReturnType<typeof setTimeout> | null;
  stopping: Promise<void> | null;
  loading: Promise<EsbuildModule & EsbuildStoppable> | null;
  module: (EsbuildModule & EsbuildStoppable) | null;
}

const services = new Map<string, EsbuildServiceState>();

function getServiceState(esbuildUrl: string): EsbuildServiceState {
  let state = services.get(esbuildUrl);

  if (state === undefined) {
    state = {
      inFlight: 0,
      timer: null,
      stopping: null,
      loading: null,
      module: null,
    };
    services.set(esbuildUrl, state);
  }

  return state;
}

export async function withEsbuildService<T>(
  esbuildUrl: string,
  work: (esbuild: EsbuildModule) => Promise<T>,
  options?: {
    idleStopMs?: number;
    loadModule?: (url: string) => Promise<EsbuildStoppable>;
  },
): Promise<T> {
  const state = getServiceState(esbuildUrl);

  if (state.timer !== null) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  while (state.stopping !== null) {
    await state.stopping;

    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  state.inFlight += 1;

  try {
    if (state.module === null) {
      state.loading ??= (
        options?.loadModule
          ? options.loadModule(esbuildUrl)
          : (import(esbuildUrl) as Promise<EsbuildModule>)
      )
        .then((loaded) => {
          state.module = loaded as EsbuildModule & EsbuildStoppable;

          return state.module;
        })
        .finally(() => {
          state.loading = null;
        });

      await state.loading;
    }

    return await work(state.module!);
  } finally {
    state.inFlight -= 1;

    if (state.inFlight === 0 && state.module !== null) {
      const idleStopMs = options?.idleStopMs ?? ESBUILD_IDLE_STOP_MS;
      state.timer = setTimeout(() => {
        state.timer = null;

        if (state.inFlight > 0 || state.module === null) return;

        const stop = state.module.stop;

        if (typeof stop !== "function") return;

        state.stopping = Promise.resolve(stop())
          .catch(() => undefined)
          .finally(() => {
            state.stopping = null;
          });
      }, idleStopMs);
      state.timer.unref?.();
    }
  }
}

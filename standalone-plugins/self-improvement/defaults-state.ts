import type { Config, Target } from "./contract";

export function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type DefaultsState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded"; config: Config | null; targets: Target[]; warning?: string }
  | { kind: "failed"; error: string };

export type DefaultsEvent =
  | { type: "DEACTIVATE" }
  | { type: "LOAD" }
  | { type: "LOAD_OK"; config: Config | null; targets: Target[]; warning?: string }
  | { type: "LOAD_ERR"; error: string };

export function initialDefaultsState(active: boolean): DefaultsState {
  return active ? { kind: "loading" } : { kind: "idle" };
}

export function transitionDefaults(state: DefaultsState, event: DefaultsEvent): DefaultsState {
  switch (event.type) {
    case "DEACTIVATE":
      return state.kind === "idle" ? state : { kind: "idle" };
    case "LOAD":
      return state.kind === "loading" ? state : { kind: "loading" };
    case "LOAD_OK":
      switch (state.kind) {
        case "loading":
          return event.warning
            ? {
                kind: "loaded",
                config: event.config,
                targets: event.targets,
                warning: event.warning,
              }
            : { kind: "loaded", config: event.config, targets: event.targets };
        case "idle":
        case "loaded":
        case "failed":
          return state;
        default:
          return assertNever(state);
      }

    case "LOAD_ERR":
      switch (state.kind) {
        case "loading":
          return { kind: "failed", error: event.error };
        case "idle":
        case "loaded":
        case "failed":
          return state;
        default:
          return assertNever(state);
      }

    default:
      return assertNever(event);
  }
}

export async function loadDefaults(
  fetchConfig: () => Promise<Config | null>,
  fetchTargets: () => Promise<Target[]>,
  isCurrent: () => boolean,
  dispatch: (event: DefaultsEvent) => void,
): Promise<void> {
  dispatch({ type: "LOAD" });

  const [config, targets] = await Promise.allSettled([fetchConfig(), fetchTargets()]);

  if (!isCurrent()) return;

  if (targets.status === "rejected") {
    dispatch({ type: "LOAD_ERR", error: "Couldn’t load chat folders." });
  } else if (config.status === "rejected") {
    dispatch({
      type: "LOAD_OK",
      config: null,
      targets: targets.value,
      warning: "Saved defaults unavailable.",
    });
  } else {
    dispatch({ type: "LOAD_OK", config: config.value, targets: targets.value });
  }
}

export type SaveStatus =
  | { kind: "idle" }
  | { kind: "saving"; requestId: number }
  | { kind: "saved" }
  | { kind: "failed"; message: string };

export type FormState = {
  config: Config;
  status: SaveStatus;
};

export type FormEvent =
  | { type: "EDIT"; config: Config }
  | { type: "SUBMIT"; requestId: number }
  | { type: "SAVE_OK"; requestId: number }
  | { type: "SAVE_ERR"; requestId: number; message: string };

export function initialFormState(config: Config): FormState {
  return { config, status: { kind: "idle" } };
}

export function transitionForm(state: FormState, event: FormEvent): FormState {
  switch (event.type) {
    case "EDIT":
      return { config: event.config, status: { kind: "idle" } };
    case "SUBMIT":
      switch (state.status.kind) {
        case "idle":
        case "saved":
        case "failed":
          return state.config.model === ""
            ? state
            : { config: state.config, status: { kind: "saving", requestId: event.requestId } };
        case "saving":
          return state;
        default:
          return assertNever(state.status);
      }

    case "SAVE_OK":
      switch (state.status.kind) {
        case "saving":
          return state.status.requestId === event.requestId
            ? { config: state.config, status: { kind: "saved" } }
            : state;
        case "idle":
        case "saved":
        case "failed":
          return state;
        default:
          return assertNever(state.status);
      }

    case "SAVE_ERR":
      switch (state.status.kind) {
        case "saving":
          return state.status.requestId === event.requestId
            ? { config: state.config, status: { kind: "failed", message: event.message } }
            : state;
        case "idle":
        case "saved":
        case "failed":
          return state;
        default:
          return assertNever(state.status);
      }

    default:
      return assertNever(event);
  }
}

export async function submitDefaultsForm(
  save: (config: Config) => Promise<Config>,
  config: Config,
  requestId: number,
  isMounted: () => boolean,
  dispatch: (event: FormEvent) => void,
): Promise<void> {
  dispatch({ type: "SUBMIT", requestId });

  try {
    await save(config);

    if (isMounted()) dispatch({ type: "SAVE_OK", requestId });
  } catch {
    if (isMounted())
      dispatch({
        type: "SAVE_ERR",
        requestId,
        message: "Could not save defaults. Try again.",
      });
  }
}

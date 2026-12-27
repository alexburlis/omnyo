import type { PlanDefaults, Selection } from "./plan-contract.ts";

export function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type PlanMode = PlanDefaults["kind"];

export type SettingsSaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; message: string }
  | { kind: "save-error"; message: string };

export type SettingsState =
  | { kind: "loading" }
  | { kind: "load-error"; message: string }
  | {
      kind: "ready";
      mode: PlanMode;
      selection: Selection;
      save: SettingsSaveState;
    };

export type SettingsAction =
  | { kind: "loaded"; defaults: PlanDefaults }
  | { kind: "load-failed"; message: string }
  | { kind: "set-mode"; mode: PlanMode }
  | { kind: "set-selection"; selection: Selection }
  | { kind: "save-start" }
  | { kind: "save-succeeded"; defaults: PlanDefaults; message: string }
  | { kind: "save-failed"; message: string };

export const INITIAL_SELECTION: Selection = {
  providerId: "",
  model: "",
  reasoningLevel: "ultra",
  serviceTier: "default",
};

export function reduceSettingsState(state: SettingsState, action: SettingsAction): SettingsState {
  switch (action.kind) {
    case "loaded":
      return {
        kind: "ready",
        mode: action.defaults.kind,
        selection: action.defaults.kind === "fixed" ? action.defaults.selection : INITIAL_SELECTION,
        save: { kind: "idle" },
      };
    case "load-failed":
      return state.kind === "loading"
        ? { kind: "load-error", message: action.message }
        : state;
    case "set-mode":
      if (state.kind !== "ready" || state.save.kind === "saving") return state;

      return { ...state, mode: action.mode };
    case "set-selection":
      if (state.kind !== "ready" || state.save.kind === "saving") return state;

      return { ...state, selection: action.selection };
    case "save-start":
      if (state.kind !== "ready" || state.save.kind === "saving") return state;

      return { ...state, save: { kind: "saving" } };
    case "save-succeeded":
      if (state.kind !== "ready") return state;

      return {
        kind: "ready",
        mode: action.defaults.kind,
        selection: action.defaults.kind === "fixed" ? action.defaults.selection : state.selection,
        save: { kind: "saved", message: action.message },
      };
    case "save-failed":
      if (state.kind !== "ready") return state;

      return { ...state, save: { kind: "save-error", message: action.message } };
    default:
      return assertNever(action);
  }
}

export async function executeSavePlanDefaults(params: {
  stateRef: { current: SettingsState };
  mountedRef: { current: boolean };
  dispatch: (action: SettingsAction) => void;
  save: (defaults: PlanDefaults) => Promise<PlanDefaults>;
}): Promise<void> {
  const current = params.stateRef.current;

  if (current.kind !== "ready" || current.save.kind === "saving") return;

  const payload: PlanDefaults =
    current.mode === "fixed"
      ? { kind: "fixed", selection: current.selection }
      : { kind: "current-chat-ultra" };

  const startAction: SettingsAction = { kind: "save-start" };
  params.stateRef.current = reduceSettingsState(params.stateRef.current, startAction);

  if (params.mountedRef.current) params.dispatch(startAction);

  try {
    const saved = await params.save(payload);

    if (!params.mountedRef.current) return;

    const succeedAction: SettingsAction = {
      kind: "save-succeeded",
      defaults: saved,
      message: "Plan execution defaults saved.",
    };

    params.stateRef.current = reduceSettingsState(params.stateRef.current, succeedAction);
    params.dispatch(succeedAction);
  } catch {
    if (!params.mountedRef.current) return;

    const failAction: SettingsAction = {
      kind: "save-failed",
      message: "Could not save defaults. Choose an available model and try again.",
    };

    params.stateRef.current = reduceSettingsState(params.stateRef.current, failAction);
    params.dispatch(failAction);
  }
}

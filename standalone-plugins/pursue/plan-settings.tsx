import { useEffect, useReducer, useRef } from "react";
import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { planRpcContract } from "./plan-contract";
import {
  executeSavePlanDefaults,
  reduceSettingsState,
  type SettingsAction,
  type SettingsState,
} from "./plan-settings-state.ts";
import { Button } from "@omnyo/shared-ui/button";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function PlanSettings() {
  const rpc = useRpc<typeof planRpcContract>();
  const [state, dispatch] = useReducer(reduceSettingsState, { kind: "loading" });
  const stateRef = useRef<SettingsState>(state);
  const mountedRef = useRef(true);

  const dispatchSynced = (action: SettingsAction) => {
    stateRef.current = reduceSettingsState(stateRef.current, action);

    if (mountedRef.current) dispatch(action);
  };

  useEffect(() => {
    mountedRef.current = true;

    void rpc
      .call("pursue_plan_defaults", null)
      .then((value) => {
        if (!mountedRef.current) return;
        dispatchSynced({ kind: "loaded", defaults: value });
      })
      .catch(() => {
        if (!mountedRef.current) return;
        dispatchSynced({
          kind: "load-failed",
          message: "Could not load plan execution defaults.",
        });
      });

    return () => {
      mountedRef.current = false;
    };
  }, [rpc]);

  switch (state.kind) {
    case "loading":
      return <p role="status">Loading plan execution defaults…</p>;
    case "load-error":
      return <p role="status">{state.message}</p>;
    case "ready": {
      const saving = state.save.kind === "saving";

      return (
        <form
          className="flex max-w-xl flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void executeSavePlanDefaults({
              stateRef,
              mountedRef,
              dispatch,
              save: (defaults) => rpc.call("pursue_plan_save_defaults", defaults),
            });
          }}
        >
          <p className="text-sm text-muted-foreground">
            Execute opens a dedicated run in the plan’s workspace.
          </p>
          <label className="flex flex-col gap-2 text-sm">
            Default execution model
            <select
              aria-label="Default execution model"
              className="rounded-md border border-input bg-background p-2"
              value={state.mode}
              disabled={saving}
              onChange={(event) =>
                dispatchSynced({
                  kind: "set-mode",
                  mode: event.target.value === "fixed" ? "fixed" : "current-chat-ultra",
                })
              }
            >
              <option value="current-chat-ultra">Current chat model · Ultra when supported</option>
              <option value="fixed">Choose a default model</option>
            </select>
          </label>
          {state.mode === "fixed" ? (
            <ProviderModelPicker
              value={state.selection}
              onChange={(selection) => dispatchSynced({ kind: "set-selection", selection })}
              disabled={saving}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Uses the highest supported reasoning level when Ultra is unavailable, at standard
              speed.
            </p>
          )}
          <Button
            type="submit"
            disabled={
              saving ||
              (state.mode === "fixed" && (!state.selection.providerId || !state.selection.model))
            }
          >
            {saving ? "Saving…" : "Save plan defaults"}
          </Button>
          {state.save.kind === "saved" || state.save.kind === "save-error" ? (
            <p role="status" className="text-sm">
              {state.save.message}
            </p>
          ) : null}
        </form>
      );
    }

    default:
      return assertNever(state);
  }
}

import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import {
  type profileContract,
  type ProfileList,
  type ProfileCommand,
  type ProfileReceipt,
  type ProfileResult,
} from "./src/bot-profile-contract.js";

export function isBotSignal(payload: unknown) {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "kind" in payload &&
    (payload.kind === "bot-profiles-changed" ||
      payload.kind === "automations-changed" ||
      payload.kind === "automation-runs-changed")
  );
}

export function useBotProfiles(projectId: string | null) {
  const rpc = useRpc<typeof profileContract>();

  const [state, setState] = useState<{
    scope: string | null;
    data: ProfileList | null;
    error: string | null;
  }>();

  const seq = useRef(0);

  const load = useCallback(() => {
    const id = ++seq.current;
    void rpc
      .call("bot_profiles_list", { projectId })
      .then((result) => {
        if (seq.current !== id) return;

        if (
          result.version !== 1 ||
          !result.registration ||
          !result.ownerKey ||
          typeof result.admin !== "boolean" ||
          ![
            result.profiles,
            result.drafts,
            result.projects,
            result.jobs,
            result.sources,
          ].every(Array.isArray)
        )
          throw new Error("Update Automations to manage profiles.");
        setState({ scope: projectId, data: result, error: null });
      })
      .catch(() => {
        if (seq.current === id)
          setState({
            scope: projectId,
            data: null,
            error:
              "Profiles unavailable. Verify Bot access in Settings or check the Automations update.",
          });
      });
  }, [projectId, rpc]);

  useEffect(() => {
    load();

    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, 30000);

    window.addEventListener("focus", load);

    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [load]);
  useRealtime("automations", (payload) => {
    if (isBotSignal(payload)) load();
  });

  return {
    data: state?.scope === projectId ? state.data : null,
    error: state?.scope === projectId ? state.error : null,
    load,
  };
}

const failures = {
  duplicate: "This handle is taken or was used before. Choose another handle.",
  stale:
    "The assignment or role changed. Reopen it before making another change.",
  bound: "Already assigned. Check the current assignments and jobs.",
  unavailable:
    "Project, host or job unavailable. Check the source and review again.",
  changed:
    "The plugin or request changed. Refresh and review the current version.",
  held: "Change held. Check Bot access and try again.",
};

type State =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "unknown"; requestId: string }
  | { kind: "error"; message: string; duplicate?: string | null }
  | { kind: "saved"; receipt: ProfileReceipt };

export function useProfileChange(onSaved: (receipt: ProfileReceipt) => void) {
  const rpc = useRpc<typeof profileContract>();
  const [state, set] = useState<State>({ kind: "idle" });
  const busy = useRef(false);

  function finish(result: ProfileResult) {
    if (result.ok) {
      set({ kind: "saved", receipt: result });
      onSaved(result);
    } else
      set({
        kind: "error",
        message: failures[result.reason],
        duplicate: result.reason === "duplicate" ? result.profileId : undefined,
      });
  }

  async function reconcile(requestId: string) {
    try {
      const receipt = await rpc.call("bot_profile_receipt", { requestId });

      if (receipt) finish(receipt);
      else
        set({
          kind: "error",
          message:
            "No receipt yet. Check access and refresh before retrying the same change.",
        });
    } catch {
      set({ kind: "unknown", requestId });
    }
  }

  async function submit(
    registration: string,
    requestId: string,
    command: ProfileCommand,
  ) {
    if (busy.current || state.kind === "unknown") return;
    busy.current = true;
    set({ kind: "saving" });

    try {
      finish(
        await rpc.call("bot_profile_apply", {
          registration,
          requestId,
          command,
        }),
      );
    } catch {
      await reconcile(requestId);
    } finally {
      busy.current = false;
    }
  }

  return {
    submit,
    state,
    blocked: state.kind === "saving" || state.kind === "unknown",
    reconcile,
    reset: () => set({ kind: "idle" }),
  };
}

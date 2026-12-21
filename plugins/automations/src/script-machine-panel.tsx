import { useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { ScriptMachineReview } from "./rpc-types.js";
import type { scriptMachineContract } from "./script-machine.js";

type State =
  | { phase: "review"; selected: string }
  | { phase: "saving" }
  | { phase: "failed"; error: string };

export function ScriptMachinePanel({
  projectId,
  automationId,
  review,
  refresh,
}: {
  projectId: string;
  automationId: string;
  review: ScriptMachineReview;
  refresh: () => void;
}) {
  const rpc = useRpc<typeof scriptMachineContract>();
  const [state, setState] = useState<State>({ phase: "review", selected: "" });

  const selected =
    state.phase === "review"
      ? review.choices.find((choice) => choice.review === state.selected)
      : undefined;

  const current = review.choices.find((choice) => choice.id === review.hostId);
  const target = current?.name ?? review.hostId ?? "Omnyo server";
  const busy = state.phase === "saving";

  async function save(hostId: string, token: string | null) {
    setState({ phase: "saving" });

    try {
      await rpc.call("automation_script_machine", {
        projectId,
        automationId,
        hostId,
        revision: review.revision,
        action:
          token === null
            ? { type: "revoke" }
            : { type: "approve", review: token },
      });
      refresh();
    } catch (error) {
      setState({
        phase: "failed",
        error:
          error instanceof Error
            ? error.message
            : "Could not save machine approval.",
      });
    }
  }

  return (
    <section
      aria-label="Script machine"
      className="min-w-0 space-y-2 px-2 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Run on</span>
        <span className="break-all text-muted-foreground">
          {review.state === "default"
            ? "Default"
            : review.state === "approved"
              ? "Approved"
              : review.state === "revoked"
                ? "Revoked"
                : "Review required"}
          {" · "}
          {target}
          {current?.unavailable && " · " + current.unavailable}
          {review.at !== null && " · " + new Date(review.at).toLocaleString()}
        </span>
        {review.hostId &&
          (review.state === "approved" || review.state === "changed") && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void save(review.hostId!, null)}
            >
              Revoke approval
            </Button>
          )}
      </div>
      {(review.state === "revoked" || review.state === "changed") && (
        <p>Runs skip until you approve a machine for this script.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Machine for this script"
          className="max-w-full rounded-md border border-border bg-background px-2 py-1.5"
          disabled={busy || review.choices.length === 0}
          value={selected?.id ?? ""}
          onChange={(event) => {
            const choice = review.choices.find(
              (item) => item.id === event.target.value,
            );

            setState({ phase: "review", selected: choice?.review ?? "" });
          }}
        >
          <option value="">Choose machine</option>
          {review.choices.map((choice) => (
            <option key={choice.id} value={choice.id} disabled={!choice.review}>
              {choice.name} · {choice.id}
              {choice.unavailable && " · " + choice.unavailable}
            </option>
          ))}
        </select>
        {selected?.review && (
          <Button
            type="button"
            size="sm"
            onClick={() => void save(selected.id, selected.review)}
          >
            Approve machine
          </Button>
        )}
      </div>
      {selected && (
        <p className="break-words text-muted-foreground">
          Scheduled and manual runs send this script and its saved variables to{" "}
          {selected.name} and run in{" "}
          {selected.directory ?? "automation storage"} without asking again.
          Offline runs skip.
        </p>
      )}
      {review.history.length > 0 && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Recent machine decisions</summary>
          <ol className="space-y-1 py-1">
            {review.history.map((entry) => (
              <li key={entry.revision} className="break-all">
                {new Date(entry.at).toLocaleString()} · {entry.hostId} ·{" "}
                {entry.state === "changed"
                  ? "Approval invalidated"
                  : entry.state + " by " + entry.ownerId}
              </li>
            ))}
          </ol>
        </details>
      )}
      {(review.error || state.phase === "failed" || !review.choices.length) && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          {state.phase === "failed"
            ? state.error
            : (review.error ?? "No enrolled machines.")}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setState({ phase: "review", selected: "" });
              refresh();
            }}
          >
            Refresh
          </Button>
        </div>
      )}
    </section>
  );
}

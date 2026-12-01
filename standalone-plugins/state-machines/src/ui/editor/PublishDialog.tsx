import { useEffect, useId, useRef, useState } from "react";

import { errorFromCatch, newRequestId, SmError, useSmClient } from "../data/client.js";
import type { ValidationView } from "../data/contract.js";
import { ChangeSummaryList } from "../inspector/DraftOverview.js";
import { Button, Dialog, ErrorAlert, Skeleton } from "../primitives.js";

type PublishState =
  | { kind: "validating" }
  | { kind: "validation-failed"; error: SmError }
  | { kind: "blocked"; validation: ValidationView; errors: ValidationView["problems"] }
  | {
      kind: "ready";
      validation: ValidationView;
      note: string;
      requestId: string;
      error: SmError | null;
    }
  | {
      kind: "publishing";
      validation: ValidationView;
      note: string;
      requestId: string;
    };

export function PublishDialog({
  machineId,
  flush,
  getRevision,
  onClose,
  onPublished,
  externalWriteSteps,
}: {
  machineId: string;
  flush(): Promise<boolean>;
  getRevision(): number;
  onClose(): void;
  onPublished(number: number): void;
  externalWriteSteps: readonly string[];
}) {
  const client = useSmClient();
  const [state, setState] = useState<PublishState>({ kind: "validating" });
  const stateRef = useRef(state);
  stateRef.current = state;
  const mountedRef = useRef(true);
  const noteId = useId();

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "validating" });

    void (async () => {
      const saved = await flush();

      if (!saved) {
        if (!cancelled)
          setState({
            kind: "validation-failed",
            error: new SmError("DRAFT_NOT_SAVED", "The draft isn't saved yet."),
          });

        return;
      }

      try {
        const result = await client.call("sm_machine_validate", {
          machineId,
          revision: getRevision(),
        });

        if (cancelled) return;

        const errors = result.problems.filter((problem) => problem.severity === "error");

        if (errors.length > 0) setState({ kind: "blocked", validation: result, errors });
        else
          setState({
            kind: "ready",
            validation: result,
            note: "",
            requestId: newRequestId(),
            error: null,
          });
      } catch (caught) {
        if (!cancelled)
          setState({
            kind: "validation-failed",
            error: errorFromCatch(caught instanceof Error ? caught : null),
          });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [client, flush, getRevision, machineId]);

  const publish = async () => {
    const active = stateRef.current;

    if (active.kind !== "ready") return;

    const { validation, note, requestId } = active;
    const next: PublishState = { kind: "publishing", validation, note, requestId };
    stateRef.current = next;
    setState(next);

    try {
      const result = await client.call("sm_machine_publish", {
        machineId,
        expectedRevision: validation.revision,
        note: note.trim(),
        requestId,
      });

      if (mountedRef.current) onPublished(result.number);
    } catch (caught) {
      if (!mountedRef.current) return;

      setState({
        kind: "ready",
        validation,
        note,
        requestId,
        error: errorFromCatch(caught instanceof Error ? caught : null),
      });
    }
  };

  const validation =
    state.kind === "blocked" || state.kind === "ready" || state.kind === "publishing"
      ? state.validation
      : null;

  const error =
    state.kind === "validation-failed" ? state.error : state.kind === "ready" ? state.error : null;

  const canPublish = state.kind === "ready";
  const pending = state.kind === "publishing";

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={validation === null ? "Publish" : `Publish v${validation.nextVersionNumber}`}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!canPublish && !pending}
            pending={pending}
            onClick={() => void publish()}
          >
            {validation === null ? "Publish" : `Publish v${validation.nextVersionNumber}`}
          </Button>
        </>
      }
    >
      {state.kind === "validating" ? <Skeleton rows={3} /> : null}
      {error === null ? null : <ErrorAlert error={error} />}
      {state.kind === "blocked" ? (
        <>
          <h3 className="m-0 text-sm font-medium">Fix these before publishing</h3>
          <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
            {state.errors.map((problem) => (
              <li
                key={`${problem.code}:${problem.path}`}
                className="stm-problem stm-problem--error"
              >
                {problem.message}{" "}
                <span className="font-mono text-xs text-muted-foreground">{problem.path}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {state.kind === "ready" || state.kind === "publishing" ? (
        <>
          <ChangeSummaryList summary={state.validation.changeSummary} />
          {externalWriteSteps.length > 0 ? (
            <p className="m-0 text-sm">
              {externalWriteSteps.join(", ")} change{externalWriteSteps.length === 1 ? "s" : ""}{" "}
              external services. Without an exact existing standing authority,{" "}
              {externalWriteSteps.length === 1 ? "it" : "they"} will stop and ask for authority when
              reached.
            </p>
          ) : null}
          <p className="m-0 text-sm">
            Running instances stay on their current version. New instances use v
            {state.validation.nextVersionNumber}.
          </p>
          <div className="stm-field">
            <label className="text-xs font-medium text-muted-foreground p-0" htmlFor={noteId}>
              Release note (optional)
            </label>
            <textarea
              id={noteId}
              className="stm-input stm-textarea"
              maxLength={500}
              disabled={state.kind === "publishing"}
              value={state.note}
              onChange={(event) => {
                if (state.kind !== "ready") return;

                setState({
                  ...state,
                  note: event.target.value,
                  requestId: newRequestId(),
                });
              }}
            />
          </div>
        </>
      ) : null}
    </Dialog>
  );
}

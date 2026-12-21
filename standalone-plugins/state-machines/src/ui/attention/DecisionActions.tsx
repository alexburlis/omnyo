import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { useEffect, useId, useRef, useState } from "react";

import { assertNever } from "../../assert-never.js";
import type { AttentionDecision, AttentionKind } from "../data/contract.js";
import { Button } from "../primitives.js";
import { decisionHint } from "./plain-copy.js";

type DecisionFlowState =
  | { kind: "choosing"; withNote: boolean; error: string | null }
  | {
      kind: "reviewing";
      decision: AttentionDecision;
      withNote: boolean;
      evidence: string;
      acknowledged: boolean;
      error: string | null;
    }
  | {
      kind: "submitting";
      decision: AttentionDecision;
      withNote: boolean;
      evidence: string;
      acknowledged: boolean;
      from: "choosing" | "reviewing";
    }
  | { kind: "recorded"; decision: AttentionDecision };

export function DecisionActions({
  decisions,
  attentionKind,
  onDecide,
}: {
  decisions: AttentionDecision[];
  attentionKind?: AttentionKind;
  onDecide: (decision: AttentionDecision, evidence: string) => Promise<void>;
}) {
  const evidenceId = useId();

  const [flow, setFlow] = useState<DecisionFlowState>({
    kind: "choosing",
    withNote: false,
    error: null,
  });

  const flowRef = useRef(flow);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateFlow = (next: DecisionFlowState) => {
    flowRef.current = next;
    setFlow(next);
  };

  const leading = decisions.find((option) => option.disabledReason === null)?.name;

  async function decide(option: AttentionDecision) {
    const active = flowRef.current;

    if (
      active.kind === "submitting" ||
      active.kind === "recorded" ||
      option.disabledReason !== null
    )
      return;

    const from = active.kind;
    const evidence = active.kind === "reviewing" ? active.evidence : "";
    const withNote = active.withNote;
    const acknowledged = active.kind === "reviewing" ? active.acknowledged : false;

    updateFlow({
      kind: "submitting",
      decision: option,
      withNote,
      evidence,
      acknowledged,
      from,
    });

    try {
      await onDecide(option, evidence.trim());

      if (mountedRef.current) updateFlow({ kind: "recorded", decision: option });
    } catch (caught) {
      if (!mountedRef.current) return;

      const message = caught instanceof Error ? caught.message : "Couldn't record the decision.";

      if (from === "reviewing")
        updateFlow({
          kind: "reviewing",
          decision: option,
          withNote,
          evidence,
          acknowledged,
          error: message,
        });
      else updateFlow({ kind: "choosing", withNote, error: message });
    }
  }

  function choose(option: AttentionDecision) {
    const active = flowRef.current;

    if (active.kind !== "choosing") return;

    if (active.withNote || option.evidenceRequired || option.acknowledgement !== null) {
      updateFlow({
        kind: "reviewing",
        decision: option,
        withNote: active.withNote,
        evidence: "",
        acknowledged: false,
        error: null,
      });

      return;
    }

    void decide(option);
  }

  if (flow.kind === "recorded") {
    return (
      <p className="m-0 inline-flex items-center gap-2 text-sm font-medium" role="status">
        <span className="stm-decision-recorded-glyph" aria-hidden="true">
          <Icon name="Check" fallback="Circle" />
        </span>
        Recorded: {flow.decision.label}
      </p>
    );
  }

  const pending = flow.kind === "submitting";

  const showReviewing =
    flow.kind === "reviewing" || (flow.kind === "submitting" && flow.from === "reviewing");

  const error = flow.kind === "choosing" || flow.kind === "reviewing" ? flow.error : null;

  const renderChoosing = (withNote: boolean) => (
    <div className="flex flex-wrap items-start gap-2">
      {decisions.map((option) => {
        const hint = option.disabledReason === null ? decisionHint(option, attentionKind) : null;

        return (
          <div key={option.name} className="stm-decision-action">
            <Button
              variant={option.name === leading ? "primary" : "secondary"}
              disabled={option.disabledReason !== null || pending}
              pending={flow.kind === "submitting" && flow.decision.name === option.name}
              onClick={() => choose(option)}
            >
              {option.label}
            </Button>
            {option.disabledReason === null ? (
              hint === null ? null : (
                <span className="text-xs text-muted-foreground">{hint}</span>
              )
            ) : (
              <span className="text-xs text-muted-foreground">{option.disabledReason}</span>
            )}
          </div>
        );
      })}
      {decisions.some(
        (option) =>
          option.disabledReason === null &&
          !option.evidenceRequired &&
          option.evidencePrompt !== "",
      ) ? (
        <span className="ml-auto">
          <Button
            variant="ghost"
            icon={withNote ? "X" : "Edit"}
            disabled={pending}
            onClick={() =>
              flow.kind === "choosing" && updateFlow({ ...flow, withNote: !flow.withNote })
            }
          >
            {withNote ? "Cancel note" : "Add a note"}
          </Button>
        </span>
      ) : null}
    </div>
  );

  const renderReviewing = (
    state: Extract<DecisionFlowState, { kind: "reviewing" | "submitting" }>,
  ) => (
    <>
      {state.withNote || state.decision.evidenceRequired ? (
        <div className="stm-field">
          <label className="text-xs font-medium text-muted-foreground p-0" htmlFor={evidenceId}>
            {state.decision.evidencePrompt || "Note"}
            {state.decision.evidenceRequired ? " (required)" : ""}
          </label>
          <textarea
            id={evidenceId}
            className="stm-input stm-textarea"
            value={state.evidence}
            maxLength={4000}
            disabled={pending}
            onChange={(event) =>
              flow.kind === "reviewing" && updateFlow({ ...flow, evidence: event.target.value })
            }
          />
        </div>
      ) : null}
      {state.decision.acknowledgement === null ? null : (
        <label className="stm-check">
          <input
            type="checkbox"
            checked={state.acknowledged}
            disabled={pending}
            onChange={(event) =>
              flow.kind === "reviewing" &&
              updateFlow({ ...flow, acknowledged: event.target.checked })
            }
          />
          <span>{state.decision.acknowledgement}</span>
        </label>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <Button
          variant="primary"
          disabled={
            state.decision.disabledReason !== null ||
            (state.decision.evidenceRequired && state.evidence.trim() === "") ||
            (state.decision.acknowledgement !== null && !state.acknowledged)
          }
          pending={pending}
          onClick={() => void decide(state.decision)}
        >
          {state.decision.label}
        </Button>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() =>
            updateFlow({
              kind: "choosing",
              withNote: state.withNote,
              error: null,
            })
          }
        >
          Back
        </Button>
      </div>
    </>
  );

  const body = () => {
    switch (flow.kind) {
      case "choosing":
        return renderChoosing(flow.withNote);
      case "reviewing":
        return renderReviewing(flow);
      case "submitting":
        return showReviewing ? renderReviewing(flow) : renderChoosing(flow.withNote);
      default:
        return assertNever(flow);
    }
  };

  return (
    <div className="stm-decision-actions">
      {body()}
      {pending ? (
        <p className="m-0 text-xs text-muted-foreground" role="status">
          Recording decision…
        </p>
      ) : null}
      {error === null ? null : (
        <p
          className="m-0 px-3 py-2 rounded-xl border border-surface-destructive-border bg-surface-destructive text-destructive-text text-xs"
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}

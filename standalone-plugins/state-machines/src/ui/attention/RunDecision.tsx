import { type PluginPendingInteractionProps } from "@omnyo/plugin-sdk/app";
import { useId, useMemo } from "react";

import { runDecisionPayloadSchema } from "../../contracts/run-decision.js";
import { isCheckoffAttention } from "../data/contract.js";
import { formatRelativeDuration } from "../data/projection.js";
import { Button, Pill, useNow } from "../primitives.js";
import { useGo } from "../shell.js";
import { AttentionContext } from "./CauseSummary.js";
import { DecisionActions } from "./DecisionActions.js";

export function RunDecision({ interaction, submit }: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => runDecisionPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );

  const go = useGo();
  const titleId = useId();
  const now = useNow(true, 30_000);

  if (!parsed.success)
    return (
      <p className="m-0 text-sm text-muted-foreground">
        This decision can't be shown here. Open State Machines to answer it.
      </p>
    );

  const item = parsed.data;
  const checkoff = isCheckoffAttention(item);

  const pillLabel =
    item.kind === "uncertain" ? "Blocked" : checkoff ? "Ready to check off" : "Needs decision";

  return (
    <article className="stm-attention stm-attention--inline" aria-labelledby={titleId}>
      <header className="flex flex-wrap items-center gap-2">
        <Pill tone={checkoff ? "success" : "attention"}>{pillLabel}</Pill>
        <h3 id={titleId} className="m-0 text-sm font-medium text-foreground">
          {item.stateTitle}
        </h3>
      </header>
      <AttentionContext item={item} />
      {item.lastError === null || item.kind === "uncertain" ? null : (
        <p
          className="m-0 px-3 py-2 rounded-xl border border-surface-destructive-border bg-surface-destructive text-destructive-text text-xs"
          role="alert"
        >
          {item.lastError}
        </p>
      )}
      <DecisionActions
        key={interaction.id}
        decisions={item.decisions}
        attentionKind={item.kind}
        onDecide={(decision, evidence) => submit({ decision: decision.name, evidence })}
      />
      <footer className="stm-attention-footer">
        <span className="stm-attention-since">
          <span className="stm-attention-since-dot" aria-hidden="true" />
          Paused {formatRelativeDuration(now - item.createdAt)} ago
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            onClick={() => go({ screen: "machine", machineId: item.machineId })}
          >
            Activity
          </Button>
          <Button
            variant="ghost"
            icon="ArrowUpRight"
            onClick={() =>
              go({
                screen: "instance",
                machineId: item.machineId,
                instanceId: item.instanceId,
                view: "graph",
                selection: { kind: "state", id: item.stateId },
              })
            }
          >
            Open run
          </Button>
        </div>
      </footer>
    </article>
  );
}

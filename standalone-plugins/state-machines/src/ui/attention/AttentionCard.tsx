import { experimental_copyToClipboard, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";

import { useInstance } from "../data/hooks.js";
import { formatRelativeDuration } from "../data/projection.js";
import { useId, useState } from "react";

import { errorFromCatch, newRequestId, useSmClient } from "../data/client.js";
import type { AttentionDecision, AttentionItem, InstanceView } from "../data/contract.js";
import { useQueryStore } from "../data/query.js";
import { Button, Pill, useNow } from "../primitives.js";
import { useControl } from "../run/useControl.js";
import { useAnnounce, useGo } from "../shell.js";
import { AttentionContext, HomeChatButton } from "./CauseSummary.js";
import { DecisionActions } from "./DecisionActions.js";

export function AttentionCard({
  item,
  compact = false,
  inInstance = false,
  onResolved,
}: {
  item: AttentionItem;
  compact?: boolean;
  inInstance?: boolean;
  onResolved?: () => void;
}) {
  const client = useSmClient();
  const store = useQueryStore();
  const announce = useAnnounce();
  const go = useGo();
  const now = useNow(true, 30_000);
  const [requestId, setRequestId] = useState(newRequestId);
  const titleId = useId();

  async function decide(decision: AttentionDecision, evidence: string) {
    try {
      await client.call("sm_attention_resolve", {
        instanceId: item.instanceId,
        attentionId: item.attentionId,
        entryId: item.entryId,
        expectedRevision: item.revision,
        decision: decision.name,
        evidence,
        requestId,
      });
    } catch (caught) {
      const failure = errorFromCatch(caught instanceof Error ? caught : null);

      if (failure.code === "STALE_ENTRY" || failure.code === "REVISION_CONFLICT") {
        setRequestId(newRequestId());
        store.refetchAll();
      }

      throw new Error(failure.message);
    }

    announce(`${item.machineName}: ${decision.label} recorded.`);
    store.refetchAll();
    onResolved?.();
  }

  const stopAction =
    !compact && item.kind === "authority-required" && item.decisions.length === 0 ? (
      <StopRunButton
        instanceId={item.instanceId}
        machineName={item.machineName}
        onStopped={onResolved}
      />
    ) : null;

  const instanceAction =
    !compact && !inInstance ? (
      <Button
        variant="ghost"
        onClick={() =>
          go({
            screen: "instance",
            machineId: item.machineId,
            instanceId: item.instanceId,
            view: "graph",
            selection: null,
          })
        }
      >
        Open instance
      </Button>
    ) : null;

  const homeChatAction =
    !compact && !inInstance && item.homeThreadId !== null ? (
      <HomeChatButton threadId={item.homeThreadId} />
    ) : null;

  const agentLink =
    item.kind === "agent-input" && item.invocationId !== null ? (
      <AgentThreadLink instanceId={item.instanceId} invocationId={item.invocationId} />
    ) : null;

  const hasFooter =
    compact ||
    stopAction !== null ||
    instanceAction !== null ||
    homeChatAction !== null ||
    agentLink !== null;

  return (
    <ResourceContextMenu
      label={item.machineName}
      items={[
        ...(inInstance
          ? []
          : [
              {
                label: "Open instance",
                icon: "ArrowUpRight" as const,
                onSelect: () =>
                  go({
                    screen: "instance",
                    machineId: item.machineId,
                    instanceId: item.instanceId,
                    view: "graph",
                    selection: { kind: "state", id: item.stateId },
                  }),
              },
            ]),
        ...(compact
          ? [
              {
                label: "Review and decide",
                icon: "Check" as const,
                onSelect: () => go({ screen: "attention" }),
              },
            ]
          : []),
        {
          label: "Copy summary",
          icon: "Copy",
          onSelect: () =>
            void experimental_copyToClipboard({ text: item.evidenceSummary ?? item.title }),
        },
        {
          label: "Copy instance ID",
          icon: "Copy",
          onSelect: () => void experimental_copyToClipboard({ text: item.instanceId }),
        },
      ]}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target, "button")}
    >
      <article
        className={`stm-attention${inInstance ? " stm-attention--panel" : ""}`}
        aria-labelledby={titleId}
      >
        {inInstance ? (
          <header className="flex items-center justify-between gap-2">
            <Pill tone="attention">Needs you</Pill>
            <span className="text-muted-foreground text-xs tabular-nums">
              waiting {formatRelativeDuration(now - item.createdAt)}
            </span>
          </header>
        ) : (
          <header className="flex flex-wrap items-center gap-2">
            {compact ? null : <Pill tone="attention">Needs you</Pill>}
            <button
              type="button"
              className="stm-attention-machine m-0 text-sm"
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
              {item.stateTitle === item.title
                ? item.machineName
                : `${item.machineName} · ${item.stateTitle}`}
            </button>
            <span className="text-muted-foreground text-xs">
              waiting {formatRelativeDuration(now - item.createdAt)}
            </span>
          </header>
        )}
        <h3 id={titleId} className="m-0 text-sm font-medium">
          {item.kind === "authority-required" && item.title === "AUTHORITY_REQUIRED"
            ? "Standing approval required"
            : item.title}
        </h3>
        <AttentionContext item={item} />
        {item.evidenceSummary === null ? null : (
          <p className="m-0 text-sm text-muted-foreground">{item.evidenceSummary}</p>
        )}
        {item.kind === "agent-input" ? (
          <p className="m-0 text-sm">
            The agent asked a question in its thread. Answer it there; nothing here resolves it.
          </p>
        ) : null}
        {item.decisions.length > 0 && !compact ? (
          <DecisionActions
            key={item.attentionId}
            decisions={item.decisions}
            attentionKind={item.kind}
            onDecide={decide}
          />
        ) : null}
        {hasFooter ? (
          <footer className="flex flex-wrap items-center justify-end gap-2">
            {compact ? (
              <Button onClick={() => go({ screen: "attention" })}>Review and decide</Button>
            ) : (
              <>
                {stopAction}
                {instanceAction}
                {homeChatAction}
              </>
            )}
            {agentLink}
          </footer>
        ) : null}
      </article>
    </ResourceContextMenu>
  );
}

function StopRunButton({
  instanceId,
  machineName,
  onStopped,
}: {
  instanceId: string;
  machineName: string;
  onStopped?: () => void;
}) {
  const instance = useInstance(instanceId);

  if (
    instance.data === undefined ||
    ["completed", "failed", "stopped"].includes(instance.data.lifecycle)
  ) {
    return null;
  }

  return <StopRunAction instance={instance.data} machineName={machineName} onStopped={onStopped} />;
}

function StopRunAction({
  instance,
  machineName,
  onStopped,
}: {
  instance: InstanceView;
  machineName: string;
  onStopped?: () => void;
}) {
  const announce = useAnnounce();
  const control = useControl(instance);

  async function stopRun() {
    if (!(await control.run({ kind: "stop" }))) return;

    announce(`${machineName}: run stopped.`);
    onStopped?.();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {control.error === null ? null : (
        <span className="text-xs text-destructive-text" role="status">
          {control.error.message}
        </span>
      )}
      <Button
        variant="destructive"
        icon="Square"
        pending={control.pending === "stop"}
        onClick={() => void stopRun()}
      >
        Stop run
      </Button>
    </div>
  );
}

function AgentThreadLink({
  instanceId,
  invocationId,
}: {
  instanceId: string;
  invocationId: string;
}) {
  const instance = useInstance(instanceId);
  const navigate = experimental_useAppNavigate();

  const threadId =
    instance.data?.steps.find((step) => step.invocationId === invocationId)?.threadId ?? null;

  if (threadId === null) return null;

  return (
    <Button
      variant="secondary"
      icon="MessageSquare"
      onClick={() => navigate.toThread(threadId, { split: true })}
    >
      Open thread
    </Button>
  );
}

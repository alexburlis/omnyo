import { experimental_Icon as Icon, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";

import { errorFromCatch, newRequestId, useSmClient } from "../data/client.js";
import {
  type AttentionDecision,
  type AttentionItem,
  isCheckoffAttention,
  type SidebarCycle,
} from "../data/contract.js";
import { useAttention, useSidebarMachines } from "../data/hooks.js";
import { formatRelativeDuration } from "../data/projection.js";
import { useQueryStore } from "../data/query.js";
import { Button, Chip, Pill, Skeleton, useNow } from "../primitives.js";
import { useAnnounce, useGo } from "../shell.js";
import { refreshSidebarStore } from "../sidebar/project-sidebar.js";
import { AttentionContext } from "./CauseSummary.js";
import { DecisionActions } from "./DecisionActions.js";
import { explainFailureText } from "./plain-copy.js";

type TriageActionState =
  | { phase: "idle" }
  | { phase: "busy"; itemId: string }
  | { phase: "error"; itemId: string; message: string };

type TriageQueueItem =
  | {
      id: string;
      kind: "checkoff" | "needs-input";
      machineId: string;
      instanceId: string;
      cycleKey: string | null;
      cycleLabel: string | null;
      title: string;
      threadId: string | null;
      createdAt: number;
      attention: AttentionItem;
    }
  | {
      id: string;
      kind: "skipped";
      machineId: string;
      instanceId: string;
      invocationId: string;
      cycleKey: string;
      cycleLabel: string;
      title: string;
      stateTitle: string;
      failureReason: string | null;
      threadId: string;
      createdAt: number;
    };

function findCycleForAttention(
  item: AttentionItem,
  cycles: readonly { instanceId: string; cycle: SidebarCycle }[],
): { instanceId: string; cycle: SidebarCycle } | null {
  const targetInvocationId = item.invocationId ?? item.cause?.invocationId ?? null;

  if (targetInvocationId !== null) {
    const byInvocation = cycles.find(
      (entry) =>
        entry.instanceId === item.instanceId &&
        entry.cycle.steps.some((step) => step.invocationId === targetInvocationId),
    );

    if (byInvocation !== undefined) return byInvocation;
  }

  return cycles.find((entry) => entry.instanceId === item.instanceId) ?? null;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  const tag = target.tagName;

  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function TriageDeck({ machineId }: { machineId: string }) {
  const client = useSmClient();
  const store = useQueryStore();
  const announce = useAnnounce();
  const go = useGo();
  const navigate = experimental_useAppNavigate();
  const now = useNow(true, 30_000);
  const attentionQuery = useAttention(machineId, null);
  const sidebarQuery = useSidebarMachines(null);
  const [requestId, setRequestId] = useState(newRequestId);
  const [actionState, setActionState] = useState<TriageActionState>({ phase: "idle" });
  const [skippedQueueIds, setSkippedQueueIds] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const sidebarMachine = useMemo(
    () => (sidebarQuery.data ?? []).find((candidate) => candidate.machineId === machineId) ?? null,
    [machineId, sidebarQuery.data],
  );

  const machineCycles = useMemo(() => {
    if (sidebarMachine === null) return [];

    return sidebarMachine.instances.flatMap((instance) =>
      instance.cycles.map((cycle) => ({ instanceId: instance.instanceId, cycle })),
    );
  }, [sidebarMachine]);

  const queue = useMemo<TriageQueueItem[]>(() => {
    const attentionItems = attentionQuery.data ?? [];
    const items: TriageQueueItem[] = [];
    const coveredInvocationIds = new Set<string>();

    for (const item of attentionItems) {
      if (item.invocationId !== null) coveredInvocationIds.add(item.invocationId);

      if (item.cause?.invocationId !== null && item.cause?.invocationId !== undefined)
        coveredInvocationIds.add(item.cause.invocationId);

      const cycleMatch = findCycleForAttention(item, machineCycles);

      items.push({
        id: `att:${item.attentionId}`,
        kind: isCheckoffAttention(item) ? "checkoff" : "needs-input",
        machineId: item.machineId,
        instanceId: item.instanceId,
        cycleKey: cycleMatch?.cycle.key ?? null,
        cycleLabel: cycleMatch?.cycle.label ?? null,
        title: cycleMatch?.cycle.title ?? item.title,
        threadId: item.cause?.threadId ?? item.homeThreadId,
        createdAt: item.createdAt,
        attention: item,
      });
    }

    for (const { instanceId, cycle } of machineCycles) {
      for (const step of cycle.steps) {
        if (!step.skipped || step.dismissedAt !== null) continue;

        if (coveredInvocationIds.has(step.invocationId)) continue;

        items.push({
          id: `skip:${step.invocationId}`,
          kind: "skipped",
          machineId,
          instanceId,
          invocationId: step.invocationId,
          cycleKey: cycle.key,
          cycleLabel: cycle.label,
          title: cycle.title ?? step.stateTitle,
          stateTitle: step.stateTitle,
          failureReason: step.failureReason,
          threadId: step.threadId,
          createdAt: step.completedAt ?? step.dispatchedAt ?? cycle.updatedAt,
        });
      }
    }

    const skippedOrder = new Map(skippedQueueIds.map((id, index) => [id, index]));

    return items.sort((left, right) => {
      const leftSkipped = skippedOrder.get(left.id) ?? -1;
      const rightSkipped = skippedOrder.get(right.id) ?? -1;

      if (leftSkipped !== rightSkipped) return leftSkipped - rightSkipped;

      const kindRank = (kind: TriageQueueItem["kind"]) =>
        kind === "checkoff" ? 0 : kind === "needs-input" ? 1 : 2;

      const rankDiff = kindRank(left.kind) - kindRank(right.kind);

      if (rankDiff !== 0) return rankDiff;

      return right.createdAt - left.createdAt;
    });
  }, [attentionQuery.data, machineCycles, machineId, skippedQueueIds]);

  const activeItem = useMemo(() => {
    if (queue.length === 0) return null;

    return queue.find((item) => item.id === selectedId) ?? queue[0]!;
  }, [queue, selectedId]);

  const activeIndex = activeItem ? queue.findIndex((item) => item.id === activeItem.id) : 0;

  useEffect(() => {
    if (queue.length <= 1) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableEventTarget(event.target)) return;

      if (event.key === "ArrowRight") {
        event.preventDefault();
        const next = queue[(activeIndex + 1) % queue.length];

        if (next) setSelectedId(next.id);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        const prev = queue[(activeIndex - 1 + queue.length) % queue.length];

        if (prev) setSelectedId(prev.id);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeIndex, queue]);

  function advanceAfterCurrent(removedId: string) {
    const remaining = queue.filter((item) => item.id !== removedId);
    setSelectedId(remaining[0]?.id ?? null);
    setSkippedQueueIds((prev) => prev.filter((id) => id !== removedId));
  }

  function skipForNow(itemId: string) {
    if (queue.length <= 1) return;

    const remaining = queue.filter((item) => item.id !== itemId);
    setSkippedQueueIds((prev) => [...prev.filter((id) => id !== itemId), itemId]);
    setSelectedId(remaining[0]?.id ?? null);
  }

  async function resolveAttention(
    item: Extract<TriageQueueItem, { attention: AttentionItem }>,
    decision: AttentionDecision,
    evidence: string,
  ) {
    setActionState({ phase: "busy", itemId: item.id });

    try {
      await client.call("sm_attention_resolve", {
        instanceId: item.instanceId,
        attentionId: item.attention.attentionId,
        entryId: item.attention.entryId,
        expectedRevision: item.attention.revision,
        decision: decision.name,
        evidence,
        requestId,
      });
    } catch (caught) {
      const failure = errorFromCatch(caught instanceof Error ? caught : null);

      if (failure.code === "STALE_ENTRY" || failure.code === "REVISION_CONFLICT") {
        setRequestId(newRequestId());
        store.refetchAll();
        refreshSidebarStore();
      }

      setActionState({ phase: "error", itemId: item.id, message: failure.message });

      throw new Error(failure.message);
    }

    setActionState({ phase: "idle" });
    setRequestId(newRequestId());
    announce(`${decision.label} recorded.`);
    advanceAfterCurrent(item.id);
    store.refetchAll();
    refreshSidebarStore();
  }

  async function dismissSkipped(item: Extract<TriageQueueItem, { kind: "skipped" }>) {
    setActionState({ phase: "busy", itemId: item.id });

    try {
      await client.call("sm_exception_dismiss", {
        instanceId: item.instanceId,
        invocationId: item.invocationId,
      });
    } catch (caught) {
      const failure = errorFromCatch(caught instanceof Error ? caught : null);
      setActionState({ phase: "error", itemId: item.id, message: failure.message });

      return;
    }

    setActionState({ phase: "idle" });
    announce(`${item.cycleLabel} warning dismissed.`);
    advanceAfterCurrent(item.id);
    store.refetchAll();
    refreshSidebarStore();
  }

  async function dismissAllSkipped(
    items: readonly Extract<TriageQueueItem, { kind: "skipped" }>[],
  ) {
    setActionState({ phase: "busy", itemId: "dismiss-all-skipped" });

    try {
      for (const item of items) {
        await client.call("sm_exception_dismiss", {
          instanceId: item.instanceId,
          invocationId: item.invocationId,
        });
      }
    } catch (caught) {
      const failure = errorFromCatch(caught instanceof Error ? caught : null);
      setActionState({ phase: "error", itemId: "dismiss-all-skipped", message: failure.message });
      store.refetchAll();
      refreshSidebarStore();

      return;
    }

    setActionState({ phase: "idle" });
    setSelectedId(null);
    announce(`Dismissed ${items.length} skipped warnings.`);
    store.refetchAll();
    refreshSidebarStore();
  }

  const checkoffCount = queue.filter((item) => item.kind === "checkoff").length;
  const blockedCount = queue.filter((item) => item.kind !== "checkoff").length;

  const skippedItems = queue.filter(
    (item): item is Extract<TriageQueueItem, { kind: "skipped" }> => item.kind === "skipped",
  );

  const isLoading = attentionQuery.data === undefined && attentionQuery.error === null;

  if (isLoading) {
    return (
      <section className="stm-page-section" aria-label="Triage queue loading">
        <Skeleton rows={1} height={140} />
      </section>
    );
  }

  if (queue.length === 0) {
    return (
      <section className="stm-triage-clear" aria-label="Triage queue clear">
        <span className="stm-triage-clear-dot" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="stm-triage-clear-title">All clear · Everything is running or green</p>
          <p className="stm-triage-clear-sub">
            No pending PR check-offs, agent questions, or unacknowledged failures right now.
          </p>
        </div>
      </section>
    );
  }

  if (activeItem === null) return null;

  const isCheckoff = activeItem.kind === "checkoff";
  const busy = actionState.phase === "busy" && actionState.itemId === activeItem.id;

  const inlineError =
    actionState.phase === "error" && actionState.itemId === activeItem.id
      ? actionState.message
      : null;

  const inspectRoute =
    activeItem.cycleKey !== null
      ? ({
          screen: "run",
          machineId: activeItem.machineId,
          instanceId: activeItem.instanceId,
          cycleKey: activeItem.cycleKey,
        } as const)
      : ({
          screen: "instance",
          machineId: activeItem.machineId,
          instanceId: activeItem.instanceId,
          view: "graph",
          selection: null,
        } as const);

  return (
    <section className="stm-page-section stm-triage-section" aria-label="Quick triage deck">
      <div className="stm-triage-bar">
        <div className="stm-triage-bar-left">
          <h2 className="stm-section-title">
            {checkoffCount > 0 ? "Needs your check-off" : "Needs your attention"}
          </h2>
          <span className="stm-runs-count">{queue.length}</span>
          {checkoffCount > 0 ? <Pill tone="success">{checkoffCount} check-off</Pill> : null}
          {blockedCount > 0 ? <Pill tone="warning">{blockedCount} needs input</Pill> : null}
        </div>
        <div className="stm-triage-pager">
          {skippedItems.length >= 2 ? (
            <Button
              variant="ghost"
              pending={actionState.phase === "busy" && actionState.itemId === "dismiss-all-skipped"}
              disabled={actionState.phase === "busy"}
              onClick={() => void dismissAllSkipped(skippedItems)}
            >
              Dismiss all warnings ({skippedItems.length})
            </Button>
          ) : null}
          {queue.length > 1 ? (
            <>
              <span className="stm-triage-pos">
                {activeIndex + 1} / {queue.length}
              </span>
              <Button
                variant="ghost"
                ariaLabel="Previous triage card"
                icon="ChevronLeft"
                onClick={() => {
                  const prev = queue[(activeIndex - 1 + queue.length) % queue.length];

                  if (prev) setSelectedId(prev.id);
                }}
              />
              <Button
                variant="ghost"
                ariaLabel="Skip to next triage card"
                icon="ChevronRight"
                onClick={() => skipForNow(activeItem.id)}
              />
            </>
          ) : null}
        </div>
      </div>

      <article
        className={`stm-triage-card ${isCheckoff ? "stm-triage-card--checkoff" : "stm-triage-card--warning"}`}
      >
        <div className="stm-triage-card-head">
          <div className="stm-triage-card-meta">
            <span
              className={`stm-triage-glyph ${isCheckoff ? "stm-triage-glyph--checkoff" : "stm-triage-glyph--warning"}`}
              aria-hidden="true"
            >
              <Icon name={isCheckoff ? "CircleCheck" : "AlertTriangle"} fallback="Circle" />
            </span>
            <Pill tone={isCheckoff ? "success" : "warning"}>
              {isCheckoff
                ? "Ready to check off"
                : activeItem.kind === "skipped"
                  ? "Skipped run"
                  : "Needs input"}
            </Pill>
            {activeItem.cycleLabel !== null ? (
              <Chip tone="muted">{activeItem.cycleLabel}</Chip>
            ) : null}
            <span className="stm-triage-age">
              {formatRelativeDuration(now - activeItem.createdAt)} ago
            </span>
          </div>
          <div className="stm-triage-card-links">
            <Button variant="ghost" icon="ArrowUpRight" onClick={() => go(inspectRoute)}>
              Inspect overview
            </Button>
            {activeItem.threadId !== null ? (
              <Button
                variant="ghost"
                icon="MessageSquare"
                onClick={() => {
                  if (activeItem.threadId !== null)
                    navigate.toThread(activeItem.threadId, { experimental_userInitiated: true });
                }}
              >
                Open chat
              </Button>
            ) : null}
          </div>
        </div>

        <h3 className="stm-triage-card-title">{activeItem.title}</h3>

        {activeItem.kind === "skipped" ? (
          (() => {
            const explained = explainFailureText(activeItem.failureReason, {
              stateTitle: activeItem.stateTitle,
            });

            return (
              <div className="stm-triage-context">
                <p className="m-0 text-sm font-medium text-foreground">{explained.headline}</p>
                <p className="stm-triage-card-summary">
                  {activeItem.stateTitle} · {explained.summary}
                </p>
                {explained.nextStep === null ? null : (
                  <p className="m-0 text-xs text-foreground">{explained.nextStep}</p>
                )}
                {explained.technicalDetail === null ? null : (
                  <details className="stm-attention-details">
                    <summary>
                      <Icon
                        name="ChevronRight"
                        fallback="Circle"
                        aria-hidden
                        className="stm-disclosure-icon"
                      />
                      Technical details
                    </summary>
                    <div className="stm-attention-body">
                      <code className="font-mono text-xs">{explained.technicalDetail}</code>
                    </div>
                  </details>
                )}
              </div>
            );
          })()
        ) : (
          <div className="stm-triage-context">
            <AttentionContext item={activeItem.attention} />
          </div>
        )}

        {inlineError !== null ? (
          <p
            className="m-0 px-3 py-2 rounded-xl border border-surface-destructive-border bg-surface-destructive text-destructive-text text-xs"
            role="alert"
          >
            {inlineError}
          </p>
        ) : null}

        <div className="stm-triage-card-actions">
          {activeItem.kind === "skipped" ? (
            <Button
              variant="primary"
              icon="Check"
              pending={busy}
              onClick={() => void dismissSkipped(activeItem)}
            >
              Dismiss warning
            </Button>
          ) : (
            <DecisionActions
              key={activeItem.id}
              decisions={activeItem.attention.decisions}
              attentionKind={activeItem.attention.kind}
              onDecide={(decision, evidence) => resolveAttention(activeItem, decision, evidence)}
            />
          )}
          {queue.length > 1 ? (
            <Button variant="ghost" onClick={() => skipForNow(activeItem.id)}>
              Skip for now →
            </Button>
          ) : null}
        </div>
      </article>

      {queue.length > 1 ? (
        <ul className="stm-triage-strip" aria-label="Upcoming triage items">
          {queue.map((item) => {
            const current = item.id === activeItem.id;

            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`stm-triage-chip${current ? " stm-triage-chip--current" : ""}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span
                    className={`stm-triage-chip-dot stm-triage-chip-dot--${item.kind === "checkoff" ? "checkoff" : "warning"}`}
                    aria-hidden="true"
                  />
                  <span className="stm-triage-chip-label">{item.cycleLabel ?? item.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

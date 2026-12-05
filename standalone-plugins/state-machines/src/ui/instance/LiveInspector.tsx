import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { AttentionCard } from "../attention/AttentionCard.js";
import { errorFromCatch, newRequestId, type SmError, useSmClient } from "../data/client.js";
import type {
  AttentionItem,
  EventCatalogEntry,
  InstanceView,
  StateVisit,
} from "../data/contract.js";
import { useEventCatalog } from "../data/hooks.js";
import {
  formatDuration,
  formatRelativeDuration,
  lifecyclePresentation,
  phaseText,
  statusSummary,
  stepStatusText,
} from "../data/projection.js";
import { useQueryStore } from "../data/query.js";
import { KvGrid, KvRow, Section } from "../inspector/fields.js";
import { StateInspector } from "../inspector/StateInspector.js";
import { TransitionInspector } from "../inspector/TransitionInspector.js";
import { InstanceLog } from "../log/InstanceLog.js";
import { isFailureEnd, KindGlyph } from "../kind.js";
import { Button, ErrorAlert, formatAbsolute, formatRelative, useNow } from "../primitives.js";
import type { Selection } from "../routes.js";
import type { ControlState } from "../run/useControl.js";

const NOOP = () => undefined;

function environmentLabels(instance: InstanceView): ReadonlyMap<string, string> {
  return new Map(instance.steps.map((step) => [step.environmentId, step.environmentLabel]));
}

type NowTone = "live" | "attention" | "failed" | "paused" | "ended";

function nowTone(instance: InstanceView, blocked: boolean): NowTone {
  if (instance.lifecycle === "failed") return "failed";

  if (blocked || instance.phase === "needs-person" || instance.phase === "uncertain")
    return "attention";

  if (instance.lifecycle === "paused" || instance.lifecycle === "stopping") return "paused";

  if (instance.lifecycle === "stopped" || instance.lifecycle === "completed") return "ended";

  return "live";
}

export function LiveInspector({
  instance,
  selection,
  attention,
  control,
  now,
  frozen,
  onSelect,
  onViewLog,
  lowerCards,
}: {
  instance: InstanceView;
  selection: Selection;
  attention: readonly AttentionItem[];
  control: ControlState;
  now: number;
  frozen: boolean;
  onSelect(selection: Selection): void;
  onViewLog(): void;
  lowerCards: ReactNode;
}) {
  const definition = instance.definition;
  const stateTitles = new Map(definition.states.map((state) => [state.id, state.title]));

  const instancePanel = (
    <InstancePanel
      instance={instance}
      attention={attention}
      onViewLog={onViewLog}
      lowerCards={lowerCards}
    />
  );

  if (selection?.kind === "state") {
    const index = definition.states.findIndex((state) => state.id === selection.id);
    const state = definition.states[index];

    if (state === undefined) return instancePanel;

    const current = instance.stateId === state.id;
    const step = current ? instance.steps.find((item) => item.stateId === state.id) : undefined;
    const authority = instance.standingAuthority.find((item) => item.stateId === state.id) ?? null;
    const stateAttention = attention.filter((item) => item.stateId === state.id);

    const blockedBeforeStart =
      step?.status === "pending" &&
      stateAttention.some(
        (item) =>
          item.kind === "authority-required" ||
          item.kind === "capability-unavailable" ||
          item.kind === "instance-failed",
      );

    const tone = nowTone(instance, blockedBeforeStart);
    const phase = phaseText(instance.phase);
    const summary = statusSummary(state.title, instance.summary);

    const cancelStep =
      step !== undefined &&
      (step.status === "running" || step.status === "pending" || step.status === "dispatching") ? (
        <div className="stm-now-actions">
          <Button
            variant="secondary"
            pending={control.pending === "cancel-step"}
            onClick={() =>
              void control.run({
                kind: "cancel-step",
                invocationId: step.invocationId,
                entryId: step.entryId,
              })
            }
          >
            Cancel step
          </Button>
        </div>
      ) : null;

    const beforeSections = (
      <>
        {stateAttention.map((item) => (
          <AttentionCard key={item.attentionId} item={item} inInstance />
        ))}
        {current ? (
          <section className={`stm-now stm-now--${tone}`} aria-label="Now">
            <p className="stm-now-eyebrow">
              <span
                className={`stm-now-dot${instance.phase === "executing" ? " stm-now-dot--breathing" : ""}`}
                aria-hidden="true"
              />
              <span>Now</span>
              {blockedBeforeStart || phase.length === 0 ? null : (
                <span className="stm-now-phase">{phase}</span>
              )}
            </p>
            {step === undefined ? (
              summary === null ? null : (
                <p className="stm-now-status">{summary}</p>
              )
            ) : blockedBeforeStart ? (
              <>
                <p className="stm-now-status">Blocked before start.</p>
                {cancelStep}
              </>
            ) : (
              <>
                <p className="stm-now-status">{stepStatusText(step, now, frozen)}</p>
                {step.deadlineAt === null ? null : (
                  <p className="stm-now-meta">
                    <time
                      dateTime={formatAbsolute(step.deadlineAt)}
                      title={new Date(step.deadlineAt).toLocaleString()}
                    >
                      {step.deadlineAt > now
                        ? `Deadline in ${formatRelativeDuration(step.deadlineAt - now)}`
                        : "Deadline passed"}
                    </time>
                  </p>
                )}
                {cancelStep}
              </>
            )}
            <PersonActions instance={instance} stateId={state.id} />
          </section>
        ) : null}
      </>
    );

    return (
      <StateInspector
        key={state.id}
        state={state}
        stateIndex={index}
        editable={false}
        published
        isInitial={definition.initialStateId === state.id}
        problems={[]}
        outgoing={definition.transitions.filter((edge) => edge.from === state.id)}
        incoming={definition.transitions.filter((edge) => edge.to === state.id)}
        edgeLabels={definition.layout.edgeLabels}
        stateTitles={stateTitles}
        contextSchema={definition.contextSchema}
        environments={[]}
        environmentLabels={environmentLabels(instance)}
        definition={definition}
        projectId={null}
        standingAuthority={authority}
        beforeSections={beforeSections}
        afterSections={<RecentVisits instanceId={instance.instanceId} stateId={state.id} />}
        dispatch={NOOP}
        onSelectTransition={(id) => onSelect({ kind: "transition", id })}
        onAddTransition={NOOP}
        onReorder={NOOP}
      />
    );
  }

  if (selection?.kind === "transition") {
    const index = definition.transitions.findIndex((edge) => edge.id === selection.id);
    const edge = definition.transitions[index];

    if (edge === undefined) return instancePanel;

    return (
      <TransitionInspector
        key={edge.id}
        edge={edge}
        index={index}
        states={definition.states}
        editable={false}
        problems={[]}
        edgeLabels={definition.layout.edgeLabels}
        hasCustomRoute={false}
        contextSchema={definition.contextSchema}
        dispatch={NOOP}
        onDelete={NOOP}
        onSelectState={(id) => onSelect({ kind: "state", id })}
        liveTaken={{
          lastAt:
            instance.lastTransition?.transitionId === edge.id ? instance.lastTransition.at : null,
        }}
      />
    );
  }

  return instancePanel;
}

function InstancePanel({
  instance,
  attention,
  onViewLog,
  lowerCards,
}: {
  instance: InstanceView;
  attention: readonly AttentionItem[];
  onViewLog(): void;
  lowerCards: ReactNode;
}) {
  const state = instance.definition.states.find((item) => item.id === instance.stateId);
  const stateTitle = state?.title ?? instance.stateId;
  const phase = phaseText(instance.phase);
  const summary = statusSummary(stateTitle, instance.summary);
  const lifecycle = lifecyclePresentation(instance.lifecycle, instance.unknownOutcomes.length > 0);
  const tone = nowTone(instance, false);

  return (
    <div className="stm-insp">
      <header className="stm-inspector-header stm-state-header">
        {state === undefined ? null : (
          <KindGlyph kind={state.kind} failure={isFailureEnd(state)} size="lg" />
        )}
        <div className="stm-state-header-text">
          <p className="stm-eyebrow">This instance</p>
          <h2 className="stm-inspector-title">{stateTitle}</h2>
          {summary === null ? null : <p className="stm-inspector-subtitle">{summary}</p>}
        </div>
      </header>
      {attention.map((item) => (
        <AttentionCard key={item.attentionId} item={item} inInstance />
      ))}
      <dl className="stm-run-summary">
        <div className={`stm-run-stat stm-run-stat--${tone}`}>
          <dt>Status</dt>
          <dd>
            <span
              className={`stm-now-dot${instance.phase === "executing" ? " stm-now-dot--breathing" : ""}`}
              aria-hidden="true"
            />
            {phase.length > 0 && instance.lifecycle === "running" ? phase : lifecycle.label}
          </dd>
        </div>
        <div className="stm-run-stat">
          <dt>Cycles</dt>
          <dd className="tabular-nums">{instance.cyclesCompleted}</dd>
        </div>
        <div className="stm-run-stat">
          <dt>Version</dt>
          <dd>v{instance.versionNumber}</dd>
        </div>
      </dl>
      <p className="stm-field-hint">Select a state or transition to see its details.</p>
      {lowerCards === null ? null : <div className="stm-insp-cards">{lowerCards}</div>}
      {instance.standingAuthority.length > 0 ? (
        <Section title="Standing authority (read only)">
          <ul className="stm-patch-list">
            {instance.standingAuthority.map((item) => (
              <li key={`${item.stateId}:${item.reference}`}>
                {item.stateId}: {item.reference} · {item.scope}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section title="Recent events">
        <InstanceLog instanceId={instance.instanceId} limit={5} compact />
        <div>
          <button type="button" className="stm-text-button" onClick={onViewLog}>
            Open full activity log
            <Icon name="ArrowRight" fallback="ChevronRight" aria-hidden />
          </button>
        </div>
      </Section>
      <Section title="Technical details" defaultOpen={false}>
        <KvGrid>
          <KvRow label="Version">v{instance.versionNumber}</KvRow>
          <KvRow label="Cycles completed">{instance.cyclesCompleted}</KvRow>
          <KvRow label="State id" mono>
            {instance.stateId}
          </KvRow>
          <KvRow label="Instance id" mono>
            {instance.instanceId}
          </KvRow>
        </KvGrid>
      </Section>
    </div>
  );
}

type OlderVisitsState = { kind: "idle" } | { kind: "loading" } | { kind: "error"; error: SmError };

type VisitsState =
  | { kind: "loading"; generation: number }
  | { kind: "error"; generation: number; error: SmError }
  | {
      kind: "ready";
      generation: number;
      visits: StateVisit[];
      cursor: number | null;
      retainedSince: number | null;
      older: OlderVisitsState;
    };

function RecentVisits({ instanceId, stateId }: { instanceId: string; stateId: string }) {
  const client = useSmClient();
  const now = useNow(true, 30_000);
  const [state, setState] = useState<VisitsState>({ kind: "loading", generation: 0 });
  const stateRef = useRef(state);
  stateRef.current = state;
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadInitial = useCallback(async () => {
    const generation = ++generationRef.current;
    setState({ kind: "loading", generation });

    try {
      const page = await client.call("sm_state_history", {
        instanceId,
        stateId,
        before: null,
        limit: 10,
      });

      if (!mountedRef.current || generationRef.current !== generation) return;

      setState({
        kind: "ready",
        generation,
        visits: page.visits,
        cursor: page.nextCursor,
        retainedSince: page.retainedSince,
        older: { kind: "idle" },
      });
    } catch (caught) {
      if (!mountedRef.current || generationRef.current !== generation) return;

      setState({
        kind: "error",
        generation,
        error: errorFromCatch(caught instanceof Error ? caught : null),
      });
    }
  }, [client, instanceId, stateId]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const loadOlder = async () => {
    const active = stateRef.current;

    if (active.kind !== "ready" || active.cursor === null || active.older.kind === "loading")
      return;

    const { generation, cursor } = active;

    setState((previous) =>
      previous.kind === "ready" && previous.generation === generation
        ? { ...previous, older: { kind: "loading" } }
        : previous,
    );

    try {
      const page = await client.call("sm_state_history", {
        instanceId,
        stateId,
        before: cursor,
        limit: 10,
      });

      if (!mountedRef.current || generationRef.current !== generation) return;

      setState((previous) =>
        previous.kind === "ready" && previous.generation === generation
          ? {
              ...previous,
              visits: [...previous.visits, ...page.visits],
              cursor: page.nextCursor,
              retainedSince: page.retainedSince,
              older: { kind: "idle" },
            }
          : previous,
      );
    } catch (caught) {
      if (!mountedRef.current || generationRef.current !== generation) return;

      const error = errorFromCatch(caught instanceof Error ? caught : null);

      setState((previous) =>
        previous.kind === "ready" && previous.generation === generation
          ? { ...previous, older: { kind: "error", error } }
          : previous,
      );
    }
  };

  const visits = state.kind === "ready" ? state.visits : null;
  const cursor = state.kind === "ready" ? state.cursor : null;
  const retainedSince = state.kind === "ready" ? state.retainedSince : null;

  const olderError =
    state.kind === "ready" && state.older.kind === "error" ? state.older.error : null;

  return (
    <Section title="Recent visits" defaultOpen={false}>
      {state.kind === "error" ? (
        <ErrorAlert error={state.error} onRetry={() => void loadInitial()} />
      ) : null}
      {visits !== null && visits.length === 0 ? (
        <p className="stm-empty-text">No visits in retained history.</p>
      ) : null}
      {visits !== null && visits.length > 0 ? (
        <ol className="stm-visit-list">
          {visits.map((visit) => (
            <li key={visit.entryId} className="stm-visit">
              <time
                className="stm-visit-time"
                dateTime={formatAbsolute(visit.enteredAt)}
                title={new Date(visit.enteredAt).toLocaleString()}
              >
                {formatRelative(visit.enteredAt, now)}
              </time>
              <span className="stm-visit-detail">
                {visit.exitedAt === null
                  ? "here now"
                  : `stayed ${formatDuration(visit.exitedAt - visit.enteredAt)}`}
                {visit.exitTrigger === null ? "" : ` · left on ${visit.exitTrigger}`}
                {visit.attempts > 0
                  ? ` · ${visit.attempts} attempt${visit.attempts === 1 ? "" : "s"}`
                  : ""}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {retainedSince === null ? null : (
        <p className="stm-field-hint">
          Showing visits since {new Date(retainedSince).toLocaleDateString()}; older detail
          compacted.
        </p>
      )}
      {olderError === null ? null : (
        <ErrorAlert error={olderError} onRetry={() => void loadOlder()} />
      )}
      {cursor === null ? null : (
        <div>
          <Button
            variant="ghost"
            pending={state.kind === "ready" && state.older.kind === "loading"}
            onClick={() => void loadOlder()}
          >
            Load older
          </Button>
        </div>
      )}
    </Section>
  );
}

function PersonActions({ instance, stateId }: { instance: InstanceView; stateId: string }) {
  const catalog = useEventCatalog(instance.instanceId);

  const actions = (catalog.data ?? []).filter(
    (entry) =>
      entry.personOnly &&
      entry.stateIds.includes(stateId) &&
      entry.subscriptionId !== null &&
      entry.epoch !== null,
  );

  if (actions.length === 0) return null;

  return (
    <div className="stm-person-actions">
      {actions.map((entry) => (
        <PersonActionButton
          key={`${entry.eventType}:${entry.epoch ?? 0}`}
          instance={instance}
          entry={entry}
          onExpired={catalog.refetch}
        />
      ))}
      <p className="stm-field-hint">
        This records a request from this Omnyo client. It enters a manual gate and authorizes
        nothing.
      </p>
    </div>
  );
}

type SignalSendState =
  | { kind: "idle"; scopeKey: string; requestId: string }
  | { kind: "sending"; scopeKey: string; requestId: string }
  | { kind: "sent"; scopeKey: string; requestId: string }
  | { kind: "failed"; scopeKey: string; requestId: string; error: SmError };

function PersonActionButton({
  instance,
  entry,
  onExpired,
}: {
  instance: InstanceView;
  entry: EventCatalogEntry;
  onExpired(): void;
}) {
  const client = useSmClient();
  const store = useQueryStore();
  const scopeKey = `${instance.instanceId}:${instance.entryId}:${entry.subscriptionId ?? ""}:${entry.epoch ?? ""}`;

  const [state, setState] = useState<SignalSendState>(() => ({
    kind: "idle",
    scopeKey,
    requestId: newRequestId(),
  }));

  const currentState: SignalSendState =
    state.scopeKey === scopeKey ? state : { kind: "idle", scopeKey, requestId: newRequestId() };

  const stateRef = useRef(currentState);
  stateRef.current = currentState;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const send = async () => {
    const active = stateRef.current;

    if (active.kind === "sending" || entry.subscriptionId === null || entry.epoch === null) return;

    const sendingState: SignalSendState = {
      kind: "sending",
      scopeKey: active.scopeKey,
      requestId: active.requestId,
    };

    stateRef.current = sendingState;
    setState(sendingState);

    try {
      await client.call("sm_instance_signal", {
        instanceId: instance.instanceId,
        entryId: instance.entryId,
        subscriptionId: entry.subscriptionId,
        epoch: entry.epoch,
        eventType: entry.eventType,
        payload: null,
        requestId: active.requestId,
      });

      if (!mountedRef.current || stateRef.current.scopeKey !== active.scopeKey) return;

      setState({ kind: "sent", scopeKey: active.scopeKey, requestId: newRequestId() });
      void store.fetch(`instance:${instance.instanceId}`);
    } catch (caught) {
      if (!mountedRef.current || stateRef.current.scopeKey !== active.scopeKey) return;

      const failure = errorFromCatch(caught instanceof Error ? caught : null);
      const expired = failure.code === "STALE_SUBSCRIPTION" || failure.code === "EXPIRED_RECEIPT";

      setState({
        kind: "failed",
        scopeKey: active.scopeKey,
        requestId: expired ? newRequestId() : active.requestId,
        error: failure,
      });

      if (expired) onExpired();
    }
  };

  return (
    <div className="stm-field">
      <div className="flex flex-wrap items-center gap-2">
        <Button pending={currentState.kind === "sending"} onClick={() => void send()}>
          Request {entry.label.toLowerCase()}
        </Button>
      </div>
      {currentState.kind === "sent" ? <p className="stm-field-hint">Request sent.</p> : null}
      {currentState.kind === "failed" ? <ErrorAlert error={currentState.error} /> : null}
    </div>
  );
}

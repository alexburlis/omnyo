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
import { formatDuration, phaseText, stepStatusText } from "../data/projection.js";
import { useQueryStore } from "../data/query.js";
import { Section } from "../inspector/fields.js";
import { StateInspector } from "../inspector/StateInspector.js";
import { TransitionInspector } from "../inspector/TransitionInspector.js";
import { InstanceLog } from "../log/InstanceLog.js";
import { Button, ErrorAlert, formatAbsolute, Pill } from "../primitives.js";
import type { Selection } from "../routes.js";
import type { ControlState } from "../run/useControl.js";

const NOOP = () => undefined;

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

  if (selection?.kind === "state") {
    const index = definition.states.findIndex((state) => state.id === selection.id);
    const state = definition.states[index];

    if (state === undefined)
      return <InstancePanel instance={instance} onViewLog={onViewLog} lowerCards={lowerCards} />;

    const current = instance.stateId === state.id;
    const step = current ? instance.steps.find((item) => item.stateId === state.id) : undefined;
    const authority = instance.standingAuthority.find((item) => item.stateId === state.id) ?? null;

    return (
      <div className="flex flex-col gap-3 pb-6">
        {attention
          .filter((item) => item.stateId === state.id)
          .map((item) => (
            <AttentionCard key={item.attentionId} item={item} />
          ))}
        {current ? (
          <Section title="Now">
            <p className="m-0 text-sm">
              <Pill tone="warning">Current</Pill> {phaseText(instance.phase)}
            </p>
            {step === undefined ? null : (
              <>
                <p className="m-0 text-sm">{stepStatusText(step, now, frozen)}</p>
                {step.deadlineAt === null ? null : (
                  <p className="text-xs text-muted-foreground">
                    Deadline {formatAbsolute(step.deadlineAt)}
                  </p>
                )}
                {step.status === "running" ||
                step.status === "pending" ||
                step.status === "dispatching" ? (
                  <Button
                    variant="ghost"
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
                ) : null}
              </>
            )}
            <PersonActions instance={instance} stateId={state.id} />
          </Section>
        ) : null}
        <RecentVisits instanceId={instance.instanceId} stateId={state.id} />
        <StateInspector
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
          projectId={null}
          standingAuthority={authority}
          dispatch={NOOP}
          onSelectTransition={(id) => onSelect({ kind: "transition", id })}
          onAddTransition={NOOP}
          onReorder={NOOP}
        />
      </div>
    );
  }

  if (selection?.kind === "transition") {
    const index = definition.transitions.findIndex((edge) => edge.id === selection.id);
    const edge = definition.transitions[index];

    if (edge === undefined)
      return <InstancePanel instance={instance} onViewLog={onViewLog} lowerCards={lowerCards} />;

    return (
      <TransitionInspector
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

  return (
    <>
      {attention.map((item) => (
        <AttentionCard key={item.attentionId} item={item} />
      ))}
      <InstancePanel instance={instance} onViewLog={onViewLog} lowerCards={lowerCards} />
    </>
  );
}

function InstancePanel({
  instance,
  onViewLog,
  lowerCards,
}: {
  instance: InstanceView;
  onViewLog(): void;
  lowerCards: ReactNode;
}) {
  const stateTitle =
    instance.definition.states.find((state) => state.id === instance.stateId)?.title ??
    instance.stateId;

  const phase = phaseText(instance.phase);

  return (
    <div className="flex flex-col gap-3 pb-6">
      <header className="stm-inspector-header">
        <p className="text-xs text-muted-foreground">This instance</p>
        <h2 className="m-0 text-sm font-semibold">{stateTitle}</h2>
        {phase.length > 0 ? <p className="m-0 text-sm">{phase}</p> : null}
        <p className="text-xs text-muted-foreground">
          Select a state or transition to see its details.
        </p>
      </header>
      {lowerCards === null ? null : <div className="flex flex-col gap-3">{lowerCards}</div>}
      {instance.standingAuthority.length > 0 ? (
        <Section title="Standing authority (read only)">
          <ul className="m-0 pl-4 flex flex-col gap-1">
            {instance.standingAuthority.map((item) => (
              <li key={`${item.stateId}:${item.reference}`} className="m-0 text-sm">
                {item.stateId}: <code className="font-mono">{item.reference}</code> · {item.scope}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section title="Recent events">
        <InstanceLog instanceId={instance.instanceId} limit={5} compact />
        <button type="button" className="stm-link m-0 text-sm" onClick={onViewLog}>
          Open full activity log
        </button>
      </Section>
      <Section title="Details" defaultOpen={false}>
        <dl className="flex flex-col gap-1 m-0">
          <div className="stm-kv-row">
            <dt className="text-muted-foreground">Version</dt>
            <dd>v{instance.versionNumber}</dd>
          </div>
          <div className="stm-kv-row">
            <dt className="text-muted-foreground">Cycles completed</dt>
            <dd>{instance.cyclesCompleted}</dd>
          </div>
          <div className="stm-kv-row">
            <dt className="text-muted-foreground">Instance id</dt>
            <dd className="font-mono [overflow-wrap:anywhere]">{instance.instanceId}</dd>
          </div>
        </dl>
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
        <p className="m-0 text-sm text-muted-foreground">No visits in retained history.</p>
      ) : null}
      <ul className="m-0 pl-4 flex flex-col gap-1">
        {(visits ?? []).map((visit) => (
          <li key={visit.entryId} className="m-0 text-sm">
            <time dateTime={formatAbsolute(visit.enteredAt)}>
              {new Date(visit.enteredAt).toLocaleString()}
            </time>
            {visit.exitedAt === null
              ? " · current"
              : ` · ${formatDuration(visit.exitedAt - visit.enteredAt)}`}
            {visit.exitTrigger === null ? "" : ` · left on ${visit.exitTrigger}`}
            {visit.attempts > 0
              ? ` · ${visit.attempts} attempt${visit.attempts === 1 ? "" : "s"}`
              : ""}
          </li>
        ))}
      </ul>
      {retainedSince === null ? null : (
        <p className="text-xs text-muted-foreground">
          Showing visits since {new Date(retainedSince).toLocaleDateString()}; older detail
          compacted.
        </p>
      )}
      {olderError === null ? null : (
        <ErrorAlert error={olderError} onRetry={() => void loadOlder()} />
      )}
      {cursor === null ? null : (
        <Button
          pending={state.kind === "ready" && state.older.kind === "loading"}
          onClick={() => void loadOlder()}
        >
          Load older
        </Button>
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
    <div className="flex flex-col gap-1.5">
      {actions.map((entry) => (
        <PersonActionButton
          key={`${entry.eventType}:${entry.epoch ?? 0}`}
          instance={instance}
          entry={entry}
          onExpired={catalog.refetch}
        />
      ))}
      <p className="m-0 text-xs text-muted-foreground">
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
      <Button pending={currentState.kind === "sending"} onClick={() => void send()}>
        Request {entry.label.toLowerCase()}
      </Button>
      {currentState.kind === "sent" ? (
        <p className="m-0 text-sm text-muted-foreground">Request sent.</p>
      ) : null}
      {currentState.kind === "failed" ? <ErrorAlert error={currentState.error} /> : null}
    </div>
  );
}

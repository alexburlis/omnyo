import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useAppNavigate,
  experimental_useThreadWork,
  useSdk,
  useRealtime,
} from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import {
  planRunChannel,
  planRunEventSchema,
  previewSchema,
  runSchema,
  type PlanPreview,
  type PlanReference,
  type Selection,
} from "./plan-contract";

type Plan = Extract<PlanPreview, { kind: "plan" }>;

export type Snapshot =
  | { kind: "loading" }
  | { kind: "not-plan" }
  | { kind: "unavailable" }
  | { kind: "ready"; plan: Plan }
  | { kind: "error"; message: string };

type Load = (reference: PlanReference) => Promise<PlanPreview>;

export type SyncTimer = ReturnType<typeof setTimeout>;

export type SyncPhase =
  | { kind: "idle"; generation: number }
  | { kind: "scheduled"; generation: number; timer: SyncTimer }
  | { kind: "loading"; generation: number; rerun: boolean };

export type SyncEvent =
  | { type: "SCHEDULE"; createTimer: () => SyncTimer }
  | { type: "TIMER_FIRED"; timer: SyncTimer }
  | { type: "REVALIDATE"; force: boolean }
  | { type: "SETTLE"; snapshot: Snapshot }
  | { type: "LAST_LISTENER_LEFT" }
  | { type: "LOAD_COMPLETED"; generation: number; snapshot: Snapshot; hasListeners: boolean };

export type SyncEffect =
  | { kind: "clear-timer"; timer: SyncTimer }
  | { kind: "start-load"; generation: number }
  | { kind: "publish"; snapshot: Snapshot };

export interface SyncTransition {
  phase: SyncPhase;
  effects: SyncEffect[];
}

export interface ExecuteKey {
  sha256: string;
  targetHostId?: string;
  requestId: string;
}

export type ExecuteState =
  | { kind: "idle"; lastKey: ExecuteKey | null }
  | { kind: "starting"; key: ExecuteKey }
  | { kind: "failed"; message: string; lastKey: ExecuteKey };

export type ExecuteEvent =
  | { type: "START"; sha256: string; targetHostId?: string; createRequestId: () => string }
  | { type: "SUCCEED" }
  | { type: "FAIL"; message: string }
  | { type: "DISMISS" };

interface Entry {
  snapshot: Snapshot;
  loadedAt: number;
  phase: SyncPhase;
  listeners: Set<() => void>;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionSyncPhase(phase: SyncPhase, event: SyncEvent): SyncTransition {
  switch (phase.kind) {
    case "idle":
      switch (event.type) {
        case "SCHEDULE":
          return {
            phase: { kind: "scheduled", generation: phase.generation, timer: event.createTimer() },
            effects: [],
          };
        case "TIMER_FIRED":
          return { phase, effects: [] };
        case "REVALIDATE":
          return {
            phase: { kind: "loading", generation: phase.generation, rerun: false },
            effects: [{ kind: "start-load", generation: phase.generation }],
          };
        case "SETTLE":
          return {
            phase: { kind: "idle", generation: phase.generation + 1 },
            effects: [{ kind: "publish", snapshot: event.snapshot }],
          };
        case "LAST_LISTENER_LEFT":
          return { phase, effects: [] };
        case "LOAD_COMPLETED":
          return { phase, effects: [] };
        default:
          return assertNever(event);
      }

    case "scheduled":
      switch (event.type) {
        case "SCHEDULE":
          return { phase, effects: [] };
        case "TIMER_FIRED":
          if (event.timer !== phase.timer) return { phase, effects: [] };

          return {
            phase: { kind: "loading", generation: phase.generation, rerun: false },
            effects: [{ kind: "start-load", generation: phase.generation }],
          };
        case "REVALIDATE":
          return {
            phase: { kind: "loading", generation: phase.generation, rerun: false },
            effects: [
              { kind: "clear-timer", timer: phase.timer },
              { kind: "start-load", generation: phase.generation },
            ],
          };
        case "SETTLE":
          return {
            phase: { kind: "idle", generation: phase.generation + 1 },
            effects: [
              { kind: "clear-timer", timer: phase.timer },
              { kind: "publish", snapshot: event.snapshot },
            ],
          };
        case "LAST_LISTENER_LEFT":
          return {
            phase: { kind: "idle", generation: phase.generation },
            effects: [{ kind: "clear-timer", timer: phase.timer }],
          };
        case "LOAD_COMPLETED":
          return { phase, effects: [] };
        default:
          return assertNever(event);
      }

    case "loading":
      switch (event.type) {
        case "SCHEDULE":
          return phase.rerun
            ? { phase, effects: [] }
            : {
                phase: { kind: "loading", generation: phase.generation, rerun: true },
                effects: [],
              };
        case "TIMER_FIRED":
          return { phase, effects: [] };
        case "REVALIDATE":
          return event.force && !phase.rerun
            ? { phase: { kind: "loading", generation: phase.generation, rerun: true }, effects: [] }
            : { phase, effects: [] };
        case "SETTLE":
          return {
            phase: { kind: "loading", generation: phase.generation + 1, rerun: phase.rerun },
            effects: [{ kind: "publish", snapshot: event.snapshot }],
          };
        case "LAST_LISTENER_LEFT":
          return phase.rerun
            ? {
                phase: { kind: "loading", generation: phase.generation, rerun: false },
                effects: [],
              }
            : { phase, effects: [] };
        case "LOAD_COMPLETED": {
          const effects: SyncEffect[] = [];

          if (event.generation === phase.generation) {
            effects.push({ kind: "publish", snapshot: event.snapshot });

            if (!phase.rerun || !event.hasListeners) {
              return { phase: { kind: "idle", generation: phase.generation }, effects };
            }
          } else if (!event.hasListeners) {
            return { phase: { kind: "idle", generation: phase.generation }, effects };
          }

          effects.push({ kind: "start-load", generation: phase.generation });

          return {
            phase: { kind: "loading", generation: phase.generation, rerun: false },
            effects,
          };
        }

        default:
          return assertNever(event);
      }

    default:
      return assertNever(phase);
  }
}

export function transitionExecuteState(state: ExecuteState, event: ExecuteEvent): ExecuteState {
  switch (state.kind) {
    case "idle":
      switch (event.type) {
        case "START": {
          const key =
            state.lastKey !== null &&
            state.lastKey.sha256 === event.sha256 &&
            state.lastKey.targetHostId === event.targetHostId
              ? state.lastKey
              : {
                  sha256: event.sha256,
                  targetHostId: event.targetHostId,
                  requestId: event.createRequestId(),
                };

          return { kind: "starting", key };
        }

        case "SUCCEED":
        case "FAIL":
        case "DISMISS":
          return state;
        default:
          return assertNever(event);
      }

    case "starting":
      switch (event.type) {
        case "START":
        case "DISMISS":
          return state;
        case "SUCCEED":
          return { kind: "idle", lastKey: null };
        case "FAIL":
          return { kind: "failed", message: event.message, lastKey: state.key };
        default:
          return assertNever(event);
      }

    case "failed":
      switch (event.type) {
        case "START":
        case "SUCCEED":
        case "FAIL":
          return state;
        case "DISMISS":
          return { kind: "idle", lastKey: state.lastKey };
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}

const freshForMs = 5_000;

const coalesceMs = 150;

const retainedEntries = 200;

const entries = new Map<string, Entry>();

const httpStatus = z.object({ status: z.number() });

function pursueAbsent(cause: unknown): boolean {
  const parsed = httpStatus.safeParse(cause);

  return parsed.success && (parsed.data.status === 404 || parsed.data.status === 503);
}

function entryFor(key: string): Entry {
  const existing = entries.get(key);

  if (existing !== undefined) return existing;

  const entry: Entry = {
    snapshot: { kind: "loading" },
    loadedAt: 0,
    phase: { kind: "idle", generation: 0 },
    listeners: new Set(),
  };

  entries.set(key, entry);

  for (const [other, candidate] of entries) {
    if (entries.size <= retainedEntries) break;

    if (other !== key && candidate.listeners.size === 0 && candidate.phase.kind === "idle")
      entries.delete(other);
  }

  return entry;
}

function publish(entry: Entry, snapshot: Snapshot) {
  entry.snapshot = snapshot;
  entry.loadedAt = Date.now();

  for (const listener of entry.listeners) listener();
}

function dispatchSync(
  entry: Entry,
  event: SyncEvent,
  context?: { reference: PlanReference; load: Load },
) {
  const { phase, effects } = transitionSyncPhase(entry.phase, event);
  entry.phase = phase;

  for (const effect of effects) {
    switch (effect.kind) {
      case "clear-timer":
        clearTimeout(effect.timer);
        break;
      case "publish":
        publish(entry, effect.snapshot);
        break;
      case "start-load":
        if (context === undefined) break;

        void context
          .load(context.reference)
          .then(
            (preview): Snapshot =>
              preview.kind === "plan" ? { kind: "ready", plan: preview } : preview,
            (cause: unknown): Snapshot =>
              pursueAbsent(cause)
                ? { kind: "unavailable" }
                : {
                    kind: "error",
                    message: cause instanceof Error ? cause.message : "Plan actions unavailable.",
                  },
          )
          .then((snapshot) => {
            dispatchSync(
              entry,
              {
                type: "LOAD_COMPLETED",
                generation: effect.generation,
                snapshot,
                hasListeners: entry.listeners.size > 0,
              },
              context,
            );
          });
        break;
      default:
        assertNever(effect);
    }
  }
}

function settle(key: string, snapshot: Snapshot) {
  dispatchSync(entryFor(key), { type: "SETTLE", snapshot });
}

function revalidate(key: string, reference: PlanReference, load: Load, maxAgeMs = 0) {
  const entry = entryFor(key);
  const force = maxAgeMs === 0;

  if (!force && Date.now() - entry.loadedAt < maxAgeMs) return;

  dispatchSync(entry, { type: "REVALIDATE", force }, { reference, load });
}

function schedule(key: string, reference: PlanReference, load: Load) {
  const entry = entryFor(key);

  if (entry.listeners.size === 0) return;

  dispatchSync(
    entry,
    {
      type: "SCHEDULE",
      createTimer: () => {
        const timer = setTimeout(() => {
          dispatchSync(entry, { type: "TIMER_FIRED", timer }, { reference, load });
        }, coalesceMs);

        return timer;
      },
    },
    { reference, load },
  );
}

const labels = {
  complete: "Completed",
  running: "Running",
  "in-progress": "In progress",
  blocked: "Blocked",
  stopped: "Stopped",
  "no-work": "No remaining steps",
  draft: "Draft",
};

const preparationResult = z.object({ delivery: z.enum(["sent", "queued", "stored", "waiting"]) });

const preparationLabels = {
  sent: "Preparation requested",
  queued: "Preparation queued",
  stored: "Preparation request saved",
  waiting: "Waiting to prepare",
};

type Preparation =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "requested"; delivery: z.infer<typeof preparationResult>["delivery"] }
  | { kind: "failed"; message: string };

function PrepareDraft({
  reference,
  plan,
  refresh,
}: {
  reference: PlanReference;
  plan: Plan;
  refresh: () => void;
}) {
  const sdk = useSdk();
  const work = experimental_useThreadWork(reference.sourceThreadId);

  const busy =
    work?.activity.some((item) => item.kind === "turn" || item.kind === "queue") ?? false;

  const wasBusy = useRef(busy);
  const [state, setState] = useState<Preparation>({ kind: "idle" });

  useEffect(() => {
    if (wasBusy.current && !busy) {
      setState({ kind: "idle" });
      refresh();
    }

    wasBusy.current = busy;
  }, [busy, refresh]);

  const prepare = async () => {
    if (state.kind !== "idle" || busy) return;
    setState({ kind: "sending" });

    try {
      const result = await sdk.plugins.callRpc({
        pluginId: "pursue",
        method: "pursue_plan_prepare",
        input: { ...reference, environmentId: plan.environmentId, sha256: plan.sha256 },
        outputSchema: preparationResult,
      });

      setState({ kind: "requested", delivery: result.delivery });
    } catch (cause) {
      setState({
        kind: "failed",
        message: cause instanceof Error ? cause.message : "Could not request preparation.",
      });
    }
  };

  if (state.kind === "failed" || state.kind === "requested")
    return (
      <>
        <span className="omnyo-inline-file__meta" role="status">
          {state.kind === "failed" ? state.message : preparationLabels[state.delivery]}
        </span>
        <button
          className="omnyo-inline-file__execute"
          onClick={() => {
            setState({ kind: "idle" });
            refresh();
          }}
        >
          Refresh
        </button>
      </>
    );

  return (
    <>
      <span className="omnyo-inline-file__meta" role="status">
        Draft
      </span>
      <button
        className="omnyo-inline-file__execute"
        disabled={busy || state.kind === "sending"}
        title={
          busy
            ? "Wait for this chat to finish."
            : "Ask this chat to update only the plan. Execution stays separate."
        }
        onClick={() => void prepare()}
      >
        {state.kind === "sending" ? "Requesting…" : "Prepare for execution"}
      </button>
    </>
  );
}

export function PlanAction({ href, sourceThreadId }: { href: string; sourceThreadId: string }) {
  const sdk = useSdk();
  const navigate = experimental_useAppNavigate();
  const key = `${sourceThreadId}\n${href}`;
  const reference = useMemo(() => ({ sourceThreadId, href }), [sourceThreadId, href]);
  const [targetHostId, setTargetHostId] = useState<string>();
  const [choice, setChoice] = useState<Selection | null>(null);
  const [executeState, setExecuteState] = useState<ExecuteState>({ kind: "idle", lastKey: null });
  const executeStateRef = useRef<ExecuteState>(executeState);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const dispatchExecute = useCallback((event: ExecuteEvent): ExecuteState => {
    const prev = executeStateRef.current;
    const next = transitionExecuteState(prev, event);
    executeStateRef.current = next;

    if (mountedRef.current && next !== prev) setExecuteState(next);

    return next;
  }, []);

  const load = useCallback<Load>(
    (input) =>
      sdk.plugins.callRpc({
        pluginId: "pursue",
        method: "pursue_plan_preview",
        input: { ...input, includeMachines: true },
        outputSchema: previewSchema,
      }),
    [sdk],
  );

  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = entryFor(key);
      entry.listeners.add(listener);

      return () => {
        entry.listeners.delete(listener);

        if (entry.listeners.size === 0) {
          dispatchSync(entry, { type: "LAST_LISTENER_LEFT" });
        }
      };
    },
    [key],
  );

  const snapshot = useSyncExternalStore(subscribe, () => entryFor(key).snapshot);

  const refresh = useCallback(
    (maxAgeMs?: number) => revalidate(key, reference, load, maxAgeMs),
    [key, reference, load],
  );

  useEffect(() => refresh(freshForMs), [refresh]);

  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === "visible") refresh(freshForMs);
    };

    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);

    return () => {
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);

  useRealtime(planRunChannel, (payload) => {
    const event = planRunEventSchema.safeParse(payload);
    const current = entryFor(key).snapshot;

    if (!event.success || current.kind !== "ready") return;
    const run = current.plan.run;

    if (
      run?.kind === "started"
        ? run.threadId === event.data.threadId
        : event.data.parentThreadId === sourceThreadId
    )
      schedule(key, reference, load);
  });

  const starting = executeState.kind === "starting";
  const failure = executeState.kind === "failed" ? executeState.message : null;

  if (failure !== null || snapshot.kind === "error")
    return (
      <div className="omnyo-inline-file__actions" role="status">
        <span className="omnyo-inline-file__action-error">
          Plan actions unavailable: {failure ?? (snapshot.kind === "error" ? snapshot.message : "")}
        </span>
        <button
          className="omnyo-inline-file__execute"
          onClick={() => {
            dispatchExecute({ type: "DISMISS" });
            refresh();
          }}
        >
          Refresh
        </button>
      </div>
    );

  if (snapshot.kind !== "ready") return null;

  const plan = snapshot.plan;
  const run = plan.run;
  const selection = choice ?? plan.selection;
  const machines = plan.machines;
  const hostId = targetHostId ?? machines?.sourceHostId;
  const machine = machines?.choices.find((item) => item.hostId === hostId);
  const remote = hostId !== machines?.sourceHostId;

  const selectionIssue =
    hostId && !machine
      ? "Machine unavailable. Choose another machine."
      : (machine?.unavailable ?? (choice === null && !remote ? plan.selectionIssue : null));

  const execution = plan.execution ?? {
    kind: "blocked",
    message: "Refresh plan actions to verify remaining work and ownership.",
  };

  const actionable = execution.kind === "actionable" && run === null && selection !== null;

  const execute = async () => {
    if (executeStateRef.current.kind === "starting") return;

    if (run?.kind === "started") {
      navigate.toThread(run.threadId);

      return;
    }

    if (run?.kind === "pending") {
      refresh();

      return;
    }

    if (!actionable || selection === null || selectionIssue !== null) return;

    const next = dispatchExecute({
      type: "START",
      sha256: plan.sha256,
      targetHostId,
      createRequestId: () => crypto.randomUUID(),
    });

    if (next.kind !== "starting") return;

    try {
      const result = await sdk.plugins.callRpc({
        pluginId: "pursue",
        method: "pursue_plan_execute",
        input: {
          sourceThreadId,
          href,
          ...next.key,
          environmentId: plan.environmentId,
          selection,
        },
        outputSchema: runSchema,
      });

      settle(key, {
        kind: "ready",
        plan: {
          ...plan,
          selection,
          run: result,
          execution:
            result.kind === "started"
              ? { kind: "running", threadId: result.threadId }
              : { kind: "blocked", message: result.message },
        },
      });

      dispatchExecute({ type: "SUCCEED" });

      if (mountedRef.current && result.kind === "started") navigate.toThread(result.threadId);
    } catch (cause) {
      dispatchExecute({
        type: "FAIL",
        message: cause instanceof Error ? cause.message : "Could not start the plan.",
      });
    }
  };

  return (
    <div className="omnyo-inline-file__actions" data-plan-action="true" aria-label="Plan execution">
      {actionable && machines ? (
        <label
          className="omnyo-inline-file__machine"
          title={machine ? "Run on " + machine.name : "Choose a machine"}
        >
          <Icon name="Laptop" aria-hidden="true" />
          {remote ? <span aria-hidden="true">{machine?.name ?? "Unavailable"}</span> : null}
          <Icon name="ChevronDown" aria-hidden="true" />
          <select
            aria-label="Execution machine"
            disabled={starting}
            value={hostId}
            onChange={(event) => {
              if (executeStateRef.current.kind === "starting") return;
              const next = event.currentTarget.value;
              setTargetHostId(next === machines.sourceHostId ? undefined : next);
            }}
          >
            {!machine ? (
              <option value={hostId} disabled>
                Unavailable
              </option>
            ) : null}
            {machines.choices.map((item) => (
              <option key={item.hostId} value={item.hostId} disabled={item.unavailable !== null}>
                {item.name}
                {item.hostId === machines.sourceHostId ? " (this chat)" : ""}
                {item.unavailable ? " · " + item.unavailable : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {actionable && selection !== null ? (
        <ProviderModelPicker
          key={hostId}
          routing={
            remote && targetHostId
              ? { kind: "host", hostId: targetHostId }
              : { kind: "environment", environmentId: plan.environmentId }
          }
          value={selection}
          onChange={(next) => {
            if (executeStateRef.current.kind !== "starting") setChoice(next);
          }}
          align="end"
          disabled={starting}
        />
      ) : execution.kind === "draft" && plan.state === "draft" && run === null ? (
        <PrepareDraft key={plan.sha256} reference={reference} plan={plan} refresh={refresh} />
      ) : execution.kind !== "actionable" ? (
        <span
          className="omnyo-inline-file__meta"
          role="status"
          title={"message" in execution ? execution.message : undefined}
        >
          {labels[execution.kind]}
        </span>
      ) : null}
      {actionable || run !== null ? (
        <button
          className="omnyo-inline-file__execute"
          disabled={starting || (run === null && selectionIssue !== null)}
          onClick={() => void execute()}
        >
          {starting
            ? "Starting…"
            : run?.kind === "started"
              ? "Open run"
              : run?.kind === "pending"
                ? "Check run"
                : "Execute"}
        </button>
      ) : null}
      {actionable && selectionIssue !== null ? (
        <span className="omnyo-inline-file__action-error" role="status">
          {selectionIssue}
        </span>
      ) : null}
      {run?.kind === "pending" ? (
        <span className="omnyo-inline-file__action-error" role="status">
          {run.message}
        </span>
      ) : null}
    </div>
  );
}

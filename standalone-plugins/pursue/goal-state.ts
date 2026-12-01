import type { ThreadGoal } from "./goal-menu.ts";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type ThreadGoalEntry =
  | { kind: "loading"; seq: number }
  | { kind: "loaded"; goal: ThreadGoal | null; seq: number }
  | { kind: "failed"; seq: number };

export type GoalStatesAction =
  | { kind: "start-load"; threadIds: readonly string[]; seq: number }
  | {
      kind: "finish-load";
      threadIds: readonly string[];
      goals: Record<string, ThreadGoal>;
      seq: number;
    }
  | { kind: "fail-load"; threadIds: readonly string[]; seq: number }
  | { kind: "apply"; threadId: string; goal: ThreadGoal | null; seq: number };

export function reduceGoalStates(
  state: ReadonlyMap<string, ThreadGoalEntry>,
  action: GoalStatesAction,
): ReadonlyMap<string, ThreadGoalEntry> {
  switch (action.kind) {
    case "start-load": {
      if (action.threadIds.length === 0) return state;
      const next = new Map(state);
      let changed = false;

      for (const id of action.threadIds) {
        const current = next.get(id);

        if (current === undefined || current.kind === "failed") {
          next.set(id, { kind: "loading", seq: action.seq });
          changed = true;
        } else if (current.kind === "loading" && action.seq > current.seq) {
          next.set(id, { kind: "loading", seq: action.seq });
          changed = true;
        }
      }

      return changed ? next : state;
    }

    case "finish-load": {
      if (action.threadIds.length === 0) return state;
      const next = new Map(state);
      let changed = false;

      for (const id of action.threadIds) {
        const current = next.get(id);

        if (current !== undefined && action.seq < current.seq) continue;
        next.set(id, { kind: "loaded", goal: action.goals[id] ?? null, seq: action.seq });
        changed = true;
      }

      return changed ? next : state;
    }

    case "fail-load": {
      if (action.threadIds.length === 0) return state;
      const next = new Map(state);
      let changed = false;

      for (const id of action.threadIds) {
        const current = next.get(id);

        if (current?.kind === "loaded") continue;

        if (current === undefined || action.seq >= current.seq) {
          next.set(id, { kind: "failed", seq: action.seq });
          changed = true;
        }
      }

      return changed ? next : state;
    }

    case "apply": {
      const current = state.get(action.threadId);

      if (current !== undefined && action.seq < current.seq) return state;
      const next = new Map(state);
      next.set(action.threadId, { kind: "loaded", goal: action.goal, seq: action.seq });

      return next;
    }

    default:
      return assertNever(action);
  }
}

export type RefBox<T> = { current: T };

export type GoalViews = {
  goals: ReadonlyMap<string, ThreadGoal | null>;
  failed: ReadonlySet<string>;
};

export function deriveGoalViews(entries: ReadonlyMap<string, ThreadGoalEntry>): GoalViews {
  const goals = new Map<string, ThreadGoal | null>();
  const failed = new Set<string>();

  for (const [id, entry] of entries) {
    switch (entry.kind) {
      case "loading":
        break;
      case "loaded":
        goals.set(id, entry.goal);
        break;
      case "failed":
        failed.add(id);
        break;
      default:
        return assertNever(entry);
    }
  }

  return { goals, failed };
}

export async function executeLoadGoalStates(params: {
  threadIds: readonly string[];
  seqRef: { current: number };
  mountedRef: { current: boolean };
  dispatch: (action: GoalStatesAction) => void;
  fetchGoals: (threadIds: readonly string[]) => Promise<Record<string, ThreadGoal>>;
}): Promise<void> {
  if (params.threadIds.length === 0) return;
  const seq = (params.seqRef.current += 1);

  if (params.mountedRef.current) {
    params.dispatch({ kind: "start-load", threadIds: params.threadIds, seq });
  }

  try {
    const goals = await params.fetchGoals(params.threadIds);

    if (!params.mountedRef.current) return;
    params.dispatch({ kind: "finish-load", threadIds: params.threadIds, goals, seq });
  } catch {
    if (!params.mountedRef.current) return;
    params.dispatch({ kind: "fail-load", threadIds: params.threadIds, seq });
  }
}

export type SubmitState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "failed"; message: string };

export type SubmitAction =
  | { kind: "start" }
  | { kind: "succeed" }
  | { kind: "fail"; message: string };

export function reduceSubmitState(state: SubmitState, action: SubmitAction): SubmitState {
  switch (action.kind) {
    case "start":
      return state.kind === "submitting" ? state : { kind: "submitting" };
    case "succeed":
      return state.kind === "submitting" ? { kind: "idle" } : state;
    case "fail":
      return state.kind === "submitting" ? { kind: "failed", message: action.message } : state;
    default:
      return assertNever(action);
  }
}

export async function executeGoalDialogSubmit(params: {
  threadId: string;
  stateRef: { current: SubmitState };
  mountedRef: { current: boolean };
  dispatch: (action: SubmitAction) => void;
  action: () => Promise<{ goal: ThreadGoal | null }>;
  apply: (threadId: string, goal: ThreadGoal | null) => void;
  closeDialog: () => void;
}): Promise<void> {
  if (params.stateRef.current.kind === "submitting") return;

  const startAction: SubmitAction = { kind: "start" };
  params.stateRef.current = reduceSubmitState(params.stateRef.current, startAction);

  if (params.mountedRef.current) params.dispatch(startAction);

  try {
    const result = await params.action();

    if (!params.mountedRef.current) return;
    params.apply(params.threadId, result.goal);

    const succeedAction: SubmitAction = { kind: "succeed" };
    params.stateRef.current = reduceSubmitState(params.stateRef.current, succeedAction);
    params.dispatch(succeedAction);
    params.closeDialog();
  } catch (cause) {
    if (!params.mountedRef.current) return;

    const failAction: SubmitAction = {
      kind: "fail",
      message: cause instanceof Error ? cause.message : String(cause),
    };

    params.stateRef.current = reduceSubmitState(params.stateRef.current, failAction);
    params.dispatch(failAction);
  }
}

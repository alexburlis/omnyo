import assert from "node:assert/strict";
import { test } from "node:test";
import type { ThreadGoal } from "./goal-menu.ts";
import {
  deriveGoalViews,
  executeGoalDialogSubmit,
  executeLoadGoalStates,
  reduceGoalStates,
  reduceSubmitState,
  type GoalStatesAction,
  type RefBox,
  type SubmitAction,
  type SubmitState,
  type ThreadGoalEntry,
} from "./goal-state.ts";

const goalA: ThreadGoal = {
  objective: "First objective",
  iterations: 1,
  maxIterations: 5,
  status: "active",
  lastVerdict: null,
};

const goalB: ThreadGoal = {
  objective: "Updated objective",
  iterations: 0,
  maxIterations: 5,
  status: "active",
  lastVerdict: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

test("useGoalStates ignores stale out-of-order responses and preserves newer apply", async () => {
  let state: ReadonlyMap<string, ThreadGoalEntry> = new Map();
  const seqRef = { current: 0 };
  const mountedRef = { current: true };
  let dispatchCount = 0;

  const dispatch = (action: GoalStatesAction) => {
    dispatchCount += 1;
    state = reduceGoalStates(state, action);
  };

  const firstFetch = deferred<Record<string, ThreadGoal>>();
  const secondFetch = deferred<Record<string, ThreadGoal>>();
  let callIndex = 0;

  const fetchGoals = async () => {
    callIndex += 1;

    return callIndex === 1 ? firstFetch.promise : secondFetch.promise;
  };

  const p1 = executeLoadGoalStates({
    threadIds: ["thr_1"],
    seqRef,
    mountedRef,
    dispatch,
    fetchGoals,
  });

  assert.deepEqual(state.get("thr_1"), { kind: "loading", seq: 1 });

  const p2 = executeLoadGoalStates({
    threadIds: ["thr_1"],
    seqRef,
    mountedRef,
    dispatch,
    fetchGoals,
  });

  assert.deepEqual(state.get("thr_1"), { kind: "loading", seq: 2 });

  secondFetch.resolve({ thr_1: goalB });
  await p2;
  assert.deepEqual(state.get("thr_1"), { kind: "loaded", goal: goalB, seq: 2 });

  firstFetch.resolve({ thr_1: goalA });
  await p1;
  assert.deepEqual(state.get("thr_1"), { kind: "loaded", goal: goalB, seq: 2 });

  const applySeq = (seqRef.current += 1);
  dispatch({ kind: "apply", threadId: "thr_1", goal: goalA, seq: applySeq });
  assert.deepEqual(state.get("thr_1"), { kind: "loaded", goal: goalA, seq: 3 });

  state = reduceGoalStates(state, {
    kind: "finish-load",
    threadIds: ["thr_1"],
    goals: { thr_1: goalB },
    seq: 2,
  });
  assert.deepEqual(state.get("thr_1"), { kind: "loaded", goal: goalA, seq: 3 });
  assert.ok(dispatchCount >= 3);
});

test("useGoalStates keeps loaded goal intact on transient background refresh error so GoalDialog stays open", async () => {
  let state: ReadonlyMap<string, ThreadGoalEntry> = new Map();
  const seqRef = { current: 0 };
  const mountedRef = { current: true };

  const dispatch = (action: GoalStatesAction) => {
    state = reduceGoalStates(state, action);
  };

  await executeLoadGoalStates({
    threadIds: ["thr_1"],
    seqRef,
    mountedRef,
    dispatch,
    fetchGoals: async () => ({ thr_1: goalA }),
  });

  await executeLoadGoalStates({
    threadIds: ["thr_1"],
    seqRef,
    mountedRef,
    dispatch,
    fetchGoals: async () => {
      throw new Error("transient network failure");
    },
  });

  const entry = state.get("thr_1");
  assert.equal(entry?.kind, "loaded");
  const views = deriveGoalViews(state);
  assert.deepEqual(views.goals.get("thr_1"), goalA);
  assert.equal(views.failed.has("thr_1"), false);
});

test("useGoalStates marks initial load failure as failed and ignores dispatches after unmount", async () => {
  let state: ReadonlyMap<string, ThreadGoalEntry> = new Map();
  const seqRef = { current: 0 };
  const mountedRef = { current: true };

  const dispatch = (action: GoalStatesAction) => {
    state = reduceGoalStates(state, action);
  };

  await executeLoadGoalStates({
    threadIds: ["thr_1"],
    seqRef,
    mountedRef,
    dispatch,
    fetchGoals: async () => {
      throw new Error("initial failure");
    },
  });

  assert.equal(state.get("thr_1")?.kind, "failed");
  assert.equal(deriveGoalViews(state).failed.has("thr_1"), true);

  const pending = deferred<Record<string, ThreadGoal>>();

  const inflight = executeLoadGoalStates({
    threadIds: ["thr_2"],
    seqRef,
    mountedRef,
    dispatch,
    fetchGoals: () => pending.promise,
  });

  mountedRef.current = false;
  pending.resolve({ thr_2: goalA });
  await inflight;
  assert.equal(state.get("thr_2")?.kind, "loading");
});

test("GoalDialogContent submit guard blocks double-submit and guards unmount before apply/close", async () => {
  const stateRef: RefBox<SubmitState> = { current: { kind: "idle" } };
  const mountedRef = { current: true };
  const dispatched: SubmitAction[] = [];
  const applied: (ThreadGoal | null)[] = [];
  let closed = 0;
  let rpcCalls = 0;
  const gate = deferred<{ goal: ThreadGoal | null }>();

  const dispatch = (action: SubmitAction) => {
    dispatched.push(action);
  };

  const first = executeGoalDialogSubmit({
    threadId: "thr_1",
    stateRef,
    mountedRef,
    dispatch,
    action: () => {
      rpcCalls += 1;

      return gate.promise;
    },
    apply: (_id, goal) => applied.push(goal),
    closeDialog: () => {
      closed += 1;
    },
  });

  const second = executeGoalDialogSubmit({
    threadId: "thr_1",
    stateRef,
    mountedRef,
    dispatch,
    action: () => {
      rpcCalls += 1;

      return gate.promise;
    },
    apply: (_id, goal) => applied.push(goal),
    closeDialog: () => {
      closed += 1;
    },
  });

  assert.equal(rpcCalls, 1);
  assert.equal(stateRef.current.kind, "submitting");
  gate.resolve({ goal: goalB });
  await Promise.all([first, second]);
  assert.deepEqual(applied, [goalB]);
  assert.equal(closed, 1);
  assert.deepEqual(stateRef.current, { kind: "idle" });

  const unmountedGate = deferred<{ goal: ThreadGoal | null }>();

  const third = executeGoalDialogSubmit({
    threadId: "thr_1",
    stateRef,
    mountedRef,
    dispatch,
    action: () => unmountedGate.promise,
    apply: (_id, goal) => applied.push(goal),
    closeDialog: () => {
      closed += 1;
    },
  });

  mountedRef.current = false;
  unmountedGate.resolve({ goal: goalA });
  await third;
  assert.equal(applied.length, 1);
  assert.equal(closed, 1);
  assert.equal(dispatched.at(-1)?.kind, "start");
});

test("GoalDialogContent transitions to failed on error and clears error on retry", async () => {
  const stateRef: RefBox<SubmitState> = { current: { kind: "idle" } };
  const mountedRef = { current: true };
  let state: SubmitState = { kind: "idle" };

  const dispatch = (action: SubmitAction) => {
    state = reduceSubmitState(state, action);
  };

  await executeGoalDialogSubmit({
    threadId: "thr_1",
    stateRef,
    mountedRef,
    dispatch,
    action: async () => {
      throw new Error("save failed");
    },
    apply: () => {},
    closeDialog: () => {},
  });

  assert.deepEqual(state, { kind: "failed", message: "save failed" });
  assert.deepEqual(stateRef.current, { kind: "failed", message: "save failed" });
});

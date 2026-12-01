import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { JobView } from "../contracts.ts";
import {
  createInitialQueuesPageState,
  createQueuesPageActions,
  reduceQueuesPageState,
  type QueuesPageEvent,
  type QueuesPageState,
} from "../queues-page-state.ts";

function makeJobView(id: string, state: JobView["state"] = "complete"): JobView {
  return {
    id,
    threadId: "thr_source",
    action: "new-chat",
    count: 1,
    reason: "Test route",
    state,
    routerThreadId: null,
    destinationThreadId: "thr_dest",
    createdAt: 1,
    updatedAt: 2,
    error: state === "error" ? "Incomplete handoff" : null,
  };
}

function deferred<T>() {
  let resolve: ((value: T) => void) | null = null;
  let reject: ((cause: Error) => void) | null = null;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve: (value: T) => resolve?.(value),
    reject: (cause: Error) => reject?.(cause),
  };
}

test("SM-017: initial load failure transitions loading -> load_failed without simultaneous loading and error", async () => {
  let state = createInitialQueuesPageState();
  let mounted = true;
  let seq = 0;
  let locked = false;
  const statusReq = deferred<{ enabled: boolean; jobs: JobView[] }>();

  const actions = createQueuesPageActions({
    rpc: {
      status: () => statusReq.promise,
      classify: async () => ({ started: true }),
      restore: async () => makeJobView("job_1", "restored"),
    },
    dispatch: (event) => {
      state = reduceQueuesPageState(state, event);
    },
    isMounted: () => mounted,
    nextRequestId: () => {
      seq += 1;

      return seq;
    },
    isActionLocked: () => locked,
    setActionLocked: (next) => {
      locked = next;
    },
  });

  actions.refresh();
  assert.deepEqual(state, { kind: "loading", requestId: 1 });
  statusReq.reject(new Error("Network error"));
  await setImmediate();
  assert.deepEqual(state, { kind: "load_failed", error: "Could not load queue routes." });
  mounted = false;
});

test("SM-017: stale refresh response does not overwrite newer refresh data", async () => {
  let state: QueuesPageState = createInitialQueuesPageState();
  let seq = 0;
  let locked = false;
  const firstStatus = deferred<{ enabled: boolean; jobs: JobView[] }>();
  const secondStatus = deferred<{ enabled: boolean; jobs: JobView[] }>();
  const queue = [firstStatus, secondStatus];

  const actions = createQueuesPageActions({
    rpc: {
      status: () => queue.shift()!.promise,
      classify: async () => ({ started: true }),
      restore: async () => makeJobView("job_1", "restored"),
    },
    dispatch: (event) => {
      state = reduceQueuesPageState(state, event);
    },
    isMounted: () => true,
    nextRequestId: () => {
      seq += 1;

      return seq;
    },
    isActionLocked: () => locked,
    setActionLocked: (next) => {
      locked = next;
    },
  });

  actions.refresh();
  actions.refresh();

  secondStatus.resolve({ enabled: true, jobs: [makeJobView("job_new")] });
  await setImmediate();
  assert.equal(state.kind, "ready");

  if (state.kind === "ready") {
    assert.equal(state.jobs[0]!.id, "job_new");
    assert.equal(state.enabled, true);
  }

  firstStatus.resolve({ enabled: false, jobs: [makeJobView("job_stale")] });
  await setImmediate();

  if (state.kind === "ready") {
    assert.equal(state.jobs[0]!.id, "job_new");
    assert.equal(state.enabled, true);
  }
});

test("SM-017: post-unmount RPC settlements never dispatch state updates", async () => {
  let state = createInitialQueuesPageState();
  const dispatched: QueuesPageEvent[] = [];
  let mounted = true;
  let seq = 0;
  let locked = false;
  const statusReq = deferred<{ enabled: boolean; jobs: JobView[] }>();
  const classifyReq = deferred<{ started: boolean }>();

  const actions = createQueuesPageActions({
    rpc: {
      status: () => statusReq.promise,
      classify: () => classifyReq.promise,
      restore: async () => makeJobView("job_1", "restored"),
    },
    dispatch: (event) => {
      dispatched.push(event);
      state = reduceQueuesPageState(state, event);
    },
    isMounted: () => mounted,
    nextRequestId: () => {
      seq += 1;

      return seq;
    },
    isActionLocked: () => locked,
    setActionLocked: (next) => {
      locked = next;
    },
  });

  actions.refresh();
  statusReq.resolve({ enabled: true, jobs: [makeJobView("job_1")] });
  await setImmediate();
  assert.equal(state.kind, "ready");
  const countBeforeClassify = dispatched.length;
  actions.classify(state.kind, "thr_source");
  assert.equal(dispatched.length, countBeforeClassify + 1);
  mounted = false;
  classifyReq.resolve({ started: true });
  await setImmediate();
  assert.equal(dispatched.length, countBeforeClassify + 1);
});

test("SM-017: double-click classify and restore are locked while busyAction is in flight", async () => {
  let state: QueuesPageState = {
    kind: "ready",
    jobs: [makeJobView("job_err", "error")],
    enabled: true,
    requestId: 1,
    busyAction: null,
    actionError: null,
  };

  let seq = 1;
  let locked = false;
  let classifyCalls = 0;
  let restoreCalls = 0;
  const classifyReq = deferred<{ started: boolean }>();
  const restoreReq = deferred<JobView>();

  const actions = createQueuesPageActions({
    rpc: {
      status: async () => ({ enabled: true, jobs: [makeJobView("job_err", "restored")] }),
      classify: () => {
        classifyCalls += 1;

        return classifyReq.promise;
      },
      restore: () => {
        restoreCalls += 1;

        return restoreReq.promise;
      },
    },
    dispatch: (event) => {
      state = reduceQueuesPageState(state, event);
    },
    isMounted: () => true,
    nextRequestId: () => {
      seq += 1;

      return seq;
    },
    isActionLocked: () => locked,
    setActionLocked: (next) => {
      locked = next;
    },
  });

  actions.classify(state.kind, "thr_source");
  actions.classify(state.kind, "thr_source");
  actions.restore(state.kind, "job_err");
  assert.equal(classifyCalls, 1);
  assert.equal(restoreCalls, 0);

  if (state.kind === "ready") {
    assert.deepEqual(state.busyAction, { kind: "classify" });
  }

  classifyReq.reject(new Error("Classify failed"));
  await setImmediate();

  if (state.kind === "ready") {
    assert.equal(state.busyAction, null);
    assert.equal(state.actionError, "Could not route this queue. Messages remain queued.");
  }

  actions.restore(state.kind, "job_err");
  actions.restore(state.kind, "job_err");
  assert.equal(restoreCalls, 1);

  if (state.kind === "ready") {
    assert.deepEqual(state.busyAction, { kind: "restore", jobId: "job_err" });
  }

  restoreReq.resolve(makeJobView("job_err", "restored"));
  await setImmediate();
  await setImmediate();

  if (state.kind === "ready") {
    assert.equal(state.busyAction, null);
    assert.equal(state.actionError, null);
    assert.equal(state.jobs[0]!.state, "restored");
  }
});

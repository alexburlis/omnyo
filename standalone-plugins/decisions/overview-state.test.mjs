import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRequestGate,
  deriveOverviewView,
  dispatchOpenIndexFetch,
  dispatchOverviewFetch,
  initialOpenIndexState,
  initialOverviewState,
  selectOpenIndexThreads,
  transitionOpenIndex,
  transitionOverview,
} from "./overview-state.ts";

function makeGroup(threadId, count = 1) {
  const decisions = Array.from({ length: count }, (_, index) => ({
    id: `decision-${threadId}-${index + 1}`,
    threadId,
    key: `D${index + 1}`,
    question: `Question ${index + 1}?`,
    context: null,
    kind: "choice",
    multiSelect: false,
    allowText: true,
    options: [
      { id: "a", label: "First", description: null, recommended: true },
      { id: "b", label: "Second", description: null, recommended: false },
    ],
    state: "open",
    answer: null,
    createdAt: 1,
    answeredAt: null,
    revision: 1,
  }));

  return {
    threadId,
    title: `Chat ${threadId}`,
    projectName: "Omnyo",
    decisions,
  };
}

async function flushMicrotasks() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

test("OverviewState prevents simultaneous alert and loading on initial failure and clears error on retry", () => {
  let state = initialOverviewState();
  assert.deepEqual(deriveOverviewView(state), { kind: "loading" });

  state = transitionOverview(state, { type: "request_started", requestId: 1 });
  assert.deepEqual(deriveOverviewView(state), { kind: "loading" });

  state = transitionOverview(state, {
    type: "request_failed",
    requestId: 1,
    error: "Overview RPC failed",
  });
  assert.equal(state.kind, "load_failed");
  assert.deepEqual(deriveOverviewView(state), {
    kind: "load_failed",
    error: "Overview RPC failed",
  });

  state = transitionOverview(state, { type: "request_started", requestId: 2 });
  assert.equal(state.kind, "loading");
  assert.deepEqual(deriveOverviewView(state), { kind: "loading" });

  state = transitionOverview(state, {
    type: "request_succeeded",
    requestId: 2,
    groups: [],
    partialError: null,
  });
  assert.deepEqual(deriveOverviewView(state), { kind: "empty", partialError: null });
});

test("OverviewState ignores stale responses and stale failures after a newer request starts", () => {
  let state = initialOverviewState();
  state = transitionOverview(state, { type: "request_started", requestId: 1 });
  state = transitionOverview(state, { type: "request_started", requestId: 2 });

  const newerGroup = makeGroup("thread-new", 2);
  state = transitionOverview(state, {
    type: "request_succeeded",
    requestId: 2,
    groups: [newerGroup],
    partialError: null,
  });

  assert.deepEqual(deriveOverviewView(state), {
    kind: "groups",
    groups: [newerGroup],
    partialError: null,
  });

  const afterStaleSuccess = transitionOverview(state, {
    type: "request_succeeded",
    requestId: 1,
    groups: [makeGroup("thread-old", 1)],
    partialError: "Stale partial error",
  });

  assert.deepEqual(afterStaleSuccess, state);

  const afterStaleFailure = transitionOverview(state, {
    type: "request_failed",
    requestId: 1,
    error: "Stale failure",
  });

  assert.deepEqual(afterStaleFailure, state);
});

test("OverviewState preserves loaded groups on refresh failure and clears partialError on recovery", () => {
  const group = makeGroup("thread-1", 1);
  let state = initialOverviewState();
  state = transitionOverview(state, { type: "request_started", requestId: 1 });
  state = transitionOverview(state, {
    type: "request_succeeded",
    requestId: 1,
    groups: [group],
    partialError: "One thread unavailable",
  });

  assert.deepEqual(deriveOverviewView(state), {
    kind: "groups",
    groups: [group],
    partialError: "One thread unavailable",
  });

  state = transitionOverview(state, { type: "request_started", requestId: 2 });
  assert.equal(state.kind, "ready");

  state = transitionOverview(state, {
    type: "request_failed",
    requestId: 2,
    error: "Temporary disconnect",
  });
  assert.deepEqual(deriveOverviewView(state), {
    kind: "groups",
    groups: [group],
    partialError: "Temporary disconnect",
  });

  state = transitionOverview(state, { type: "request_started", requestId: 3 });
  state = transitionOverview(state, {
    type: "request_succeeded",
    requestId: 3,
    groups: [group],
    partialError: null,
  });
  assert.deepEqual(deriveOverviewView(state), {
    kind: "groups",
    groups: [group],
    partialError: null,
  });
});

test("OpenIndexState ignores stale responses and errors so counts are never zeroed out", () => {
  let state = initialOpenIndexState();
  assert.deepEqual(selectOpenIndexThreads(state), []);

  state = transitionOpenIndex(state, { type: "request_started", requestId: 1 });
  state = transitionOpenIndex(state, { type: "request_started", requestId: 2 });

  state = transitionOpenIndex(state, {
    type: "request_succeeded",
    requestId: 2,
    threads: [{ threadId: "t1", count: 4 }],
  });
  assert.deepEqual(selectOpenIndexThreads(state), [{ threadId: "t1", count: 4 }]);

  state = transitionOpenIndex(state, {
    type: "request_succeeded",
    requestId: 1,
    threads: [],
  });
  assert.deepEqual(selectOpenIndexThreads(state), [{ threadId: "t1", count: 4 }]);

  state = transitionOpenIndex(state, { type: "request_failed", requestId: 1 });
  assert.deepEqual(selectOpenIndexThreads(state), [{ threadId: "t1", count: 4 }]);

  state = transitionOpenIndex(state, { type: "request_started", requestId: 3 });
  state = transitionOpenIndex(state, { type: "request_failed", requestId: 3 });
  assert.deepEqual(selectOpenIndexThreads(state), [{ threadId: "t1", count: 4 }]);

  state = transitionOpenIndex(state, { type: "request_started", requestId: 4 });
  state = transitionOpenIndex(state, {
    type: "request_succeeded",
    requestId: 4,
    threads: [],
  });
  assert.deepEqual(selectOpenIndexThreads(state), []);
});

test("dispatchOverviewFetch handles out-of-order settlement and suppresses unmounted dispatches", async () => {
  const gate = createRequestGate();
  let state = initialOverviewState();

  const dispatch = (event) => {
    state = transitionOverview(state, event);
  };

  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const formatError = (cause) => (cause instanceof Error ? cause.message : String(cause));

  dispatchOverviewFetch(() => first.promise, gate, dispatch, formatError);
  dispatchOverviewFetch(() => second.promise, gate, dispatch, formatError);

  const freshGroup = makeGroup("fresh", 3);
  second.resolve({ groups: [freshGroup], error: null });
  await flushMicrotasks();

  assert.deepEqual(deriveOverviewView(state), {
    kind: "groups",
    groups: [freshGroup],
    partialError: null,
  });

  first.reject(new Error("Stale overview rejection"));
  await flushMicrotasks();

  assert.deepEqual(deriveOverviewView(state), {
    kind: "groups",
    groups: [freshGroup],
    partialError: null,
  });

  const third = Promise.withResolvers();
  let unmountedDispatches = 0;
  dispatchOverviewFetch(
    () => third.promise,
    gate,
    () => {
      unmountedDispatches += 1;
    },
    formatError,
  );
  gate.unmount();
  third.resolve({ groups: [], error: null });
  await flushMicrotasks();

  assert.equal(unmountedDispatches, 0);
});

test("dispatchOpenIndexFetch handles out-of-order rejection and suppresses unmounted dispatches", async () => {
  const gate = createRequestGate();
  let state = initialOpenIndexState();

  const dispatch = (event) => {
    state = transitionOpenIndex(state, event);
  };

  const first = Promise.withResolvers();
  const second = Promise.withResolvers();

  dispatchOpenIndexFetch(() => first.promise, gate, dispatch);
  dispatchOpenIndexFetch(() => second.promise, gate, dispatch);

  second.resolve({ threads: [{ threadId: "t2", count: 5 }] });
  await flushMicrotasks();
  assert.deepEqual(selectOpenIndexThreads(state), [{ threadId: "t2", count: 5 }]);

  first.reject(new Error("Stale index failure"));
  await flushMicrotasks();
  assert.deepEqual(selectOpenIndexThreads(state), [{ threadId: "t2", count: 5 }]);

  const third = Promise.withResolvers();
  let unmountedDispatches = 0;
  dispatchOpenIndexFetch(
    () => third.promise,
    gate,
    () => {
      unmountedDispatches += 1;
    },
  );
  gate.unmount();
  third.reject(new Error("Unmounted failure"));
  await flushMicrotasks();

  assert.equal(unmountedDispatches, 0);
});

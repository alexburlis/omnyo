import assert from "node:assert/strict";
import test from "node:test";
import {
  reduceArchive,
  reduceReveal,
  reduceViewToggle,
  type ArchiveState,
  type RevealState,
  type ViewToggleState,
} from "../ui-machines.ts";

test("ViewToggleState invalidates in-flight refresh when CHOOSE_START fires", () => {
  let state: ViewToggleState = { tag: "loading", requestId: 0 };

  state = reduceViewToggle(state, { type: "REFRESH_START", requestId: 1 });
  assert.deepEqual(state, { tag: "loading", requestId: 1 });

  state = reduceViewToggle(state, {
    type: "CHOOSE_START",
    requestId: 2,
    target: "chat-groups/groups",
  });
  assert.deepEqual(state, {
    tag: "saving",
    provider: null,
    target: "chat-groups/groups",
    requestId: 2,
  });

  const afterStaleRefresh = reduceViewToggle(state, {
    type: "REFRESH_SUCCESS",
    requestId: 1,
    provider: "thread-list/thread-list",
  });

  assert.equal(afterStaleRefresh, state);

  const afterStaleRefreshError = reduceViewToggle(state, {
    type: "REFRESH_ERROR",
    requestId: 1,
  });

  assert.equal(afterStaleRefreshError, state);

  const duringSaveRefresh = reduceViewToggle(state, {
    type: "REFRESH_START",
    requestId: 3,
  });

  assert.equal(duringSaveRefresh, state);

  state = reduceViewToggle(state, {
    type: "CHOOSE_SUCCESS",
    requestId: 2,
    provider: "chat-groups/groups",
  });
  assert.deepEqual(state, {
    tag: "ready",
    provider: "chat-groups/groups",
    failed: false,
    requestId: 2,
  });
});

test("ViewToggleState restores previous provider and marks failed on CHOOSE_ERROR", () => {
  let state: ViewToggleState = {
    tag: "ready",
    provider: "thread-list/thread-list",
    failed: false,
    requestId: 1,
  };

  state = reduceViewToggle(state, {
    type: "CHOOSE_START",
    requestId: 2,
    target: "chat-groups/groups",
  });
  state = reduceViewToggle(state, { type: "CHOOSE_ERROR", requestId: 2 });
  assert.deepEqual(state, {
    tag: "ready",
    provider: "thread-list/thread-list",
    failed: true,
    requestId: 2,
  });
});

test("ArchiveState clears failed when archive suggestion disappears", () => {
  let state: ArchiveState = { tag: "idle" };

  state = reduceArchive(state, { type: "ARCHIVE_START" });
  assert.deepEqual(state, { tag: "archiving" });
  assert.equal(reduceArchive(state, { type: "ARCHIVE_START" }), state);

  state = reduceArchive(state, { type: "ARCHIVE_ERROR" });
  assert.deepEqual(state, { tag: "failed" });

  state = reduceArchive(state, { type: "SUGGESTION_CLEARED" });
  assert.deepEqual(state, { tag: "idle" });
  assert.equal(reduceArchive(state, { type: "SUGGESTION_CLEARED" }), state);
});

test("RevealState keeps initial root idle, reveals initial child, and clears pending on collapse or null activeThreadId", () => {
  const initialRoot = reduceReveal(
    { tag: "awaiting_initial_ready" },
    { type: "READY", activeThreadId: "thr_root", isChild: false },
  );

  assert.deepEqual(initialRoot, { tag: "idle", lastActiveId: "thr_root" });

  const initialChild = reduceReveal(
    { tag: "awaiting_initial_ready" },
    { type: "READY", activeThreadId: "thr_child", isChild: true },
  );

  assert.deepEqual(initialChild, {
    tag: "pending",
    targetId: "thr_child",
    lastActiveId: "thr_child",
  });

  const completed = reduceReveal(initialChild, {
    type: "REVEAL_COMPLETED",
    targetId: "thr_child",
  });

  assert.deepEqual(completed, { tag: "idle", lastActiveId: "thr_child" });

  let missing: RevealState = reduceReveal(completed, {
    type: "ACTIVE_CHANGED",
    activeThreadId: "thr_missing",
  });

  assert.deepEqual(missing, {
    tag: "pending",
    targetId: "thr_missing",
    lastActiveId: "thr_missing",
  });

  missing = reduceReveal(missing, { type: "USER_TOGGLED_COLLAPSE" });
  assert.deepEqual(missing, { tag: "idle", lastActiveId: "thr_missing" });

  const repending = reduceReveal(missing, {
    type: "ACTIVE_CHANGED",
    activeThreadId: "thr_other",
  });

  assert.deepEqual(repending, {
    tag: "pending",
    targetId: "thr_other",
    lastActiveId: "thr_other",
  });

  const clearedByNull = reduceReveal(repending, {
    type: "ACTIVE_CHANGED",
    activeThreadId: null,
  });

  assert.deepEqual(clearedByNull, { tag: "idle", lastActiveId: null });
});

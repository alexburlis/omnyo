import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import {
  branchErrorMessage,
  createBranchStore,
  executeBranch,
  getForkPhase,
  isBranchBusy,
  reduceTreeReveal,
  resolveCommittedTitle,
  transitionRename,
  uncollapseThreadAncestors,
  type RenameState,
  type TreeRevealState,
} from "../branch-fsm.ts";
import { branchForest } from "../tree.ts";

function makeThread(
  id: string,
  overrides: {
    projectId?: string;
    sourceThreadId?: string | null;
    originKind?: "fork" | null;
    sectionId?: string | null;
    isPinned?: boolean;
  } = {},
): PluginSidebarThread {
  return {
    id,
    projectId: overrides.projectId ?? "proj_1",
    parentThreadId: null,
    sourceThreadId: overrides.sourceThreadId ?? null,
    originKind: overrides.originKind ?? null,
    sectionId: overrides.sectionId ?? null,
    title: id,
    titleFallback: null,
    displayTitle: id,
    href: `/projects/proj_1/threads/${id}`,
    archivedAt: null,
    pinnedAt: overrides.isPinned ? 100 : null,
    pinSortKey: null,
    experimental_shelvedAt: null,
    isPinned: overrides.isPinned ?? false,
    isArchived: false,
    isHidden: false,
    isUnread: false,
    hasPendingInteraction: false,
    queuedWork: null,
    status: "idle",
    indicator: null,
    indicatorLabel: null,
    createdAt: 100,
    updatedAt: 100,
    environment: null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe("SM-028 BranchStore", () => {
  it("allows branching thread B immediately after switching from in-flight thread A", async () => {
    const store = createBranchStore();
    const forkA = deferred<{ id: string }>();
    const forkB = deferred<{ id: string }>();
    const navigated: string[] = [];

    const runA = executeBranch(store, {
      sourceThreadId: "thread_A",
      pluginId: "branch-tree",
      fork: () => forkA.promise,
      navigateToThread: (id) => navigated.push(id),
      listUiPreferences: async () => ({
        preferences: {
          "sidebar.threadListProvider": { value: "branch-tree/tree", revision: 1 },
        },
      }),
      setUiPreference: async () => {},
      onViewSwitchError: () => {},
      onForkError: () => {},
    });

    assert.equal(isBranchBusy(store.getSnapshot(), "thread_A"), true);
    assert.equal(isBranchBusy(store.getSnapshot(), "thread_B"), false);
    assert.deepEqual(getForkPhase(store.getSnapshot(), "thread_A"), { kind: "forking" });
    assert.deepEqual(getForkPhase(store.getSnapshot(), "thread_B"), { kind: "idle" });

    const runB = executeBranch(store, {
      sourceThreadId: "thread_B",
      pluginId: "branch-tree",
      fork: () => forkB.promise,
      navigateToThread: (id) => navigated.push(id),
      listUiPreferences: async () => ({
        preferences: {
          "sidebar.threadListProvider": { value: "branch-tree/tree", revision: 1 },
        },
      }),
      setUiPreference: async () => {},
      onViewSwitchError: () => {},
      onForkError: () => {},
    });

    assert.equal(isBranchBusy(store.getSnapshot(), "thread_B"), true);

    forkB.resolve({ id: "child_B" });
    await runB;
    assert.deepEqual(navigated, ["child_B"]);
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_B");
    assert.equal(isBranchBusy(store.getSnapshot(), "thread_B"), false);
    assert.equal(isBranchBusy(store.getSnapshot(), "thread_A"), true);

    forkA.resolve({ id: "child_A" });
    await runA;
    assert.deepEqual(navigated, ["child_B", "child_A"]);
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_A");
    assert.equal(isBranchBusy(store.getSnapshot(), "thread_A"), false);
  });

  it("deduplicates cross-surface BranchButton and ChatRow triggers during forking and switching_view", async () => {
    const store = createBranchStore();
    const forkDeferred = deferred<{ id: string }>();
    const prefSetDeferred = deferred<void>();
    let forkCalls = 0;
    let navigateCalls = 0;
    let listPrefCalls = 0;
    let setPrefCalls = 0;

    const makeOptions = () => ({
      sourceThreadId: "thread_A",
      pluginId: "branch-tree",
      fork: () => {
        forkCalls += 1;

        return forkDeferred.promise;
      },
      navigateToThread: () => {
        navigateCalls += 1;
      },
      listUiPreferences: async () => {
        listPrefCalls += 1;

        return {
          preferences: {
            "sidebar.threadListProvider": { value: "thread-list/thread-list", revision: 7 },
          },
        };
      },
      setUiPreference: () => {
        setPrefCalls += 1;

        return prefSetDeferred.promise;
      },
      onViewSwitchError: () => {},
      onForkError: () => {},
    });

    const headerClick = executeBranch(store, makeOptions());
    const rowClick = executeBranch(store, makeOptions());

    assert.equal(forkCalls, 1);

    forkDeferred.resolve({ id: "child_1" });
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(getForkPhase(store.getSnapshot(), "thread_A"), {
      kind: "switching_view",
      childThreadId: "child_1",
    });

    const menuClickDuringViewSwitch = executeBranch(store, makeOptions());

    prefSetDeferred.resolve();
    await Promise.all([headerClick, rowClick, menuClickDuringViewSwitch]);

    assert.equal(forkCalls, 1);
    assert.equal(navigateCalls, 1);
    assert.equal(listPrefCalls, 1);
    assert.equal(setPrefCalls, 1);
    assert.deepEqual(getForkPhase(store.getSnapshot(), "thread_A"), { kind: "idle" });
  });

  it("maintains single-slot pendingFocusThreadId without unbounded Set growth", () => {
    const store = createBranchStore();

    assert.equal(store.startFork("thread_A"), true);
    store.completeFork("thread_A", "child_1");
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_1");

    assert.equal(store.startFork("thread_B"), true);
    store.completeFork("thread_B", "child_2");
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_2");

    assert.equal(store.consumePendingFocus("child_1"), false);
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_2");

    assert.equal(store.consumePendingFocus("child_2"), true);
    assert.equal(store.getSnapshot().pendingFocusThreadId, null);

    store.finishViewSwitch("thread_A");
    store.finishViewSwitch("thread_B");
    assert.equal(store.getSnapshot().phases.size, 0);

    assert.equal(store.startFork("thread_C"), true);
    store.completeFork("thread_C", "child_3");
    store.clearPendingFocusIfDifferent("child_3");
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_3");

    store.clearPendingFocusIfDifferent("thread_D");
    assert.equal(store.getSnapshot().pendingFocusThreadId, null);
  });

  it("resets phase to idle on fork or view-switch errors and notifies listeners", async () => {
    const store = createBranchStore();
    let notifications = 0;

    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    const forkErrors: string[] = [];

    await executeBranch(store, {
      sourceThreadId: "thread_A",
      pluginId: "branch-tree",
      fork: async () => {
        throw new Error("no active session");
      },
      navigateToThread: () => {},
      listUiPreferences: async () => ({
        preferences: {
          "sidebar.threadListProvider": { value: "branch-tree/tree", revision: 1 },
        },
      }),
      setUiPreference: async () => {},
      onViewSwitchError: () => {},
      onForkError: (message) => forkErrors.push(message),
    });

    assert.deepEqual(forkErrors, [branchErrorMessage("no active session")]);
    assert.equal(isBranchBusy(store.getSnapshot(), "thread_A"), false);
    assert.equal(store.getSnapshot().pendingFocusThreadId, null);

    let viewSwitchErrors = 0;

    await executeBranch(store, {
      sourceThreadId: "thread_B",
      pluginId: "branch-tree",
      fork: async () => ({ id: "child_B" }),
      navigateToThread: () => {},
      listUiPreferences: async () => ({
        preferences: {
          "sidebar.threadListProvider": { value: "thread-list/thread-list", revision: 2 },
        },
      }),
      setUiPreference: async () => {
        throw new Error("revision conflict");
      },
      onViewSwitchError: () => {
        viewSwitchErrors += 1;
      },
      onForkError: () => {},
    });

    assert.equal(viewSwitchErrors, 1);
    assert.equal(isBranchBusy(store.getSnapshot(), "thread_B"), false);
    assert.equal(store.getSnapshot().pendingFocusThreadId, "child_B");

    const beforeUnsub = notifications;
    unsubscribe();
    store.consumePendingFocus("child_B");
    assert.equal(notifications, beforeUnsub);
  });
});

describe("SM-029 RenameState", () => {
  it("transitions synchronously to viewing on CANCEL so subsequent blur COMMIT is a no-op", () => {
    let state: RenameState = { kind: "viewing" };

    const started = transitionRename(state, { type: "START", title: "Original" });
    state = started.next;
    assert.deepEqual(state, { kind: "editing", draft: "Original" });
    assert.equal(started.committedDraft, null);

    const changed = transitionRename(state, { type: "CHANGE", draft: "Should cancel" });
    state = changed.next;
    assert.deepEqual(state, { kind: "editing", draft: "Should cancel" });

    const cancelled = transitionRename(state, { type: "CANCEL" });
    state = cancelled.next;
    assert.deepEqual(state, { kind: "viewing" });
    assert.equal(cancelled.committedDraft, null);

    const blurCommit = transitionRename(state, { type: "COMMIT" });
    state = blurCommit.next;
    assert.deepEqual(state, { kind: "viewing" });
    assert.equal(blurCommit.committedDraft, null);
  });

  it("prevents duplicate commits on double-blur", () => {
    let state: RenameState = { kind: "viewing" };

    state = transitionRename(state, { type: "START", title: "Old" }).next;
    state = transitionRename(state, { type: "CHANGE", draft: "  Updated Title  " }).next;

    const firstCommit = transitionRename(state, { type: "COMMIT" });
    state = firstCommit.next;
    assert.deepEqual(state, { kind: "viewing" });
    assert.equal(firstCommit.committedDraft, "  Updated Title  ");
    assert.equal(resolveCommittedTitle(firstCommit.committedDraft, "Old"), "Updated Title");

    const secondCommit = transitionRename(state, { type: "COMMIT" });
    state = secondCommit.next;
    assert.deepEqual(state, { kind: "viewing" });
    assert.equal(secondCommit.committedDraft, null);
  });

  it("ignores blank or unchanged committed titles", () => {
    assert.equal(resolveCommittedTitle("   ", "Original"), null);
    assert.equal(resolveCommittedTitle("Original", "Original"), null);
    assert.equal(resolveCommittedTitle("  Original  ", "Original"), null);
    assert.equal(resolveCommittedTitle("Renamed", "Original"), "Renamed");
  });
});

describe("SM-030 TreeRevealState", () => {
  it("resets to idle on null so A -> null -> collapse parent -> A reveals and scrolls A again", () => {
    const forest = branchForest([
      makeThread("root", { sectionId: "sec_1" }),
      makeThread("child", { sourceThreadId: "root", originKind: "fork" }),
      makeThread("leaf", { sourceThreadId: "child", originKind: "fork" }),
    ]);

    let state: TreeRevealState = { kind: "idle" };

    state = reduceTreeReveal(state, { type: "ACTIVE_THREAD_CHANGED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "pending_reveal", threadId: "leaf" });

    state = reduceTreeReveal(state, { type: "REVEALED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "pending_scroll", threadId: "leaf" });

    state = reduceTreeReveal(state, { type: "SCROLLED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "settled", threadId: "leaf" });

    state = reduceTreeReveal(state, { type: "ACTIVE_THREAD_CHANGED", threadId: null });
    assert.deepEqual(state, { kind: "idle" });

    const collapsedAfterUserToggle = new Set(["chat:root", "section:proj_1:sec_1"]);

    state = reduceTreeReveal(state, { type: "ACTIVE_THREAD_CHANGED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "pending_reveal", threadId: "leaf" });

    const uncollapsed = uncollapseThreadAncestors(collapsedAfterUserToggle, forest, "leaf");
    assert.ok(uncollapsed !== null);
    assert.equal(uncollapsed.has("chat:root"), false);
    assert.equal(uncollapsed.has("section:proj_1:sec_1"), false);

    state = reduceTreeReveal(state, { type: "REVEALED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "pending_scroll", threadId: "leaf" });

    state = reduceTreeReveal(state, { type: "SCROLLED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "settled", threadId: "leaf" });
  });

  it("returns null from uncollapseThreadAncestors when no ancestors are collapsed", () => {
    const forest = branchForest([
      makeThread("root"),
      makeThread("child", { sourceThreadId: "root", originKind: "fork" }),
    ]);

    const collapsed = new Set(["chat:unrelated"]);
    const next = uncollapseThreadAncestors(collapsed, forest, "child");

    assert.equal(next, null);
  });

  it("stays settled when activeThreadId does not change and ignores stale reveal/scroll events", () => {
    let state: TreeRevealState = { kind: "settled", threadId: "leaf" };

    state = reduceTreeReveal(state, { type: "ACTIVE_THREAD_CHANGED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "settled", threadId: "leaf" });

    state = reduceTreeReveal(state, { type: "ACTIVE_THREAD_CHANGED", threadId: "next" });
    assert.deepEqual(state, { kind: "pending_reveal", threadId: "next" });

    state = reduceTreeReveal(state, { type: "REVEALED", threadId: "leaf" });
    assert.deepEqual(state, { kind: "pending_reveal", threadId: "next" });

    state = reduceTreeReveal(state, { type: "SCROLLED", threadId: "next" });
    assert.deepEqual(state, { kind: "pending_reveal", threadId: "next" });
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import type { PluginSidebarThread, PluginSidebarThreadRowStatus } from "@omnyo/plugin-sdk/app";
import { chatTree } from "../groups.ts";
import {
  WorkflowActivityMachine,
  type WorkflowActivityCommand,
} from "../workflow-activity-machine.ts";

function makeThread(
  id: string,
  overrides: {
    parentThreadId?: string | null;
    isUnread?: boolean;
    hasPendingInteraction?: boolean;
  } = {},
): PluginSidebarThread {
  return {
    id,
    projectId: "proj_1",
    parentThreadId: overrides.parentThreadId ?? null,
    title: id,
    displayTitle: id,
    href: `/threads/${id}`,
    isHidden: false,
    isArchived: false,
    isUnread: overrides.isUnread ?? false,
    isPinned: false,
    hasPendingInteraction: overrides.hasPendingInteraction ?? false,
    indicator: null,
    indicatorLabel: null,
    runtimeStatus: "idle",
    status: "idle",
    queuedWork: "none",
    activity: {},
    latestAttentionAt: 1000,
    updatedAt: 1000,
    experimental_shelvedAt: null,
    environment: null,
  };
}

function readyStatus(): PluginSidebarThreadRowStatus {
  return {
    icon: "Archive",
    label: "Ready to archive",
    tone: "success",
  };
}

function makeIds(count: number): string[] {
  const result: string[] = [];

  for (let index = 0; index < count; index += 1) result.push(`thr_${index}`);

  return result;
}

function runCheckCommands(
  machine: WorkflowActivityMachine,
  commands: readonly WorkflowActivityCommand[],
  now: number,
  workingById: ReadonlyMap<string, boolean>,
) {
  let emissions = 0;
  let rpcCount = 0;
  const pending: WorkflowActivityCommand[] = [...commands];

  while (pending.length > 0) {
    const command = pending.shift();

    if (command === undefined) break;

    if (command.type !== "CHECK_THREAD") continue;
    rpcCount += 1;

    const step = machine.dispatch({
      type: "RPC_SUCCEEDED",
      id: command.threadId,
      epoch: command.epoch,
      revision: command.revision,
      working: workingById.get(command.threadId) ?? false,
      now,
    });

    if (step.snapshotChanged) emissions += 1;

    for (const next of step.commands) pending.push(next);
  }

  return { emissions, rpcCount };
}

test("chatTree suppresses Ready when workflow activity is uncertain and rolls up hidden work", () => {
  const parent = makeThread("thr_parent");
  const child = makeThread("thr_child", { parentThreadId: "thr_parent" });

  const statuses = new Map<string, PluginSidebarThreadRowStatus>([["thr_parent", readyStatus()]]);

  const uncertainChild = chatTree([parent, child], statuses, new Set(), new Set(["thr_child"]));
  assert.equal(uncertainChild.nodes.get("thr_parent")?.group, "unfinished");

  const workingChild = chatTree([parent, child], statuses, new Set(["thr_child"]), new Set());
  assert.equal(workingChild.nodes.get("thr_parent")?.group, "working");

  const inputParent = makeThread("thr_parent", { hasPendingInteraction: true });

  const inputBeatsWorking = chatTree(
    [inputParent, child],
    statuses,
    new Set(["thr_child"]),
    new Set(),
  );

  assert.equal(inputBeatsWorking.nodes.get("thr_parent")?.group, "read-needs-you");
});

test("WorkflowActivityMachine queues rediscovery when system:changed fires mid-discovery", () => {
  const machine = new WorkflowActivityMachine(["thr_1"], "thr_1");
  assert.deepEqual(machine.snapshot.uncertain, new Set(["thr_1"]));

  const start = machine.dispatch({ type: "DISCOVER_REQUESTED" });
  assert.deepEqual(start.commands, [{ type: "DISCOVER_PLUGINS" }]);

  const midDiscovery = machine.dispatch({ type: "DISCOVER_REQUESTED" });
  assert.deepEqual(midDiscovery.commands, []);

  const staleDisable = machine.dispatch({
    type: "DISCOVER_SUCCEEDED",
    workflowEnabled: false,
    now: 100,
  });

  assert.deepEqual(staleDisable.commands, [{ type: "DISCOVER_PLUGINS" }]);

  const freshEnable = machine.dispatch({
    type: "DISCOVER_SUCCEEDED",
    workflowEnabled: true,
    now: 200,
  });

  assert.deepEqual(freshEnable.commands, [
    { type: "CHECK_THREAD", threadId: "thr_1", epoch: 2, revision: 0 },
  ]);
});

test("WorkflowActivityMachine reconciles 100->101 threads in place with 1 RPC", () => {
  const ids100 = makeIds(100);
  const machine = new WorkflowActivityMachine(ids100, null);

  machine.dispatch({ type: "DISCOVER_REQUESTED" });

  const discovered = machine.dispatch({
    type: "DISCOVER_SUCCEEDED",
    workflowEnabled: true,
    now: 1000,
  });

  const initial = runCheckCommands(machine, discovered.commands, 1000, new Map());
  assert.equal(initial.rpcCount, 100);
  assert.equal(machine.snapshot.uncertain.size, 0);
  assert.equal(machine.snapshot.working.size, 0);
  assert.equal(machine.snapshot.failed, false);

  const ids101 = [...ids100, "thr_100"];
  const synced = machine.dispatch({ type: "SYNC_THREADS", ids: ids101, now: 2000 });
  assert.equal(synced.snapshotChanged, true);
  assert.deepEqual(synced.commands, [
    { type: "CHECK_THREAD", threadId: "thr_100", epoch: 1, revision: 0 },
  ]);

  const settled = runCheckCommands(machine, synced.commands, 2000, new Map());
  assert.equal(settled.rpcCount, 1);
  assert.equal(machine.snapshot.uncertain.size, 0);
});

test("WorkflowActivityMachine emits 0 snapshots on steady-state 30s polls", () => {
  const ids = makeIds(100);
  const machine = new WorkflowActivityMachine(ids, null);
  const initialSnapshot = machine.snapshot;

  machine.dispatch({ type: "DISCOVER_REQUESTED" });

  const discovered = machine.dispatch({
    type: "DISCOVER_SUCCEEDED",
    workflowEnabled: true,
    now: 1000,
  });

  runCheckCommands(machine, discovered.commands, 1000, new Map());
  const steadySnapshot = machine.snapshot;
  assert.notEqual(steadySnapshot, initialSnapshot);

  const tooEarly = machine.dispatch({ type: "POLL_TICK", now: 29_000, visible: true });
  assert.equal(tooEarly.commands.length, 0);
  assert.equal(tooEarly.snapshotChanged, false);

  const poll = machine.dispatch({ type: "POLL_TICK", now: 31_000, visible: true });
  assert.equal(poll.snapshotChanged, false);
  const pollRun = runCheckCommands(machine, poll.commands, 31_000, new Map());
  assert.equal(pollRun.rpcCount, 100);
  assert.equal(pollRun.emissions, 0);
  assert.equal(machine.snapshot, steadySnapshot);
});

test("WorkflowActivityMachine prioritizes activeThreadId, polls working threads at 4s, and preserves lastWorking on failure", () => {
  const machine = new WorkflowActivityMachine(["thr_a", "thr_b"], "thr_b");

  machine.dispatch({ type: "DISCOVER_REQUESTED" });

  const discovered = machine.dispatch({
    type: "DISCOVER_SUCCEEDED",
    workflowEnabled: true,
    now: 1000,
  });

  assert.equal(discovered.commands[0]?.type, "CHECK_THREAD");

  if (discovered.commands[0]?.type === "CHECK_THREAD")
    assert.equal(discovered.commands[0].threadId, "thr_b");

  runCheckCommands(machine, discovered.commands, 1000, new Map([["thr_b", true]]));
  assert.deepEqual(machine.snapshot.working, new Set(["thr_b"]));

  const failStep = machine.dispatch({
    type: "POLL_TICK",
    now: 5000,
    visible: true,
  });

  assert.deepEqual(failStep.commands, [
    { type: "CHECK_THREAD", threadId: "thr_b", epoch: 1, revision: 0 },
  ]);

  const failed = machine.dispatch({
    type: "RPC_FAILED",
    id: "thr_b",
    epoch: 1,
    revision: 0,
    now: 5100,
  });

  assert.equal(failed.snapshotChanged, true);
  assert.deepEqual(machine.snapshot.working, new Set(["thr_b"]));
  assert.deepEqual(machine.snapshot.uncertain, new Set(["thr_b"]));
  assert.equal(machine.snapshot.failed, true);
});

test("WorkflowActivityMachine discards stale in-flight result after THREAD_CHANGED and requeues", () => {
  const machine = new WorkflowActivityMachine(["thr_1"], null);

  machine.dispatch({ type: "DISCOVER_REQUESTED" });

  const discovered = machine.dispatch({
    type: "DISCOVER_SUCCEEDED",
    workflowEnabled: true,
    now: 100,
  });

  assert.deepEqual(discovered.commands, [
    { type: "CHECK_THREAD", threadId: "thr_1", epoch: 1, revision: 0 },
  ]);

  const changed = machine.dispatch({
    type: "THREAD_CHANGED",
    id: "thr_1",
    requireCheck: true,
    now: 150,
  });

  assert.deepEqual(changed.commands, []);
  assert.deepEqual(machine.snapshot.uncertain, new Set(["thr_1"]));

  const staleResult = machine.dispatch({
    type: "RPC_SUCCEEDED",
    id: "thr_1",
    epoch: 1,
    revision: 0,
    working: false,
    now: 200,
  });

  assert.deepEqual(staleResult.commands, [
    { type: "CHECK_THREAD", threadId: "thr_1", epoch: 1, revision: 1 },
  ]);
  assert.deepEqual(machine.snapshot.uncertain, new Set(["thr_1"]));

  const freshResult = machine.dispatch({
    type: "RPC_SUCCEEDED",
    id: "thr_1",
    epoch: 1,
    revision: 1,
    working: true,
    now: 250,
  });

  assert.equal(freshResult.snapshotChanged, true);
  assert.deepEqual(machine.snapshot.working, new Set(["thr_1"]));
  assert.deepEqual(machine.snapshot.uncertain, new Set());
});

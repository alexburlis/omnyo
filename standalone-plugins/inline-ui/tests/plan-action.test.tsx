import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlanAction,
  transitionExecuteState,
  transitionSyncPhase,
  type ExecuteState,
  type Snapshot,
  type SyncPhase,
  type SyncTimer,
} from "../plan-action";
import {
  executeSchema,
  planRunChannel,
  type ExecutePlan,
  type PlanPreview,
} from "../plan-contract";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(cause: Error): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveValue: (value: T) => void = () => {};

  let rejectValue: (cause: Error) => void = () => {};

  const promise = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });

  return {
    promise,
    resolve: resolveValue,
    reject: rejectValue,
  };
}

function makePlanPreview(sha256: string, path: string): PlanPreview {
  return {
    kind: "plan",
    title: "Test plan",
    path,
    sha256,
    state: "implementation-ready",
    execution: { kind: "actionable" },
    environmentId: "env-1",
    selection: {
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
    },
    selectionIssue: null,
    run: null,
  };
}

function makeStartedResult() {
  return {
    kind: "started" as const,
    threadId: "run-thread-1",
    selection: {
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
    },
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("PlanAction", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("loads preview on mount, executes once, settles to Open run, and navigates", async () => {
    const sha = "a".repeat(64);
    const previewCalls: string[] = [];
    const executeCalls: ExecutePlan[] = [];

    const slot = renderSlot(
      { component: PlanAction },
      { href: "/plans/basic.md", sourceThreadId: "thread-basic" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, input, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                previewCalls.push(JSON.stringify(input));

                return outputSchema.parse(makePlanPreview(sha, "/plans/basic.md"));
              }

              const parsed = executeSchema.parse(input);
              executeCalls.push(parsed);

              return outputSchema.parse(makeStartedResult());
            },
          },
        },
      },
    );

    await flushMicrotasks();

    expect(previewCalls).toHaveLength(1);
    const executeButton = screen.getByRole("button", { name: "Execute" });

    await act(async () => {
      fireEvent.click(executeButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(executeCalls).toHaveLength(1);
    expect(executeCalls[0]?.sha256).toBe(sha);
    expect(executeCalls[0]?.targetHostId).toBeUndefined();
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "run-thread-1" },
    ]);
    expect(screen.getByRole("button", { name: "Open run" })).toBeTruthy();
  });

  it("requests draft preparation once and offers Execute only after the plan is ready", async () => {
    const sha256 = "d".repeat(64);
    const reference = { href: "/plans/draft.md", sourceThreadId: "thread-draft" };
    const prepareCalls: unknown[] = [];
    let ready = false;
    const pending = createDeferred<void>();

    renderSlot({ component: PlanAction }, reference, {
      sdk: {
        plugins: {
          callRpc: async ({ method, input, outputSchema }) => {
            if (method === "pursue_plan_preview") {
              const preview = makePlanPreview(sha256, reference.href);

              return outputSchema.parse(
                ready
                  ? preview
                  : {
                      ...preview,
                      state: "draft",
                      execution: { kind: "draft", message: "Plan only" },
                      selection: null,
                    },
              );
            }

            if (method !== "pursue_plan_prepare") throw new Error("Unexpected execution");
            prepareCalls.push(input);
            await pending.promise;

            return outputSchema.parse({ delivery: "sent" });
          },
        },
      },
    });

    await flushMicrotasks();
    expect(screen.getByRole("status").textContent).toBe("Draft");
    expect(screen.queryByRole("button", { name: "Execute" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    const button = screen.getByRole("button", { name: "Prepare for execution" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(prepareCalls).toEqual([{ ...reference, sha256, environmentId: "env-1" }]);
    pending.resolve();
    await flushMicrotasks();
    expect(screen.getByRole("status").textContent).toBe("Preparation requested");
    expect(screen.queryByRole("button", { name: "Execute" })).toBeNull();

    ready = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await flushMicrotasks();
    expect(screen.getByRole("button", { name: "Execute" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Prepare for execution" })).toBeNull();
  });

  it("uses the chosen machine for models and execution while keeping the source workspace", async () => {
    const preview = makePlanPreview("e".repeat(64), "/plans/machine.md");
    let available = true;
    const executeCalls: ExecutePlan[] = [];
    const execution = createDeferred<ReturnType<typeof makeStartedResult>>();

    renderSlot(
      { component: PlanAction },
      { href: "/plans/machine.md", sourceThreadId: "thread-machine" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, input, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                expect(input).toMatchObject({ includeMachines: true });

                return outputSchema.parse({
                  ...preview,
                  machines: {
                    sourceHostId: "source",
                    choices: [
                      { hostId: "source", name: "Original", unavailable: null },
                      {
                        hostId: "target",
                        name: "Builder",
                        unavailable: available ? null : "Offline",
                      },
                      { hostId: "away", name: "Laptop", unavailable: "Offline" },
                    ],
                  },
                });
              }

              executeCalls.push(executeSchema.parse(input));

              return outputSchema.parse(await execution.promise);
            },
          },
        },
      },
    );
    await flushMicrotasks();

    const picker = screen.getByRole("combobox", { name: "Execution machine" });
    const model = () => screen.getByTestId("omnyo-provider-model-picker");

    expect(picker).toMatchObject({ value: "source" });
    expect(screen.getByRole("option", { name: /Laptop.*Offline/u })).toMatchObject({
      disabled: true,
    });
    expect(model().dataset.routingId).toBe("env-1");
    fireEvent.change(picker, { target: { value: "target" } });
    expect(model().dataset.routingKind).toBe("host");
    expect(model().dataset.routingId).toBe("target");
    available = false;
    await act(async () => {
      vi.advanceTimersByTime(5100);
      window.dispatchEvent(new Event("focus"));
    });
    expect(picker).toMatchObject({ value: "target" });
    expect(screen.getByRole("button", { name: "Execute" })).toMatchObject({ disabled: true });
    expect(executeCalls).toHaveLength(0);
    available = true;
    await act(async () => {
      vi.advanceTimersByTime(5100);
      window.dispatchEvent(new Event("focus"));
    });
    fireEvent.change(picker, { target: { value: "source" } });
    expect(model().dataset.routingId).toBe("env-1");
    fireEvent.change(picker, { target: { value: "target" } });
    fireEvent.click(screen.getByRole("button", { name: "Execute" }));
    expect(picker).toMatchObject({ disabled: true });
    expect(executeCalls).toHaveLength(1);
    expect(executeCalls[0]).toMatchObject({ environmentId: "env-1", targetHostId: "target" });
    execution.resolve(makeStartedResult());
    await flushMicrotasks();
    expect(screen.queryByRole("combobox", { name: "Execution machine" })).toBeNull();
  });

  it("shares one preview across cards and coalesces realtime bursts", async () => {
    const sha = "b".repeat(64);
    let previewCount = 0;

    function TwoCards() {
      return (
        <>
          <PlanAction href="/plans/shared.md" sourceThreadId="thread-shared" />
          <PlanAction href="/plans/shared.md" sourceThreadId="thread-shared" />
        </>
      );
    }

    const slot = renderSlot(
      { component: TwoCards },
      {},
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                previewCount += 1;

                return outputSchema.parse(makePlanPreview(sha, "/plans/shared.md"));
              }

              return outputSchema.parse(makeStartedResult());
            },
          },
        },
      },
    );

    await flushMicrotasks();
    expect(previewCount).toBe(1);

    await slot.behavior.emitRealtime(planRunChannel, {
      threadId: "run-1",
      parentThreadId: "thread-shared",
    });
    await slot.behavior.emitRealtime(planRunChannel, {
      threadId: "run-2",
      parentThreadId: "thread-shared",
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(previewCount).toBe(2);
  });

  it("respects the 5s focus refresh rule", async () => {
    const sha = "c".repeat(64);
    let previewCount = 0;

    renderSlot(
      { component: PlanAction },
      { href: "/plans/focus.md", sourceThreadId: "thread-focus" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ outputSchema }) => {
              previewCount += 1;

              return outputSchema.parse(makePlanPreview(sha, "/plans/focus.md"));
            },
          },
        },
      },
    );

    await flushMicrotasks();
    expect(previewCount).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(4_900);
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(previewCount).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(200);
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(previewCount).toBe(2);
  });

  it("ignores a double-click in the same frame before re-render", async () => {
    const sha = "d".repeat(64);
    const executeDeferred = createDeferred<ReturnType<typeof makeStartedResult>>();
    let executeCount = 0;

    renderSlot(
      { component: PlanAction },
      { href: "/plans/double.md", sourceThreadId: "thread-double" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                return outputSchema.parse(makePlanPreview(sha, "/plans/double.md"));
              }

              executeCount += 1;

              return outputSchema.parse(await executeDeferred.promise);
            },
          },
        },
      },
    );

    await flushMicrotasks();
    const executeButton = screen.getByRole("button", { name: "Execute" });

    act(() => {
      fireEvent.click(executeButton);
      fireEvent.click(executeButton);
    });

    expect(executeCount).toBe(1);

    executeDeferred.resolve(makeStartedResult());
    await flushMicrotasks();
    expect(executeCount).toBe(1);
  });

  it("cancels scheduled coalesced timer on unmount (schedule -> unmount)", async () => {
    const sha = "e".repeat(64);
    let previewCount = 0;

    const slot = renderSlot(
      { component: PlanAction },
      { href: "/plans/sched-unmount.md", sourceThreadId: "thread-sched-unmount" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ outputSchema }) => {
              previewCount += 1;

              return outputSchema.parse(makePlanPreview(sha, "/plans/sched-unmount.md"));
            },
          },
        },
      },
    );

    await flushMicrotasks();
    expect(previewCount).toBe(1);

    await slot.behavior.emitRealtime(planRunChannel, {
      threadId: "run-1",
      parentThreadId: "thread-sched-unmount",
    });

    slot.lifecycle.unmount();

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(previewCount).toBe(1);
  });

  it("cancels scheduled timer when revalidate runs immediately (schedule -> revalidate)", async () => {
    const sha = "f".repeat(64);
    let previewCount = 0;

    const slot = renderSlot(
      { component: PlanAction },
      { href: "/plans/sched-revalidate.md", sourceThreadId: "thread-sched-revalidate" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ outputSchema }) => {
              previewCount += 1;

              return outputSchema.parse(makePlanPreview(sha, "/plans/sched-revalidate.md"));
            },
          },
        },
      },
    );

    await flushMicrotasks();
    expect(previewCount).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(5_100);
    });

    await slot.behavior.emitRealtime(planRunChannel, {
      threadId: "run-1",
      parentThreadId: "thread-sched-revalidate",
    });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(previewCount).toBe(2);

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(previewCount).toBe(2);
  });

  it("cancels scheduled timer when execute settles (schedule -> settle)", async () => {
    const sha = "1".repeat(64);
    let previewCount = 0;

    const slot = renderSlot(
      { component: PlanAction },
      { href: "/plans/sched-settle.md", sourceThreadId: "thread-sched-settle" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                previewCount += 1;

                return outputSchema.parse(makePlanPreview(sha, "/plans/sched-settle.md"));
              }

              return outputSchema.parse(makeStartedResult());
            },
          },
        },
      },
    );

    await flushMicrotasks();
    expect(previewCount).toBe(1);

    await slot.behavior.emitRealtime(planRunChannel, {
      threadId: "run-1",
      parentThreadId: "thread-sched-settle",
    });

    const executeButton = screen.getByRole("button", { name: "Execute" });

    await act(async () => {
      fireEvent.click(executeButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(previewCount).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(previewCount).toBe(1);
  });

  it("does not navigate or update state when unmounted during execute", async () => {
    const sha = "2".repeat(64);
    const executeDeferred = createDeferred<ReturnType<typeof makeStartedResult>>();

    const slot = renderSlot(
      { component: PlanAction },
      { href: "/plans/unmount-exec.md", sourceThreadId: "thread-unmount-exec" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                return outputSchema.parse(makePlanPreview(sha, "/plans/unmount-exec.md"));
              }

              return outputSchema.parse(await executeDeferred.promise);
            },
          },
        },
      },
    );

    await flushMicrotasks();
    const executeButton = screen.getByRole("button", { name: "Execute" });

    act(() => {
      fireEvent.click(executeButton);
    });

    slot.lifecycle.unmount();
    executeDeferred.resolve(makeStartedResult());
    await flushMicrotasks();

    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("reuses requestId only when retrying the same sha256 and regenerates on sha256 change", async () => {
    const shaA = "3".repeat(64);
    const shaB = "4".repeat(64);
    let currentSha = shaA;
    const executeCalls: ExecutePlan[] = [];

    renderSlot(
      { component: PlanAction },
      { href: "/plans/sha-scope.md", sourceThreadId: "thread-sha-scope" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, input, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                return outputSchema.parse(makePlanPreview(currentSha, "/plans/sha-scope.md"));
              }

              const parsed = executeSchema.parse(input);
              executeCalls.push(parsed);

              if (executeCalls.length < 3) {
                throw new Error("Execution failed");
              }

              return outputSchema.parse(makeStartedResult());
            },
          },
        },
      },
    );

    await flushMicrotasks();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Execute" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(executeCalls).toHaveLength(1);
    const firstRequestId = executeCalls[0]?.requestId;
    expect(firstRequestId).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Execute" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(executeCalls).toHaveLength(2);
    expect(executeCalls[1]?.requestId).toBe(firstRequestId);

    currentSha = shaB;

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Execute" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(executeCalls).toHaveLength(3);
    expect(executeCalls[2]?.sha256).toBe(shaB);
    expect(executeCalls[2]?.requestId).not.toBe(firstRequestId);
  });

  it("ignores failed execution when unmounted during execute", async () => {
    const sha = "5".repeat(64);
    const executeDeferred = createDeferred<ReturnType<typeof makeStartedResult>>();

    const slot = renderSlot(
      { component: PlanAction },
      { href: "/plans/unmount-fail.md", sourceThreadId: "thread-unmount-fail" },
      {
        sdk: {
          plugins: {
            callRpc: async ({ method, outputSchema }) => {
              if (method === "pursue_plan_preview") {
                return outputSchema.parse(makePlanPreview(sha, "/plans/unmount-fail.md"));
              }

              return outputSchema.parse(await executeDeferred.promise);
            },
          },
        },
      },
    );

    await flushMicrotasks();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Execute" }));
    });

    slot.lifecycle.unmount();
    executeDeferred.reject(new Error("RPC failed after unmount"));
    await flushMicrotasks();

    expect(slot.inspection.navigateCalls).toEqual([]);
  });
});

describe("transitionSyncPhase", () => {
  const timerA: SyncTimer = setTimeout(() => {}, 1_000);
  const timerB: SyncTimer = setTimeout(() => {}, 1_000);
  clearTimeout(timerA);
  clearTimeout(timerB);

  const settledSnapshot: Snapshot = { kind: "unavailable" };
  const loadedSnapshot: Snapshot = { kind: "not-plan" };

  it("coalesces SCHEDULE calls and clears timer on REVALIDATE, SETTLE, and LAST_LISTENER_LEFT", () => {
    const idle: SyncPhase = { kind: "idle", generation: 0 };
    let created = 0;

    const scheduled = transitionSyncPhase(idle, {
      type: "SCHEDULE",
      createTimer: () => {
        created += 1;

        return timerA;
      },
    });

    expect(created).toBe(1);
    expect(scheduled.phase).toEqual({ kind: "scheduled", generation: 0, timer: timerA });
    expect(scheduled.effects).toEqual([]);

    const coalesced = transitionSyncPhase(scheduled.phase, {
      type: "SCHEDULE",
      createTimer: () => {
        created += 1;

        return timerB;
      },
    });

    expect(created).toBe(1);
    expect(coalesced.phase).toBe(scheduled.phase);
    expect(coalesced.effects).toEqual([]);

    const onRevalidate = transitionSyncPhase(scheduled.phase, { type: "REVALIDATE", force: false });

    expect(onRevalidate.phase).toEqual({ kind: "loading", generation: 0, rerun: false });
    expect(onRevalidate.effects).toEqual([
      { kind: "clear-timer", timer: timerA },
      { kind: "start-load", generation: 0 },
    ]);

    const onSettle = transitionSyncPhase(scheduled.phase, {
      type: "SETTLE",
      snapshot: settledSnapshot,
    });

    expect(onSettle.phase).toEqual({ kind: "idle", generation: 1 });
    expect(onSettle.effects).toEqual([
      { kind: "clear-timer", timer: timerA },
      { kind: "publish", snapshot: settledSnapshot },
    ]);

    const onLeave = transitionSyncPhase(scheduled.phase, { type: "LAST_LISTENER_LEFT" });

    expect(onLeave.phase).toEqual({ kind: "idle", generation: 0 });
    expect(onLeave.effects).toEqual([{ kind: "clear-timer", timer: timerA }]);
  });

  it("ignores stale TIMER_FIRED and starts load only for matching timer", () => {
    const scheduled: SyncPhase = { kind: "scheduled", generation: 2, timer: timerA };

    const stale = transitionSyncPhase(scheduled, { type: "TIMER_FIRED", timer: timerB });
    expect(stale.phase).toBe(scheduled);
    expect(stale.effects).toEqual([]);

    const matched = transitionSyncPhase(scheduled, { type: "TIMER_FIRED", timer: timerA });
    expect(matched.phase).toEqual({ kind: "loading", generation: 2, rerun: false });
    expect(matched.effects).toEqual([{ kind: "start-load", generation: 2 }]);
  });

  it("handles rerun, settle-during-load, and listener departure while loading", () => {
    const loading: SyncPhase = { kind: "loading", generation: 0, rerun: false };

    const nonForceRevalidate = transitionSyncPhase(loading, { type: "REVALIDATE", force: false });
    expect(nonForceRevalidate.phase).toEqual({ kind: "loading", generation: 0, rerun: false });

    const scheduledWhileLoading = transitionSyncPhase(loading, {
      type: "SCHEDULE",
      createTimer: () => timerA,
    });

    expect(scheduledWhileLoading.phase).toEqual({ kind: "loading", generation: 0, rerun: true });

    const forceWhileLoading = transitionSyncPhase(loading, { type: "REVALIDATE", force: true });
    expect(forceWhileLoading.phase).toEqual({ kind: "loading", generation: 0, rerun: true });

    const clearedByUnmount = transitionSyncPhase(forceWhileLoading.phase, {
      type: "LAST_LISTENER_LEFT",
    });

    expect(clearedByUnmount.phase).toEqual({ kind: "loading", generation: 0, rerun: false });

    const completedWithListeners = transitionSyncPhase(forceWhileLoading.phase, {
      type: "LOAD_COMPLETED",
      generation: 0,
      snapshot: loadedSnapshot,
      hasListeners: true,
    });

    expect(completedWithListeners.phase).toEqual({ kind: "loading", generation: 0, rerun: false });
    expect(completedWithListeners.effects).toEqual([
      { kind: "publish", snapshot: loadedSnapshot },
      { kind: "start-load", generation: 0 },
    ]);

    const settledWhileLoading = transitionSyncPhase(loading, {
      type: "SETTLE",
      snapshot: settledSnapshot,
    });

    expect(settledWhileLoading.phase).toEqual({ kind: "loading", generation: 1, rerun: false });
    expect(settledWhileLoading.effects).toEqual([{ kind: "publish", snapshot: settledSnapshot }]);

    const staleCompleteWithListeners = transitionSyncPhase(settledWhileLoading.phase, {
      type: "LOAD_COMPLETED",
      generation: 0,
      snapshot: loadedSnapshot,
      hasListeners: true,
    });

    expect(staleCompleteWithListeners.phase).toEqual({
      kind: "loading",
      generation: 1,
      rerun: false,
    });
    expect(staleCompleteWithListeners.effects).toEqual([{ kind: "start-load", generation: 1 }]);

    const staleCompleteWithoutListeners = transitionSyncPhase(settledWhileLoading.phase, {
      type: "LOAD_COMPLETED",
      generation: 0,
      snapshot: loadedSnapshot,
      hasListeners: false,
    });

    expect(staleCompleteWithoutListeners.phase).toEqual({ kind: "idle", generation: 1 });
    expect(staleCompleteWithoutListeners.effects).toEqual([]);
  });
});

describe("transitionExecuteState", () => {
  it("scopes requestId reuse to matching sha256 and clears lastKey on success", () => {
    let counter = 0;
    const createRequestId = () => `req-${++counter}`;
    const idle: ExecuteState = { kind: "idle", lastKey: null };

    const startedA = transitionExecuteState(idle, {
      type: "START",
      sha256: "sha-a",
      createRequestId,
    });

    expect(startedA).toEqual({
      kind: "starting",
      key: { sha256: "sha-a", requestId: "req-1" },
    });

    const doubleClicked = transitionExecuteState(startedA, {
      type: "START",
      sha256: "sha-a",
      createRequestId,
    });

    expect(doubleClicked).toBe(startedA);
    expect(counter).toBe(1);

    const failed = transitionExecuteState(startedA, { type: "FAIL", message: "boom" });
    expect(failed).toEqual({
      kind: "failed",
      message: "boom",
      lastKey: { sha256: "sha-a", requestId: "req-1" },
    });

    const startBlockedWhileFailed = transitionExecuteState(failed, {
      type: "START",
      sha256: "sha-a",
      createRequestId,
    });

    expect(startBlockedWhileFailed).toBe(failed);

    const dismissed = transitionExecuteState(failed, { type: "DISMISS" });
    expect(dismissed).toEqual({
      kind: "idle",
      lastKey: { sha256: "sha-a", requestId: "req-1" },
    });

    const retriedSameSha = transitionExecuteState(dismissed, {
      type: "START",
      sha256: "sha-a",
      createRequestId,
    });

    expect(retriedSameSha).toEqual({
      kind: "starting",
      key: { sha256: "sha-a", requestId: "req-1" },
    });
    expect(counter).toBe(1);

    const retriedDifferentMachine = transitionExecuteState(dismissed, {
      type: "START",
      sha256: "sha-a",
      targetHostId: "other",
      createRequestId: () => "new-machine",
    });

    expect(retriedDifferentMachine).toMatchObject({ key: { requestId: "new-machine" } });

    const retriedDifferentSha = transitionExecuteState(dismissed, {
      type: "START",
      sha256: "sha-b",
      createRequestId,
    });

    expect(retriedDifferentSha).toEqual({
      kind: "starting",
      key: { sha256: "sha-b", requestId: "req-2" },
    });

    const succeeded = transitionExecuteState(retriedDifferentSha, { type: "SUCCEED" });
    expect(succeeded).toEqual({ kind: "idle", lastKey: null });
  });
});

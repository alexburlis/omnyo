import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { act, createElement } from "react";
import { create } from "react-test-renderer";
import {
  CONFIRM_TIMEOUT_MS,
  DONE_FLASH_MS,
  useDoneFlash,
  useProjectExecutionState,
  useStopConfirmation,
} from "../app-state";
import type { Run } from "../contract";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });

function makeRun(id: string, status: Run["status"]): Run {
  return {
    id,
    status,
    detail: status,
    url: null,
    startedAt: status === "running" || status === "stopping" ? 1 : null,
    activity: null,
  };
}

test("useDoneFlash survives unrelated runs polls and expires at 2.5s", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });

  try {
    let latest: ReadonlySet<string> = new Set();

    function FlashProbe({ projectId, runs }: { projectId: string; runs: Run[] }) {
      latest = useDoneFlash(projectId, runs);

      return createElement("span", null, [...latest].join(","));
    }

    let root: ReturnType<typeof create>;
    await act(async () => {
      root = create(
        createElement(FlashProbe, { projectId: "p1", runs: [makeRun("build", "running")] }),
      );
    });
    assert.equal(latest.has("build"), false);

    await act(async () => {
      root!.update(
        createElement(FlashProbe, { projectId: "p1", runs: [makeRun("build", "succeeded")] }),
      );
    });
    assert.equal(latest.has("build"), true);

    await act(async () => {
      mock.timers.tick(500);
      root!.update(
        createElement(FlashProbe, {
          projectId: "p1",
          runs: [makeRun("build", "succeeded"), makeRun("lint", "running")],
        }),
      );
    });
    assert.equal(latest.has("build"), true);

    await act(async () => {
      mock.timers.tick(500);
      root!.update(
        createElement(FlashProbe, {
          projectId: "p1",
          runs: [makeRun("build", "succeeded"), makeRun("lint", "failed")],
        }),
      );
    });
    assert.equal(latest.has("build"), true);

    await act(async () => {
      mock.timers.tick(DONE_FLASH_MS - 1000);
    });
    assert.equal(latest.has("build"), false);

    await act(async () => {
      root!.unmount();
    });
  } finally {
    mock.timers.reset();
  }
});

test("useStopConfirmation disarms on project switch, action completion, and timeout", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });

  try {
    let currentConfirming: string | null = null;
    let armFn: (id: string) => void = () => {};

    function ConfirmProbe({
      projectId,
      runningIds,
    }: {
      projectId: string | null;
      runningIds: ReadonlySet<string>;
    }) {
      const { confirmingId, arm } = useStopConfirmation(projectId, runningIds);
      currentConfirming = confirmingId;
      armFn = arm;

      return createElement("span", null, confirmingId ?? "idle");
    }

    const runningBuild = new Set(["build"]);
    let root: ReturnType<typeof create>;
    await act(async () => {
      root = create(createElement(ConfirmProbe, { projectId: "p1", runningIds: runningBuild }));
    });
    assert.equal(currentConfirming, null);

    await act(async () => {
      armFn("build");
    });
    assert.equal(currentConfirming, "build");

    await act(async () => {
      root!.update(createElement(ConfirmProbe, { projectId: "p2", runningIds: runningBuild }));
    });
    assert.equal(currentConfirming, null);

    await act(async () => {
      root!.update(createElement(ConfirmProbe, { projectId: "p1", runningIds: runningBuild }));
    });
    assert.equal(currentConfirming, null);

    await act(async () => {
      armFn("build");
    });
    assert.equal(currentConfirming, "build");

    await act(async () => {
      root!.update(createElement(ConfirmProbe, { projectId: "p1", runningIds: new Set<string>() }));
    });
    assert.equal(currentConfirming, null);

    await act(async () => {
      root!.update(createElement(ConfirmProbe, { projectId: "p1", runningIds: runningBuild }));
    });
    await act(async () => {
      armFn("build");
    });
    assert.equal(currentConfirming, "build");

    await act(async () => {
      mock.timers.tick(CONFIRM_TIMEOUT_MS);
    });
    assert.equal(currentConfirming, null);

    await act(async () => {
      root!.unmount();
    });
  } finally {
    mock.timers.reset();
  }
});

test("useProjectExecutionState scopes starting and errors by project, handles async failures, and supports dismiss", async () => {
  let currentStarting: ReadonlyMap<string, string> = new Map();
  let currentErrors: ReadonlyMap<string, string> = new Map();
  let currentDismissed: ReadonlyMap<string, string> = new Map();
  let currentOpenError: string | null = null;
  let dispatchFn: ReturnType<typeof useProjectExecutionState>["dispatch"] = () => {};

  function ExecProbe({ projectId, runs }: { projectId: string; runs: Run[] }) {
    const { starting, actionErrors, dismissedRunFailures, openErrorActionId, dispatch } =
      useProjectExecutionState(projectId, runs);

    currentStarting = starting;
    currentErrors = actionErrors;
    currentDismissed = dismissedRunFailures;
    currentOpenError = openErrorActionId;
    dispatchFn = dispatch;

    return createElement(
      "span",
      null,
      `${projectId}:${starting.size}:${actionErrors.size}:${openErrorActionId ?? ""}`,
    );
  }

  let root: ReturnType<typeof create>;
  await act(async () => {
    root = create(createElement(ExecProbe, { projectId: "p1", runs: [] }));
  });

  await act(async () => {
    dispatchFn({ type: "RUN_START", projectId: "p1", actionId: "build", requestId: "req-1" });
  });
  assert.equal(currentStarting.get("build"), "req-1");

  await act(async () => {
    root!.update(createElement(ExecProbe, { projectId: "p1", runs: [] }));
  });
  assert.equal(currentStarting.get("build"), "req-1");

  await act(async () => {
    root!.update(
      createElement(ExecProbe, { projectId: "p1", runs: [makeRun("build", "running")] }),
    );
  });
  assert.equal(currentStarting.has("build"), false);

  await act(async () => {
    root!.update(
      createElement(ExecProbe, {
        projectId: "p1",
        runs: [{ ...makeRun("build", "failed"), detail: "Xcode exited 65" }],
      }),
    );
  });
  assert.equal(currentOpenError, "build");

  await act(async () => {
    dispatchFn({ type: "CLOSE_ERROR_POPOVER", projectId: "p1" });
  });
  assert.equal(currentOpenError, null);

  await act(async () => {
    dispatchFn({
      type: "DISMISS_ERROR",
      projectId: "p1",
      actionId: "build",
      runFailureDetail: "Xcode exited 65",
    });
  });
  assert.equal(currentDismissed.get("build"), "Xcode exited 65");

  await act(async () => {
    dispatchFn({ type: "RUN_START", projectId: "p1", actionId: "build", requestId: "req-2" });
  });
  assert.equal(currentStarting.get("build"), "req-2");
  assert.equal(currentDismissed.has("build"), false);

  await act(async () => {
    dispatchFn({
      type: "RUN_SETTLED",
      projectId: "p1",
      actionId: "build",
      requestId: "req-1",
      error: null,
    });
  });
  assert.equal(currentStarting.get("build"), "req-2");

  await act(async () => {
    dispatchFn({
      type: "RUN_SETTLED",
      projectId: "p1",
      actionId: "build",
      requestId: "req-2",
      error: "Host disconnected",
    });
  });
  assert.equal(currentErrors.get("build"), "Host disconnected");
  assert.equal(currentOpenError, "build");

  await act(async () => {
    root!.update(createElement(ExecProbe, { projectId: "p2", runs: [] }));
  });
  assert.equal(currentStarting.size, 0);
  assert.equal(currentErrors.size, 0);
  assert.equal(currentOpenError, null);

  await act(async () => {
    dispatchFn({
      type: "RUN_SETTLED",
      projectId: "p1",
      actionId: "build",
      requestId: "req-2",
      error: "Build: failed on p1",
    });
    dispatchFn({
      type: "STOP_ERROR",
      projectId: "p1",
      actionId: "build",
      message: "Could not force quit Build.",
    });
  });
  assert.equal(currentStarting.size, 0);
  assert.equal(currentErrors.size, 0);

  await act(async () => {
    root!.unmount();
  });
});

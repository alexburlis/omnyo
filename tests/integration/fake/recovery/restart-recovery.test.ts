import { describe, expect, it } from "vitest";
import { withHarness } from "../../helpers/harness.js";
import {
  createRecoveryThread,
  RECOVERY_TEST_TIMEOUT_MS,
  requireSessionId,
  restartAndWaitConnected,
  sendAndWaitIdle,
} from "./shared.js";

const CASES = [
  {
    name: "restarts cleanly after a graceful shutdown and continues an existing thread",
    project: "Graceful Shutdown Recovery",
    mode: "graceful" as const,
    reason: "graceful-restart",
    workspaceType: "unmanaged" as const,
    builtinPlugins: undefined,
    beforeText: "before graceful restart",
    afterText: "after graceful restart",
    checkNewSessionId: true,
  },
  {
    name: "restarts cleanly with a managed-worktree environment and continues the thread",
    project: "Managed Worktree Graceful Restart",
    mode: "graceful" as const,
    reason: "managed-restart",
    workspaceType: "managed-worktree" as const,
    builtinPlugins: ["environment-git-worktree"],
    beforeText: "before managed restart",
    afterText: "after managed restart",
    checkNewSessionId: false,
  },
  {
    name: "survives an ungraceful daemon crash and resumes idle work after restart",
    project: "Crash Recovery Idle",
    mode: "crash" as const,
    reason: undefined,
    workspaceType: "unmanaged" as const,
    builtinPlugins: undefined,
    beforeText: "before crash restart",
    afterText: "after crash restart",
    checkNewSessionId: false,
  },
  {
    name: "survives a crash with a managed-worktree environment and resumes after restart",
    project: "Managed Worktree Crash Restart",
    mode: "crash" as const,
    reason: undefined,
    workspaceType: "managed-worktree" as const,
    builtinPlugins: ["environment-git-worktree"],
    beforeText: "before managed crash",
    afterText: "after managed crash",
    checkNewSessionId: false,
  },
];

describe.sequential("fake provider restart recovery integration", () => {
  for (const scenario of CASES) {
    it(
      scenario.name,
      () =>
        withHarness(
          scenario.builtinPlugins
            ? { builtinPlugins: scenario.builtinPlugins }
            : {},
          async (harness) => {
            const { thread } = await createRecoveryThread(
              harness,
              scenario.project,
              scenario.workspaceType,
            );

            const oldSessionId = scenario.checkNewSessionId
              ? requireSessionId(harness)
              : null;

            await sendAndWaitIdle(harness, thread.id, scenario.beforeText);
            await restartAndWaitConnected(
              harness,
              scenario.mode,
              scenario.reason,
            );

            if (oldSessionId !== null) {
              expect(requireSessionId(harness)).not.toBe(oldSessionId);
            }

            await sendAndWaitIdle(harness, thread.id, scenario.afterText);
          },
        ),
      RECOVERY_TEST_TIMEOUT_MS,
    );
  }
});

import { sendTextMessage } from "../../helpers/api.js";
import {
  waitForHostConnected,
  waitForHostDisconnected,
  waitForThreadOutputContaining,
  waitForThreadStatus,
} from "../../helpers/assertions.js";
import {
  createProjectFixture,
  createReadyHostThread,
  type ReadyThreadFixture,
} from "../../helpers/fixtures.js";
import type { IntegrationHarness } from "../../helpers/harness.js";
import { scaleTimeoutMs } from "../../helpers/time.js";

const DEFAULT_TIMEOUT_MS = scaleTimeoutMs(10_000);

export const TURN_TIMEOUT_MS = scaleTimeoutMs(15_000);

export const RECOVERY_TIMEOUT_MS = scaleTimeoutMs(30_000);

export const HOST_OFFLINE_TIMEOUT_MS = scaleTimeoutMs(60_000);

export const RECOVERY_TEST_TIMEOUT_MS = scaleTimeoutMs(180_000);

export const ACTIVE_TIMEOUT_MS = scaleTimeoutMs(5_000);

export const STOP_DELAY_TEXT = "delay:5000 recovery turn";

type RecoveryWorkspaceType = "unmanaged" | "managed-worktree";

export function requireSessionId(harness: IntegrationHarness): string {
  const sessionId = harness.daemonApp.connection.sessionId;

  if (!sessionId) {
    throw new Error("Daemon session is not open");
  }

  return sessionId;
}

export async function createRecoveryThread(
  harness: IntegrationHarness,
  name: string,
  workspaceType: RecoveryWorkspaceType = "unmanaged",
): Promise<ReadyThreadFixture> {
  const project = await createProjectFixture(harness, { name });

  const workspace =
    workspaceType === "unmanaged"
      ? { type: "unmanaged" as const, path: harness.repoDir }
      : { type: "managed-worktree" as const };

  return createReadyHostThread(harness, {
    projectId: project.id,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    workspace,
  });
}

export async function sendAndWaitIdle(
  harness: IntegrationHarness,
  threadId: string,
  text: string,
): Promise<void> {
  await sendTextMessage(harness.api, threadId, { text });
  await waitForThreadOutputContaining(
    harness.api,
    threadId,
    text,
    TURN_TIMEOUT_MS,
  );
  await waitForThreadStatus(harness.api, threadId, "idle", TURN_TIMEOUT_MS);
}

export async function restartAndWaitConnected(
  harness: IntegrationHarness,
  mode: "graceful" | "crash",
  reason = "restart",
): Promise<void> {
  if (mode === "graceful") {
    await harness.shutdownDaemon(reason);
  } else {
    await harness.crashDaemon();
  }

  await waitForHostDisconnected(
    harness.api,
    harness.hostId,
    HOST_OFFLINE_TIMEOUT_MS,
  );
  await harness.startDaemon();
  await waitForHostConnected(harness.api, RECOVERY_TIMEOUT_MS);
}

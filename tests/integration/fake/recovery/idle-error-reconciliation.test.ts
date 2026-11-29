import { describe, expect, it } from "vitest";
import { getThread } from "../../helpers/api.js";
import { waitForHostDisconnected } from "../../helpers/assertions.js";
import { withHarness } from "../../helpers/harness.js";
import {
  applyThreadLifecycleEvent,
  requireThreadLifecycleEventApplied,
} from "@omnyo/db";
import {
  createRecoveryThread,
  HOST_OFFLINE_TIMEOUT_MS,
  RECOVERY_TEST_TIMEOUT_MS,
  restartAndWaitConnected,
  sendAndWaitIdle,
} from "./shared.js";

describe.sequential("fake provider idle-error reconciliation integration", () => {
  it(
    "does not revive an idle thread that was manually marked errored before reconnect",
    () =>
      withHarness(async (harness) => {
        const { thread } = await createRecoveryThread(
          harness,
          "Reconciliation Idle Error",
        );

        await sendAndWaitIdle(harness, thread.id, "reconciliation baseline");

        await harness.shutdownDaemon("reconciliation-stop");
        await waitForHostDisconnected(
          harness.api,
          harness.hostId,
          HOST_OFFLINE_TIMEOUT_MS,
        );

        for (const type of ["run.started", "run.failed"] as const) {
          requireThreadLifecycleEventApplied(
            applyThreadLifecycleEvent(harness.db, harness.hub, {
              event: { type },
              threadId: thread.id,
            }),
          );
        }

        await restartAndWaitConnected(harness, "graceful");

        const afterReconnect = await getThread(harness.api, thread.id);
        expect(afterReconnect.status).toBe("error");
      }),
    RECOVERY_TEST_TIMEOUT_MS,
  );
});

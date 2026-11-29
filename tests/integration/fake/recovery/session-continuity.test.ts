import { describe, expect, it } from "vitest";
import { getThreadEvents } from "../../helpers/api.js";
import { withHarness } from "../../helpers/harness.js";
import { readSessionRow } from "../../helpers/queries.js";
import { assertMonotonicSequences } from "../smoke/shared.js";
import {
  createRecoveryThread,
  RECOVERY_TEST_TIMEOUT_MS,
  requireSessionId,
  restartAndWaitConnected,
  sendAndWaitIdle,
} from "./shared.js";

describe.sequential("fake provider session continuity integration", () => {
  it(
    "preserves event sequencing and completes new work across restart",
    () =>
      withHarness(async (harness) => {
        const { thread } = await createRecoveryThread(
          harness,
          "Restart Continuity",
        );

        await sendAndWaitIdle(harness, thread.id, "cursor first turn");

        const eventsBefore = await getThreadEvents(harness.api, thread.id);

        const baselineCompletedCount = eventsBefore.filter(
          (event) => event.type === "turn/completed",
        ).length;

        await restartAndWaitConnected(harness, "graceful", "cursor-restart");

        await sendAndWaitIdle(harness, thread.id, "cursor second turn");

        const eventsAfter = await getThreadEvents(harness.api, thread.id);
        expect(eventsAfter.length).toBeGreaterThan(eventsBefore.length);
        assertMonotonicSequences(eventsAfter);
        const messageLifecycles = new Map<string, string[]>();

        for (const event of eventsAfter) {
          if (
            (event.type === "item/started" ||
              event.type === "item/completed") &&
            event.data.item.type === "agentMessage"
          ) {
            const lifecycle = messageLifecycles.get(event.data.item.id) ?? [];
            lifecycle.push(event.type);
            messageLifecycles.set(event.data.item.id, lifecycle);
          }
        }

        expect(messageLifecycles.size).toBe(baselineCompletedCount + 1);

        for (const lifecycle of messageLifecycles.values()) {
          expect(lifecycle).toEqual(["item/started", "item/completed"]);
        }

        expect(
          eventsAfter.filter((event) => event.type === "turn/completed"),
        ).toHaveLength(baselineCompletedCount + 1);
      }),
    RECOVERY_TEST_TIMEOUT_MS,
  );

  it(
    "closes the old daemon session after restart and accepts new live work",
    () =>
      withHarness(async (harness) => {
        const { thread } = await createRecoveryThread(
          harness,
          "Old Session Rejection",
        );

        const oldSessionId = requireSessionId(harness);

        await sendAndWaitIdle(harness, thread.id, "before session rotation");

        await restartAndWaitConnected(
          harness,
          "graceful",
          "old-session-restart",
        );

        const oldSession = readSessionRow(harness.db, oldSessionId);
        expect(oldSession?.status).toBe("closed");

        await sendAndWaitIdle(harness, thread.id, "after session restart");
      }),
    RECOVERY_TEST_TIMEOUT_MS,
  );
});

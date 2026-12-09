import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  claimQueuedThreadMessageGroup,
  getLatestThreadSequence,
  getQueuedThreadContinuation,
  getThread,
  listQueuedThreadMessages,
  threadFailures,
} from "@omnyo/db";
import { threadScope, turnScope } from "@omnyo/domain";
import {
  evaluateAutoRecovery,
  recoverHostReconnectThreads,
  recoverServerStartupThreads,
} from "../../src/services/threads/auto-recovery.js";
import { applyLoggedThreadLifecycleEvent } from "../../src/services/threads/lifecycle-outcome.js";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import { OWNER_ACTOR } from "../../src/services/inbox/actor.js";
import {
  seedEnvironment,
  seedEvent,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("auto-recovery engine", () => {
  it("recovers transient connection failures when host daemon reconnects and skips offline or non-transient threads", async () => {
    await withTestHarness(async (harness) => {
      const { host: onlineHost } = seedHostSession(harness.deps, {
        id: "host-reconnect-online",
      });

      const offlineHost = seedHost(harness.deps, {
        id: "host-reconnect-offline",
      });

      const { project: onlineProject } = seedProjectWithSource(harness.deps, {
        hostId: onlineHost.id,
        path: "/tmp/auto-recovery-online",
      });

      const { project: offlineProject } = seedProjectWithSource(harness.deps, {
        hostId: offlineHost.id,
        path: "/tmp/auto-recovery-offline",
      });

      const onlineEnv = seedEnvironment(harness.deps, {
        hostId: onlineHost.id,
        projectId: onlineProject.id,
        path: "/tmp/auto-recovery-online",
      });

      const offlineEnv = seedEnvironment(harness.deps, {
        hostId: offlineHost.id,
        projectId: offlineProject.id,
        path: "/tmp/auto-recovery-offline",
      });

      const transientThread = seedThread(harness.deps, {
        environmentId: onlineEnv.id,
        projectId: onlineProject.id,
        status: "active",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: onlineEnv.id,
        inputText: "Recover transient failure",
        providerThreadId: "prov-transient",
        threadId: transientThread.id,
      });
      seedEvent(harness.deps, {
        threadId: transientThread.id,
        environmentId: onlineEnv.id,
        sequence:
          getLatestThreadSequence(harness.db, {
            threadId: transientThread.id,
          }) + 1,
        type: "system/error",
        scope: threadScope(),
        data: {
          message: "Host daemon disconnected mid-turn",
          code: "thread_command_failed",
          commandErrorCode: "daemon_disconnected",
        },
      });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.failed" },
        threadId: transientThread.id,
      });

      const nonTransientThread = seedThread(harness.deps, {
        environmentId: onlineEnv.id,
        projectId: onlineProject.id,
        status: "active",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: onlineEnv.id,
        inputText: "Bad request failure",
        providerThreadId: "prov-policy",
        threadId: nonTransientThread.id,
      });
      seedEvent(harness.deps, {
        threadId: nonTransientThread.id,
        environmentId: onlineEnv.id,
        sequence:
          getLatestThreadSequence(harness.db, {
            threadId: nonTransientThread.id,
          }) + 1,
        type: "provider/error",
        scope: turnScope("turn-policy"),
        data: {
          providerThreadId: "prov-policy",
          message: "Invalid request",
          errorInfo: {
            category: "bad-request",
            providerCode: "invalid_request_error",
            httpStatusCode: 400,
          },
        },
      });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.failed" },
        threadId: nonTransientThread.id,
      });

      const offlineThread = seedThread(harness.deps, {
        environmentId: offlineEnv.id,
        projectId: offlineProject.id,
        status: "error",
      });

      expect(
        evaluateAutoRecovery(
          harness.deps,
          getThread(harness.db, offlineThread.id)!,
        ),
      ).toEqual({ kind: "wait-for-host" });
      expect(
        evaluateAutoRecovery(
          harness.deps,
          getThread(harness.db, nonTransientThread.id)!,
        ),
      ).toEqual({ kind: "skip", reason: "non-transient-failure" });

      const recovered = await recoverHostReconnectThreads(
        harness.deps,
        onlineHost.id,
      );

      expect(recovered).toEqual([transientThread.id]);
      expect(getThread(harness.db, transientThread.id)?.status).toBe("active");
      expect(getThread(harness.db, nonTransientThread.id)?.status).toBe(
        "error",
      );
    });
  });

  it("caps repeated transient auto-recovery attempts after 3 failures in the 10-minute window", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-recovery-budget",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/auto-recovery-budget",
      });

      const env = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/auto-recovery-budget",
      });

      const thread = seedThread(harness.deps, {
        environmentId: env.id,
        projectId: project.id,
        status: "active",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: env.id,
        inputText: "Budget test",
        providerThreadId: "prov-budget",
        threadId: thread.id,
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: env.id,
        sequence:
          getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
        type: "system/error",
        scope: threadScope(),
        data: {
          message: "Connection lost",
          code: "thread_command_failed",
          commandErrorCode: "connection_failed",
        },
      });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.failed" },
        threadId: thread.id,
      });

      const now = Date.now();

      for (const id of ["tf_extra_1", "tf_extra_2"]) {
        harness.db
          .insert(threadFailures)
          .values({
            id,
            threadId: thread.id,
            turnId: null,
            requestId: null,
            state: "resolved",
            reason: "Connection lost",
            resolvedAt: now - 1_000,
            resolvedBy: "owner",
            createdAt: now - 2_000,
            updatedAt: now - 1_000,
          })
          .run();
      }

      expect(
        evaluateAutoRecovery(
          harness.deps,
          getThread(harness.db, thread.id)!,
          now,
        ),
      ).toEqual({ kind: "skip", reason: "recovery-budget-exhausted" });
    });
  });

  it("re-emits deciding failures and recovers due retries on server startup", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-startup-recovery",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/auto-startup-recovery",
      });

      const env = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/auto-startup-recovery",
      });

      const thread = seedThread(harness.deps, {
        environmentId: env.id,
        projectId: project.id,
        status: "active",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: env.id,
        inputText: "Startup recovery",
        providerThreadId: "prov-startup",
        threadId: thread.id,
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: env.id,
        sequence:
          getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
        type: "system/error",
        scope: threadScope(),
        data: {
          message: "Server restarted",
          code: "thread_command_failed",
          commandErrorCode: "server_restarted",
        },
      });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.failed" },
        threadId: thread.id,
      });

      const emitted: string[] = [];
      setPluginThreadEventEmitter({
        emitThreadEvents: () => {},
        emitTerminalInput: () => {},
        emitHostDeleted: () => {},
        emitPreviewChanged: () => {},
        emitEnvironmentRemoved: () => {},
        emitThreadCreated: () => {},
        emitThreadActive: () => {},
        emitThreadIdle: () => {},
        emitThreadFailed: () => {},
        emitThreadArchived: () => {},
        emitThreadDeleted: () => {},
        emitInteractionPending: () => {},
        emitMessageQueued: () => {},
        emitMessageDispatched: () => {},
        emitMessageCancelled: () => {},
        emitThreadUnarchived: () => {},
        emitThreadParentChanged: () => {},
        emitThreadCompacted: () => {},
        emitThreadMaintenance: () => {},
        emitTurnFailed: (id) => emitted.push(id),
      });

      try {
        const result = await recoverServerStartupThreads(harness.deps);

        expect(emitted).toContain(thread.id);
        expect(result.reemitted).toContain(thread.id);
        expect(result.recovered).toContain(thread.id);
        expect(getThread(harness.db, thread.id)?.status).toBe("active");
        expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(0);
      } finally {
        setPluginThreadEventEmitter(undefined);
      }
    });
  });

  it("ignores already-claimed continuations", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-claimed-skip",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/auto-claimed-skip",
      });

      const env = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/auto-claimed-skip",
      });

      const thread = seedThread(harness.deps, {
        environmentId: env.id,
        projectId: project.id,
        status: "active",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: env.id,
        inputText: "Claimed retry",
        providerThreadId: "prov-claimed",
        threadId: thread.id,
      });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.failed" },
        threadId: thread.id,
      });

      await retryFailedTurn(harness.deps, {
        actor: OWNER_ACTOR,
        thread: getThread(harness.db, thread.id)!,
        request: {
          turnRequestId: null,
          sendAt: Date.now() + 60_000,
          reason: "Scheduled retry",
        },
      });

      const continuation = getQueuedThreadContinuation(harness.db, thread.id);
      expect(continuation).not.toBeNull();
      claimQueuedThreadMessageGroup(harness.db, harness.hub, continuation!.id, {
        kind: "explicit-send",
      });

      expect(
        evaluateAutoRecovery(harness.deps, getThread(harness.db, thread.id)!),
      ).toEqual({ kind: "already-scheduled" });
      expect(
        harness.db
          .select()
          .from(threadFailures)
          .where(eq(threadFailures.threadId, thread.id))
          .all().length,
      ).toBeGreaterThan(0);
    });
  });
});

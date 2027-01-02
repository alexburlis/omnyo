import {
  archiveThread,
  getPendingInteraction,
  getThread,
  markThreadDeleted,
  updateHost,
} from "@omnyo/db";
import { describe, expect, it } from "vitest";
import { interruptActiveThreadsForHost } from "../../src/services/threads/thread-lifecycle.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import {
  listQueuedCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  createAllowOnceResolution,
  createCommandApprovalPayload,
} from "../helpers/pending-interactions.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  agentRequest,
  answerRetryHealthChecks,
  ownerRequest,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
} from "../inbox/inbox-driver.js";

describe("provider retry interactions", () => {
  it.each([true, false])(
    "rechecks the delegating chat and delivers one approval (accepted=$accepted)",
    async (accepted) => {
      await withTestHarness(async (harness) => {
        const hostId = "host-retry-permissions";
        const world = seedInboxWorld(harness, hostId);
        answerRetryHealthChecks(world);
        const sender = seedChat(world);
        const { id: threadId } = seedChat(world);

        const sent = await agentRequest(
          world,
          sender.id,
          `/threads/${threadId}/send`,
          {
            mode: "queue-if-active",
            input: [{ type: "text", text: "Check the parser" }],
            senderThreadId: sender.id,
          },
        );

        expect(sent.status).toBe(200);

        if (accepted) await startSubmittedTurn(world, threadId);
        else {
          const submit = await waitForQueuedCommand(
            harness,
            ({ command }) => command.type === "turn.submit",
          );

          await reportQueuedCommandSuccess(harness, submit, {
            trace: { spans: [] },
          });
        }

        interruptActiveThreadsForHost(harness.deps, {
          hostId,
          includeStopping: false,
          reason: "host-daemon-restarted",
        });
        await retryFailedTurn(harness.deps, {
          actor: { kind: "plugin", pluginId: "provider-retry" },
          thread: getThread(harness.db, threadId)!,
          request: {
            turnRequestId: null,
            sendAt: Date.now() + 60_000,
            reason: "Provider connection interrupted",
          },
        });
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: Date.now() + 120_000,
        });
        const turn = await startSubmittedTurn(world, threadId);

        const registered =
          harness.deps.pendingInteractions.registerPendingInteraction({
            interaction: {
              ...turn,
              providerId: "codex",
              providerThreadId: world.providerThreadIds.get(threadId)!,
              providerRequestId: "retry-approval",
              payload: createCommandApprovalPayload({ command: "pnpm test" }),
            },
          });

        if (registered.outcome !== "created")
          throw new Error("Missing approval");
        const { id } = registered.interaction;
        const path = `/threads/${threadId}/interactions/${id}/resolve`;
        const approval = createAllowOnceResolution();

        const denied = async (code: string) => {
          const response = await agentRequest(world, sender.id, path, approval);
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ code });
        };

        updateHost(harness.db, harness.hub, hostId, {
          maxPermissionMode: "accept-edits",
        });
        await denied(
          accepted
            ? "permission_escalation_forbidden"
            : "interaction_caller_forbidden",
        );
        archiveThread(harness.db, harness.hub, sender.id);
        await denied("interaction_caller_forbidden");
        markThreadDeleted(harness.db, harness.hub, { threadId: sender.id });
        await denied("interaction_caller_forbidden");
        expect(getPendingInteraction(harness.db, id)?.status).toBe("pending");
        expect(listQueuedCommands(harness, "interactive.resolve")).toHaveLength(
          0,
        );

        expect((await ownerRequest(world, path, approval)).status).toBe(200);
        expect((await ownerRequest(world, path, approval)).status).toBe(200);

        const delivery = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "interactive.resolve" &&
            command.interactionId === id,
        );

        expect(listQueuedCommands(harness, "interactive.resolve")).toHaveLength(
          1,
        );
        await reportQueuedCommandSuccess(harness, delivery, {});
        expect(getPendingInteraction(harness.db, id)?.status).toBe("resolved");
      });
    },
  );
});

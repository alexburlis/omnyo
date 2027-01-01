import { setTimeout as sleep } from "node:timers/promises";
import {
  deleteThread,
  createPendingInteraction,
  setPendingInteractionInterrupted,
  listPendingInteractionsByThread,
  listQueuedThreadMessages,
  markHostEnvironmentsDestroyed,
  threads,
} from "@omnyo/db";
import { eq } from "drizzle-orm";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type Thread,
} from "@omnyo/domain";
import type { HostDaemonInteractiveRequest } from "@omnyo/host-daemon-contract";
import { renderTemplate } from "@omnyo/templates";
import { describe, expect, it, vi } from "vitest";
import { queueChildThreadNeedsAttentionNotificationBestEffort } from "../../src/services/threads/child-thread-notifications.js";
import { appendThreadEvent } from "../../src/services/threads/thread-events.js";
import { toPendingInteraction } from "../../src/services/interactions/pending-interaction-serialization.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  waitForQueuedCommandAfter,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedThreadFixture,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  createAllowForSessionResolution,
  createAllowOnceResolution,
  createCommandApprovalPayload,
  createUserQuestionPayload,
} from "../helpers/pending-interactions.js";
import { createTestAppHarness, withTestHarness } from "../helpers/test-app.js";

type TestAppHarness = Awaited<ReturnType<typeof createTestAppHarness>>;

interface WaitForPendingInteractionIdArgs {
  harness: TestAppHarness;
  threadId: string;
}

interface RegisterInteractiveRequestArgs {
  body: HostDaemonInteractiveRequest;
  harness: TestAppHarness;
}

interface BuildCommandApprovalInteractiveRequestArgs {
  sessionId: string;
  suffix: string;
  threadId: string;
}

async function waitForPendingInteractionId(
  args: WaitForPendingInteractionIdArgs,
): Promise<string> {
  const deadline = Date.now() + 1_000;

  while (Date.now() < deadline) {
    const interactions = listPendingInteractionsByThread(args.harness.db, {
      threadId: args.threadId,
    }).map(toPendingInteraction);

    const pending = interactions.find(
      (interaction) => interaction.status === "pending",
    );

    if (pending) {
      return pending.id;
    }

    await sleep(10);
  }

  throw new Error("Timed out waiting for pending interaction");
}

function buildCommandApprovalInteractiveRequest(
  args: BuildCommandApprovalInteractiveRequestArgs,
): HostDaemonInteractiveRequest {
  return {
    sessionId: args.sessionId,
    interaction: {
      threadId: args.threadId,
      turnId: `turn-${args.suffix}`,
      providerId: "codex",
      providerThreadId: `provider-thread-${args.suffix}`,
      providerRequestId: `request-${args.suffix}`,
      payload: createCommandApprovalPayload({
        itemId: `item-${args.suffix}`,
        reason: "Needs approval",
        command: "git push",
        cwd: "/tmp/project",
      }),
    },
  };
}

async function postInteractiveRequest(
  args: RegisterInteractiveRequestArgs,
): Promise<Response> {
  return await args.harness.app.request(
    "/internal/session/interactive-request",
    {
      method: "POST",
      headers: internalAuthHeaders(args.harness),
      body: JSON.stringify(args.body),
    },
  );
}

function registerInteractiveRequest(
  args: RegisterInteractiveRequestArgs,
): Promise<Response> {
  seedTurnStarted(args.harness.deps, {
    threadId: args.body.interaction.threadId,
    turnId: args.body.interaction.turnId,
    providerThreadId: args.body.interaction.providerThreadId,
  });

  return postInteractiveRequest(args);
}

describe("internal interactive request lifecycle", () => {
  it("persists an interactive request and delivers a later resolution through a command", async () => {
    await withTestHarness(async (harness) => {
      const { session, environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-interaction-resolve",
        },
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-1",
        providerThreadId: "provider-thread-1",
      });

      const response = await harness.app.request(
        "/internal/session/interactive-request",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            interaction: {
              threadId: thread.id,
              turnId: "turn-1",
              providerId: "codex",
              providerThreadId: "provider-thread-1",
              providerRequestId: "request-1",
              payload: createCommandApprovalPayload({
                itemId: "item-1",
                reason: "Needs approval",
                command: "git push",
                cwd: "/tmp/project",
              }),
            },
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const interactionId = await waitForPendingInteractionId({
        harness,
        threadId: thread.id,
      });

      const resolved =
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId,
          resolution: createAllowOnceResolution(),
        });

      expect(resolved).toMatchObject({
        id: interactionId,
        status: "resolving",
      });

      const queuedResolve = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === interactionId,
      );

      expect(queuedResolve.command).toMatchObject({
        type: "interactive.resolve",
        providerId: "codex",
        providerThreadId: "provider-thread-1",
        providerRequestId: "request-1",
        resolution: createAllowOnceResolution(),
      });

      const commandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );

      expect(commandResultResponse.status).toBe(200);

      expect(
        harness.deps.pendingInteractions.getThreadInteraction({
          threadId: thread.id,
          interactionId,
        }),
      ).toMatchObject({
        id: interactionId,
        status: "resolved",
        resolution: createAllowOnceResolution(),
      });

      const retriedCommandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );

      expect(retriedCommandResultResponse.status).toBe(200);
      expect(
        harness.deps.pendingInteractions.getThreadInteraction({
          threadId: thread.id,
          interactionId,
        }),
      ).toMatchObject({
        id: interactionId,
        status: "resolved",
        resolution: createAllowOnceResolution(),
      });
    });
  });

  it("persists user-question interactive requests", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-user-question-enabled",
        },
        thread: { providerId: "claude-code" },
      });

      const response = await registerInteractiveRequest({
        harness,
        body: {
          sessionId: session.id,
          interaction: {
            threadId: thread.id,
            turnId: "turn-user-question-enabled",
            providerId: "claude-code",
            providerThreadId: "provider-thread-user-question-enabled",
            providerRequestId: "request-user-question-enabled",
            payload: createUserQuestionPayload(),
          },
        },
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const [interaction] = listPendingInteractionsByThread(harness.db, {
        threadId: thread.id,
      }).map(toPendingInteraction);

      if (!interaction) {
        throw new Error("Expected user-question interaction to be persisted");
      }

      expect(interaction).toMatchObject({
        payload: {
          kind: "user_question",
        },
        status: "pending",
      });
    });
  });

  it.each([
    {
      kind: "child",
      link: "parent",
      originKind: null,
      outcome: "rejected",
      parentRuns: true,
      reason: "The question went to that chat, not the owner",
    },
    {
      kind: "launched",
      link: "launcher",
      originKind: null,
      outcome: "rejected",
      parentRuns: true,
      reason: "The question went to that chat, not the owner",
    },
    {
      kind: "archived-launcher",
      link: "launcher",
      originKind: null,
      outcome: "rejected",
      parentRuns: false,
      reason: null,
    },
    {
      kind: "undeliverable-child",
      link: "parent",
      originKind: null,
      outcome: "rejected",
      parentRuns: false,
      reason: "Delivering the question to that chat failed",
    },
    {
      kind: "fork",
      link: "parent",
      originKind: "fork",
      outcome: "created",
      parentRuns: true,
      reason: null,
    },
  ] as const)(
    "routes a $kind chat's provider user question by its $link link",
    async ({ kind, link, originKind, outcome, parentRuns, reason }) => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: `host-user-question-${kind}`,
        });

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });

        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          path: `/tmp/user-question-${kind}`,
          projectId: project.id,
        });

        const parentThread = seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: project.id,
          providerId: "claude-code",
        });

        if (parentRuns)
          seedThreadRuntimeState(harness.deps, {
            environmentId: environment.id,
            inputText: "Coordinate the deployment",
            providerThreadId: `provider-parent-user-question-${kind}`,
            threadId: parentThread.id,
          });

        const childThread = seedThread(harness.deps, {
          environmentId: environment.id,
          originKind,
          ...(link === "parent"
            ? { parentThreadId: parentThread.id }
            : { launchedByThreadId: parentThread.id }),
          projectId: project.id,
          providerId: "claude-code",
        });

        if (kind === "archived-launcher")
          harness.db
            .update(threads)
            .set({ archivedAt: Date.now() })
            .where(eq(threads.id, parentThread.id))
            .run();

        const response = await registerInteractiveRequest({
          harness,
          body: {
            sessionId: session.id,
            interaction: {
              threadId: childThread.id,
              turnId: `turn-user-question-${kind}`,
              providerId: "claude-code",
              providerThreadId: `provider-thread-user-question-${kind}`,
              providerRequestId: `request-user-question-${kind}`,
              payload: createUserQuestionPayload(),
            },
          },
        });

        expect(response.status).toBe(200);
        const body = await readJson(response);
        expect(body).toMatchObject({ outcome });

        if (reason !== null)
          expect(body).toMatchObject({
            reason: expect.stringContaining(
              `This chat reports to ${parentThread.id}. ${reason}`,
            ),
          });

        expect(
          listPendingInteractionsByThread(harness.db, {
            threadId: childThread.id,
          }),
        ).toHaveLength(outcome === "rejected" ? 0 : 1);

        if (kind !== "child") return;

        const parentTurn = await waitForQueuedCommand(
          harness,
          ({ command, row }) =>
            row.state === "pending" &&
            command.type === "turn.submit" &&
            command.threadId === parentThread.id,
        );

        if (parentTurn.command.type !== "turn.submit")
          throw new Error("Parent turn missing");

        const text = parentTurn.command.input
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");

        expect(text).toContain(
          "Required: Which deployment target should I use?\n- Staging\n- Production",
        );
        expect(text).toContain(
          `omnyo thread tell ${childThread.id} --mode auto`,
        );
      });
    },
  );

  it("persists a session-scoped command approval resolution", async () => {
    await withTestHarness(async (harness) => {
      const { session, environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-interaction-session-resolve",
        },
        thread: { providerId: "claude-code" },
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-session-1",
        providerThreadId: "provider-thread-session-1",
      });

      const sessionGrant = {
        network: { enabled: true },
        fileSystem: null,
      };

      const sessionResolution = createAllowForSessionResolution(sessionGrant);

      const response = await harness.app.request(
        "/internal/session/interactive-request",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            interaction: {
              threadId: thread.id,
              turnId: "turn-session-1",
              providerId: "claude-code",
              providerThreadId: "provider-thread-session-1",
              providerRequestId: "request-session-1",
              payload: createCommandApprovalPayload({
                itemId: "item-session-1",
                reason: "Needs approval",
                command: "git push",
                cwd: "/tmp/project",
                sessionGrant,
              }),
            },
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const interactionId = await waitForPendingInteractionId({
        harness,
        threadId: thread.id,
      });

      const resolved =
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId,
          resolution: sessionResolution,
        });

      expect(resolved).toMatchObject({
        id: interactionId,
        status: "resolving",
        resolution: sessionResolution,
      });

      const queuedResolve = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === interactionId,
      );

      expect(queuedResolve.command).toMatchObject({
        type: "interactive.resolve",
        providerId: "claude-code",
        providerThreadId: "provider-thread-session-1",
        providerRequestId: "request-session-1",
        resolution: sessionResolution,
      });

      const commandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );

      expect(commandResultResponse.status).toBe(200);
      expect(
        harness.deps.pendingInteractions.getThreadInteraction({
          threadId: thread.id,
          interactionId,
        }),
      ).toMatchObject({
        id: interactionId,
        status: "resolved",
        resolution: sessionResolution,
      });

      const retriedCommandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );

      expect(retriedCommandResultResponse.status).toBe(200);
    });
  });

  it("returns the existing pending interaction when registration is retried", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-interaction-registration-retry",
        },
      });

      const body = buildCommandApprovalInteractiveRequest({
        sessionId: session.id,
        suffix: "registration-retry",
        threadId: thread.id,
      });

      const firstResponse = await registerInteractiveRequest({ body, harness });
      expect(firstResponse.status).toBe(200);
      await expect(readJson(firstResponse)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const interactionId = await waitForPendingInteractionId({
        harness,
        threadId: thread.id,
      });

      const retryResponse = await registerInteractiveRequest({ body, harness });

      expect(retryResponse.status).toBe(200);
      await expect(readJson(retryResponse)).resolves.toMatchObject({
        outcome: "existing",
        interactionId,
        status: "pending",
      });
      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction),
      ).toHaveLength(1);
    });
  });

  it("keeps the original approval actionable without waking the parent to ask again", async () => {
    await withTestHarness(async (harness) => {
      const {
        thread: parent,
        project,
        environment,
        session,
      } = seedThreadFixture(harness);

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-visible-parent",
        threadId: parent.id,
        permissionMode: "auto",
      });

      const child = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        parentThreadId: parent.id,
        launchedByThreadId: parent.id,
      });

      const body = buildCommandApprovalInteractiveRequest({
        sessionId: session.id,
        suffix: "visible-child",
        threadId: child.id,
      });

      for (const outcome of ["created", "existing"]) {
        const response = await registerInteractiveRequest({ body, harness });
        expect(response.status).toBe(200);
        expect(await readJson(response)).toMatchObject({
          outcome,
          status: "pending",
        });
      }

      const pending = listPendingInteractionsByThread(harness.db, {
        threadId: child.id,
      }).map(toPendingInteraction);

      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        status: "pending",
        payload: body.interaction.payload,
      });
      await expect(
        waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "turn.submit" && command.threadId === parent.id,
          100,
        ),
      ).rejects.toThrow("Timed out waiting for queued command");
      expect(
        listQueuedThreadMessages(harness.db, parent.id, {
          includeClaimed: true,
        }),
      ).toEqual([]);
    });
  });

  it("drops deferred notices for interrupted, expired or mismatched interactions even with a replacement pending", async () => {
    await withTestHarness(async (harness) => {
      const {
        thread: parent,
        project,
        environment,
      } = seedThreadFixture(harness);

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-stale-parent",
        threadId: parent.id,
      });

      const child = seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: parent.id,
      });

      const pending = (id: string, threadId: string, expiresAt?: number) =>
        createPendingInteraction(harness.db, {
          threadId,
          turnId: "turn-" + id,
          providerId: "codex",
          providerThreadId: "provider-" + threadId,
          providerRequestId: id,
          payload: JSON.stringify(
            createCommandApprovalPayload({
              itemId: id,
              reason: "Review",
              command: "git push",
              cwd: "/tmp/project",
            }),
          ),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        });

      const old = pending("old", child.id);
      setPendingInteractionInterrupted(harness.db, {
        id: old.id,
        statusReason: "Cancelled",
      });
      const expired = pending("expired", child.id, Date.now() - 1);

      const sibling = seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: parent.id,
      });

      const other = pending("other", sibling.id);
      const replacement = pending("replacement", child.id);

      const notify = (interactionId: string) =>
        queueChildThreadNeedsAttentionNotificationBestEffort(harness.deps, {
          childThread: child,
          parentThreadId: parent.id,
          interactionId,
          blockerSummary: null,
        });

      for (const row of [old, expired, other]) await notify(row.id);
      expect(
        listQueuedThreadMessages(harness.db, parent.id, {
          includeClaimed: true,
        }),
      ).toEqual([]);

      const submitted = ({
        command,
      }: {
        command: { type: string; threadId?: string };
      }) => command.type === "turn.submit" && command.threadId === parent.id;

      await expect(
        waitForQueuedCommand(harness, submitted, 100),
      ).rejects.toThrow("Timed out waiting for queued command");
      await notify(replacement.id);
      await waitForQueuedCommand(harness, submitted);
    });
  });

  it("notifies a nested parent once without copying sensitive approval details", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-child-needs-attention",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const parentEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/child-needs-attention-parent",
        projectId: project.id,
      });

      const childEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/child-needs-attention-child",
        projectId: project.id,
      });

      const root = seedThread(harness.deps, { projectId: project.id });

      const parentThread = seedThread(harness.deps, {
        environmentId: parentEnvironment.id,
        parentThreadId: root.id,
        projectId: project.id,
        title: "Project coordinator",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: parentEnvironment.id,
        inputText: "Initial parent task",
        providerThreadId: "provider-parent-needs-attention",
        threadId: parentThread.id,
      });

      const childThread = seedThread(harness.deps, {
        environmentId: childEnvironment.id,
        parentThreadId: parentThread.id,
        projectId: project.id,
        title: "Backend port validation cleanup",
      });

      const body = buildCommandApprovalInteractiveRequest({
        sessionId: session.id,
        suffix: "child-needs-attention",
        threadId: childThread.id,
      });

      const response = await registerInteractiveRequest({ body, harness });
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const parentTurnCommand = await waitForQueuedCommand(
        harness,
        ({ command, row }) =>
          row.state === "pending" &&
          command.type === "turn.submit" &&
          command.threadId === parentThread.id,
      );

      if (parentTurnCommand.command.type !== "turn.submit") {
        throw new Error(
          `Expected parent turn command, got ${parentTurnCommand.command.type}`,
        );
      }

      const threadMention = `@thread:${childThread.id}`;

      const expectedText = renderTemplate(
        "systemMessageChildThreadNeedsAttention",
        {
          blockerSummary: "Waiting for command approval.",
          threadMention,
        },
      );

      const mentionStart = expectedText.indexOf(threadMention);
      expect(parentTurnCommand.command.input).toEqual(
        expect.arrayContaining([
          {
            type: "text",
            text: expectedText,
            mentions: [
              {
                start: mentionStart,
                end: mentionStart + threadMention.length,
                resource: {
                  kind: "thread",
                  label: "Backend port validation cleanup",
                  projectId: project.id,
                  threadId: childThread.id,
                },
              },
            ],
          },
        ]),
      );

      const retryResponse = await registerInteractiveRequest({
        body,
        harness,
      });

      expect(retryResponse.status).toBe(200);
      await expect(readJson(retryResponse)).resolves.toMatchObject({
        outcome: "existing",
        status: "pending",
      });
      await expect(
        waitForQueuedCommandAfter(
          harness,
          parentTurnCommand.row.cursor,
          ({ command }) =>
            command.type === "turn.submit" &&
            command.threadId === parentThread.id,
          100,
        ),
      ).rejects.toThrow("Timed out waiting for queued command");
    });
  });

  it("notifies a parent when a hidden delegated child needs attention", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-hidden-delegated-needs-attention",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const parentEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/hidden-delegated-needs-attention-parent",
        projectId: project.id,
      });

      const childEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/hidden-delegated-needs-attention-child",
        projectId: project.id,
      });

      const parentThread = seedThread(harness.deps, {
        environmentId: parentEnvironment.id,
        projectId: project.id,
        visibility: "hidden",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: parentEnvironment.id,
        inputText: "Coordinate hidden delegated work",
        providerThreadId: "provider-hidden-delegated-needs-attention-parent",
        threadId: parentThread.id,
      });

      const childThread = seedThread(harness.deps, {
        environmentId: childEnvironment.id,
        parentThreadId: parentThread.id,
        projectId: project.id,
        visibility: "hidden",
      });

      const response = await registerInteractiveRequest({
        body: buildCommandApprovalInteractiveRequest({
          sessionId: session.id,
          suffix: "hidden-delegated-needs-attention",
          threadId: childThread.id,
        }),
        harness,
      });

      expect(response.status).toBe(200);

      const parentTurnCommand = await waitForQueuedCommand(
        harness,
        ({ command, row }) =>
          row.state === "pending" &&
          command.type === "turn.submit" &&
          command.threadId === parentThread.id,
      );

      expect(parentTurnCommand.command.type).toBe("turn.submit");
    });
  });

  it("does not notify a parent when a fork child needs attention", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-hidden-child-needs-attention",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const parentEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/hidden-child-needs-attention-parent",
        projectId: project.id,
      });

      const childEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/hidden-child-needs-attention-child",
        projectId: project.id,
      });

      const parentThread = seedThread(harness.deps, {
        environmentId: parentEnvironment.id,
        projectId: project.id,
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: parentEnvironment.id,
        inputText: "Coordinate hidden child work",
        providerThreadId: "provider-hidden-child-needs-attention-parent",
        threadId: parentThread.id,
      });

      const childThread = seedThread(harness.deps, {
        environmentId: childEnvironment.id,
        originKind: "fork",
        parentThreadId: parentThread.id,
        projectId: project.id,
        visibility: "hidden",
      });

      const response = await registerInteractiveRequest({
        body: buildCommandApprovalInteractiveRequest({
          sessionId: session.id,
          suffix: "hidden-child-needs-attention",
          threadId: childThread.id,
        }),
        harness,
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });
      await expect(
        waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "turn.submit" &&
            command.threadId === parentThread.id,
          100,
        ),
      ).rejects.toThrow("Timed out waiting for queued command");
    });
  });

  it("returns retryable 503 when interactive request turn/started has not landed", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-interaction-turn-start-timeout",
        },
      });

      const body = buildCommandApprovalInteractiveRequest({
        sessionId: session.id,
        suffix: "turn-start-timeout",
        threadId: thread.id,
      });

      const response = await postInteractiveRequest({ body, harness });

      expect(response.status).toBe(503);
      await expect(readJson(response)).resolves.toEqual({
        code: "turn_start_not_ready",
        message:
          "Turn start has not been stored yet; retry interactive request registration",
        retryable: true,
      });
      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction),
      ).toEqual([]);
    });
  });

  it("returns the existing resolving interaction when registration retry arrives after user resolution", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-interaction-registration-retry-resolving",
        },
      });

      const body = buildCommandApprovalInteractiveRequest({
        sessionId: session.id,
        suffix: "registration-retry-resolving",
        threadId: thread.id,
      });

      const firstResponse = await registerInteractiveRequest({ body, harness });
      expect(firstResponse.status).toBe(200);
      await expect(readJson(firstResponse)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const interactionId = await waitForPendingInteractionId({
        harness,
        threadId: thread.id,
      });

      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId,
        resolution: createAllowOnceResolution(),
      });

      const retryResponse = await registerInteractiveRequest({ body, harness });

      expect(retryResponse.status).toBe(200);
      await expect(readJson(retryResponse)).resolves.toMatchObject({
        outcome: "existing",
        interactionId,
        status: "resolving",
      });
      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction),
      ).toEqual([
        expect.objectContaining({
          id: interactionId,
          status: "resolving",
        }),
      ]);
    });
  });

  it("skips deleted threads in interrupt batches and still interrupts live threads", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-interaction-interrupt-deleted-skip",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const liveThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const deletedThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      deleteThread(harness.db, harness.hub, deletedThread.id);
      seedTurnStarted(harness.deps, {
        threadId: liveThread.id,
        environmentId: environment.id,
        turnId: "turn-interrupt-live",
        providerThreadId: "provider-thread-interrupt-live",
      });

      const response = await harness.app.request(
        "/internal/session/interactive-request",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            interaction: {
              threadId: liveThread.id,
              turnId: "turn-interrupt-live",
              providerId: "codex",
              providerThreadId: "provider-thread-interrupt-live",
              providerRequestId: "request-interrupt-live",
              payload: createCommandApprovalPayload({
                itemId: "item-interrupt-live",
                reason: "Needs approval",
                command: "git push",
                cwd: "/tmp/project",
              }),
            },
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      const interactionId = await waitForPendingInteractionId({
        harness,
        threadId: liveThread.id,
      });

      const interruptResponse = await harness.app.request(
        "/internal/session/interactive-request/interrupt",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            providerId: "codex",
            threadIds: [deletedThread.id, liveThread.id],
            reason: "Provider exited",
          }),
        },
      );

      expect(interruptResponse.status).toBe(200);
      await expect(readJson(interruptResponse)).resolves.toEqual({
        ok: true,
        interactionIds: [interactionId],
      });

      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: liveThread.id,
        }).map(toPendingInteraction),
      ).toEqual([
        expect.objectContaining({
          id: interactionId,
          status: "interrupted",
          statusReason: "Provider exited",
        }),
      ]);
    });
  });

  it("interrupts threads whose environment was destroyed and skips never-attached threads", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-interaction-interrupt-destroyed-env",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const neverAttachedThread = seedThread(harness.deps, {
        projectId: project.id,
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-interrupt-destroyed-env",
        providerThreadId: "provider-thread-interrupt-destroyed-env",
      });

      const response = await harness.app.request(
        "/internal/session/interactive-request",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            interaction: {
              threadId: thread.id,
              turnId: "turn-interrupt-destroyed-env",
              providerId: "codex",
              providerThreadId: "provider-thread-interrupt-destroyed-env",
              providerRequestId: "request-interrupt-destroyed-env",
              payload: createCommandApprovalPayload({
                itemId: "item-interrupt-destroyed-env",
                reason: "Needs approval",
                command: "git push",
                cwd: "/tmp/project",
              }),
            },
          }),
        },
      );

      expect(response.status).toBe(200);

      const interactionId = await waitForPendingInteractionId({
        harness,
        threadId: thread.id,
      });

      markHostEnvironmentsDestroyed(harness.db, harness.hub, host.id);

      const interruptResponse = await harness.app.request(
        "/internal/session/interactive-request/interrupt",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            providerId: "codex",
            threadIds: [neverAttachedThread.id, thread.id],
            reason: "Provider exited",
          }),
        },
      );

      expect(interruptResponse.status).toBe(200);
      await expect(readJson(interruptResponse)).resolves.toEqual({
        ok: true,
        interactionIds: [interactionId],
      });
      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction),
      ).toEqual([
        expect.objectContaining({
          id: interactionId,
          status: "interrupted",
          statusReason: "Provider exited",
        }),
      ]);
    });
  });

  it("interrupts pending interactive requests before deleting threads", async () => {
    await withTestHarness(async (harness) => {
      const { session, environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-interaction-delete-thread",
        },
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-delete-1",
        providerThreadId: "provider-thread-delete-1",
      });

      const response = await harness.app.request(
        "/internal/session/interactive-request",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            interaction: {
              threadId: thread.id,
              turnId: "turn-delete-1",
              providerId: "codex",
              providerThreadId: "provider-thread-delete-1",
              providerRequestId: "request-delete-1",
              payload: createCommandApprovalPayload({
                itemId: "item-delete-1",
                reason: "Needs approval",
                command: "git push",
                cwd: "/tmp/project",
              }),
            },
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        outcome: "created",
        status: "pending",
      });

      await waitForPendingInteractionId({
        harness,
        threadId: thread.id,
      });

      const threadEventWaiter = harness.hub.registerThreadEventWaiter(
        thread.id,
        1_000,
      );

      const deleteResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );

      expect(deleteResponse.status).toBe(200);

      expect(await threadEventWaiter.promise).not.toBeNull();

      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction),
      ).toEqual([
        expect.objectContaining({
          status: "interrupted",
          statusReason: "thread-deleted",
        }),
      ]);
    });
  });
});

describe("retained interruption delivery", () => {
  it("settles the exact exited request without interrupting its replacement", async () => {
    await withTestHarness(async (harness) => {
      const { session, environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-retained-interruption" },
      });

      for (const [index, turnId] of [
        "turn-retained-old",
        "turn-retained-new",
      ].entries()) {
        seedTurnStarted(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          turnId,
          providerThreadId: "provider-retained",
          sequence: index + 1,
        });
      }

      const payload = JSON.stringify(
        createCommandApprovalPayload({
          itemId: "item-retained",
          reason: "Needs approval",
          command: "git status",
          cwd: "/tmp/project",
        }),
      );

      const old = createPendingInteraction(harness.db, {
        threadId: thread.id,
        turnId: "turn-retained-old",
        providerId: "codex",
        providerThreadId: "provider-retained",
        providerRequestId: "request-retained-old",
        payload,
      });

      const replacement = createPendingInteraction(harness.db, {
        threadId: thread.id,
        turnId: "turn-retained-new",
        providerId: "codex",
        providerThreadId: "provider-retained",
        providerRequestId: "request-retained-new",
        payload,
      });

      const body = {
        sessionId: session.id,
        providerId: "codex",
        threadIds: [thread.id],
        reason: "Old provider exited",
        requests: [
          {
            interactionId: old.id,
            threadId: thread.id,
            turnId: old.turnId,
            providerThreadId: "provider-retained",
            providerRequestId: "request-retained-old",
          },
        ],
      };

      const first = await harness.app.request(
        "/internal/session/interactive-request/interrupt",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify(body),
        },
      );

      expect({ status: first.status, body: await first.json() }).toEqual({
        status: 200,
        body: { ok: true, interactionIds: [old.id] },
      });

      for (const requests of [body.requests, []]) {
        const replay = await harness.app.request(
          "/internal/session/interactive-request/interrupt",
          {
            method: "POST",
            headers: internalAuthHeaders(harness),
            body: JSON.stringify({ ...body, requests }),
          },
        );

        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual({ ok: true, interactionIds: [] });
      }

      expect(
        listPendingInteractionsByThread(harness.db, { threadId: thread.id }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: old.id, status: "interrupted" }),
          expect.objectContaining({ id: replacement.id, status: "pending" }),
        ]),
      );
    });
  });

  it("notifies the turn sender thread for a root target thread and for a quiet-parent child thread", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-sender-needs-attention",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/sender-needs-attention",
        projectId: project.id,
      });

      const sender = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: `provider-${sender.id}`,
        threadId: sender.id,
      });

      const otherParent = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });

      harness.db
        .update(threads)
        .set({ quiet: true })
        .where(eq(threads.id, otherParent.id))
        .run();
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: `provider-${otherParent.id}`,
        threadId: otherParent.id,
      });

      const rootTarget = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });

      const mutedChildTarget = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: otherParent.id,
        status: "active",
      });

      const triggerAgentTurnInteraction = async (
        target: Thread,
        requestValue: number,
        turnId: string,
      ) => {
        const providerThreadId = `provider-${target.id}`;

        const clientRequestId = encodeClientTurnRequestIdNumber({
          value: requestValue,
        });

        appendThreadEvent(harness.deps, {
          threadId: target.id,
          environmentId: environment.id,
          type: "client/turn/requested",
          scope: threadScope(),
          data: {
            direction: "outbound",
            requestId: clientRequestId,
            input: [{ type: "text", text: "Run command", mentions: [] }],
            target: { kind: "new-turn" },
            execution: {
              model: "gpt-5",
              reasoningLevel: "medium",
              permissionMode: "auto",
              serviceTier: "default",
              source: "client/turn/requested",
            },
            initiator: "agent",
            senderThreadId: sender.id,
            request: { method: "turn/start", params: {} },
            source: "tell",
          },
        });
        seedTurnStarted(harness.deps, {
          threadId: target.id,
          turnId,
          providerThreadId,
        });
        appendThreadEvent(harness.deps, {
          threadId: target.id,
          environmentId: environment.id,
          type: "turn/input/accepted",
          providerThreadId,
          scope: turnScope(turnId),
          data: { clientRequestId, providerThreadId },
        });

        const response = await registerInteractiveRequest({
          body: {
            sessionId: session.id,
            interaction: {
              threadId: target.id,
              turnId,
              providerId: "codex",
              providerThreadId,
              providerRequestId: `request-${target.id}`,
              payload: createCommandApprovalPayload({
                itemId: `item-${target.id}`,
                command: "rm -rf build",
                cwd: "/tmp/project",
              }),
            },
          },
          harness,
        });

        expect(response.status).toBe(200);
        await expect(readJson(response)).resolves.toMatchObject({
          outcome: "created",
        });
      };

      await triggerAgentTurnInteraction(rootTarget, 901, "turn-root-agent");

      const firstNotice = await waitForQueuedCommand(
        harness,
        ({ command, row }) =>
          row.state === "pending" &&
          command.type === "turn.submit" &&
          command.threadId === sender.id,
      );

      if (firstNotice.command.type !== "turn.submit") {
        throw new Error(
          `Expected turn.submit, got ${firstNotice.command.type}`,
        );
      }

      expect(
        firstNotice.command.input
          .map((part) => ("text" in part ? part.text : ""))
          .join("\n"),
      ).toContain(`@thread:${rootTarget.id}`);

      await triggerAgentTurnInteraction(
        mutedChildTarget,
        902,
        "turn-child-agent",
      );

      await vi.waitFor(() => {
        const queued = listQueuedThreadMessages(harness.db, sender.id, {
          includeClaimed: true,
        });

        expect(queued.map((row) => row.content).join("\n")).toContain(
          `@thread:${mutedChildTarget.id}`,
        );
      });

      expect(
        listQueuedThreadMessages(harness.db, otherParent.id, {
          includeClaimed: true,
        }),
      ).toEqual([]);
      await expect(
        waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "turn.submit" &&
            command.threadId === otherParent.id,
          100,
        ),
      ).rejects.toThrow("Timed out waiting for queued command");
    });
  });
});

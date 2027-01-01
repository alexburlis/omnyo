import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  createProject,
  createResourceGrant,
  events,
  getThread,
  listEvents,
  resourceGrants,
  revokeResourceGrant,
  upsertHost,
  upsertTeamMember,
} from "@omnyo/db";
import {
  threadScope,
  turnScope,
  turnRequestEventDataSchema,
} from "@omnyo/domain";
import { continueThreadInOwnChatRequestSchema } from "@omnyo/server-contract";
import { groupHostDaemonEvents } from "@omnyo/host-daemon-contract";
import { ApiError } from "../../src/errors.js";
import { setRequestPrincipal } from "../../src/request-context.js";
import { registerThreadContinueRoutes } from "../../src/routes/threads/continue.js";
import { OWNER_ACTOR } from "../../src/services/inbox/actor.js";
import {
  createThreadContinuationFromRequest,
  readSharedThreadConversation,
} from "../../src/services/threads/thread-continue-in-own-chat.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  waitForQueuedCommandAfter,
} from "../helpers/commands.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedSession,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const principal = { userId: "coworker", role: "member" } as const;

function fixture(harness: TestAppHarness) {
  const { host: sourceHost } = seedHostSession(harness.deps);

  const { project: sourceProject } = seedProjectWithSource(harness.deps, {
    hostId: sourceHost.id,
  });

  const sourceEnvironment = seedEnvironment(harness.deps, {
    hostId: sourceHost.id,
    projectId: sourceProject.id,
  });

  const source = seedThread(harness.deps, {
    projectId: sourceProject.id,
    environmentId: sourceEnvironment.id,
  });

  seedThreadRuntimeState(harness.deps, {
    threadId: source.id,
    environmentId: sourceEnvironment.id,
    providerThreadId: "source-private-session",
    inputText: "Visible question",
    model: "source-only-model",
    permissionMode: "full",
  });

  const storedRequest = listEvents(harness.db, { threadId: source.id }).find(
    (event) => event.type === "client/turn/requested",
  );

  if (!storedRequest) throw new Error("Missing source request");

  const request = turnRequestEventDataSchema.parse(
    JSON.parse(storedRequest.data),
  );

  harness.db
    .update(events)
    .set({
      data: JSON.stringify({
        ...request,
        input: [
          ...request.input,
          {
            type: "text",
            text: "Hidden private instructions",
            visibility: "agent-only",
          },
          { type: "localFile", path: "/private/source-attachment.txt" },
        ],
      }),
    })
    .where(eq(events.id, storedRequest.id))
    .run();
  seedEvent(harness.deps, {
    providerThreadId: "source-private-session",
    threadId: source.id,
    sequence: 4,
    scope: turnScope("source-turn"),
    type: "turn/input/accepted",
    data: { clientRequestId: request.requestId },
  });
  seedTurnStarted(harness.deps, {
    threadId: source.id,
    sequence: 3,
    turnId: "source-turn",
    providerThreadId: "source-private-session",
  });
  seedEvent(harness.deps, {
    providerThreadId: "source-private-session",
    threadId: source.id,
    sequence: 5,
    scope: turnScope("source-turn"),
    type: "item/completed",
    data: {
      item: { type: "agentMessage", id: "answer", text: "Visible answer" },
    },
  });
  seedEvent(harness.deps, {
    providerThreadId: "source-private-session",
    threadId: source.id,
    sequence: 6,
    scope: turnScope("source-turn"),
    type: "item/completed",
    data: {
      item: {
        type: "commandExecution",
        id: "private-tool",
        command: "private command",
        cwd: "/private/source",
        status: "completed",
        approvalStatus: null,
        aggregatedOutput: "Private tool output",
      },
    },
  });
  seedEvent(harness.deps, {
    providerThreadId: "source-private-session",
    threadId: source.id,
    sequence: 7,
    scope: turnScope("source-turn"),
    type: "item/completed",
    data: {
      item: {
        type: "agentMessage",
        id: "nested-answer",
        text: "Private subagent result",
        parentToolCallId: "private-tool",
      },
    },
  });
  seedEvent(harness.deps, {
    providerThreadId: "source-private-session",
    threadId: source.id,
    sequence: 8,
    scope: turnScope("source-turn"),
    type: "turn/completed",
    data: { status: "completed" },
  });
  seedEvent(harness.deps, {
    providerThreadId: "source-private-session",
    threadId: source.id,
    sequence: 9,
    scope: threadScope(),
    type: "system/manager/user_message",
    data: { text: "Private system instruction" },
  });

  const member = upsertTeamMember(harness.db, {
    ...principal,
    handle: "coworker",
    displayName: "Coworker",
  });

  const grant = createResourceGrant(harness.db, {
    resourceKind: "thread",
    resourceId: source.id,
    permission: "view",
    subjectType: "user",
    subjectId: member.userId,
    membershipGeneration: member.membershipGeneration,
    grantedByUserId: source.ownerUserId,
  });

  const host = upsertHost(harness.db, harness.hub, {
    name: "Coworker machine",
    ownerUserId: member.userId,
  });

  seedSession(harness.deps, host.id);

  const { project } = createProject(harness.db, harness.hub, {
    name: "Coworker project",
    ownerUserId: member.userId,
    source: {
      type: "local_path",
      hostId: host.id,
      path: "/fixture/coworker",
    },
  });

  const environment = seedEnvironment(harness.deps, {
    projectId: project.id,
    hostId: host.id,
    path: "/fixture/coworker",
  });

  const continuationRequest = continueThreadInOwnChatRequestSchema.parse({
    submissionId: "sub_11111111111111111111111111111111",
    environment: { type: "reuse", environmentId: environment.id },
    providerId: "codex",
    input: [{ type: "text", text: "Use that discussion to help me." }],
    permissionMode: "accept-edits",
  });

  return {
    source,
    sourceEnvironment,
    grant,
    host,
    environment,
    continuationRequest,
  };
}

function appFor(harness: TestAppHarness) {
  const app = new Hono();
  app.use("*", async (context, next) => {
    setRequestPrincipal(context, principal);
    await next();
  });
  app.onError((error) => {
    if (error instanceof ApiError) return error.toResponse();
    throw error;
  });
  registerThreadContinueRoutes(app, harness.deps);

  return app;
}

describe("continue a shared thread in the caller's own chat", () => {
  it("copies only visible conversation and requires current source access", async () => {
    await withTestHarness(async (harness) => {
      const { source, grant } = fixture(harness);
      expect(
        readSharedThreadConversation(harness.db, source.id, principal)
          .conversation,
      ).toEqual([
        { seq: 2, role: "user", text: "Visible question" },
        { seq: 5, role: "assistant", text: "Visible answer" },
      ]);
      revokeResourceGrant(harness.db, {
        id: grant.id,
        membershipGeneration: grant.membershipGeneration,
      });
      expect(() =>
        readSharedThreadConversation(harness.db, source.id, principal),
      ).toThrow("Thread not found");
    });
  }, 60_000);

  it("creates a private caller-owned run, then resumes only its new provider session", async () => {
    await withTestHarness(async (harness) => {
      const { source, environment, continuationRequest } = fixture(harness);
      const original = getThread(harness.db, source.id);

      const response = await appFor(harness).request(
        `/threads/${source.id}/continue-in-my-own-chat`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(continuationRequest),
        },
      );

      expect(response.status).toBe(201);
      const body = await response.json();
      const thread = getThread(harness.db, body.id);
      expect(thread).toMatchObject({
        ownerUserId: principal.userId,
        environmentId: environment.id,
        originKind: null,
        sourceThreadId: null,
        parentThreadId: null,
        claudeProfileBinding: null,
      });
      expect(
        harness.db
          .select()
          .from(resourceGrants)
          .where(eq(resourceGrants.resourceId, body.id))
          .all(),
      ).toEqual([]);

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === body.id,
        10_000,
      );

      if (start.command.type !== "thread.start")
        throw new Error("Expected thread start");
      expect(start.command.fork).toBeUndefined();
      expect(start.command.input.at(-1)).toEqual({
        submissionId: continuationRequest.submissionId,
        type: "text",
        text: "Use that discussion to help me.",
        mentions: [],
      });

      const reference = start.command.input[0];

      expect(reference?.type).toBe("text");

      if (reference?.type !== "text")
        throw new Error("Missing reference context");
      expect(reference.visibility).toBeUndefined();
      expect(reference.text).toContain(
        "individual human authors were not recorded",
      );
      expect(reference.text).toContain("Visible question");
      expect(reference.text).toContain("Visible answer");

      for (const excluded of [
        "Hidden private instructions",
        "/private/source-attachment",
        "source-private-session",
        "Private tool output",
        "Private subagent result",
        "Private system instruction",
        "source-only-model",
      ])
        expect(JSON.stringify(start.command)).not.toContain(excluded);
      expect(start.command.options.permissionMode).toBe("accept-edits");

      const persisted = listEvents(harness.db, { threadId: body.id }).find(
        (event) => event.type === "client/turn/requested",
      );

      if (!persisted) throw new Error("Missing persisted first prompt");
      expect(
        turnRequestEventDataSchema.parse(JSON.parse(persisted.data)),
      ).toMatchObject({
        initiator: "user",
        senderThreadId: null,
        input: expect.arrayContaining([reference]),
      });
      await reportQueuedCommandSuccess(harness, start, {
        providerThreadId: "caller-new-session",
      });

      const scope = turnScope("caller-first-turn");

      const completed = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: start.row.hostId }),
        body: JSON.stringify({
          sessionId: start.row.sessionId,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: body.id,
              event: {
                type: "thread/identity",
                threadId: body.id,
                providerThreadId: "caller-new-session",
                scope: threadScope(),
              },
            },
            {
              threadId: body.id,
              event: {
                type: "turn/started",
                threadId: body.id,
                providerThreadId: "caller-new-session",
                scope,
              },
            },
            {
              threadId: body.id,
              event: {
                type: "turn/input/accepted",
                threadId: body.id,
                providerThreadId: "caller-new-session",
                scope,
                clientRequestId: start.command.requestId,
              },
            },
            {
              threadId: body.id,
              event: {
                type: "turn/completed",
                threadId: body.id,
                providerThreadId: "caller-new-session",
                scope,
                status: "completed",
              },
            },
          ]),
        }),
      });

      expect(completed.status).toBe(200);

      const next = await harness.app.request(
        `/api/v1/threads/${body.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-auth": "session",
            "x-omnyo-gate-user-id": principal.userId,
            "x-omnyo-gate-user-role": "member",
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Continue my new chat" }],
            mode: "auto",
            permissionMode: "accept-edits",
          }),
        },
      );

      expect(next.status).toBe(200);

      const turn = await waitForQueuedCommandAfter(
        harness,
        start.row.cursor,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === body.id,
        10_000,
      );

      expect(turn.command).toMatchObject({
        resumeContext: { providerThreadId: "caller-new-session" },
      });
      expect(getThread(harness.db, source.id)).toEqual(original);
    });
  }, 60_000);

  it("rejects the source owner's environment and forged execution fields", async () => {
    await withTestHarness(async (harness) => {
      const { source, sourceEnvironment, continuationRequest } =
        fixture(harness);

      await expect(
        createThreadContinuationFromRequest(harness.deps, {
          sourceThreadId: source.id,
          principal,
          actor: OWNER_ACTOR,
          request: {
            ...continuationRequest,
            environment: { type: "reuse", environmentId: sourceEnvironment.id },
          },
        }),
      ).rejects.toMatchObject({ status: 403 });

      const response = await appFor(harness).request(
        `/threads/${source.id}/continue-in-my-own-chat`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...continuationRequest,
            ownerUserId: "local-owner",
            sourceThreadId: source.id,
            sessionOptions: { account: "source" },
          }),
        },
      );

      expect(response.status).toBe(400);

      const machineResponse = await appFor(harness).request(
        `/threads/${source.id}/continue-in-my-own-chat`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-auth": "machine",
          },
          body: JSON.stringify(continuationRequest),
        },
      );

      expect(machineResponse.status).toBe(403);
      expect(
        continueThreadInOwnChatRequestSchema.safeParse({
          ...continuationRequest,
          input: [
            {
              type: "text",
              text: "Hidden execution",
              visibility: "agent-only",
            },
          ],
        }).success,
      ).toBe(false);
      expect(
        continueThreadInOwnChatRequestSchema.safeParse({
          ...continuationRequest,
          input: [{ type: "localFile", path: "/private/file" }],
        }).success,
      ).toBe(false);
      await expect(
        createThreadContinuationFromRequest(harness.deps, {
          sourceThreadId: source.id,
          principal,
          actor: { kind: "thread", threadId: source.id },
          request: continuationRequest,
        }),
      ).rejects.toThrow("Only a person");
    });
  }, 60_000);

  it("prepares a fresh workspace and replays a caller-bound receipt after revocation", async () => {
    await withTestHarness(async (harness) => {
      const { source, host, grant, continuationRequest } = fixture(harness);
      const provider = installFakePersonalWorkspaceProvider();

      const args = {
        sourceThreadId: source.id,
        principal,
        actor: OWNER_ACTOR,
        request: continueThreadInOwnChatRequestSchema.parse({
          ...continuationRequest,
          environment: {
            type: "host",
            hostId: host.id,
            workspace: { type: "personal" },
          },
        }),
      };

      const thread = await createThreadContinuationFromRequest(
        harness.deps,
        args,
      );

      const context = await provider.waitForProvision();
      expect(context.host?.id).toBe(host.id);
      expect(thread.ownerUserId).toBe(principal.userId);
      expect(thread.environmentId).toBeNull();
      expect(thread.claudeProfileBinding).toBeNull();
      revokeResourceGrant(harness.db, {
        id: grant.id,
        membershipGeneration: grant.membershipGeneration,
      });
      expect(
        (await createThreadContinuationFromRequest(harness.deps, args)).id,
      ).toBe(thread.id);
      await expect(
        createThreadContinuationFromRequest(harness.deps, {
          ...args,
          request: {
            ...args.request,
            input: [{ type: "text", text: "Different intent" }],
          },
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        createThreadContinuationFromRequest(harness.deps, {
          ...args,
          principal: { userId: "another-coworker", role: "member" },
        }),
      ).rejects.toMatchObject({ status: 404 });
    });
  }, 60_000);
});

import {
  beginTeamMemberRemoval,
  createConnection,
  getTeamMember,
  migrate,
  upsertTeamMember,
} from "@omnyo/db";
import type {
  TeamBotGrant,
  TeamBotRequest,
  TeamBotRoom,
} from "@omnyo/plugin-sdk";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTeamBotAccess } from "../../src/services/threads/team-bot-access.js";

import { createTeamBotRuntime } from "../../src/services/threads/team-bot-runtime.js";
import {
  seedThreadFixture,
  seedThread,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { withTestHarness } from "../helpers/test-app.js";

function makeGrant(): TeamBotGrant {
  const room: TeamBotRoom = {
    channelId: "release",
    generation: 1,
    epoch: "first",
  };

  return {
    id: "room",
    revision: 1,
    memberId: "mia",
    membershipGeneration: 4,
    room,
    operations: ["ask", "read", "share", "schedule"],
    assignment: {
      workspaceId: "workspace",
      projectId: "web",
      project: "Web",
      profileId: "r",
      handle: "reviewer",
      assignmentId: "a",
      generation: 1,
      assignmentRevision: 1,
      roleRevision: 1,
      routeRevision: "v1",
      routeLabel: "Restricted",
      usage: "One turn",
    },
    context: "question",
    issuedBy: "local-owner",
    expiresAt: Date.now() + 60000,
    state: "active",
    lastUsedAt: null,
  };
}

it("revalidates execution, member and room bindings across queued turns and a Team Chat reload", async () => {
  const db = createConnection(":memory:");
  migrate(db);

  try {
    upsertTeamMember(db, {
      userId: "mia",
      membershipGeneration: 4,
      role: "member",
      displayName: "Mia",
      handle: "mia",
    });

    const grant = makeGrant();
    const room = grant.room!;

    const personal: TeamBotGrant = {
      ...grant,
      id: "personal",
      room: null,
      operations: ["ask", "read"],
    };

    const request: TeamBotRequest = {
      operationKey: "room-question",
      grant,
      messageId: "message",
      text: "question",
      excerpt: null,
    };

    const own: TeamBotRequest = {
      ...request,
      operationKey: "personal-question",
      grant: personal,
      messageId: null,
    };

    let route: {
      revision: string;
      isolation: "selected-inputs-only";
      tools: string[];
    } | null = { revision: "v1", isolation: "selected-inputs-only", tools: [] };

    const submit = vi.fn(async () => {});

    const {
      runtime,
      authorize,
      handoffPeer,
      dispose: stopExpiry,
    } = createTeamBotAccess({
      reconciliationFailed: vi.fn(),
      grants: {
        list: () => [grant, personal],
        issue: vi.fn(),
        current: (g) => g === grant || g === personal,
        withdraw: vi.fn(),
        used: vi.fn(),
        pending: () => [],
        reconcile: vi.fn(),
      },
      member: (id) => getTeamMember(db, id),
      assignments: () => [grant.assignment],
      route: () => route,
      submit,
      read: () => ({ state: "queued" }),
      release: () => false,
      reviewedSlot: (_, slot) => slot === "reviewed",
      suspend: () => "stopped",
    });

    onTestFinished(stopExpiry);

    const dispose = runtime.bind({
      current: () => room,
      invalidate: vi.fn(),
      readable: () => true,
    });

    await runtime.submit(request);

    for (const change of [
      { expiresAt: grant.expiresAt + 5000 },
      { assignment: { ...grant.assignment, routeRevision: "replacement" } },
      { context: "selected" as const },
    ]) {
      const altered = { ...request, grant: { ...grant, ...change } };
      expect(authorize(altered, "ask")).toBeNull();
      await expect(runtime.submit(altered)).rejects.toThrow();
    }

    const scope = authorize(request, "read")!;
    expect(scope.memory).toMatchObject({
      scope: { audienceKind: "room", audience: scope.audience },
      learning: false,
      reflection: false,
      reviewedOnly: true,
    });
    expect(scope.destination).toBe(scope.audience);
    expect(authorize(own, "read")?.audience).not.toBe(scope.audience);
    expect(authorize(request, "schedule", "reviewed")).toBeTruthy();
    const peer = () => handoffPeer(grant.memberId, grant.id, grant.revision);
    expect(peer()).toBeNull();
    personal.context = "selected";
    expect(
      handoffPeer(personal.memberId, personal.id, personal.revision),
    ).toBeNull();
    personal.context = "question";
    grant.context = "selected";
    expect(handoffPeer("other", grant.id, grant.revision)).toBeNull();
    expect(
      handoffPeer(grant.memberId, grant.id, grant.revision + 1),
    ).toBeNull();
    const operations = grant.operations;
    grant.operations = ["read"];
    expect(peer()).toBeNull();
    grant.operations = ["ask"];
    expect(peer()).toBeNull();
    grant.operations = operations;
    expect(peer()).toBeNull();
    grant.operations = [...operations, "handoff"];
    expect(peer()).toMatchObject({
      grantId: grant.id,
      grantRevision: grant.revision,
      scope: {
        principalId: grant.memberId,
        membershipGeneration: 4,
        room: { membershipEpoch: room.epoch },
      },
    });
    expect(peer()?.scope.audienceId).not.toBe(scope.audience);
    route = { ...route, revision: "changed" };
    expect(peer()).toBeNull();
    expect(authorize(request, "ask")).toBeNull();
    route = { ...route, revision: "v1", tools: ["workflows.launch"] };
    expect(authorize(request, "ask")).toBeNull();
    route = null;
    await expect(runtime.submit(request)).rejects.toThrow();
    expect(submit).toHaveBeenCalledTimes(1);
    route = { revision: "v1", isolation: "selected-inputs-only", tools: [] };
    dispose();
    expect(peer()).toBeNull();
    expect(authorize(request, "read")).toBeNull();

    const disable = runtime.bind({
      current: () => ({ ...room, epoch: "second" }),
      invalidate: vi.fn(),
      readable: () => true,
    });

    expect(peer()).toBeNull();
    expect(authorize(request, "schedule", "reviewed")).toBeNull();
    expect(runtime.releasable(grant, request.operationKey, "1", "answer")).toBe(
      false,
    );
    expect(authorize(own, "read")).toBeTruthy();
    disable();
    beginTeamMemberRemoval(db, "mia");

    for (const input of [request, own]) {
      expect(authorize(input, "read")).toBeNull();
      expect(authorize(input, "ask")).toBeNull();
      expect(() => runtime.result(input.grant, input.operationKey)).toThrow();
    }
  } finally {
    db.$client.close();
  }
});

it("recovers a withdrawal and distinguishes a confirmed parent stop from an unanswered child", async () => {
  await withTestHarness(async (harness) => {
    const { environment, thread, project } = seedThreadFixture(harness, {
      thread: { status: "active" },
    });

    const child = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      parentThreadId: thread.id,
      status: "active",
    });

    const threads = [thread.id, child.id];

    for (const id of threads)
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        threadId: id,
        turnId: "turn-" + id,
      });
    const grant = makeGrant();
    grant.state = "stopping";
    const operationId = "leave:" + grant.id;
    const reconcile = vi.fn();
    const results = new Map<string, "stopped" | "unknown">();

    const access = createTeamBotRuntime(
      harness.deps,
      {
        grants: {
          list: () => [grant],
          current: () => false,
          issue: vi.fn(),
          used: vi.fn(),
          withdraw: vi.fn(),
          pending: () => [{ grant, operationId }],
          reconcile,
        },
        assignments: () => [],
        route: () => null,
        submit: vi.fn(),
        read: vi.fn(),
        release: () => false,
        reviewedSlot: () => false,
      },
      {
        fence: () => ({ state: "claimed", threads }),
        current: (id, g, key) =>
          threads.includes(id) && g === grant && key === operationId,
        settle: (op, id, state) => {
          expect(op).toBe(operationId);
          results.set(id, state);
        },
        outcome: () =>
          threads.every((id) => results.get(id) === "stopped")
            ? "stopped"
            : "unknown",
      },
    );

    try {
      const [parentStop, childStop] = await Promise.all(
        threads.map((id) =>
          waitForQueuedCommand(
            harness,
            ({ command }) =>
              command.type === "thread.stop" &&
              command.threadId === id &&
              command.intent === "interrupt",
          ),
        ),
      );

      await reportQueuedCommandSuccess(harness, parentStop, {
        providerCheckpointId: null,
      });
      expect(reconcile).not.toHaveBeenCalled();
      await reportQueuedCommandError(harness, childStop, {
        errorCode: "command_timeout",
        errorMessage: "No acknowledgement",
      });
      await vi.waitFor(() =>
        expect(reconcile).toHaveBeenCalledWith(operationId, "unknown"),
      );
      expect(results).toEqual(
        new Map([
          [thread.id, "stopped"],
          [child.id, "unknown"],
        ]),
      );
    } finally {
      access.dispose();
    }
  });
});

import { randomUUID } from "node:crypto";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { stubHostArtifact } from "../helpers/provider-registry.js";
import { seedHostSession } from "../helpers/seed.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import { withTestHarness } from "../helpers/test-app.js";
import { createRegisteredPrivatePlacement } from "../../src/services/environments/bot-placement-host.js";
import {
  createConnection,
  createProject,
  createThread,
  migrate,
  noopNotifier,
  upsertHost,
  listEnvironments,
  findProjectEnvironmentByHostPath,
} from "@omnyo/db";
import { expect, it } from "vitest";
import {
  createPrivatePlacement,
  assertNoPrivatePlacement,
  type PlacementIntent,
  type PlacementBoundary,
} from "../../src/services/environments/bot-placement.js";

it("calls only the registered private host operations, without contributed environment", () =>
  withTestHarness(async (h) => {
    const { host, session } = seedHostSession(h.deps);
    installFakePersonalWorkspaceProvider();
    const pluginId = "environment-personal-workspace";
    h.deps.pluginHostArtifacts.set(pluginId, stubHostArtifact(pluginId));

    const { project } = createProject(h.db, noopNotifier, {
      name: "Private",
      source: { type: "local_path", path: "/fixture", hostId: host.id },
    });

    const key = {
      projectId: project.id,
      hostId: host.id,
      generation: 1,
      assignmentId: "a",
      workspaceId: "ws",
      audience: "private",
      operationId: randomUUID(),
    };

    const intent: PlacementIntent = {
      key,
      threadId: null,
      ownerId: host.ownerUserId,
      need: "empty",
      revision: "r1",
    };

    const previous = { path: "/isolated", identity: "verified" };
    const observed: unknown[] = [];
    registerHostRpcResponder(h, {
      hostId: host.id,
      sessionId: session.id,
      handle: async ({ command }) => {
        if (command.type !== "plugin.host.call")
          throw new Error("Unexpected command.");
        observed.push({
          pluginId: command.pluginId,
          method: command.method,
          input: command.input,
          environment: command.contributedEnv,
        });

        return {
          ok: true,
          result: {
            output:
              command.method === "protectedEmpty"
                ? previous
                : { removed: true },
          },
        };
      },
    });
    const placement = createRegisteredPrivatePlacement(h.deps, () => true);
    await placement.place({ ...intent, need: "scoped-read" });
    expect(observed).toEqual([]);
    await placement.place(intent);
    await placement.place(intent);
    await placement.retire(intent);
    expect(observed).toEqual([
      {
        pluginId,
        method: "protectedEmpty",
        input: { key, previous: null },
        environment: [],
      },
      {
        pluginId,
        method: "protectedEmpty",
        input: { key, previous },
        environment: [],
      },
      {
        pluginId,
        method: "retireProtectedEmpty",
        input: { key, previous },
        environment: [],
      },
    ]);
  }));

it("resumes the original private directory, holds changed targets and protects retained work", async () => {
  const db = createConnection(":memory:");

  try {
    migrate(db);

    const host = upsertHost(db, noopNotifier, { name: "fixture" });

    const { project } = createProject(db, noopNotifier, {
      name: "Web",
      source: { type: "local_path", path: "/fixture", hostId: host.id },
    });

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      ownerUserId: host.ownerUserId,
      environmentId: null,
      providerId: "codex",
    });

    db.$client
      .prepare("UPDATE threads SET protection_scope_json=? WHERE id=?")
      .run('{"audience":"owner"}', thread.id);

    const intent: PlacementIntent = {
      threadId: thread.id,
      ownerId: host.ownerUserId,
      need: "empty",
      revision: "r1",
      key: {
        projectId: project.id,
        hostId: host.id,
        generation: 1,
        assignmentId: "a",
        workspaceId: "ws",
        audience: "owner",
        operationId: randomUUID(),
      },
    };

    let creates = 0,
      removals = 0,
      consumers = 1;

    const boundary: PlacementBoundary = {
      verify: (_db, _intent, phase) => {
        if (phase === "retire" && consumers) throw new Error("Active consumer");

        return true;
      },
      async protectedEmpty(_key, previous) {
        if (!previous) creates++;

        return { identity: "dev-inode", path: "/isolated" };
      },
      async retireProtectedEmpty() {
        removals++;

        return { removed: removals > 1 };
      },
    };

    const first = createPrivatePlacement(db, boundary);
    await first.place({ ...intent, need: "scoped-read" });
    expect(listEnvironments(db)).toHaveLength(0);
    const placed = await first.place(intent);
    const resumed = createPrivatePlacement(db, boundary);
    expect(await resumed.place(intent)).toEqual(placed);
    expect(creates).toBe(1);
    await expect(
      resumed.place({ ...intent, key: { ...intent.key, hostId: "replaced" } }),
    ).rejects.toThrow();
    await expect(
      resumed.place({ ...intent, key: { ...intent.key, audience: "other" } }),
    ).rejects.toThrow();
    await expect(resumed.retire(intent)).rejects.toThrow("consumer");
    expect(removals).toBe(0);
    consumers = 0;
    await expect(resumed.retire(intent)).rejects.toThrow("retained");
    await resumed.retire(intent);
    await resumed.retire(intent);
    expect(removals).toBe(2);
    await expect(resumed.place(intent)).rejects.toThrow();
    expect(creates).toBe(1);

    const initial = {
      ...intent,
      threadId: null,
      key: { ...intent.key, operationId: randomUUID() },
    };

    const beforeThread = await resumed.place(initial);
    expect(beforeThread.kind).toBe("empty");
    expect(
      findProjectEnvironmentByHostPath(db, project.id, host.id, "/isolated"),
    ).toMatchObject({
      ownerThreadId: null,
      status: "ready",
      providerOwnsPath: true,
    });
    expect(listEnvironments(db)).toHaveLength(0);
    expect(() => assertNoPrivatePlacement(db, project.id)).toThrow(
      "private workspace",
    );
    await resumed.retire(initial);
    expect(
      findProjectEnvironmentByHostPath(db, project.id, host.id, "/isolated"),
    ).toBeNull();
    assertNoPrivatePlacement(db, project.id);
  } finally {
    db.$client.close();
  }
});

import {
  createResourceGrant,
  getMembershipGeneration,
  revokeResourceGrant,
} from "@omnyo/db";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { expect, it } from "vitest";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { audienceForThread } from "../../src/ws/audience.js";

it("exposes granted project metadata without its private sources, defaults, or nested threads, and requires edit for changes", async () => {
  await withTestHarness(async (harness) => {
    const fixture = seedThreadFixture(harness);
    const userId = "shared-reader";

    const headers = {
      "x-omnyo-gate-auth": "session",
      "x-omnyo-gate-user-id": userId,
      "x-omnyo-gate-user-role": "member",
      [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
      "content-type": "application/json",
    };

    const request = (path: string, method = "GET", body?: unknown) =>
      harness.app.request(`/api/v1/${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    expect((await request("team/me")).status).toBe(200);
    const membershipGeneration = getMembershipGeneration(harness.db, userId)!;

    const grant = (
      permission: "view" | "comment" | "edit",
      resourceKind = "project",
      resourceId = fixture.project.id,
    ) =>
      createResourceGrant(harness.db, {
        resourceKind,
        resourceId,
        permission,
        subjectType: "user",
        subjectId: userId,
        grantedByUserId: "local-owner",
        membershipGeneration,
      });

    expect((await request(`projects/${fixture.project.id}`)).status).toBe(404);
    const view = grant("view");
    const detail = await request(`projects/${fixture.project.id}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      id: fixture.project.id,
      sources: [],
    });
    const list = await request("projects?include=threads");
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: fixture.project.id,
          sources: [],
          threads: [],
          defaultExecutionOptions: null,
        }),
      ]),
    );
    expect(
      (
        await request(`projects/${fixture.project.id}`, "PATCH", {
          name: "Reader update",
        })
      ).status,
    ).toBe(403);
    const comment = grant("comment");
    expect(
      (
        await request(`projects/${fixture.project.id}`, "PATCH", {
          name: "Commenter update",
        })
      ).status,
    ).toBe(403);
    const edit = grant("edit");

    const updated = await request(`projects/${fixture.project.id}`, "PATCH", {
      name: "Edited project",
    });

    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      name: "Edited project",
      sources: [],
    });

    for (const resourceGrant of [view, comment, edit])
      revokeResourceGrant(harness.db, {
        id: resourceGrant.id,
        membershipGeneration,
      });
    expect((await request(`projects/${fixture.project.id}`)).status).toBe(404);
    const afterRevocation = await request("projects");
    expect(await afterRevocation.json()).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: fixture.project.id }),
      ]),
    );

    grant("view", "thread", fixture.thread.id);
    const sharedSocket = createMockHubSocket();
    const ownerSocket = createMockHubSocket();
    harness.hub.registerClient(sharedSocket, { userId, role: "member" });
    harness.hub.registerClient(ownerSocket, {
      userId: "local-owner",
      role: "owner",
    });

    for (const socket of [sharedSocket, ownerSocket])
      harness.hub.subscribe(socket, {
        kind: "thread-detail",
        threadId: fixture.thread.id,
      });
    harness.hub.notifyThread(
      fixture.thread.id,
      ["title-changed"],
      audienceForThread(harness.db, fixture.thread.id),
    );
    expect(
      JSON.parse(sharedSocket.messages[0]!).metadata.listEntry,
    ).toMatchObject({
      environmentPath: null,
      environmentHostId: null,
      environmentBranchName: null,
    });
    expect(
      JSON.parse(ownerSocket.messages[0]!).metadata.listEntry.environmentPath,
    ).toBe(fixture.environment.path);

    const thread = await request(
      `threads/${fixture.thread.id}?include=environment,host`,
    );

    expect(thread.status).toBe(200);
    expect(await thread.json()).toMatchObject({
      id: fixture.thread.id,
      environment: null,
      host: null,
      environmentHostName: null,
    });
    expect(
      (
        await request(
          `threads/${fixture.thread.id}?include=experimental_pluginData`,
        )
      ).status,
    ).toBe(403);
    grant("view", "environment", fixture.environment.id);

    const withEnvironment = await request(
      `threads/${fixture.thread.id}?include=environment,host`,
    );

    expect(withEnvironment.status).toBe(200);
    expect(await withEnvironment.json()).toMatchObject({
      environment: { id: fixture.environment.id },
      host: null,
      environmentHostName: null,
    });
  });
});

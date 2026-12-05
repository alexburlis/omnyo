import { createThread, getTeamMember, noopNotifier } from "@omnyo/db";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { expect, it } from "vitest";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("lets a member manage their own thread's grants and gives an editor content-only access", async () => {
  await withTestHarness(async (harness) => {
    const request = (
      userId: string,
      path: string,
      method = "GET",
      body?: unknown,
    ) =>
      harness.app.request(`/api/v1/${path}`, {
        method,
        headers: {
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-user-id": userId,
          "x-omnyo-gate-user-role": "member",
          [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    for (const userId of ["author", "editor"])
      expect((await request(userId, "team/me")).status).toBe(200);
    const { project, environment } = seedThreadFixture(harness);

    const thread = createThread(harness.db, noopNotifier, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
      ownerUserId: "author",
    });

    const path = `threads/${thread.id}`;
    const grantPath = `grants/thread/${thread.id}`;

    const expectedMembershipGeneration = getTeamMember(
      harness.db,
      "editor",
    )?.membershipGeneration;

    expect((await request("editor", path)).status).toBe(404);

    const created = await request("author", grantPath, "POST", {
      subjectType: "user",
      subjectId: "editor",
      permission: "edit",
      expectedMembershipGeneration,
    });

    expect(created.status).toBe(200);
    const { grant } = await created.json();

    const edited = await request("editor", path, "PATCH", {
      title: "Shared title",
    });

    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({
      title: "Shared title",
      environmentId: null,
      canSpawnChild: false,
    });
    expect(
      (
        await request("editor", path, "PATCH", {
          title: "Mixed",
          model: "other",
        })
      ).status,
    ).toBe(404);
    expect((await request("editor", grantPath)).status).toBe(403);
    expect(
      (
        await request(
          "author",
          `${grantPath}/${grant.id}?expectedMembershipGeneration=${expectedMembershipGeneration}`,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    expect((await request("editor", path)).status).toBe(404);
  });
});

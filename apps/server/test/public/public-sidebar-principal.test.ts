import { createThread, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { sidebarBootstrapResponseSchema } from "@omnyo/server-contract";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { expect, it, vi } from "vitest";
import { withTestHarness } from "../helpers/test-app.js";

it("scopes live sidebar rows to the principal even without an execution host", async () => {
  await withTestHarness(async (harness) => {
    const users = [LOCAL_OWNER_USER_ID, "usr_sidebar_alice", "usr_sidebar_bob"];

    const threads = users.map((ownerUserId) =>
      createThread(harness.db, harness.hub, {
        projectId: PERSONAL_PROJECT_ID,
        ownerUserId,
        providerId: "codex",
        title: ownerUserId,
        status: "idle",
        visibility: "visible",
      }),
    );

    for (const [index, userId] of users.entries()) {
      const headers =
        index === 0
          ? undefined
          : {
              "x-omnyo-gate-auth": "session",
              "x-omnyo-gate-user-id": userId,
              "x-omnyo-gate-user-role": "member",
              [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
            };

      const response = await harness.app.request("/api/v1/sidebar-bootstrap", {
        headers,
      });

      expect(response.status).toBe(200);

      const catalog = sidebarBootstrapResponseSchema.parse(
        await response.json(),
      );

      const returnedIds = [
        ...catalog.projects,
        catalog.personalProject,
      ].flatMap((project) => project.threads.map((thread) => thread.id));

      expect(returnedIds).toEqual([threads[index]?.id]);
      expect(catalog.readPrincipal).toEqual({
        userId,
        role: index === 0 ? "owner" : "member",
        hasExecutionHost: index === 0,
      });

      if (index > 0) {
        const membership = await harness.app.request("/api/v1/team/me", {
          headers,
        });

        expect(membership.status).toBe(200);
        expect(await membership.json()).toMatchObject({
          userId,
          role: "member",
          hasExecutionHost: false,
        });
      }
    }
  });
});

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;

  const promise = new Promise<void>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

it("serves the authenticated chat catalog while Connect pairing status is held open", async () => {
  await withTestHarness(async (harness) => {
    const installed = await harness.pluginService.install("builtin:connect", {
      kind: "root",
    });

    expect(installed.status).toBe("running");
    const entered = createDeferred();
    const release = createDeferred();

    const invoke = harness.pluginService.invokeRpcHandler.bind(
      harness.pluginService,
    );

    const hold = vi
      .spyOn(harness.pluginService, "invokeRpcHandler")
      .mockImplementation(async (...args) => {
        if (args[1] === "pairingStatus" || args[1] === "status") {
          entered.resolve();
          await release.promise;

          return { ok: true, result: { paired: false } };
        }

        return invoke(...args);
      });

    let profileSettled = false;

    const profile = Promise.resolve(
      harness.app.request("/api/v1/team/me"),
    ).then((response) => {
      profileSettled = true;

      return response;
    });

    try {
      await entered.promise;
      const response = await harness.app.request("/api/v1/sidebar-bootstrap");
      expect(response.status).toBe(200);

      const catalog = sidebarBootstrapResponseSchema.parse(
        await response.json(),
      );

      expect(catalog.readPrincipal).toEqual({
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
        hasExecutionHost: true,
      });
      expect(profileSettled).toBe(false);
    } finally {
      release.resolve();
      await profile;
      hold.mockRestore();
    }
  });
});

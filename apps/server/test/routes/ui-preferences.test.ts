import { subscribeMockHubSocket } from "../helpers/mock-hub-socket.js";
import { describe, expect, it, vi } from "vitest";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { LOCAL_OWNER_USER_ID } from "../../src/request-context.js";
import { withTestHarness } from "../helpers/test-app.js";

function memberHeaders(proof: string, userId: string): Record<string, string> {
  return {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": userId,
    "x-omnyo-gate-user-role": "member",
    [TUNNEL_PROOF_HEADER]: proof,
  };
}

describe("per-user ui-preferences isolation", () => {
  it("keeps revisions, conflict checks, and WS ui-preferences-changed isolated per user", async () => {
    await withTestHarness(async (harness) => {
      const ownerSocket = { close: vi.fn(), send: vi.fn() };
      const aliceSocket = { close: vi.fn(), send: vi.fn() };

      subscribeMockHubSocket(harness.hub, ownerSocket, { kind: "system" });
      harness.hub.registerClient(ownerSocket, {
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
      });
      subscribeMockHubSocket(harness.hub, aliceSocket, { kind: "system" });
      harness.hub.registerClient(aliceSocket, {
        userId: "usr_alice",
        role: "member",
      });

      const ownerPut = await harness.app.request(
        "/api/v1/preferences/ui/sidebar.organizationMode",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedRevision: 0, value: "chronological" }),
        },
      );

      expect(ownerPut.status).toBe(200);
      await expect(ownerPut.json()).resolves.toMatchObject({
        revision: 1,
        value: "chronological",
      });

      expect(ownerSocket.send).toHaveBeenCalledTimes(1);
      expect(aliceSocket.send).not.toHaveBeenCalled();

      const aliceGet = await harness.app.request("/api/v1/preferences/ui", {
        headers: memberHeaders(harness.tunnelProofToken, "usr_alice"),
      });

      expect(aliceGet.status).toBe(200);
      expect(
        (
          (await aliceGet.json()) as {
            preferences: Record<string, { revision: number; value: unknown }>;
          }
        ).preferences["sidebar.organizationMode"]?.revision,
      ).toBe(0);

      const aliceConflict = await harness.app.request(
        "/api/v1/preferences/ui/sidebar.organizationMode",
        {
          method: "PUT",
          headers: {
            ...memberHeaders(harness.tunnelProofToken, "usr_alice"),
            "content-type": "application/json",
          },
          body: JSON.stringify({ expectedRevision: 1, value: "machine" }),
        },
      );

      expect(aliceConflict.status).toBe(409);

      const alicePut = await harness.app.request(
        "/api/v1/preferences/ui/sidebar.organizationMode",
        {
          method: "PUT",
          headers: {
            ...memberHeaders(harness.tunnelProofToken, "usr_alice"),
            "content-type": "application/json",
          },
          body: JSON.stringify({ expectedRevision: 0, value: "machine" }),
        },
      );

      expect(alicePut.status).toBe(200);
      await expect(alicePut.json()).resolves.toMatchObject({
        revision: 1,
        value: "machine",
      });

      expect(ownerSocket.send).toHaveBeenCalledTimes(1);
      expect(aliceSocket.send).toHaveBeenCalledTimes(1);

      const aliceReset = await harness.app.request(
        "/api/v1/preferences/ui/sidebar.organizationMode",
        {
          method: "DELETE",
          headers: memberHeaders(harness.tunnelProofToken, "usr_alice"),
        },
      );

      expect(aliceReset.status).toBe(200);
      expect(aliceSocket.send).toHaveBeenCalledTimes(2);
      expect(ownerSocket.send).toHaveBeenCalledTimes(1);

      const ownerGet = await harness.app.request("/api/v1/preferences/ui");
      expect(
        (
          (await ownerGet.json()) as {
            preferences: Record<string, { revision: number; value: unknown }>;
          }
        ).preferences["sidebar.organizationMode"],
      ).toEqual({ revision: 1, value: "chronological" });
    });
  });
});

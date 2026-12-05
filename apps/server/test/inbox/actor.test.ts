import { INBOX_CALLER_PLUGIN_HEADER } from "@omnyo/domain";
import { publicApiRoutes } from "@omnyo/server-contract";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/errors.js";
import { inboxActorFromHeaders } from "../../src/services/inbox/actor.js";
import { PLUGIN_RPC_CALLER_HEADER } from "../../src/services/plugins/plugin-rpc-caller.js";
import { readJson } from "../helpers/json.js";
import { withTestHarness } from "../helpers/test-app.js";

function headerReader(
  headers: Record<string, string>,
): (name: string) => string | undefined {
  const normalized = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );

  return (name: string) => normalized.get(name.toLowerCase());
}

describe("inboxActorFromHeaders plugin caller verification", () => {
  it("refuses raw x-omnyo-caller-plugin without a verified caller token by default", () => {
    expect(() =>
      inboxActorFromHeaders(
        headerReader({ [INBOX_CALLER_PLUGIN_HEADER]: "tracker" }),
      ),
    ).toThrow(ApiError);

    try {
      inboxActorFromHeaders(
        headerReader({ [INBOX_CALLER_PLUGIN_HEADER]: "tracker" }),
      );
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(403);
      expect((error as ApiError).body.code).toBe("unverified_plugin_caller");
    }
  });

  it("resolves a verified plugin caller token and rejects forged or mismatched headers", () => {
    const resolvePluginCaller = (token: string | undefined) => {
      if (token === "valid-plugin-token") {
        return {
          ok: true as const,
          caller: { kind: "plugin" as const, pluginId: "tracker" },
        };
      }

      if (token === "client-token") {
        return {
          ok: true as const,
          caller: { kind: "client" as const },
        };
      }

      return { ok: false as const };
    };

    expect(
      inboxActorFromHeaders(
        headerReader({ [PLUGIN_RPC_CALLER_HEADER]: "valid-plugin-token" }),
        { resolvePluginCaller },
      ),
    ).toEqual({ kind: "plugin", pluginId: "tracker" });

    expect(
      inboxActorFromHeaders(
        headerReader({
          [PLUGIN_RPC_CALLER_HEADER]: "valid-plugin-token",
          [INBOX_CALLER_PLUGIN_HEADER]: "tracker",
        }),
        { resolvePluginCaller },
      ),
    ).toEqual({ kind: "plugin", pluginId: "tracker" });

    const rejectedHeaders: Array<Record<string, string>> = [
      { [PLUGIN_RPC_CALLER_HEADER]: "forged-token" },
      { [PLUGIN_RPC_CALLER_HEADER]: "client-token" },
      {
        [PLUGIN_RPC_CALLER_HEADER]: "valid-plugin-token",
        [INBOX_CALLER_PLUGIN_HEADER]: "other-plugin",
      },
    ];

    for (const headers of rejectedHeaders) {
      expect(() =>
        inboxActorFromHeaders(headerReader(headers), { resolvePluginCaller }),
      ).toThrow(/caller/u);
    }
  });

  it("blocks spoofed x-omnyo-caller-plugin on gated or browser-origin inbox routes and accepts verified tokens", async () => {
    await withTestHarness(async (harness) => {
      const pendingPath = `/api/v1${publicApiRoutes.inbox.pendingEvents.path}?prefix=tracker:`;

      const gatedSession = await harness.app.request(pendingPath, {
        headers: {
          [INBOX_CALLER_PLUGIN_HEADER]: "tracker",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "session",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
      });

      expect(gatedSession.status).toBe(403);
      expect(await readJson(gatedSession)).toMatchObject({
        code: "unverified_plugin_caller",
      });

      const gatedMachine = await harness.app.request(pendingPath, {
        headers: {
          [INBOX_CALLER_PLUGIN_HEADER]: "tracker",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "machine",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
      });

      expect(gatedMachine.status).toBe(403);
      expect(await readJson(gatedMachine)).toMatchObject({
        code: "unverified_plugin_caller",
      });

      const browserFetchSite = await harness.app.request(pendingPath, {
        headers: {
          [INBOX_CALLER_PLUGIN_HEADER]: "tracker",
          "sec-fetch-site": "same-origin",
        },
      });

      expect(browserFetchSite.status).toBe(403);
      expect(await readJson(browserFetchSite)).toMatchObject({
        code: "unverified_plugin_caller",
      });

      const forgedToken = await harness.app.request(pendingPath, {
        headers: {
          [PLUGIN_RPC_CALLER_HEADER]: "not-a-live-token",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "session",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
      });

      expect(forgedToken.status).toBe(403);
      expect(await readJson(forgedToken)).toMatchObject({
        code: "invalid_plugin_caller",
      });

      vi.spyOn(harness.pluginService, "resolveRpcCaller").mockImplementation(
        (token) =>
          token === "verified-token"
            ? { ok: true, caller: { kind: "plugin", pluginId: "tracker" } }
            : { ok: false },
      );

      const verified = await harness.app.request(pendingPath, {
        headers: {
          [PLUGIN_RPC_CALLER_HEADER]: "verified-token",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "session",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
      });

      expect(verified.status).toBe(200);
      expect(await readJson(verified)).toEqual({ keys: [] });

      const mismatched = await harness.app.request(pendingPath, {
        headers: {
          [PLUGIN_RPC_CALLER_HEADER]: "verified-token",
          [INBOX_CALLER_PLUGIN_HEADER]: "spoofed",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "session",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
      });

      expect(mismatched.status).toBe(403);
      expect(await readJson(mismatched)).toMatchObject({
        code: "invalid_plugin_caller",
      });
    });
  });
});

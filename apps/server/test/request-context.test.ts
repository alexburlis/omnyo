import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { hosts } from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import {
  canManageIntegrations,
  canManageMachines,
  canManageMembers,
  isWorkspaceOwner,
  captureTrustedRemoteAddress,
  getGateAuthKind,
  getTrustedRemoteAddress,
  guardAnonymousGateRequests,
  isMemberPermittedPath,
  LOCAL_OWNER_USER_ID,
  resolveRequestAppSurface,
  TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY,
} from "../src/request-context.js";
import { seedThreadFixture } from "./helpers/seed.js";
import { withTestHarness } from "./helpers/test-app.js";

describe("request context", () => {
  it.each([
    ["owner", true, true],
    ["admin", false, true],
    ["member", false, false],
  ] as const)(
    "checks workspace capabilities for %s",
    (role, owner, manager) => {
      expect(isWorkspaceOwner({ role })).toBe(owner);
      expect(canManageMembers({ role })).toBe(manager);
      expect(canManageIntegrations({ role })).toBe(manager);
      expect(canManageMachines({ role })).toBe(manager);
    },
  );

  it("allows only the exact Sentry webhook POST through the anonymous gate", async () => {
    const app = new Hono();
    app.onError((_error, context) => context.text("Not found", 404));
    app.use("*", guardAnonymousGateRequests);
    app.all("*", (context) => context.text("accepted"));
    const path = "/api/v1/plugins/sentry/http/webhook";
    const headers = { "x-omnyo-gate-auth": "anonymous" };

    expect((await app.request(path, { method: "POST", headers })).status).toBe(
      200,
    );

    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"])
      expect((await app.request(path, { method, headers })).status).toBe(404);

    for (const other of [
      `${path}/`,
      `${path}/more`,
      `${path}.json`,
      "/api/v1/plugins/other/http/webhook",
      "/api/v1/plugins/sentry/http/status",
      "/api/v1/plugins/sentry/http/%77ebhook",
      "/api/v1/plugins/sentry/rpc",
    ])
      expect(
        (await app.request(other, { method: "POST", headers })).status,
        other,
      ).toBe(404);

    expect((await app.request("/install.sh", { headers })).status).toBe(200);
    expect(
      (await app.request("/preview-content/id/cap/index.html", { headers }))
        .status,
    ).toBe(200);
    expect((await app.request("/api/v1/threads", { headers })).status).toBe(
      404,
    );
  });

  it("captures the trusted remote address from node connection metadata", async () => {
    const app = new Hono();
    app.use("*", async (context, next) => {
      captureTrustedRemoteAddress(context);
      await next();
    });
    app.get("/", (context) =>
      context.json({
        address: getTrustedRemoteAddress(context),
      }),
    );

    const response = await app.fetch(new Request("http://example.test/"), {
      incoming: {
        socket: {
          remoteAddress: "127.0.0.1",
        },
      },
    });

    await expect(response.json()).resolves.toEqual({
      address: "127.0.0.1",
    });
  });

  it("stores undefined when connection metadata is unavailable", async () => {
    const app = new Hono();
    app.get("/", (context) => {
      captureTrustedRemoteAddress(context);

      return context.json({
        hasAddress:
          context.get(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY) !== undefined,
      });
    });

    const response = await app.request("/");

    await expect(response.json()).resolves.toEqual({
      hasAddress: false,
    });
  });
  it("resolves the app surface from the client header and falls back to api", async () => {
    const app = new Hono();
    app.get("/", (context) =>
      context.json({ surface: resolveRequestAppSurface(context) }),
    );

    const surfaceFor = async (header: string | undefined): Promise<unknown> => {
      const response = await app.request(
        "/",
        header === undefined
          ? undefined
          : { headers: { "x-omnyo-app-surface": header } },
      );

      const body = (await response.json()) as { surface: string };

      return body.surface;
    };

    await expect(surfaceFor("desktop")).resolves.toBe("desktop");
    await expect(surfaceFor("mobile")).resolves.toBe("mobile");
    await expect(surfaceFor(undefined)).resolves.toBe("api");
    await expect(surfaceFor("tv")).resolves.toBe("api");
  });

  it("reads an absent gate header as direct access and any unknown value as anonymous", async () => {
    const app = new Hono();
    app.get("/", (context) => context.json({ kind: getGateAuthKind(context) }));

    const kindFor = async (header: string | undefined): Promise<unknown> => {
      const response = await app.request(
        "/",
        header === undefined
          ? undefined
          : { headers: { "x-omnyo-gate-auth": header } },
      );

      const body = (await response.json()) as { kind: string | null };

      return body.kind;
    };

    await expect(kindFor(undefined)).resolves.toBeNull();
    await expect(kindFor("session")).resolves.toBe("session");
    await expect(kindFor("machine")).resolves.toBe("machine");
    await expect(kindFor("anonymous")).resolves.toBe("anonymous");
    await expect(kindFor("owner")).resolves.toBe("anonymous");
    await expect(kindFor("")).resolves.toBe("anonymous");
  });

  it("rejects gate headers without valid tunnel proof and unknown roles", async () => {
    await withTestHarness(async (harness) => {
      for (const path of ["/api/v1/team/me", "/ws"]) {
        const missingRole = await harness.rawApp.request(path, {
          headers: {
            "x-omnyo-gate-auth": "session",
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
          },
        });

        expect(missingRole.status).toBe(403);
      }

      const missingProof = await harness.app.request("/api/v1/team/me", {
        headers: {
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-user-id": "usr_1",
          "x-omnyo-gate-user-role": "owner",
        },
      });

      expect(missingProof.status).toBe(403);

      const wrongProof = await harness.app.request("/api/v1/team/me", {
        headers: {
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-user-id": "usr_1",
          "x-omnyo-gate-user-role": "owner",
          [TUNNEL_PROOF_HEADER]: "forged-proof",
        },
      });

      expect(wrongProof.status).toBe(403);

      const invalidRole = await harness.app.request("/api/v1/team/me", {
        headers: {
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-user-id": "usr_1",
          "x-omnyo-gate-user-role": "superuser",
          [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        },
      });

      expect(invalidRole.status).toBe(403);

      const ownerRemote = await harness.app.request("/api/v1/team/me", {
        headers: {
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-user-id": "usr_relay_owner",
          "x-omnyo-gate-user-role": "owner",
          [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        },
      });

      expect(ownerRemote.status).toBe(200);
      await expect(ownerRemote.json()).resolves.toMatchObject({
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
        relayUserId: "usr_relay_owner",
      });
    });
  });

  it("strips caller thread/automation headers on session requests and verifies machine thread callers", async () => {
    await withTestHarness(async (harness) => {
      const { host, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      harness.db
        .update(hosts)
        .set({ connectMachineId: "mach_verified" })
        .where(eq(hosts.id, host.id))
        .run();

      const sessionResponse = await harness.app.request("/api/v1/team/me", {
        headers: {
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-user-role": "owner",
          [INBOX_CALLER_THREAD_HEADER]: "thr_forged",
          [INBOX_CALLER_AUTOMATION_HEADER]: "auto_forged",
          [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        },
      });

      expect(sessionResponse.status).toBe(200);

      const wrongMachine = await harness.app.request(
        `/api/v1/previews/${"prev_missing"}/restart`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "mach_other",
            "x-omnyo-gate-user-role": "owner",
            [INBOX_CALLER_THREAD_HEADER]: thread.id,
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
          },
          body: JSON.stringify({ requestId: "req_1" }),
        },
      );

      expect(wrongMachine.status).toBe(403);
      await expect(wrongMachine.json()).resolves.toMatchObject({
        code: "invalid_thread_caller",
      });

      const unknownThread = await harness.app.request("/api/v1/hosts", {
        headers: {
          "x-omnyo-gate-auth": "machine",
          "x-omnyo-gate-machine-id": "mach_verified",
          "x-omnyo-gate-user-role": "owner",
          [INBOX_CALLER_THREAD_HEADER]: "thr_does_not_exist",
          [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        },
      });

      expect(unknownThread.status).toBe(403);

      const matchingMachine = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          headers: {
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "mach_verified",
            "x-omnyo-gate-user-role": "owner",
            [INBOX_CALLER_THREAD_HEADER]: thread.id,
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
          },
        },
      );

      expect(matchingMachine.status).toBe(200);
    });
  });

  it("permits only scoped user resources and multiUser plugins in isMemberPermittedPath", () => {
    const plugins = { isMultiUser: (id: string) => id === "team-chat" };

    for (const [method, path] of [
      ["GET", "/api/v1/team/me"],
      ["PUT", "/api/v1/team/me"],
      ["GET", "/api/v1/team/members"],
      ["POST", "/api/v1/team/mobile-code"],
      ["GET", "/api/v1/boot"],
      ["GET", "/api/v1/system/config"],
      ["GET", "/api/v1/system/attention"],
      ["GET", "/api/v1/system/providers"],
      ["GET", "/api/v1/system/providers/state"],
      ["GET", "/api/v1/system/usage-limits"],
      ["GET", "/api/v1/system/execution-options"],
      ["GET", "/api/v1/hosts"],
      ["POST", "/api/v1/hosts/join-codes"],
      ["GET", "/api/v1/projects"],
      ["GET", "/api/v1/sidebar-bootstrap"],
      ["GET", "/api/v1/environments"],
      ["GET", "/api/v1/threads"],
      ["POST", "/api/v1/threads"],
      ["POST", "/api/v1/submissions"],
      ["GET", "/api/v1/thread-sections"],
      ["GET", "/api/v1/thread-groups"],
      ["GET", "/api/v1/thread-attention"],
      ["GET", "/api/v1/inbox"],
      ["POST", "/api/v1/inbox/act"],
      ["POST", "/api/v1/inbox/undo"],
      ["GET", "/api/v1/queued-messages"],
      ["GET", "/api/v1/prompt-history"],
      ["GET", "/api/v1/previews"],
      ["GET", "/api/v1/terminals"],
      ["POST", "/api/v1/files/list"],
      ["POST", "/api/v1/plugins/team-chat/rpc/send"],
    ] as const) {
      expect(
        isMemberPermittedPath(method, path, plugins),
        `${method} ${path}`,
      ).toBe(true);
    }

    for (const [method, path] of [
      ["GET", "/api/v1/server/move"],
      ["POST", "/api/v1/server/export"],
      ["GET", "/api/v1/server/maintenance"],
      ["PUT", "/api/v1/settings/general"],
      ["PUT", "/api/v1/settings/keyboard"],
      ["PUT", "/api/v1/settings/experiments"],
      ["PUT", "/api/v1/settings/appearance"],
      ["POST", "/api/v1/team/invites"],
      ["PUT", "/api/v1/team/workspace"],
      ["POST", "/api/v1/team/members/revoke"],
      ["POST", "/api/v1/hosts/hst_1/direct-access"],
      ["POST", "/api/v1/hosts/hst_1/old-server-copy"],
      ["POST", "/api/v1/thread-attention/adopt"],
      ["GET", "/api/v1/inbox/events/sources"],
      ["POST", "/api/v1/inbox/events"],
      ["POST", "/api/v1/plugins/team-chat/token"],
      ["POST", "/api/v1/plugins/other-plugin/rpc/ping"],
      ["GET", "/api/v1/skills-registry"],
      ["GET", "/api/v1/desktop-browsers/instances"],
      ["GET", "/api/v1/system/web-update"],
    ] as const) {
      expect(
        isMemberPermittedPath(method, path, plugins),
        `${method} ${path}`,
      ).toBe(false);
    }
  });
});

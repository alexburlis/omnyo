import { once } from "node:events";
import {
  getTeamMember,
  getTeamMemberRemoval,
  ensureLocalOwnerTeamMember,
  listAuditEvents,
} from "@omnyo/db";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { INBOX_CALLER_THREAD_HEADER } from "@omnyo/domain";
import { listServerOwnedEntries } from "@omnyo/server-archive";
import { bootResponseSchema, type BootResponse } from "@omnyo/server-contract";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { NotificationHub } from "../../src/ws/hub.js";
import { LOCAL_OWNER_USER_ID } from "../../src/request-context.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

function memberHeaders(
  proof: string,
  userId = "usr_member_alice",
): Record<string, string> {
  return {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": userId,
    "x-omnyo-gate-user-role": "member",
    [TUNNEL_PROOF_HEADER]: proof,
  };
}

function ownerTunnelHeaders(
  proof: string,
  relayUserId = "usr_relay_owner",
): Record<string, string> {
  return {
    "x-omnyo-gate-auth": "session",
    "x-omnyo-gate-user-id": relayUserId,
    "x-omnyo-gate-user-role": "owner",
    [TUNNEL_PROOF_HEADER]: proof,
  };
}

async function seedTestPlugin(args: {
  dataDir: string;
  id: string;
  multiUser: boolean;
}) {
  const rootDir = join(args.dataDir, "test-plugins", args.id);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: args.id,
      version: "0.0.1",
      type: "module",
      omnyo: {
        name: args.id,
        description: "Test plugin",
        branding: { icon: "Zap" },
        multiUser: args.multiUser,
        server: "./server.mjs",
        app: "./app.mjs",
      },
    }),
  );
  await writeFile(
    join(rootDir, "server.mjs"),
    `const schema = { "~standard": { version: 1, vendor: "test", validate(value) { return { value }; } } };
export default function plugin(api) {
  api.rpc.register(
    { ping: { input: schema, output: schema } },
    { ping: () => ({ ok: true, id: ${JSON.stringify(args.id)} }) },
  );
}`,
  );
  await writeFile(
    join(rootDir, "app.mjs"),
    `export default function plugin() {}`,
  );

  return rootDir;
}

describe("team routes & Milestone A default-deny", () => {
  it("keeps an admin's identity and private resources separate while admitting member management", async () => {
    await withTestHarness(async (harness) => {
      const headers = {
        ...memberHeaders(harness.tunnelProofToken, "usr_admin"),
        "x-omnyo-gate-user-role": "admin",
        "content-type": "application/json",
      };

      const request = (path: string, method = "GET", body?: unknown) =>
        harness.app.request(`/api/v1/${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });

      const me = await request("team/me");
      expect(me.status).toBe(200);
      expect(me.headers.get("x-omnyo-preload-catalog")).toBe("0");
      expect(await me.json()).toMatchObject({
        userId: "usr_admin",
        role: "admin",
        hasExecutionHost: false,
      });
      const { host, thread } = seedThreadFixture(harness);
      expect(
        (
          await request(`hosts/${host.id}`, "PATCH", {
            name: "Managed machine",
          })
        ).status,
      ).toBe(200);
      expect((await request(`hosts/${host.id}/directory`)).status).toBe(404);
      expect((await request("system/providers/catalog")).status).toBe(200);
      expect((await request(`threads/${thread.id}`)).status).toBe(404);
      expect(
        (await request("team/workspace", "PUT", { name: "Changed" })).status,
      ).toBe(403);
      expect(
        (
          await request("team/members/role", "POST", {
            userId: "usr_admin",
            role: "member",
          })
        ).status,
      ).toBe(403);
      expect(
        (await request("team/members/revoke", "POST", { userId: "usr_admin" }))
          .status,
      ).toBe(403);
      await harness.app.request("/api/v1/team/me", {
        headers: memberHeaders(harness.tunnelProofToken, "usr_member"),
      });

      const pending = await request("team/members/revoke", "POST", {
        userId: "usr_member",
      });

      expect(pending.status).toBe(200);
      expect(await pending.json()).toMatchObject({
        removalState: "removal_pending",
      });

      ensureLocalOwnerTeamMember(harness.db, {
        relayUserId: "usr_relay_owner",
      });
      const plugins = harness.pluginService;
      vi.spyOn(plugins, "list").mockReturnValue([
        { id: "connect", source: "builtin:connect", enabled: true } as never,
      ]);
      vi.spyOn(plugins, "getRpcHandler").mockReturnValue({
        outcome: "found",
        owner: { pluginId: "connect" },
        value: {},
      } as never);

      const removal = getTeamMemberRemoval(harness.db, "usr_member");

      if (!removal) throw new Error("Expected a pending member removal");

      const relay = vi.spyOn(plugins, "invokeRpcHandler").mockResolvedValue({
        ok: true,
        result: {
          status: 200,
          body: {
            ok: true,
            membershipGeneration: removal.membershipGeneration,
          },
        },
      });

      expect(
        (await request("team/members/revoke", "POST", { userId: "usr_member" }))
          .status,
      ).toBe(200);
      expect(relay.mock.calls[0]?.[3]).toMatchObject({
        path: "/api/connect/team/members/revoke",
        body: { userId: "usr_member", memberOnly: true },
      });
      expect(listAuditEvents(harness.db, { actorUserId: "usr_admin" })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "team.member.role",
            actorRole: "admin",
            outcome: "deny",
          }),
          expect.objectContaining({
            action: "team.member.revoke",
            actorRole: "admin",
            outcome: "allow",
          }),
        ]),
      );

      const reserved = await harness.app.request("/api/v1/team/me", {
        headers: { ...headers, "x-omnyo-gate-user-id": LOCAL_OWNER_USER_ID },
      });

      expect(reserved.status).toBe(403);
    });
  });

  it("supports solo owner team/me & workspace updates and blocks member mutations", async () => {
    await withTestHarness(async (harness) => {
      const me = await harness.app.request("/api/v1/team/me");
      expect(me.status).toBe(200);
      expect(me.headers.get("x-omnyo-preload-catalog")).toBe("1");
      await expect(me.json()).resolves.toMatchObject({
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
        workspaceName: "Team",
        hasTeam: false,
      });

      const rename = await harness.app.request("/api/v1/team/workspace", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Acme Product" }),
      });

      expect(rename.status).toBe(200);
      await expect(rename.json()).resolves.toEqual({ name: "Acme Product" });

      const memberMe = await harness.app.request("/api/v1/team/me", {
        headers: memberHeaders(harness.tunnelProofToken),
      });

      expect(memberMe.status).toBe(200);
      expect(memberMe.headers.get("x-omnyo-preload-catalog")).toBe("0");
      await expect(memberMe.json()).resolves.toMatchObject({
        userId: "usr_member_alice",
        role: "member",
        workspaceName: "Acme Product",
        hasExecutionHost: false,
      });

      const updatedMember = await harness.app.request("/api/v1/team/me", {
        method: "PUT",
        headers: {
          ...memberHeaders(harness.tunnelProofToken),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          displayName: "Alice Dev",
          handle: "@AliceD",
          onboardingCompleted: true,
        }),
      });

      expect(updatedMember.status).toBe(200);

      const updatedBody = (await updatedMember.json()) as {
        displayName: string;
        handle: string;
        onboardingCompletedAt: number | null;
      };

      expect(updatedBody.displayName).toBe("Alice Dev");
      expect(updatedBody.handle).toBe("aliced");
      expect(typeof updatedBody.onboardingCompletedAt).toBe("number");

      for (const [method, path, body] of [
        ["POST", "/api/v1/team/invites", {}],
        ["POST", "/api/v1/team/invites/revoke", { inviteId: "inv_1" }],
        [
          "POST",
          "/api/v1/team/members/revoke",
          { userId: LOCAL_OWNER_USER_ID },
        ],
        ["PUT", "/api/v1/team/workspace", { name: "Hijacked" }],
      ] as const) {
        const res = await harness.app.request(path, {
          method,
          headers: {
            ...memberHeaders(harness.tunnelProofToken),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });

        expect(res.status, `${method} ${path}`).toBe(403);
      }
    });
  });

  it("blocks members from owner routes/assets and filters /plugins while permitting multiUser plugins and mobile code", async () => {
    await withTestHarness(async (harness) => {
      const {
        host,
        project: _project,
        thread,
      } = seedThreadFixture(harness, {
        thread: { title: "Secret chat" },
      });

      const singleUserDir = await seedTestPlugin({
        dataDir: harness.config.dataDir,
        id: "owner-only-test",
        multiUser: false,
      });

      const multiUserDir = await seedTestPlugin({
        dataDir: harness.config.dataDir,
        id: "team-safe-test",
        multiUser: true,
      });

      const ownerPlugin = await harness.pluginService.install(singleUserDir, {
        kind: "root",
      });

      const multiPlugin = await harness.pluginService.install(multiUserDir, {
        kind: "root",
      });

      expect(ownerPlugin.status).toBe("running");
      expect(multiPlugin.status).toBe("running");

      const aliceHeaders = memberHeaders(harness.tunnelProofToken, "usr_alice");

      for (const [method, path] of [
        ["GET", `/api/v1/hosts/${host.id}`],
        ["GET", `/api/v1/threads/${thread.id}`],
      ] as const) {
        const res = await harness.app.request(path, {
          method,
          headers: aliceHeaders,
        });

        expect(res.status, `${method} ${path}`).toBe(404);
      }

      for (const [method, path] of [
        ["GET", "/api/v1/hosts"],
        ["GET", "/api/v1/projects"],
        ["GET", "/api/v1/threads"],
      ] as const) {
        const res = await harness.app.request(path, {
          method,
          headers: aliceHeaders,
        });

        expect(res.status, `${method} ${path}`).toBe(200);
        await expect(res.json()).resolves.toEqual([]);
      }

      for (const [method, path] of [
        ["GET", "/api/v1/server/move"],
        ["GET", "/internal/server-move/pending"],
        ["POST", "/api/v1/plugins/team-safe-test/token"],
        ["POST", "/api/v1/plugins/owner-only-test/rpc/ping"],
        ["POST", `/api/v1/hosts/${host.id}/direct-access`],
        ["PUT", "/api/v1/settings/general"],
        ["POST", "/api/v1/thread-attention/adopt"],
        ["GET", "/api/v1/inbox/events/sources"],
      ] as const) {
        const res = await harness.app.request(path, {
          method,
          headers: {
            ...aliceHeaders,
            ...(method === "POST" || method === "PUT"
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(method === "POST" || method === "PUT" ? { body: "{}" } : {}),
        });

        expect(res.status, `${method} ${path}`).toBe(403);
      }

      const pluginsRes = await harness.app.request("/api/v1/plugins", {
        headers: aliceHeaders,
      });

      expect(pluginsRes.status).toBe(200);

      const pluginIds = (
        (await pluginsRes.json()) as {
          plugins: {
            id: string;
            app?: { bundle?: { jsUrl?: string | null } | null };
          }[];
        }
      ).plugins.map((entry) => entry.id);

      expect(pluginIds).toContain("team-safe-test");
      expect(pluginIds).not.toContain("owner-only-test");

      const ownerPluginsList = await harness.app.request("/api/v1/plugins", {
        headers: ownerTunnelHeaders(harness.tunnelProofToken),
      });

      const entries = (
        (await ownerPluginsList.json()) as {
          plugins: {
            id: string;
            app?: { bundle?: { jsUrl?: string | null } | null };
          }[];
        }
      ).plugins;

      const ownerBundleUrl = entries.find((e) => e.id === "owner-only-test")
        ?.app?.bundle?.jsUrl;

      const multiBundleUrl = entries.find((e) => e.id === "team-safe-test")?.app
        ?.bundle?.jsUrl;

      expect(ownerBundleUrl).toBeTruthy();
      expect(multiBundleUrl).toBeTruthy();

      expect(
        (await harness.app.request(ownerBundleUrl!, { headers: aliceHeaders }))
          .status,
      ).toBe(403);
      expect(
        (await harness.app.request(multiBundleUrl!, { headers: aliceHeaders }))
          .status,
      ).toBe(200);

      const multiRpc = await harness.app.request(
        "/api/v1/plugins/team-safe-test/rpc/ping",
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: "{}",
        },
      );

      expect(multiRpc.status).toBe(200);

      const bootRes = await harness.app.request(
        "/api/v1/boot?parts=systemConfig,plugins,hosts",
        { headers: aliceHeaders },
      );

      expect(bootRes.status).toBe(200);
      const boot: BootResponse = bootResponseSchema.parse(await bootRes.json());
      expect(boot.parts.hosts?.status).toBe(200);
      expect(boot.parts.hosts?.body).toEqual([]);
      expect(boot.parts.systemConfig?.status).toBe(200);
      expect(boot.parts.systemConfig?.body).toMatchObject({
        dataDir: "",
        localHelperPorts: [],
        primaryHostId: null,
      });

      vi.spyOn(harness.pluginService, "list").mockReturnValue([
        {
          id: "connect",
          source: "builtin:connect",
          enabled: true,
        } as never,
      ]);
      vi.spyOn(harness.pluginService, "getRpcHandler").mockImplementation(
        (_pluginId, method) =>
          ({
            outcome: "found",
            owner: { pluginId: "connect" },
            value: method,
          }) as never,
      );

      const invokeSpy = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockImplementation((async (
          _owner: unknown,
          method: string,
          _rec: unknown,
          input: unknown,
        ) => {
          if (method === "status")
            return { ok: true, result: { paired: true } };

          if (
            method === "teamRelay" &&
            typeof input === "object" &&
            input !== null &&
            "path" in input &&
            input.path === "/api/connect/team/mobile-code"
          ) {
            return {
              ok: true,
              result: {
                status: 201,
                body: {
                  code: "1234-5678",
                  expiresAt: Date.now() + 60_000,
                  serverUrl: "https://team.omnyo.link",
                },
              },
            };
          }

          if (method === "teamRelay") {
            return {
              ok: true,
              result: {
                status: 200,
                body: {
                  ok: true,
                  membershipGeneration: getTeamMember(harness.db, "usr_alice")
                    ?.membershipGeneration,
                },
              },
            };
          }

          return { ok: true, result: null };
        }) as never);

      const mobileCode = await harness.app.request("/api/v1/team/mobile-code", {
        method: "POST",
        headers: aliceHeaders,
      });

      expect(mobileCode.status).toBe(200);
      await expect(mobileCode.json()).resolves.toMatchObject({
        code: "1234-5678",
      });
      expect(invokeSpy).toHaveBeenCalledWith(
        expect.anything(),
        "teamRelay",
        expect.anything(),
        {
          method: "POST",
          path: "/api/connect/team/mobile-code",
          body: { userId: "usr_alice", actorUserId: "usr_alice" },
        },
        { kind: "plugin", pluginId: "__omnyo_core_team__" },
        null,
        { userId: "usr_alice", role: "member", relayUserId: "usr_alice" },
      );
      await harness.app.request("/api/v1/team/me", { headers: aliceHeaders });

      ensureLocalOwnerTeamMember(harness.db, {
        relayUserId: "usr_relay_owner",
      });

      for (const role of ["admin", "member"] as const) {
        const changed = await harness.app.request("/api/v1/team/members/role", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "usr_alice", role }),
        });

        expect(changed.status).toBe(200);
        expect(getTeamMember(harness.db, "usr_alice")?.role).toBe(role);
        expect(invokeSpy).toHaveBeenCalledWith(
          expect.anything(),
          "teamRelay",
          expect.anything(),
          {
            method: "POST",
            path: "/api/connect/team/members/role",
            body: {
              userId: "usr_alice",
              role,
              actorUserId: "usr_relay_owner",
              expectedMembershipGeneration: getTeamMember(
                harness.db,
                "usr_alice",
              )?.membershipGeneration,
            },
          },
          { kind: "plugin", pluginId: "__omnyo_core_team__" },
          null,
          expect.objectContaining({ role: "owner" }),
        );
      }
    });
  });

  it("closes live member WebSocket streams when revoked and enforces NotificationHub audience rules", async () => {
    const server = await startTestServer();

    try {
      await server.app.request("/api/v1/team/me", {
        headers: memberHeaders(server.tunnelProofToken, "usr_revoked_bob"),
      });

      const ws = new WebSocket(`${server.baseUrl.replace(/^http/, "ws")}/ws`, {
        headers: memberHeaders(server.tunnelProofToken, "usr_revoked_bob"),
      });

      const [initialFrame] = await once(ws, "message");
      expect(JSON.parse(String(initialFrame))).toMatchObject({
        type: "pong",
        realtimeSeq: expect.any(Number),
      });

      const ownerSocket = { close: vi.fn(), send: vi.fn() };
      server.hub.registerClient(ownerSocket, {
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
      });

      const messages: unknown[] = [];
      ws.on("message", (raw) => messages.push(JSON.parse(String(raw))));

      server.hub.notifyPluginSignal(
        "legacy-plugin",
        "tick",
        { a: 1 },
        { kind: "owner" },
      );
      server.hub.notifyPluginSignal(
        "team-chat",
        "chat",
        { msg: 1 },
        { kind: "users", userIds: [] },
      );
      await new Promise((r) => setTimeout(r, 30));

      expect(ownerSocket.send).toHaveBeenCalledTimes(1);
      expect(messages).toEqual([]);

      const closed = new Promise<number>((resolve) => {
        ws.once("close", (code) => resolve(code));
      });

      const revokeRes = await server.app.request(
        "/api/v1/team/members/revoke",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "usr_revoked_bob" }),
        },
      );

      expect(revokeRes.status).toBe(200);
      expect(await closed).toBe(4003);
    } finally {
      await server.close();
    }
  });

  it("delivers owner-audience signals to owner only and empty users audience to zero sockets", () => {
    const hub = new NotificationHub();
    const ownerSocket = { close: vi.fn(), send: vi.fn() };
    const memberSocket = { close: vi.fn(), send: vi.fn() };

    hub.registerClient(ownerSocket, {
      userId: LOCAL_OWNER_USER_ID,
      role: "owner",
    });
    hub.registerClient(memberSocket, { userId: "usr_m1", role: "member" });

    expect(
      hub.notifyPluginSignal(
        "p",
        "ch",
        { x: 1 },
        { kind: "users", userIds: [] },
      ),
    ).toBe(0);
    expect(ownerSocket.send).not.toHaveBeenCalled();
    expect(memberSocket.send).not.toHaveBeenCalled();

    expect(hub.notifyPluginSignal("p", "ch", { x: 2 }, { kind: "owner" })).toBe(
      1,
    );
    expect(ownerSocket.send).toHaveBeenCalledTimes(1);
    expect(memberSocket.send).not.toHaveBeenCalled();
  });

  it("unwraps relay invite objects, surfaces duplicate handles & relay errors, and filters member system/config, boot, and personal project mutations", async () => {
    await withTestHarness(async (harness) => {
      await harness.pluginService.setEnabled("team-chat", false);

      vi.spyOn(harness.pluginService, "getRpcHandler").mockImplementation(
        (pluginId, method) => {
          if (
            pluginId === "connect" &&
            (method === "status" || method === "teamRelay")
          ) {
            return {
              outcome: "found",
              owner: "connect" as never,
              value: (() => null) as never,
            };
          }

          return { outcome: "missing" } as never;
        },
      );

      vi.spyOn(harness.pluginService, "invokeRpcHandler").mockImplementation(
        (async (
          _owner: unknown,
          method: string,
          _handler: unknown,
          input: unknown,
        ) => {
          if (method === "status") {
            return { ok: true, result: { paired: true } };
          }

          if (
            method === "teamRelay" &&
            typeof input === "object" &&
            input !== null &&
            "path" in input &&
            input.path === "/api/connect/team/invites"
          ) {
            return {
              ok: true,
              result: {
                status: 200,
                body: {
                  ok: true,
                  invite: {
                    id: "inv_wrap_1",
                    code: "wrapcode",
                    inviteUrl: "https://box.omnyo.link/join/wrapcode",
                    expiresAt: Date.now() + 3_600_000,
                    expectedGithubLogin: "bob",
                    note: "Backend",
                  },
                },
              },
            };
          }

          if (
            method === "teamRelay" &&
            typeof input === "object" &&
            input !== null &&
            "path" in input &&
            input.path === "/api/connect/team/profile"
          ) {
            return {
              ok: true,
              result: {
                status: 409,
                body: { error: "Handle already taken on relay" },
              },
            };
          }

          return {
            ok: true,
            result: {
              status: 200,
              body: {
                serverId: "srv_1",
                subdomain: "box",
                members: [
                  {
                    userId: "usr_relay_owner",
                    role: "owner",
                    githubLogin: "alex",
                    displayName: "Alex",
                    handle: "alex",
                    avatarUrl: null,
                    joinedAt: 1000,
                  },
                  {
                    userId: "usr_alice_sync",
                    role: "member",
                    githubLogin: "alice",
                    displayName: "Alice From Relay",
                    handle: "alice",
                    avatarUrl: null,
                    joinedAt: 2000,
                  },
                ],
                invites: [],
              },
            },
          };
        }) as never,
      );

      const inviteRes = await harness.app.request("/api/v1/team/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedGithubLogin: "bob", note: "Backend" }),
      });

      expect(inviteRes.status).toBe(200);
      await expect(inviteRes.json()).resolves.toMatchObject({
        joinUrl: "https://box.omnyo.link/join/wrapcode",
        invite: { id: "inv_wrap_1", expectedGithubLogin: "bob" },
      });

      const teamChatAfterInvite = harness.pluginService
        .list()
        .find((p) => p.id === "team-chat");

      expect(teamChatAfterInvite?.enabled).toBe(true);

      const aliceHeaders = memberHeaders(
        harness.tunnelProofToken,
        "usr_alice_sync",
      );

      const syncedMemberMe = await harness.app.request("/api/v1/team/me", {
        headers: aliceHeaders,
      });

      expect(syncedMemberMe.status).toBe(200);
      await expect(syncedMemberMe.json()).resolves.toMatchObject({
        userId: "usr_alice_sync",
        displayName: "Alice From Relay",
        handle: "alice",
      });

      const duplicateHandle = await harness.app.request("/api/v1/team/me", {
        method: "PUT",
        headers: { ...aliceHeaders, "content-type": "application/json" },
        body: JSON.stringify({ handle: "alex" }),
      });

      expect(duplicateHandle.status).toBe(409);

      const relayConflictHandle = await harness.app.request("/api/v1/team/me", {
        method: "PUT",
        headers: { ...aliceHeaders, "content-type": "application/json" },
        body: JSON.stringify({ handle: "alice_new" }),
      });

      expect(relayConflictHandle.status).toBe(409);

      const memberConfig = await harness.app.request("/api/v1/system/config", {
        headers: aliceHeaders,
      });

      expect(memberConfig.status).toBe(200);

      const memberConfigBody = (await memberConfig.json()) as {
        serverAccess: { providers: Array<{ id: string }> };
      };

      expect(
        memberConfigBody.serverAccess.providers.every(
          (p) => p.id === "connect",
        ),
      ).toBe(true);

      const memberBoot = await harness.app.request(
        "/api/v1/boot?parts=systemConfig,serverMove,pluginInstallJobs",
        { headers: aliceHeaders },
      );

      expect(memberBoot.status).toBe(200);

      const bootBody = (await memberBoot.json()) as {
        parts: Record<string, unknown>;
      };

      expect("serverMove" in bootBody.parts).toBe(false);
      expect("pluginInstallJobs" in bootBody.parts).toBe(false);

      const personalEnvMutation = await harness.app.request(
        `/api/v1/projects/${PERSONAL_PROJECT_ID}/machine-environment`,
        {
          method: "POST",
          headers: { ...aliceHeaders, "content-type": "application/json" },
          body: JSON.stringify({ name: "SECRET_KEY", value: "oops" }),
        },
      );

      expect(personalEnvMutation.status).toBe(404);

      const personalDefaults = await harness.app.request(
        `/api/v1/projects/${PERSONAL_PROJECT_ID}/default-execution-options`,
        { headers: aliceHeaders },
      );

      expect(personalDefaults.status).toBe(200);
      await expect(personalDefaults.json()).resolves.toBeNull();
    });
  });

  it("prefers pairingStatus over status and does not block /team/me on slow relay roster sync when local profile exists", async () => {
    await withTestHarness(async (harness) => {
      const initialMe = await harness.app.request("/api/v1/team/me");

      expect(initialMe.status).toBe(200);

      let resolveSlowRelay!: (value: unknown) => void;

      const slowRelayPromise = new Promise((resolve) => {
        resolveSlowRelay = resolve;
      });

      const rpcMethodsCalled: string[] = [];

      vi.spyOn(harness.pluginService, "getRpcHandler").mockImplementation(
        (_pluginId: string, method: string) => {
          if (
            method === "pairingStatus" ||
            method === "status" ||
            method === "teamRelay"
          ) {
            return {
              outcome: "found",
              owner: "connect" as never,
              value: (() => null) as never,
            };
          }

          return { outcome: "missing" } as never;
        },
      );

      vi.spyOn(harness.pluginService, "invokeRpcHandler").mockImplementation(
        (async (_owner: unknown, method: string) => {
          rpcMethodsCalled.push(method);

          if (method === "pairingStatus") {
            return { ok: true, result: { paired: true, state: "connected" } };
          }

          if (method === "status") {
            throw new Error(
              "should not call heavy status RPC when pairingStatus exists",
            );
          }

          if (method === "teamRelay") {
            return slowRelayPromise;
          }

          return { ok: false, error: new Error("unexpected") };
        }) as never,
      );

      const startedAt = performance.now();
      const fastMe = await harness.app.request("/api/v1/team/me");
      const elapsedMs = performance.now() - startedAt;

      expect(fastMe.status).toBe(200);
      expect(elapsedMs).toBeLessThan(150);
      await expect(fastMe.json()).resolves.toMatchObject({
        userId: "local-owner",
        connectPaired: true,
      });
      expect(rpcMethodsCalled).toContain("pairingStatus");
      expect(rpcMethodsCalled).not.toContain("status");

      resolveSlowRelay({
        ok: true,
        result: {
          status: 200,
          body: {
            serverId: "srv_1",
            subdomain: "alexb",
            members: [
              {
                userId: "usr_relay_owner",
                role: "owner",
                githubLogin: "alex",
                displayName: "Alex Synced",
                handle: "alex",
                avatarUrl: null,
                joinedAt: 1000,
              },
            ],
            invites: [],
          },
        },
      });

      await vi.waitFor(async () => {
        const refreshed = await harness.app.request("/api/v1/team/me");

        const json = (await refreshed.json()) as {
          displayName: string;
          githubLogin: string | null;
        };

        expect(json.displayName).toBe("Alex Synced");
        expect(json.githubLogin).toBe("alex");
      });
    });
  });

  it("enforces interactive-owner dispatch boundary for Slack importer RPC/upload routes and executes ?requireSync=1 invite reconciliation", async () => {
    const archiveTempDir = await mkdtemp(
      join(tmpdir(), "omnyo-archive-slack-"),
    );

    try {
      const pluginHostDataDir = join(
        archiveTempDir,
        "plugins",
        "team-chat",
        "host-data",
        "slack-imports",
      );

      await mkdir(pluginHostDataDir, { recursive: true });
      await writeFile(join(pluginHostDataDir, "transient.zip"), "zip-data");
      const inventory = await listServerOwnedEntries(archiveTempDir);

      const archivedPaths = inventory.entries.flatMap((entry) =>
        entry.files.map((file) => file.path),
      );

      expect(
        archivedPaths.some((filePath) => filePath.includes("transient.zip")),
      ).toBe(false);
    } finally {
      await rm(archiveTempDir, { recursive: true, force: true });
    }

    await withTestHarness(async (harness) => {
      await harness.pluginService.setEnabled("team-chat", true);

      const memberHeadersReq = memberHeaders(harness.tunnelProofToken);

      const memberRpcRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackImport.getState",
        {
          method: "POST",
          headers: {
            ...memberHeadersReq,
            "content-type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );

      expect(memberRpcRes.status).toBe(403);

      const threadOwnerRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackImport.getState",
        {
          method: "POST",
          headers: {
            [INBOX_CALLER_THREAD_HEADER]: "thr_subagent_1",
            "content-type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );

      expect(threadOwnerRes.status).toBe(403);

      const machineOwnerRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackImport.getState",
        {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "host_1",
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );

      expect(machineOwnerRes.status).toBe(403);

      const threadUploadRes = await harness.app.request(
        "/api/v1/plugins/team-chat/http/slack-import/upload-init",
        {
          method: "POST",
          headers: {
            [INBOX_CALLER_THREAD_HEADER]: "thr_subagent_1",
            "content-type": "application/json",
          },
          body: JSON.stringify({ fileName: "slack.zip", sizeBytes: 100 }),
        },
      );

      expect(threadUploadRes.status).toBe(403);

      const interactiveOwnerRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackImport.getState",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );

      expect(interactiveOwnerRes.status).toBe(200);

      const memberExportCreateRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackExport.create",
        {
          method: "POST",
          headers: {
            ...memberHeadersReq,
            "content-type": "application/json",
          },
          body: JSON.stringify({ includeArchived: true }),
        },
      );

      expect(memberExportCreateRes.status).toBe(403);

      const machineExportCreateRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackExport.create",
        {
          method: "POST",
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "host_1",
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({ includeArchived: true }),
        },
      );

      expect(machineExportCreateRes.status).toBe(403);

      const threadExportCreateRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackExport.create",
        {
          method: "POST",
          headers: {
            [INBOX_CALLER_THREAD_HEADER]: "thr_subagent_1",
            "content-type": "application/json",
          },
          body: JSON.stringify({ includeArchived: true }),
        },
      );

      expect(threadExportCreateRes.status).toBe(403);

      const ownerExportCreateRes = await harness.app.request(
        "/api/v1/plugins/team-chat/rpc/slackExport.create",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ includeArchived: true }),
        },
      );

      expect(ownerExportCreateRes.status).toBe(200);

      const exportBody = (await ownerExportCreateRes.json()) as {
        ok: boolean;
        result: {
          exportId: string;
          downloadUrl: string;
        };
      };

      const memberDownloadRes = await harness.app.request(
        exportBody.result.downloadUrl,
        { headers: memberHeadersReq },
      );

      expect(memberDownloadRes.status).toBe(403);

      const threadDownloadRes = await harness.app.request(
        exportBody.result.downloadUrl,
        {
          headers: {
            [INBOX_CALLER_THREAD_HEADER]: "thr_subagent_1",
          },
        },
      );

      expect(threadDownloadRes.status).toBe(403);

      const machineDownloadRes = await harness.app.request(
        exportBody.result.downloadUrl,
        {
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "machine",
            "x-omnyo-gate-machine-id": "host_1",
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
          },
        },
      );

      expect(machineDownloadRes.status).toBe(403);

      const ownerDownloadRes = await harness.app.request(
        exportBody.result.downloadUrl,
      );

      expect(ownerDownloadRes.status).toBe(200);
      expect(ownerDownloadRes.headers.get("content-type")).toBe(
        "application/zip",
      );

      const zipMagic = new Uint8Array(await ownerDownloadRes.arrayBuffer());
      expect(zipMagic[0]).toBe(0x50);
      expect(zipMagic[1]).toBe(0x4b);

      const memberRequireSyncRes = await harness.app.request(
        "/api/v1/team/members?requireSync=1",
        { headers: memberHeadersReq },
      );

      expect(memberRequireSyncRes.status).toBe(403);

      const unpairedRequireSyncRes = await harness.app.request(
        "/api/v1/team/members?requireSync=1",
      );

      expect(unpairedRequireSyncRes.status).toBe(502);

      const originalGetRpc = harness.pluginService.getRpcHandler.bind(
        harness.pluginService,
      );

      const originalInvokeRpc = harness.pluginService.invokeRpcHandler.bind(
        harness.pluginService,
      );

      const reconcileCalls: Array<{
        acceptances: Array<{ inviteId: string }>;
      }> = [];

      let failReconcile = false;

      vi.spyOn(harness.pluginService, "getRpcHandler").mockImplementation(
        (pluginId, method) => {
          if (
            pluginId === "connect" &&
            (method === "pairingStatus" || method === "teamRelay")
          ) {
            return {
              outcome: "found",
              owner: "connect" as never,
              value: (() => null) as never,
            };
          }

          return originalGetRpc(pluginId, method);
        },
      );

      vi.spyOn(harness.pluginService, "invokeRpcHandler").mockImplementation(
        (async (
          owner: unknown,
          method: string,
          handler: unknown,
          input: unknown,
          caller: unknown,
          callerUser: unknown,
          signal: unknown,
        ) => {
          if (method === "pairingStatus") {
            return { ok: true, result: { paired: true } };
          }

          if (method === "teamRelay") {
            return {
              ok: true,
              result: {
                status: 200,
                body: {
                  serverId: "srv_1",
                  subdomain: "acme",
                  members: [
                    {
                      userId: "usr_relay_owner",
                      role: "owner",
                      githubLogin: "alex",
                      displayName: "Alex",
                      handle: "alex",
                      avatarUrl: null,
                      joinedAt: 1000,
                    },
                    {
                      userId: "usr_alice_joined",
                      role: "member",
                      githubLogin: "alice",
                      displayName: "Alice",
                      handle: "alice",
                      avatarUrl: null,
                      joinedAt: 2000,
                    },
                  ],
                  invites: [
                    {
                      id: "inv_accepted_1",
                      expectedGithubLogin: "alice",
                      note: "Slack: Alice",
                      createdAt: 1000,
                      expiresAt: 9999999999999,
                      acceptedAt: 2000,
                      acceptedByUserId: "usr_alice_joined",
                      revokedAt: null,
                    },
                    {
                      id: "inv_revoked_1",
                      expectedGithubLogin: "alice",
                      note: "Slack: Revoked",
                      createdAt: 1000,
                      expiresAt: 9999999999999,
                      acceptedAt: 2000,
                      acceptedByUserId: "usr_alice_joined",
                      revokedAt: 3000,
                    },
                  ],
                },
              },
            };
          }

          if (method === "slackImport.reconcileAcceptedInvites") {
            if (failReconcile) {
              return {
                ok: false,
                error: { code: "internal_error", message: "reconcile_failed" },
              };
            }

            reconcileCalls.push(
              input as { acceptances: Array<{ inviteId: string }> },
            );
          }

          return originalInvokeRpc(
            owner as never,
            method,
            handler as never,
            input,
            caller as never,
            callerUser as never,
            signal as never,
          );
        }) as never,
      );

      const syncOkRes = await harness.app.request(
        "/api/v1/team/members?requireSync=1",
      );

      expect(syncOkRes.status).toBe(200);
      expect(reconcileCalls).toHaveLength(1);
      expect(reconcileCalls[0].acceptances).toHaveLength(1);
      expect(reconcileCalls[0]).toMatchObject({
        acceptances: [
          {
            inviteId: "inv_accepted_1",
            expectedGithubLogin: "alice",
            acceptedByUserId: "usr_alice_joined",
            acceptedByGithubLogin: "alice",
            revokedAt: null,
          },
        ],
      });

      failReconcile = true;

      const syncFailRes = await harness.app.request(
        "/api/v1/team/members?requireSync=1",
      );

      expect(syncFailRes.status).toBe(502);
    });
  });
});

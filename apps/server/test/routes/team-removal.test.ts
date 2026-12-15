import { once } from "node:events";
import { buildHostDaemonWebSocketProtocols } from "@omnyo/host-daemon-contract";
import {
  createTerminalSession,
  upsertHost,
  getTeamMember,
  getTeamMemberRemoval,
  ensureLocalOwnerTeamMember,
  upsertTeamMember,
} from "@omnyo/db";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { seedSession } from "../helpers/seed.js";
import {
  createTestDaemonHostKey,
  startTestServer,
  withTestHarness,
} from "../helpers/test-app.js";

const generation = 700;

const memberId = "usr_removal_member";

const relaySnapshot = (membershipGeneration = generation) => ({
  serverId: "srv_team_test",
  subdomain: "team-test",
  members: [
    {
      userId: "usr_owner_test",
      role: "owner",
      membershipGeneration: 0,
      githubLogin: null,
      displayName: "Test Owner",
      handle: "test-owner",
      avatarUrl: null,
      joinedAt: 1,
    },
    {
      userId: memberId,
      role: "member",
      membershipGeneration,
      githubLogin: null,
      displayName: "Test Member",
      handle: "test-member",
      avatarUrl: null,
      joinedAt: 2,
    },
  ],
  invites: [],
});

const removalRequest = (expectedMembershipGeneration?: number) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ userId: memberId, expectedMembershipGeneration }),
});

describe("team membership removal", () => {
  it("denies HTTP requests and WebSocket upgrades while removal is pending", async () => {
    const server = await startTestServer();

    try {
      upsertTeamMember(server.db, {
        userId: memberId,
        role: "member",
        displayName: "Test Member",
        handle: "test-member",
        membershipGeneration: generation,
      });

      const headers = {
        [TUNNEL_PROOF_HEADER]: server.tunnelProofToken,
        "x-omnyo-gate-auth": "session",
        "x-omnyo-gate-user-id": memberId,
        "x-omnyo-gate-user-role": "member",
      };

      const projects = () =>
        server.rawApp.request("/api/v1/projects", { headers });

      expect((await projects()).status).toBe(200);

      const host = upsertHost(server.db, server.hub, {
        name: "Member host",
        ownerUserId: memberId,
      });

      const daemon = seedSession(server, host.id);

      const daemonHeaders = {
        authorization: `Bearer ${createTestDaemonHostKey({ hostId: host.id })}`,
      };

      const terminal = createTerminalSession(server.db, {
        hostId: host.id,
        daemonSessionId: null,
        environmentId: null,
        threadId: null,
        initialCwd: "/",
        title: "Member terminal",
        status: "starting",
        cols: 80,
        rows: 24,
      });

      const wsOrigin = server.baseUrl.replace(/^http/u, "ws");

      const active = new WebSocket(`${wsOrigin}/ws/terminals/${terminal.id}`, {
        headers,
      });

      await once(active, "open");
      const closed = once(active, "close");

      const revoked = await server.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(),
      );

      expect(await revoked.json()).toMatchObject({
        removalState: "removal_pending",
      });
      expect((await closed)[0]).toBe(4003);
      expect((await projects()).status).toBe(403);
      expect(
        (
          await server.rawApp.request("/internal/server-access/direct-proof", {
            method: "POST",
            headers: daemonHeaders,
          })
        ).status,
      ).toBe(403);

      const attempts = [
        new WebSocket(`${wsOrigin}/ws`, { headers }),
        new WebSocket(
          `${wsOrigin}/internal/ws?sessionId=${daemon.id}`,
          buildHostDaemonWebSocketProtocols(),
          { headers: daemonHeaders },
        ),
      ];

      await Promise.all(
        attempts.map(async (socket) => {
          const status = await new Promise<number>((resolve, reject) => {
            socket.once("unexpected-response", (_request, response) => {
              response.resume();
              resolve(response.statusCode ?? 0);
            });
            socket.once("error", reject);
            socket.once("open", () => {
              socket.terminate();
              reject(new Error("A pending member opened a WebSocket"));
            });
          });

          expect(status).toBe(403);
        }),
      );
    } finally {
      await server.close();
    }
  });

  it("denies locally after a failing relay call, exposes pending removal, and retries the original generation", async () => {
    await withTestHarness(async (harness) => {
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "usr_owner_test" });
      upsertTeamMember(harness.db, {
        userId: memberId,
        role: "member",
        displayName: "Test Member",
        handle: "test-member",
        membershipGeneration: generation,
      });
      const fence = vi.spyOn(harness.pluginService, "fenceTeamBotMembership");
      const socket = { close: vi.fn(), send: vi.fn() };
      harness.hub.registerClient(socket, { userId: memberId, role: "member" });
      vi.spyOn(harness.pluginService, "list").mockReturnValue(
        ["connect", "canvas", "team-chat"].map((id) => ({
          id,
          source: `builtin:${id}`,
          enabled: true,
        })) as never,
      );
      vi.spyOn(harness.pluginService, "getRpcHandler").mockImplementation(
        (pluginId, method) =>
          ({
            outcome: "found",
            owner: { pluginId },
            value: method,
          }) as never,
      );
      let reachable = false;
      let remoteGeneration = generation;

      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockImplementation((async (
          _owner: unknown,
          method: string,
          _handler: unknown,
          input: unknown,
        ) => {
          if (method === "pairingStatus")
            return { ok: true, result: { paired: true } };

          if (method === "members.prune")
            return { ok: true, result: { ok: true } };

          if (method === "teamRelay") {
            if (!reachable) {
              throw new Error("Relay unavailable in test");
            }

            if (
              input !== null &&
              typeof input === "object" &&
              "method" in input &&
              input.method === "GET"
            ) {
              return {
                ok: true,
                result: { status: 200, body: relaySnapshot(remoteGeneration) },
              };
            }

            return {
              ok: true,
              result: {
                status: 200,
                body: { ok: true, membershipGeneration: generation },
              },
            };
          }

          throw new Error("Unexpected test RPC");
        }) as never);

      const pending = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(),
      );

      expect(pending.status).toBe(200);
      expect(fence).toHaveBeenCalledWith(memberId, generation);
      expect(getTeamMember(harness.db, memberId)).toBeUndefined();
      expect(socket.close).toHaveBeenCalledWith(4003, "membership_revoked");
      expect(await pending.json()).toEqual({
        ok: true,
        removalState: "removal_pending",
        membershipGeneration: generation,
      });
      expect(
        (
          await harness.app.request("/api/v1/team/me", {
            headers: {
              [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
              "x-omnyo-gate-auth": "session",
              "x-omnyo-gate-user-id": memberId,
              "x-omnyo-gate-user-role": "member",
            },
          })
        ).status,
      ).toBe(403);
      expect(
        invoke.mock.calls.some((call) => call[1] === "members.prune"),
      ).toBe(false);
      reachable = true;

      const roster = await harness.app.request(
        "/api/v1/team/members?requireSync=1",
      );

      expect(roster.status).toBe(200);
      expect(await roster.json()).toMatchObject({
        members: expect.arrayContaining([
          expect.objectContaining({
            userId: memberId,
            membershipGeneration: generation,
            removalState: "removal_pending",
          }),
        ]),
      });
      expect(getTeamMember(harness.db, memberId)).toBeUndefined();

      const completed = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(generation),
      );

      expect(completed.status).toBe(200);
      expect(await completed.json()).toEqual({
        ok: true,
        removalState: "removed",
        membershipGeneration: generation,
      });
      expect(invoke).toHaveBeenCalledWith(
        expect.anything(),
        "teamRelay",
        expect.anything(),
        {
          method: "POST",
          path: "/api/connect/team/members/revoke",
          body: {
            userId: memberId,
            memberOnly: false,
            actorUserId: "usr_owner_test",
            expectedMembershipGeneration: generation,
          },
        },
        { kind: "plugin", pluginId: "__omnyo_core_team__" },
        null,
        expect.objectContaining({ role: "owner" }),
      );

      for (const pluginId of ["canvas", "team-chat"]) {
        expect(invoke).toHaveBeenCalledWith(
          { pluginId },
          "members.prune",
          expect.anything(),
          { userId: memberId },
          { kind: "plugin", pluginId: "__omnyo_core_team__" },
          null,
          null,
        );
      }

      const beforeRetry = invoke.mock.calls.length;

      const repeated = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(generation),
      );

      expect(await repeated.json()).toMatchObject({ removalState: "removed" });
      expect(invoke).toHaveBeenCalledTimes(beforeRetry);

      const memberRequest = () =>
        harness.app.request("/api/v1/team/me", {
          headers: {
            [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
            "x-omnyo-gate-auth": "session",
            "x-omnyo-gate-user-id": memberId,
            "x-omnyo-gate-user-role": "member",
          },
        });

      expect((await memberRequest()).status).toBe(403);
      remoteGeneration += 1;
      expect((await memberRequest()).status).toBe(200);
      expect(getTeamMember(harness.db, memberId)?.membershipGeneration).toBe(
        remoteGeneration,
      );

      const stale = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(generation),
      );

      expect(stale.status).toBe(409);
      expect(getTeamMember(harness.db, memberId)?.removalState).toBe("active");
    });
  });

  it("keeps removal pending when plugin cleanup fails and retries cleanup before completing", async () => {
    await withTestHarness(async (harness) => {
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "usr_owner_test" });
      upsertTeamMember(harness.db, {
        userId: memberId,
        role: "member",
        displayName: "Test Member",
        handle: "test-member",
        membershipGeneration: generation,
      });
      vi.spyOn(harness.pluginService, "list").mockReturnValue([
        { id: "connect", source: "builtin:connect", enabled: true },
        { id: "canvas", source: "builtin:canvas", enabled: true },
      ] as never);
      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        owner: { pluginId: "connect" },
        value: {},
      } as never);
      let cleanupFailed = true;

      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockImplementation((async (_owner: unknown, method: string) => {
          if (method === "members.prune")
            return cleanupFailed
              ? { ok: false, error: { message: "Test cleanup failure" } }
              : { ok: true, result: { ok: true } };

          return {
            ok: true,
            result: {
              status: 200,
              body: { ok: true, membershipGeneration: generation },
            },
          };
        }) as never);

      const first = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(),
      );

      expect(await first.json()).toMatchObject({
        removalState: "removal_pending",
      });
      cleanupFailed = false;

      const retry = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(generation),
      );

      expect(await retry.json()).toMatchObject({ removalState: "removed" });
      expect(
        invoke.mock.calls.filter((call) => call[1] === "members.prune"),
      ).toHaveLength(2);
    });
  });

  it("applies relay generation changes only after old plugin access is pruned", async () => {
    await withTestHarness(async (harness) => {
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "usr_owner_test" });
      upsertTeamMember(harness.db, {
        userId: memberId,
        role: "member",
        displayName: "Test Member",
        handle: "test-member",
        membershipGeneration: generation,
      });
      vi.spyOn(harness.pluginService, "list").mockReturnValue([
        { id: "connect", source: "builtin:connect", enabled: true },
        { id: "canvas", source: "builtin:canvas", enabled: true },
      ] as never);
      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        owner: { pluginId: "connect" },
        value: {},
      } as never);
      let releasePrune: (() => void) | undefined;

      const pruned = new Promise<void>((resolve) => {
        releasePrune = resolve;
      });

      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockImplementation((async (_owner: unknown, method: string) => {
          if (method === "pairingStatus")
            return { ok: true, result: { paired: true } };

          if (method === "members.prune") {
            await pruned;

            return { ok: true, result: { ok: true } };
          }

          return {
            ok: true,
            result: { status: 200, body: relaySnapshot(generation + 1) },
          };
        }) as never);

      const sync = harness.app.request("/api/v1/team/members?requireSync=1");
      await vi.waitFor(() =>
        expect(
          invoke.mock.calls.some((call) => call[1] === "members.prune"),
        ).toBe(true),
      );
      expect(getTeamMember(harness.db, memberId)).toBeUndefined();
      expect(
        getTeamMemberRemoval(harness.db, memberId)?.membershipGeneration,
      ).toBe(generation);
      releasePrune?.();
      expect((await sync).status).toBe(200);
      expect(getTeamMember(harness.db, memberId)).toMatchObject({
        membershipGeneration: generation + 1,
        removalState: "active",
      });
    });
  });

  it("retains invite email, role and delivery failure while attributing admin actions", async () => {
    await withTestHarness(async (harness) => {
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "usr_owner_test" });
      vi.spyOn(harness.pluginService, "list").mockReturnValue([
        { id: "connect", source: "builtin:connect", enabled: true },
      ] as never);
      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        owner: { pluginId: "connect" },
        value: {},
      } as never);

      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockResolvedValue({
          ok: true,
          result: {
            status: 201,
            body: {
              ok: true,
              invite: {
                id: "inv_test_email",
                code: "test-invite-code",
                inviteUrl: "https://example.com/join/test-invite-code",
                expiresAt: 1_000_000,
                expectedGithubLogin: null,
                expectedEmail: "invitee@example.com",
                role: "member",
                deliveryStatus: "failed",
                note: null,
              },
            },
          },
        });

      const headers = {
        "content-type": "application/json",
        [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
        "x-omnyo-gate-auth": "session",
        "x-omnyo-gate-user-id": "usr_admin_test",
        "x-omnyo-gate-user-role": "admin",
      };

      const forbidden = await harness.app.request("/api/v1/team/invites", {
        method: "POST",
        headers,
        body: JSON.stringify({ role: "admin" }),
      });

      expect(forbidden.status).toBe(403);
      expect(invoke).not.toHaveBeenCalled();

      const invited = await harness.app.request("/api/v1/team/invites", {
        method: "POST",
        headers,
        body: JSON.stringify({
          expectedEmail: " Invitee@Example.Com ",
          role: "member",
        }),
      });

      expect(invited.status).toBe(200);
      expect(await invited.json()).toMatchObject({
        invite: {
          expectedEmail: "invitee@example.com",
          role: "member",
          deliveryStatus: "failed",
        },
      });
      expect(invoke).toHaveBeenCalledWith(
        expect.anything(),
        "teamRelay",
        expect.anything(),
        {
          method: "POST",
          path: "/api/connect/team/invites",
          body: {
            actorUserId: "usr_admin_test",
            expectedEmail: "invitee@example.com",
            role: "member",
          },
        },
        { kind: "plugin", pluginId: "__omnyo_core_team__" },
        null,
        {
          userId: "usr_admin_test",
          relayUserId: "usr_admin_test",
          role: "admin",
        },
      );
    });
  });

  it("resolves a fresh local owner's relay identity before creating an admin invite", async () => {
    await withTestHarness(async (harness) => {
      vi.spyOn(harness.pluginService, "list").mockReturnValue([
        { id: "connect", source: "builtin:connect", enabled: true },
      ] as never);
      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        owner: { pluginId: "connect" },
        value: {},
      } as never);

      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockImplementation((async (
          _owner: unknown,
          _method: string,
          _handler: unknown,
          input: unknown,
        ) => {
          if (
            input !== null &&
            typeof input === "object" &&
            "method" in input &&
            input.method === "GET"
          )
            return { ok: true, result: { status: 200, body: relaySnapshot() } };

          return {
            ok: true,
            result: {
              status: 201,
              body: {
                invite: {
                  id: "inv_admin_test",
                  code: "test-code",
                  inviteUrl: "https://example.com/join/test-code",
                  expiresAt: 1_000_000,
                  expectedGithubLogin: null,
                  expectedEmail: null,
                  role: "admin",
                  deliveryStatus: "not-requested",
                  note: null,
                },
              },
            },
          };
        }) as never);

      const result = await harness.app.request("/api/v1/team/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "admin" }),
      });

      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({ invite: { role: "admin" } });
      expect(invoke).toHaveBeenCalledWith(
        expect.anything(),
        "teamRelay",
        expect.anything(),
        {
          method: "POST",
          path: "/api/connect/team/invites",
          body: { actorUserId: "usr_owner_test", role: "admin" },
        },
        { kind: "plugin", pluginId: "__omnyo_core_team__" },
        null,
        expect.objectContaining({ role: "owner" }),
      );
    });
  });

  it("rejects an absent roster fetched before a role change instead of removing the changed member", async () => {
    await withTestHarness(async (harness) => {
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "usr_owner_test" });
      upsertTeamMember(harness.db, {
        userId: memberId,
        role: "member",
        displayName: "Test Member",
        handle: "test-member",
        membershipGeneration: generation,
      });
      vi.spyOn(harness.pluginService, "list").mockReturnValue([
        { id: "connect", source: "builtin:connect", enabled: true },
      ] as never);
      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        owner: { pluginId: "connect" },
        value: {},
      } as never);
      let releaseRoster: (() => void) | undefined;

      const held = new Promise<void>((resolve) => {
        releaseRoster = resolve;
      });

      let rosterRequested = false;
      vi.spyOn(harness.pluginService, "invokeRpcHandler").mockImplementation(
        (async (
          _owner: unknown,
          method: string,
          _handler: unknown,
          input: unknown,
        ) => {
          if (method === "pairingStatus")
            return { ok: true, result: { paired: true } };

          if (
            input !== null &&
            typeof input === "object" &&
            "method" in input &&
            input.method === "GET"
          ) {
            rosterRequested = true;
            await held;

            return {
              ok: true,
              result: {
                status: 200,
                body: {
                  ...relaySnapshot(),
                  members: relaySnapshot().members.filter(
                    (member) => member.role === "owner",
                  ),
                },
              },
            };
          }

          return {
            ok: true,
            result: {
              status: 200,
              body: { ok: true, membershipGeneration: generation },
            },
          };
        }) as never,
      );
      const sync = harness.app.request("/api/v1/team/members?requireSync=1");
      await vi.waitFor(() => expect(rosterRequested).toBe(true));

      const changed = await harness.app.request("/api/v1/team/members/role", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: memberId, role: "admin" }),
      });

      releaseRoster?.();
      expect(changed.status).toBe(200);
      expect((await sync).status).toBe(409);
      expect(getTeamMember(harness.db, memberId)?.role).toBe("admin");
    });
  });

  it.each(["absent", "newer"] as const)(
    "reconciles a lost removal response when the relay now reports %s membership",
    async (remoteState) => {
      await withTestHarness(async (harness) => {
        ensureLocalOwnerTeamMember(harness.db, {
          relayUserId: "usr_owner_test",
        });
        upsertTeamMember(harness.db, {
          userId: memberId,
          role: "member",
          displayName: "Test Member",
          handle: "test-member",
          membershipGeneration: generation,
        });
        vi.spyOn(harness.pluginService, "list").mockReturnValue([
          { id: "connect", source: "builtin:connect", enabled: true },
        ] as never);
        vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
          outcome: "found",
          owner: { pluginId: "connect" },
          value: {},
        } as never);
        let revocations = 0;

        const invoke = vi
          .spyOn(harness.pluginService, "invokeRpcHandler")
          .mockImplementation((async (
            _owner: unknown,
            method: string,
            _handler: unknown,
            input: unknown,
          ) => {
            if (method === "pairingStatus")
              return { ok: true, result: { paired: true } };

            if (
              input !== null &&
              typeof input === "object" &&
              "method" in input &&
              input.method === "GET"
            ) {
              const snapshot = relaySnapshot(generation + 1);

              return {
                ok: true,
                result: {
                  status: 200,
                  body: {
                    ...snapshot,
                    members:
                      remoteState === "absent"
                        ? snapshot.members.filter(
                            (member) => member.role === "owner",
                          )
                        : snapshot.members,
                  },
                },
              };
            }

            revocations += 1;

            if (revocations === 1)
              throw new Error("Test relay response lost after removal");

            return {
              ok: true,
              result: { status: 409, body: { error: "membership-changed" } },
            };
          }) as never);

        expect(
          await (
            await harness.app.request(
              "/api/v1/team/members/revoke",
              removalRequest(),
            )
          ).json(),
        ).toMatchObject({ removalState: "removal_pending" });

        const retry = await harness.app.request(
          "/api/v1/team/members/revoke",
          removalRequest(generation),
        );

        expect(retry.status).toBe(200);
        expect(await retry.json()).toEqual({
          ok: true,
          removalState: "removed",
          membershipGeneration: generation,
        });
        expect(
          getTeamMemberRemoval(harness.db, memberId)?.membershipGeneration,
        ).toBe(generation);
        expect(getTeamMember(harness.db, memberId)).toBeUndefined();
        expect(revocations).toBe(2);

        for (const call of invoke.mock.calls.filter(
          (call) =>
            call[1] === "teamRelay" &&
            call[3] !== null &&
            typeof call[3] === "object" &&
            "method" in call[3] &&
            call[3].method === "POST",
        )) {
          expect(call[3]).toMatchObject({
            body: { expectedMembershipGeneration: generation },
          });
        }
      });
    },
  );

  it.each([403, 409] as const)(
    "keeps target access intact when the relay rejects stale admin authority with %s",
    async (status) => {
      await withTestHarness(async (harness) => {
        ensureLocalOwnerTeamMember(harness.db, {
          relayUserId: "usr_owner_test",
        });
        upsertTeamMember(harness.db, {
          userId: memberId,
          role: "member",
          displayName: "Test Member",
          handle: "test-member",
          membershipGeneration: generation,
        });
        vi.spyOn(harness.pluginService, "list").mockReturnValue([
          { id: "connect", source: "builtin:connect", enabled: true },
          { id: "canvas", source: "builtin:canvas", enabled: true },
        ] as never);
        vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
          outcome: "found",
          owner: { pluginId: "connect" },
          value: {},
        } as never);
        const disconnect = vi.spyOn(harness.hub, "disconnectUser");

        const invoke = vi
          .spyOn(harness.pluginService, "invokeRpcHandler")
          .mockImplementation((async (
            _owner: unknown,
            method: string,
            _handler: unknown,
            input: unknown,
          ) => {
            if (
              input !== null &&
              typeof input === "object" &&
              "method" in input &&
              input.method === "GET"
            ) {
              const snapshot = relaySnapshot();

              return {
                ok: true,
                result: {
                  status: 200,
                  body: {
                    ...snapshot,
                    members: snapshot.members.map((member) =>
                      member.userId === memberId
                        ? { ...member, role: "admin" }
                        : member,
                    ),
                  },
                },
              };
            }

            if (method !== "teamRelay")
              throw new Error("Pruning must not run for a denied removal");

            return {
              ok: true,
              result: { status, body: { error: "forbidden" } },
            };
          }) as never);

        const denied = await harness.app.request(
          "/api/v1/team/members/revoke",
          {
            ...removalRequest(),
            headers: {
              "content-type": "application/json",
              [TUNNEL_PROOF_HEADER]: harness.tunnelProofToken,
              "x-omnyo-gate-auth": "session",
              "x-omnyo-gate-user-id": "usr_admin_test",
              "x-omnyo-gate-user-role": "admin",
            },
          },
        );

        expect(denied.status).toBe(status);
        expect(getTeamMember(harness.db, memberId)?.removalState).toBe(
          "active",
        );
        expect(getTeamMemberRemoval(harness.db, memberId)).toBeUndefined();
        expect(disconnect).not.toHaveBeenCalled();
        expect(
          invoke.mock.calls.some((call) => call[1] === "members.prune"),
        ).toBe(false);
      });
    },
  );

  it("rejects unknown removal targets without guessing a membership generation", async () => {
    await withTestHarness(async (harness) => {
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "usr_owner_test" });

      const result = await harness.app.request(
        "/api/v1/team/members/revoke",
        removalRequest(),
      );

      expect(result.status).toBe(404);
      expect(getTeamMemberRemoval(harness.db, memberId)).toBeUndefined();
    });
  });
});

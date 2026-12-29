import { fork } from "node:child_process";
import { once } from "node:events";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { systemClaudeProfilesResultSchema } from "@omnyo/server-contract";
import {
  getNativeClaudeProfileDefault,
  getNativeClaudeProfilesOwnerPilot,
  noopNotifier,
  openSession,
  setNativeClaudeProfileDefault,
  setNativeClaudeProfilesOwnerPilot,
  upsertHost,
} from "@omnyo/db";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  HOST_ID_FILE_NAME,
  hostDaemonOnlineRpcCommandSchema,
  hostDaemonOnlineRpcResponseMessageSchema,
  type HostDaemonOnlineRpcRequestMessage,
} from "@omnyo/host-daemon-contract";
import {
  manageClaudeProfiles,
  requireThreadClaudeProfile,
  resolveNewThreadClaudeProfile,
} from "../../src/services/providers/claude-profiles.js";
import { runWithCallerHostScope } from "../../src/services/hosts/caller-host-scope.js";
import * as pluginContributions from "../../src/services/plugins/plugin-agent-contributions.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { readJson } from "../helpers/json.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";

async function createNativeDaemonFixture(homeDir: string) {
  let dataDir: string | undefined;

  const child = fork(
    new URL(
      "../../../host-daemon/test/command/claude-profile-rpc-fixture.ts",
      import.meta.url,
    ),
    {
      execArgv: ["--conditions=source", "--import", "tsx"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: {
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        HOME: homeDir,
        GH_CONFIG_DIR: join(homeDir, "gh"),
        OMNYO_DATA_DIR: homeDir,
        NODE_ENV: "test",
      },
    },
  );

  onTestFinished(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");

    if (child.connected) child.disconnect();
    const timeout = setTimeout(() => child.kill("SIGKILL"), 3_000);

    try {
      await exited;

      if (dataDir !== undefined)
        await expect(access(dataDir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      clearTimeout(timeout);
    }
  });

  const startup = AbortSignal.timeout(15_000);

  const [input] = await Promise.race([
    once(child, "message", { signal: startup }),
    once(child, "exit", { signal: startup }).then(([code, signal]) => {
      throw new Error(
        `Claude profile fixture exited before startup (${signal ?? code})`,
      );
    }),
  ]);

  const ready = z
    .object({
      dataDir: z.string().min(1),
      profileId: z.uuid(),
      otherProfileId: z.uuid(),
      hasThread: z.boolean(),
    })
    .parse(input);

  dataDir = ready.dataDir;

  let hasThread = ready.hasThread;

  return {
    profile: { id: ready.profileId },
    other: { id: ready.otherProfileId },
    hasThread: () => hasThread,
    request: async (message: HostDaemonOnlineRpcRequestMessage) => {
      const received = once(child, "message", {
        signal: AbortSignal.timeout(5_000),
      });

      child.send(message);
      const [input] = await received;

      const result = z
        .object({
          response: hostDaemonOnlineRpcResponseMessageSchema,
          hasThread: z.boolean(),
        })
        .parse(input);

      hasThread = result.hasThread;

      return result.response;
    },
  };
}

async function registerProfileHost(harness: TestAppHarness) {
  const { db, deps } = harness;
  const host = upsertHost(db, noopNotifier, { name: "owner-mac" });
  await writeFile(join(deps.config.dataDir, HOST_ID_FILE_NAME), host.id);

  const session = openSession(db, {
    hostId: host.id,
    hostName: host.name,
    instanceId: "owner-daemon",
    dataDir: deps.config.dataDir,
    protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    heartbeatIntervalMs: 30_000,
    leaseTimeoutMs: 90_000,
  });

  deps.hub.registerDaemon(session.id, host.id, createMockHubSocket());
  vi.spyOn(deps.hub, "getDaemonPlatformForHost").mockReturnValue("darwin");
  setNativeClaudeProfilesOwnerPilot(db, true);

  return host;
}

describe("native Claude profile owner pilot", () => {
  it.each([
    { role: "member", auth: "session" },
    { role: "admin", auth: "session" },
    { role: "owner", auth: "machine" },
  ])(
    "refuses disable for a $role using $auth authentication",
    async ({ role, auth }) => {
      await withTestHarness(
        { nativeClaudeProfilesOwnerPilotAvailable: true },
        async (harness) => {
          const hostRpc = vi.spyOn(harness.deps.hub, "requestHostOnlineRpc");

          const response = await harness.app.request(
            "/api/v1/system/providers/claude-profiles",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-omnyo-gate-user-role": role,
                "x-omnyo-gate-user-id": "test-user",
                "x-omnyo-gate-auth": auth,
                "x-omnyo-tunnel-proof": harness.tunnelProofToken,
              },
              body: JSON.stringify({
                action: "disable",
                hostId: "test-host",
                profileId: "00000000-0000-4000-8000-000000000001",
              }),
            },
          );

          expect(response.status).toBe(403);
          expect(hostRpc).not.toHaveBeenCalled();
        },
      );
    },
  );

  it("admits a connected Linux worker without making it the coordinator", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (harness) => {
        const host = await registerProfileHost(harness);
        await writeFile(
          join(harness.deps.config.dataDir, HOST_ID_FILE_NAME),
          "different-host",
        );
        const platform = vi.mocked(harness.deps.hub.getDaemonPlatformForHost);

        const rpc = vi
          .spyOn(harness.deps.hub, "requestHostOnlineRpc")
          .mockImplementation(async ({ message }) => {
            if (message.command.type !== "claude-profile/manage")
              throw new Error("Unexpected request");

            return {
              type: "host-rpc.response",
              requestId: message.requestId,
              commandType: message.command.type,
              ok: true,
              result: { action: "list", supported: true, profiles: [] },
            };
          });

        const list = () =>
          manageClaudeProfiles(harness.deps, {
            action: "list",
            hostId: host.id,
          });

        await expect(list()).resolves.toMatchObject({ supported: true });
        expect(rpc).toHaveBeenCalledTimes(1);
        platform.mockReturnValue("linux");
        await expect(list()).resolves.toMatchObject({ supported: true });
        expect(rpc).toHaveBeenCalledTimes(1);
        platform.mockReturnValue("win32");
        await expect(list()).resolves.toMatchObject({ supported: false });
        expect(rpc).toHaveBeenCalledTimes(1);
      },
    );
  });
  it.each(["disable", "remove"] as const)(
    "invalidates primed profile caches when the %s reply is lost",
    async (action) => {
      await withTestHarness(
        { nativeClaudeProfilesOwnerPilotAvailable: true },
        async (harness) => {
          const host = await registerProfileHost(harness);
          const profileId = "00000000-0000-4000-8000-000000000001";
          let listCalls = 0;
          vi.spyOn(harness.deps.hub, "requestHostOnlineRpc").mockImplementation(
            async ({ message }) => {
              if (message.command.type !== "claude-profile/manage")
                throw new Error("Unexpected host request");

              if (message.command.request.action === action)
                throw new Error("Reply lost");

              if (message.command.request.action !== "list")
                throw new Error("Unexpected profile action");
              listCalls += 1;

              return {
                type: "host-rpc.response",
                requestId: message.requestId,
                commandType: message.command.type,
                ok: true,
                result: { action: "list", supported: true, profiles: [] },
              };
            },
          );

          const forget = vi.spyOn(
            harness.deps.lifecycleDedupers.providerModelCatalogs,
            "forgetClaudeProfile",
          );

          await manageClaudeProfiles(harness.deps, {
            action: "list",
            hostId: host.id,
          });
          await expect(
            manageClaudeProfiles(harness.deps, {
              action,
              hostId: host.id,
              profileId,
            }),
          ).rejects.toThrow("Reply lost");
          await manageClaudeProfiles(harness.deps, {
            action: "list",
            hostId: host.id,
          });
          expect(listCalls).toBe(2);
          expect(forget).toHaveBeenCalledExactlyOnceWith(
            harness.deps,
            host.id,
            profileId,
          );
        },
      );
    },
  );

  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
    "disables through the owner HTTP route, parsed host RPC and daemon lifecycle",
    async () => {
      await withTestHarness(
        { nativeClaudeProfilesOwnerPilotAvailable: true },
        async (harness) => {
          const host = await registerProfileHost(harness);

          const native = await createNativeDaemonFixture(
            harness.config.dataDir,
          );

          const { profile, other } = native;
          expect(native.hasThread()).toBe(true);
          let listCalls = 0;
          vi.spyOn(harness.deps.hub, "requestHostOnlineRpc").mockImplementation(
            async ({ message }) => {
              const command = hostDaemonOnlineRpcCommandSchema.parse(
                message.command,
              );

              if (command.type !== "claude-profile/manage")
                throw new Error("Unexpected host request");

              if (command.request.action === "list") listCalls += 1;

              return native.request(message);
            },
          );

          const forgetCatalog = vi.spyOn(
            harness.deps.lifecycleDedupers.providerModelCatalogs,
            "forgetClaudeProfile",
          );

          setNativeClaudeProfileDefault(harness.db, {
            hostId: host.id,
            projectId: "project",
            selection: { kind: "profile", profileId: profile.id },
          });
          setNativeClaudeProfileDefault(harness.db, {
            hostId: host.id,
            projectId: null,
            selection: { kind: "profile", profileId: other.id },
          });

          for (let index = 0; index < 2; index += 1)
            await manageClaudeProfiles(harness.deps, {
              action: "list",
              hostId: host.id,
            });
          expect(listCalls).toBe(1);

          const response = await harness.app.request(
            "/api/v1/system/providers/claude-profiles",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                action: "disable",
                hostId: host.id,
                profileId: profile.id,
              }),
            },
          );

          expect(response.status).toBe(200);

          const body = systemClaudeProfilesResultSchema.parse(
            await readJson(response),
          );

          expect(body).toMatchObject({
            action: "disable",
            profileId: profile.id,
            disabledAt: expect.any(String),
          });
          expect(native.hasThread()).toBe(false);
          expect(forgetCatalog).toHaveBeenCalledWith(
            harness.deps,
            host.id,
            profile.id,
          );
          expect(
            getNativeClaudeProfileDefault(harness.db, {
              hostId: host.id,
              projectId: "project",
            }),
          ).toBeNull();
          expect(
            getNativeClaudeProfileDefault(harness.db, {
              hostId: host.id,
              projectId: null,
            }),
          ).toEqual({ kind: "profile", profileId: other.id });
          await expect(
            manageClaudeProfiles(harness.deps, {
              action: "list",
              hostId: host.id,
            }),
          ).resolves.toMatchObject({
            profiles: expect.arrayContaining([
              expect.objectContaining({
                id: profile.id,
                status: "unavailable",
                disabledAt: expect.any(String),
              }),
            ]),
          });
          expect(listCalls).toBe(2);
          await expect(
            requireThreadClaudeProfile(harness.deps, {
              binding: { hostId: host.id, profileId: profile.id },
              hostId: host.id,
              providerId: "claude-code",
            }),
          ).rejects.toThrow("disabled");
          await expect(
            resolveNewThreadClaudeProfile(harness.deps, {
              providerId: "claude-code",
              hostId: host.id,
              projectId: "project",
              selection: { kind: "profile", profileId: profile.id },
              callerUserId: "local-owner",
            }),
          ).rejects.toThrow("disabled");
          await expect(
            manageClaudeProfiles(harness.deps, {
              action: "defaultsSet",
              hostId: host.id,
              selection: { kind: "profile", profileId: profile.id },
            }),
          ).rejects.toThrow("disabled");
          await expect(
            manageClaudeProfiles(harness.deps, {
              action: "disable",
              hostId: host.id,
              profileId: profile.id,
            }),
          ).resolves.toEqual(body);
        },
      );
    },
  );
  it("hides unsupported profiles and refuses enabling without a supported coordinator host", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        expect(
          await manageClaudeProfiles(harness.deps, {
            action: "list",
            hostId: "old-worker",
          }),
        ).toEqual({
          action: "list",
          supported: false,
          profiles: [],
          defaultSelection: { kind: "unprofiled" },
        });
        await expect(
          manageClaudeProfiles(harness.deps, {
            action: "pilotSet",
            enabled: true,
          }),
        ).rejects.toThrow("unavailable");
        expect(getNativeClaudeProfilesOwnerPilot(harness.db)).toBe(false);
        setNativeClaudeProfileDefault(harness.db, {
          hostId: "old-worker",
          projectId: null,
          selection: {
            kind: "profile",
            profileId: "00000000-0000-4000-8000-000000000001",
          },
        });
        expect(
          await resolveNewThreadClaudeProfile(harness.deps, {
            providerId: "claude-code",
            hostId: "old-worker",
            projectId: "project",
            selection: undefined,
            callerUserId: "local-owner",
          }),
        ).toBeNull();
      },
    );
  });

  it("refuses machine credentials before changing the pilot", async () => {
    await withTestHarness(
      {
        seedFirstPartyProviders: false,
        nativeClaudeProfilesOwnerPilotAvailable: true,
      },
      async (harness) => {
        const response = await harness.app.request(
          "/api/v1/system/providers/claude-profiles",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-omnyo-gate-user-role": "owner",
              "x-omnyo-gate-auth": "machine",
              "x-omnyo-tunnel-proof": harness.tunnelProofToken,
            },
            body: JSON.stringify({ action: "pilotSet", enabled: true }),
          },
        );

        expect(response.status).toBe(403);
        expect(await readJson(response)).toMatchObject({ code: "forbidden" });
        expect(getNativeClaudeProfilesOwnerPilot(harness.db)).toBe(false);
      },
    );
  });

  it("refuses moving a bound session to another machine or provider", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        const binding = {
          hostId: "owner-mac",
          profileId: "00000000-0000-4000-8000-000000000001",
        };

        await expect(
          requireThreadClaudeProfile(harness.deps, {
            binding,
            hostId: "worker",
            providerId: "claude-code",
          }),
        ).rejects.toThrow("assigned");
        await expect(
          resolveNewThreadClaudeProfile(harness.deps, {
            providerId: "codex",
            hostId: "owner-mac",
            projectId: "project",
            selection: { kind: "profile", profileId: binding.profileId },
            callerUserId: "local-owner",
          }),
        ).rejects.toThrow("Claude Code");
      },
    );
  });

  it("routes through Account Pooler, rejects an explicit removed profile, and clears its settings after removal", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (harness) => {
        const { db, deps } = harness;
        const host = await registerProfileHost(harness);

        const removed = {
          kind: "profile",
          profileId: "00000000-0000-4000-8000-000000000001",
        } as const;

        const remaining = {
          kind: "profile",
          profileId: "00000000-0000-4000-8000-000000000002",
        } as const;

        const disabled = {
          kind: "profile",
          profileId: "00000000-0000-4000-8000-000000000003",
        } as const;

        const disabledAt = "2026-01-01T00:00:00.000Z";

        setNativeClaudeProfileDefault(db, {
          hostId: host.id,
          projectId: "project",
          selection: removed,
        });
        setNativeClaudeProfileDefault(db, {
          hostId: host.id,
          projectId: null,
          selection: remaining,
        });

        vi.spyOn(deps.hub, "requestHostOnlineRpc").mockImplementation(
          async ({ message }) => {
            if (message.command.type !== "claude-profile/manage")
              throw new Error("Unexpected host request");
            const request = message.command.request;

            if (
              request.action !== "remove" &&
              request.action !== "status" &&
              request.action !== "list"
            )
              throw new Error("Unexpected profile request");

            return {
              type: "host-rpc.response",
              requestId: message.requestId,
              commandType: "claude-profile/manage",
              ok: true,
              result:
                request.action === "remove"
                  ? { action: "remove", profileId: request.profileId }
                  : request.action === "list"
                    ? {
                        action: "list",
                        supported: true,
                        profiles: [
                          {
                            id: removed.profileId,
                            label: "Removed",
                            status: "removed",
                            loginExpiresAt: null,
                          },
                          {
                            id: remaining.profileId,
                            label: "Claude",
                            status: "ready",
                            loginExpiresAt: null,
                          },
                          {
                            id: disabled.profileId,
                            label: "Disabled",
                            status: "ready",
                            disabledAt,
                            loginExpiresAt: null,
                          },
                        ],
                      }
                    : {
                        action: "status",
                        profile: {
                          id: request.profileId,
                          label: "Claude",
                          status:
                            request.profileId === removed.profileId
                              ? "removed"
                              : "ready",
                          ...(request.profileId === disabled.profileId
                            ? { disabledAt }
                            : {}),
                          loginExpiresAt: null,
                        },
                      },
            };
          },
        );

        const target = {
          hostId: host.id,
          projectId: "project",
          providerId: "claude-code",
          callerUserId: "local-owner",
        };

        const route = vi
          .spyOn(pluginContributions, "selectAccountPoolerClaudeProfile")
          .mockResolvedValue({
            ok: true,
            result: { kind: "selected", profileId: remaining.profileId },
          });

        try {
          await expect(
            resolveNewThreadClaudeProfile(deps, {
              ...target,
              selection: undefined,
            }),
          ).resolves.toEqual({
            hostId: host.id,
            profileId: remaining.profileId,
          });
          expect(route).toHaveBeenCalledExactlyOnceWith(
            host.id,
            [remaining.profileId],
            { userId: "local-owner", role: "owner" },
          );
        } finally {
          route.mockRestore();
        }

        await expect(
          resolveNewThreadClaudeProfile(deps, {
            ...target,
            selection: removed,
          }),
        ).rejects.toThrow("removed");

        await expect(
          resolveNewThreadClaudeProfile(deps, {
            ...target,
            selection: disabled,
          }),
        ).rejects.toThrow("disabled");
        await expect(
          requireThreadClaudeProfile(deps, {
            binding: { hostId: host.id, profileId: disabled.profileId },
            hostId: host.id,
            providerId: "claude-code",
          }),
        ).rejects.toThrow("disabled");
        await expect(
          resolveNewThreadClaudeProfile(deps, {
            ...target,
            selection: remaining,
            callerUserId: "team-member",
          }),
        ).rejects.toThrow("only to the owner");
        await expect(
          requireThreadClaudeProfile(deps, {
            binding: { hostId: host.id, profileId: removed.profileId },
            hostId: host.id,
            providerId: "claude-code",
          }),
        ).resolves.toBeUndefined();

        const response = await harness.app.request(
          "/api/v1/system/providers/claude-profiles",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "remove",
              hostId: host.id,
              profileId: removed.profileId,
            }),
          },
        );

        expect(response.status).toBe(200);
        expect(await readJson(response)).toEqual({
          action: "remove",
          profileId: removed.profileId,
        });
        expect(
          getNativeClaudeProfileDefault(db, {
            hostId: host.id,
            projectId: "project",
          }),
        ).toBeNull();
        expect(
          getNativeClaudeProfileDefault(db, {
            hostId: host.id,
            projectId: null,
          }),
        ).toEqual(remaining);
      },
    );
  });

  it("checks the calling chat's host before cached reads and changes to defaults", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (harness) => {
        const { deps, db } = harness;
        const { id: hostId } = await registerProfileHost(harness);
        const profileId = "00000000-0000-4000-8000-000000000010";

        const profile = {
          id: profileId,
          label: "Work",
          status: "ready",
          loginExpiresAt: null,
        } as const;

        const rpc = vi
          .spyOn(deps.hub, "requestHostOnlineRpc")
          .mockImplementation(async ({ message }) => {
            const { command } = message;

            const response = {
              type: "host-rpc.response",
              requestId: message.requestId,
              ok: true,
            } as const;

            if (command.type === "provider.usage")
              return {
                ...response,
                commandType: command.type,
                result: {
                  supported: true,
                  profileScoped: true,
                  usage: { status: "unauthenticated" },
                },
              } as const;

            if (command.type !== "claude-profile/manage")
              throw new Error("Unexpected host request");

            if (command.request.action === "status")
              return {
                ...response,
                commandType: command.type,
                result: { action: "status", profile },
              } as const;

            if (command.request.action !== "list")
              throw new Error("Unexpected profile action");

            return {
              ...response,
              commandType: command.type,
              result: {
                action: "list" as const,
                supported: true as const,
                profiles: [profile],
              },
            };
          });

        const list = () =>
          manageClaudeProfiles(deps, { action: "list", hostId });

        const usage = () =>
          manageClaudeProfiles(deps, { action: "usage", hostId, profileId });

        await list();
        await usage();
        expect(rpc).toHaveBeenCalledTimes(3);
        const selection = { kind: "profile", profileId } as const;
        setNativeClaudeProfileDefault(db, {
          hostId,
          projectId: null,
          selection,
        });

        const denied = {
          status: 403,
          body: { code: "cross_host_access_forbidden" },
        };

        await runWithCallerHostScope(
          { source: "thread", allowedHostIds: new Set(["worker"]) },
          async () => {
            await expect(list()).rejects.toMatchObject(denied);
            await expect(usage()).rejects.toMatchObject(denied);
            await expect(
              manageClaudeProfiles(deps, {
                action: "defaultsSet",
                hostId,
                selection: { kind: "unprofiled" },
              }),
            ).rejects.toMatchObject(denied);
            await expect(
              manageClaudeProfiles(deps, {
                action: "remove",
                hostId,
                profileId,
              }),
            ).rejects.toMatchObject(denied);
          },
        );
        expect(
          getNativeClaudeProfileDefault(db, { hostId, projectId: null }),
        ).toEqual(selection);
        await runWithCallerHostScope(
          { source: "thread", allowedHostIds: new Set([hostId]) },
          async () => {
            await expect(list()).resolves.toMatchObject({
              profiles: [profile],
            });
            await expect(usage()).resolves.toMatchObject({
              usage: { status: "unauthenticated" },
            });
          },
        );
        expect(rpc).toHaveBeenCalledTimes(3);
      },
    );
  });

  it("caches host profile lists within TTL and invalidates on mutation", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (harness) => {
        const { deps } = harness;
        const host = await registerProfileHost(harness);

        const profileId = "00000000-0000-4000-8000-000000000010";
        let listCalls = 0;

        vi.spyOn(deps.hub, "requestHostOnlineRpc").mockImplementation(
          async ({ message }) => {
            if (message.command.type !== "claude-profile/manage")
              throw new Error("Unexpected host request");
            const request = message.command.request;

            if (request.action === "list") {
              listCalls += 1;

              return {
                type: "host-rpc.response",
                requestId: message.requestId,
                commandType: "claude-profile/manage",
                ok: true,
                result: {
                  action: "list",
                  supported: true,
                  profiles: [
                    {
                      id: profileId,
                      label: "Work",
                      status: "ready",
                      loginExpiresAt: null,
                    },
                  ],
                },
              };
            }

            if (request.action === "remove") {
              return {
                type: "host-rpc.response",
                requestId: message.requestId,
                commandType: "claude-profile/manage",
                ok: true,
                result: { action: "remove", profileId: request.profileId },
              };
            }

            throw new Error(`Unexpected action ${request.action}`);
          },
        );

        await expect(
          manageClaudeProfiles(deps, { action: "list", hostId: host.id }),
        ).resolves.toMatchObject({
          action: "list",
          supported: true,
          profiles: [{ id: profileId }],
        });
        await expect(
          manageClaudeProfiles(deps, { action: "list", hostId: host.id }),
        ).resolves.toMatchObject({
          action: "list",
          supported: true,
          profiles: [{ id: profileId }],
        });
        expect(listCalls).toBe(1);

        await expect(
          manageClaudeProfiles(deps, {
            action: "remove",
            hostId: host.id,
            profileId,
          }),
        ).resolves.toEqual({ action: "remove", profileId });

        await expect(
          manageClaudeProfiles(deps, { action: "list", hostId: host.id }),
        ).resolves.toMatchObject({ action: "list", supported: true });
        expect(listCalls).toBe(2);
      },
    );
  });

  it("reports host-disconnected only when pilot is enabled and the primary host daemon is offline", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (harness) => {
        const { db, deps } = harness;
        const primary = upsertHost(db, noopNotifier, { name: "owner-mac" });
        await writeFile(
          join(deps.config.dataDir, HOST_ID_FILE_NAME),
          primary.id,
        );
        setNativeClaudeProfilesOwnerPilot(db, true);

        await expect(
          manageClaudeProfiles(deps, { action: "list", hostId: primary.id }),
        ).resolves.toEqual({
          action: "list",
          supported: false,
          profiles: [],
          defaultSelection: { kind: "unprofiled" },
          unavailableReason: "host-disconnected",
        });

        await expect(
          manageClaudeProfiles(deps, { action: "list", hostId: "other-host" }),
        ).resolves.toEqual({
          action: "list",
          supported: false,
          profiles: [],
          defaultSelection: { kind: "unprofiled" },
        });

        setNativeClaudeProfilesOwnerPilot(db, false);
        await expect(
          manageClaudeProfiles(deps, { action: "list", hostId: primary.id }),
        ).resolves.toEqual({
          action: "list",
          supported: false,
          profiles: [],
          defaultSelection: { kind: "unprofiled" },
        });
      },
    );
  });
});

import type { ProviderHealth } from "@omnyo/host-daemon-contract";
import { updateHost, upsertHost } from "@omnyo/db";
import { describe, expect, it, vi } from "vitest";
import { getProviderStates } from "../../src/services/system/provider-states.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { minimalProviderRegistration } from "../helpers/provider-registry.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
  seedSession,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

function readyHealth(providerId: string): ProviderHealth {
  return {
    status: "ready",
    statusMessage: null,
    accountEmail: `${providerId}@example.com`,
    planLabel: null,
    installedVersion: "1.0.0",
    minimumSupportedVersion: null,
    canInstall: false,
    canUpdate: false,
    loginCommand: null,
  };
}

const INSTALLED_ONLY_PROVIDER_IDS = new Set([
  "acp-opencode",
  "acp-omp",
  "acp-grok",
  "acp-hermes-agent",
]);

function healthForInstalledOnlyProvider(
  providerId: string,
  installedIds: ReadonlySet<string>,
): ProviderHealth {
  return INSTALLED_ONLY_PROVIDER_IDS.has(providerId) &&
    !installedIds.has(providerId)
    ? { ...readyHealth(providerId), status: "not_installed" }
    : readyHealth(providerId);
}

describe("getProviderStates", () => {
  it("reports paused readiness without probing a suspended host", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, {
        id: "host-provider-states-suspended",
      });

      updateHost(harness.db, harness.hub, host.id, {
        phase: "suspended",
        suspendedAt: 123,
      });
      const request = vi.spyOn(harness.hub, "requestHostOnlineRpc");

      const result = await getProviderStates(harness.deps, {
        hostId: host.id,
      });

      expect(result.providers.map((provider) => provider.providerId)).toEqual([
        "codex",
        "claude-code",
        "pi",
        "acp-cursor",
        "acp-antigravity",
      ]);
      expect(result.providers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: "unknown",
            statusMessage: "Machine is paused.",
          }),
        ]),
      );
      expect(request).not.toHaveBeenCalled();
    });
  });

  it("reports an unauthenticated provider as ready when contributed env supplies credentials", async () => {
    await withTestHarness(async (harness) => {
      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
        resolveProviderEnvHealth: async ({ providerId }) =>
          providerId === "claude-code"
            ? {
                label: "Proxied",
                statusMessage:
                  "Credentials are provided by the Account Pooler hub.",
              }
            : null,
      });

      try {
        const { host, session } = seedHostSession(harness.deps);
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            if (request.command.type === "provider.health") {
              return {
                ok: true,
                result: {
                  supported: true,
                  health:
                    request.command.providerId === "claude-code"
                      ? {
                          ...readyHealth("claude-code"),
                          status: "unauthenticated",
                          loginCommand: "claude /login",
                        }
                      : readyHealth(request.command.providerId),
                },
              };
            }

            throw new Error(`Unexpected command ${request.command.type}`);
          },
        });

        const result = await getProviderStates(harness.deps, {
          hostId: host.id,
        });

        expect(
          result.providers.find(
            (provider) => provider.providerId === "claude-code",
          ),
        ).toMatchObject({
          status: "ready",
          statusMessage: "Credentials are provided by the Account Pooler hub.",
          planLabel: "Proxied",
          accountEmail: null,
          loginCommand: null,
        });
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("asks each provider bridge and preserves model-picker order", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            return {
              ok: true,
              result: {
                supported: true,
                health: healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(["acp-opencode"]),
                ),
              },
            };
          }

          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const result = await getProviderStates(harness.deps, {
        hostId: host.id,
      });

      expect(result.providers.map((provider) => provider.providerId)).toEqual([
        "codex",
        "claude-code",
        "pi",
        "acp-cursor",
        "acp-opencode",
        "acp-antigravity",
      ]);
      expect(result.providers[0]).toMatchObject({
        providerId: "codex",
        status: "ready",
      });
    });
  });

  it("reuses cold discovery health and refreshes readiness on a warm request", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      let opencodeCalls = 0;
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected command ${request.command.type}`);
          }

          if (request.command.providerId === "acp-opencode") {
            opencodeCalls += 1;
          }

          return {
            ok: true,
            result: {
              supported: true,
              health: {
                ...healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(["acp-opencode"]),
                ),
                ...(request.command.providerId === "acp-opencode"
                  ? { installedVersion: `1.0.${opencodeCalls}` }
                  : {}),
              },
            },
          };
        },
      });

      const cold = await getProviderStates(harness.deps, { hostId: host.id });
      expect(opencodeCalls).toBe(1);
      expect(
        cold.providers.find(
          (provider) => provider.providerId === "acp-opencode",
        ),
      ).toMatchObject({ status: "ready", installedVersion: "1.0.1" });

      const warm = await getProviderStates(harness.deps, { hostId: host.id });
      expect(opencodeCalls).toBe(1);
      expect(
        warm.providers.find(
          (provider) => provider.providerId === "acp-opencode",
        ),
      ).toMatchObject({ status: "ready", installedVersion: "1.0.1" });
    });
  });

  it("checks installed provider health again for an environment cwd", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const opencodeCwds: Array<string | undefined> = [];
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected command ${request.command.type}`);
          }

          if (request.command.providerId === "acp-opencode") {
            opencodeCwds.push(request.command.cwd);
          }

          return {
            ok: true,
            result: {
              supported: true,
              health: {
                ...healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(["acp-opencode"]),
                ),
                ...(request.command.cwd === undefined
                  ? {}
                  : {
                      status: "unauthenticated",
                      loginCommand: "provider login",
                    }),
              },
            },
          };
        },
      });

      const result = await getProviderStates(harness.deps, {
        environmentId: environment.id,
      });

      expect(opencodeCwds).toEqual([undefined, environment.path]);
      expect(
        result.providers.find(
          (provider) => provider.providerId === "acp-opencode",
        ),
      ).toMatchObject({
        status: "unauthenticated",
        loginCommand: "provider login",
      });
    });
  });

  it("does not reuse discovery health after a bridge artifact changes", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      let opencodeCalls = 0;
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected command ${request.command.type}`);
          }

          if (request.command.providerId === "acp-opencode") {
            opencodeCalls += 1;

            if (opencodeCalls === 1) {
              const artifact = harness.deps.pluginHostArtifacts.get(
                "omnyo--provider-acp-next",
              );

              if (artifact === undefined)
                throw new Error("Missing fixture bridge");
              harness.deps.pluginHostArtifacts.set("omnyo--provider-acp-next", {
                ...artifact,
                digest: "b".repeat(64),
              });
            }
          }

          return {
            ok: true,
            result: {
              supported: true,
              health: {
                ...healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(["acp-opencode"]),
                ),
                ...(request.command.providerId === "acp-opencode"
                  ? { installedVersion: `1.0.${opencodeCalls}` }
                  : {}),
              },
            },
          };
        },
      });

      const result = await getProviderStates(harness.deps, { hostId: host.id });
      expect(opencodeCalls).toBe(2);
      expect(
        result.providers.find(
          (provider) => provider.providerId === "acp-opencode",
        ),
      ).toMatchObject({ installedVersion: "1.0.2" });
    });
  });

  it("does not start a health probe the provider did not declare", async () => {
    await withTestHarness(async (harness) => {
      harness.deps.providerRegistry.register(
        minimalProviderRegistration({
          pluginId: "provider-no-health",
          info: {
            id: "no-health",
            pluginId: "provider-no-health",
            displayName: "No Health",
            logoUrl: null,
            available: true,
            maintenance: { health: false, usage: false, installation: false },
            capabilities: {
              supportsThreadArchive: false,
              supportsThreadRename: false,
              supportsServiceTier: false,
              supportsNativeUserQuestion: false,
              supportsFork: false,
              supportsSessionRewind: false,
              modelCatalogScope: "workspace",
              permissionModes: ["full"],
            },
            composerActions: [],
            completedTurnDisplay: "collapse",
          },
          serverCapabilities: {
            reasoningLevels: ["medium"],
            fork: "none",
            supportsManualCompaction: false,
          },
        }),
      );
      const { host, session } = seedHostSession(harness.deps);

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            return {
              ok: true,
              result: {
                supported: true,
                health: healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(),
                ),
              },
            };
          }

          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const result = await getProviderStates(harness.deps, {
        hostId: host.id,
      });

      expect(
        result.providers.find(
          (provider) => provider.providerId === "no-health",
        ),
      ).toMatchObject({
        status: "unknown",
        statusMessage: "This provider does not report readiness.",
      });
      expect(
        responder.requests.some(
          (request) =>
            request.command.type === "provider.health" &&
            request.command.providerId === "no-health",
        ),
      ).toBe(false);
    });
  });

  it("resolves a reused environment and its cwd to the environment host", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHostSession(harness.deps, {
        id: "host-primary",
        name: "Primary",
      });

      const remote = seedHostSession(harness.deps, {
        id: "host-remote",
        name: "Remote",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: remote.host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: remote.host.id,
        projectId: project.id,
      });

      let primaryCalls = 0;
      const healthCwds: Array<string | undefined> = [];

      registerHostRpcResponder(harness, {
        hostId: primary.host.id,
        sessionId: primary.session.id,
        handle: () => {
          primaryCalls += 1;
          throw new Error("Primary host should not be queried");
        },
      });
      registerHostRpcResponder(harness, {
        hostId: remote.host.id,
        sessionId: remote.session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            healthCwds.push(request.command.cwd);

            return {
              ok: true,
              result: {
                supported: true,
                health: healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(),
                ),
              },
            };
          }

          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const result = await getProviderStates(harness.deps, {
        environmentId: environment.id,
      });

      expect(result.providers[0]?.providerId).toBe("codex");
      expect(primaryCalls).toBe(0);
      expect(healthCwds.filter((cwd) => cwd === undefined)).toHaveLength(4);
      expect(healthCwds.filter((cwd) => cwd !== undefined)).toEqual(
        Array(5).fill(environment.path),
      );
    });
  });

  it("passes actorUserId to resolveProviderEnvHealth and isolates cached states per actor", async () => {
    await withTestHarness(async (harness) => {
      const seenActors: Array<string | undefined> = [];

      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
        resolveProviderEnvHealth: async ({ providerId, context }) => {
          if (providerId !== "codex") return null;
          seenActors.push(context.actorUserId);

          return context.actorUserId === "local-owner"
            ? {
                label: "Proxied",
                statusMessage:
                  "Credentials are provided by the Account Pooler hub.",
              }
            : null;
        },
      });

      try {
        const { host: ownerHost, session: ownerSession } = seedHostSession(
          harness.deps,
          {
            id: "host-provider-states-owner",
          },
        );

        const memberHost = upsertHost(harness.db, harness.hub, {
          id: "host-provider-states-member",
          name: "Member Host",
          ownerUserId: "user-a",
        });

        const memberSession = seedSession(harness.deps, memberHost.id);

        for (const [hostId, sessionId] of [
          [ownerHost.id, ownerSession.id],
          [memberHost.id, memberSession.id],
        ] as const) {
          registerHostRpcResponder(harness, {
            hostId,
            sessionId,
            handle: (request) => {
              if (request.command.type === "provider.health") {
                return {
                  ok: true,
                  result: {
                    supported: true,
                    health:
                      request.command.providerId === "codex"
                        ? {
                            ...readyHealth("codex"),
                            status: "unauthenticated",
                            loginCommand: "codex login",
                          }
                        : readyHealth(request.command.providerId),
                  },
                };
              }

              throw new Error(`Unexpected command ${request.command.type}`);
            },
          });
        }

        const ownerStates = await getProviderStates(
          harness.deps,
          { hostId: ownerHost.id },
          "local-owner",
        );

        const memberStates = await getProviderStates(
          harness.deps,
          { hostId: memberHost.id },
          "user-a",
        );

        expect(
          ownerStates.providers.find(
            (provider) => provider.providerId === "codex",
          ),
        ).toMatchObject({ status: "ready", planLabel: "Proxied" });
        expect(
          memberStates.providers.find(
            (provider) => provider.providerId === "codex",
          ),
        ).toMatchObject({ status: "unauthenticated", planLabel: null });
        expect(seenActors).toEqual(["local-owner", "user-a"]);
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("keeps installed provider cache warm on unrelated system broadcasts", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected command ${request.command.type}`);
          }

          return {
            ok: true,
            result: {
              supported: true,
              health: healthForInstalledOnlyProvider(
                request.command.providerId,
                new Set(["acp-opencode"]),
              ),
            },
          };
        },
      });

      const forgetAll = vi.spyOn(
        harness.deps.providerRegistry,
        "forgetAllInstalled",
      );

      await getProviderStates(harness.deps, { hostId: host.id });
      forgetAll.mockClear();

      harness.hub.notifySystem(["ui-preferences-changed"], { kind: "all" });
      harness.hub.notifySystem(["command-catalog-changed"], { kind: "all" });
      harness.hub.notifySystem(["environment-availability-changed"], {
        kind: "all",
      });
      harness.hub.notifySystem(["app-update-changed"], { kind: "all" });
      harness.hub.notifySystem(["team-changed"], { kind: "all" });
      expect(forgetAll).not.toHaveBeenCalled();

      harness.hub.notifySystem(["config-changed"], { kind: "all" });
      expect(forgetAll).toHaveBeenCalledTimes(1);

      harness.hub.notifySystem(["plugins-changed"], { kind: "all" });
      expect(forgetAll).toHaveBeenCalledTimes(2);

      harness.hub.notifySystem(["provider-registrations-changed"], {
        kind: "all",
      });
      expect(forgetAll).toHaveBeenCalledTimes(3);
    });
  });
});

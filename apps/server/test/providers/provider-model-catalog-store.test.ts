import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  getStoredProviderModelCatalog,
  setNativeClaudeProfilesOwnerPilot,
  updateHost,
  upsertHost,
} from "@omnyo/db";
import {
  ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
  type JsonValue,
  type ProviderFork,
} from "@omnyo/domain";
import {
  HOST_ID_FILE_NAME,
  type HostDaemonOnlineRpcRequestMessage,
} from "@omnyo/host-daemon-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { describe, expect, it, vi } from "vitest";
import {
  resolveSystemExecutionOptions,
  resolveSystemProviderModels,
} from "../../src/services/system/execution-options.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { resolveBridgeLaunchForProviderId } from "../../src/services/system/provider-bridge-launch.js";
import { getProviderStates } from "../../src/services/system/provider-states.js";
import { applyThreadExecutionOverride } from "../../src/services/threads/thread-execution-override.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import {
  captureLogLines,
  capturePushes,
  catalogAnswer,
  errorAnswer,
  healthAnswer,
  installCatalogStore,
  modelList,
  requireRegistration,
  settleTimers,
} from "../helpers/provider-model-catalogs.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedSession,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { setServerMoveFrozen } from "../../src/services/server-move/freeze-state.js";

const BASE_NOW = 1_800_000_000_000;

const SECOND = 1_000;

const MINUTE = 60 * SECOND;

const SETTLED = "Provider model catalog refresh settled";

type ListModelsCommand = Extract<
  HostDaemonOnlineRpcRequestMessage["command"],
  { type: "provider.list_models" }
>;

type ListModelsAnswer = (
  command: ListModelsCommand,
) => HostRpcHandlerResult | Promise<HostRpcHandlerResult>;

function setupCatalogHost(
  harness: TestAppHarness,
  args: { id: string; memoryEntryLimit?: number; verifiedAgy?: boolean },
) {
  const clock = { now: BASE_NOW };

  const store = installCatalogStore(harness, {
    clock,
    memoryEntryLimit: args.memoryEntryLimit,
  });

  const { host, session } = seedHostSession(harness.deps, { id: args.id });

  let answer: ListModelsAnswer = (command) =>
    catalogAnswer(modelList(`${command.providerId}-model`));

  const login = vi.fn((_action: string): HostRpcHandlerResult => ({
    ok: true,
    result: { status: "ready" },
  }));

  const connect = (sessionId: string) => {
    harness.deps.hub.recordAntigravityLoginSupport(sessionId);

    const responder = registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId,
      handle: (request) => {
        switch (request.command.type) {
          case "provider.antigravity_login":
            return login(request.command.request.action);
          case "provider.health":
            if (
              request.command.providerId === "acp-antigravity" &&
              args.verifiedAgy !== undefined
            )
              return healthAnswer("ready", args.verifiedAgy);

            return healthAnswer("not_installed");
          case "provider.list_models":
            return answer(request.command);
          case "provider.installation.run":
            return {
              ok: true,
              result: {
                events: [
                  {
                    type: "completed",
                    provider: request.command.providerId,
                    exitCode: 0,
                    signal: null,
                    success: true,
                  },
                ],
              },
            };
          default:
            throw new Error(`Unexpected RPC command ${request.command.type}`);
        }
      },
    });

    return (providerId?: string): ListModelsCommand[] =>
      responder.requests.flatMap((request) =>
        request.command.type === "provider.list_models" &&
        (providerId === undefined || request.command.providerId === providerId)
          ? [request.command]
          : [],
      );
  };

  return {
    clock,
    store,
    hostId: host.id,
    sessionId: session.id,
    connect,
    login,
    listRequests: connect(session.id),
    setAnswer(next: ListModelsAnswer) {
      answer = next;
    },
    read(providerId: string, environmentId?: string) {
      return resolveSystemExecutionOptions(
        harness.deps,
        environmentId === undefined
          ? { hostId: host.id, providerId }
          : { environmentId, providerId },
      );
    },
  };
}

const attemptId = "30ed5154-740d-4c28-9ee5-271192bd4dfc";

function postLogin(
  harness: TestAppHarness,
  hostId: string,
  input: object,
  headers: Record<string, string> = {},
) {
  return harness.app.request(`/api/v1/hosts/${hostId}/antigravity-login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-omnyo-gate-user-role": "owner",
      "x-omnyo-gate-user-id": "relay-owner",
      "x-omnyo-gate-auth": "session",
      "x-omnyo-gate-caller-surface": "app",
      "x-omnyo-tunnel-proof": harness.tunnelProofToken,
      ...headers,
    },
    body: JSON.stringify({ attemptId, ...input }),
  });
}

function modelIds(response: { models: readonly { model: string }[] }) {
  return response.models.map((model) => model.model);
}

function registerCatalogProbe(
  harness: TestAppHarness,
  args: {
    bridgeOptions?: Readonly<Record<string, JsonValue>>;
    fork?: ProviderFork;
  },
) {
  const base = requireRegistration(harness, "claude-code");

  return harness.deps.providerRegistry.register({
    ...base,
    info: { ...base.info, id: "catalog-probe" },
    bridgeOptions: args.bridgeOptions ?? base.bridgeOptions,
    serverCapabilities: {
      ...base.serverCapabilities,
      fork: args.fork ?? base.serverCapabilities.fork,
    },
  });
}

function seedEnvironmentPath(
  harness: TestAppHarness,
  hostId: string,
  path: string,
): string {
  const { project } = seedProjectWithSource(harness.deps, { hostId, path });

  return seedEnvironment(harness.deps, { hostId, projectId: project.id, path })
    .id;
}

describe("provider model catalog store", () => {
  it.each(["unknown", "error"])(
    "retries a selected-model %s result after the bounded TTL without losing the base catalog",
    async (outcome) => {
      await withTestHarness(async (harness) => {
        const host = setupCatalogHost(harness, {
          id: `host-selected-${outcome}`,
        });

        const models = modelList("alpha").map((model) => ({
          ...model,
          reasoningDiscovery: "unknown" as const,
        }));

        host.setAnswer((command) =>
          command.selectedModel && outcome === "error"
            ? errorAnswer("failed")
            : catalogAnswer(models),
        );
        await host.read("codex");

        const query = {
          hostId: host.hostId,
          providerId: "codex",
          selectedModel: "alpha",
        };

        const first = await resolveSystemExecutionOptions(harness.deps, query);
        expect(modelIds(first)).toEqual(["alpha"]);
        expect(first.modelLoadError).toBeNull();

        if (outcome === "error")
          expect(first.modelNotice).toMatchObject({
            providerId: "codex",
            message: expect.stringContaining("alpha"),
          });
        else expect(first.modelNotice).toBeNull();
        expect((await host.read("codex")).modelNotice).toBeNull();
        await resolveSystemExecutionOptions(harness.deps, query);
        expect(host.listRequests("codex")).toHaveLength(2);
        host.clock.now += 31 * SECOND;
        host.setAnswer(() =>
          catalogAnswer(
            models.map((model) => ({ ...model, reasoningDiscovery: "known" })),
          ),
        );

        const retried = await resolveSystemExecutionOptions(
          harness.deps,
          query,
        );

        expect(host.listRequests("codex")).toHaveLength(3);
        expect(retried.models[0]?.reasoningDiscovery).toBe("known");
        expect(retried.modelNotice).toBeNull();
      });
    },
  );

  it("detaches selected discovery on eviction so its late reply cannot overwrite a reloaded catalog", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-selected-eviction",
        memoryEntryLimit: 1,
      });

      const models = modelList("alpha").map((model) => ({
        ...model,
        reasoningDiscovery: "unknown" as const,
      }));

      const held = createDeferredPromise<HostRpcHandlerResult>();
      host.setAnswer((command) =>
        command.selectedModel ? held.promise : catalogAnswer(models),
      );
      await host.read("codex");

      const pending = resolveSystemExecutionOptions(harness.deps, {
        hostId: host.hostId,
        providerId: "codex",
        selectedModel: "alpha",
      });

      await vi.waitFor(() =>
        expect(host.listRequests("codex")).toHaveLength(2),
      );
      await host.read("pi");
      harness.db.$client
        .prepare(
          "UPDATE provider_model_catalogs SET models_json = ? WHERE host_id = ? AND provider_id = 'codex'",
        )
        .run(JSON.stringify(modelList("newer")), host.hostId);
      expect(modelIds(await host.read("codex"))).toEqual(["newer"]);
      held.resolve(
        catalogAnswer(
          models.map((model) => ({ ...model, reasoningDiscovery: "known" })),
        ),
      );
      await pending;

      const saved = getStoredProviderModelCatalog(harness.db, {
        hostId: host.hostId,
        providerId: "codex",
        scopeKey: "",
      });

      expect(saved?.modelsJson).toContain("newer");
      expect(modelIds(await host.read("codex"))).toEqual(["newer"]);
    });
  });

  it("discovers only the selected model, joins concurrent probes and retains learned reasoning across catalog refreshes", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-selected-model-discovery",
      });

      const models = modelList("alpha", "beta").map((model) => ({
        ...model,
        reasoningDiscovery: "unknown" as const,
        supportedReasoningEfforts: [],
      }));

      const discovery = createDeferredPromise<HostRpcHandlerResult>();
      host.setAnswer((command) =>
        command.selectedModel ? discovery.promise : catalogAnswer(models),
      );
      await host.read("codex");

      const query = {
        hostId: host.hostId,
        providerId: "codex",
        selectedModel: "beta",
      };

      const first = resolveSystemExecutionOptions(harness.deps, query);
      const second = resolveSystemExecutionOptions(harness.deps, query);
      await vi.waitFor(() =>
        expect(
          host.listRequests("codex").filter((command) => command.selectedModel),
        ).toHaveLength(1),
      );
      discovery.resolve(
        catalogAnswer(
          models.map((model) =>
            model.model === "beta"
              ? {
                  ...model,
                  reasoningDiscovery: "known",
                  defaultReasoningEffort: "high",
                  supportedServiceTiers: [{ id: "fast", label: "Fast" }],
                  supportedReasoningEfforts: [
                    { reasoningEffort: "high", description: "" },
                  ],
                }
              : model,
          ),
        ),
      );
      const [a, b] = await Promise.all([first, second]);
      expect(a.models).toEqual(b.models);
      expect(a.models).toMatchObject([
        { model: "alpha", reasoningDiscovery: "unknown" },
        {
          model: "beta",
          reasoningDiscovery: "known",
          supportedReasoningEfforts: [{ reasoningEffort: "high" }],
          supportedServiceTiers: [{ id: "fast" }],
        },
      ]);
      expect(
        host.listRequests("codex").map((command) => command.selectedModel),
      ).toEqual([undefined, "beta"]);
      host.store.markAllStale();
      await host.read("codex");
      await vi.waitFor(() =>
        expect(host.listRequests("codex")).toHaveLength(3),
      );
      await settleTimers();
      const retained = await host.read("codex");
      expect(
        retained.models.find((model) => model.model === "beta"),
      ).toMatchObject({
        reasoningDiscovery: "known",
        defaultReasoningEffort: "high",
      });
    });
  });

  it("keeps catalogs across a daemon reconnect, an unrelated registration and a capability-only re-registration", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-identity" });
      const probe = registerCatalogProbe(harness, {});

      const fork = resolveBridgeLaunchForProviderId(
        harness.deps,
        "catalog-probe",
      )?.capabilities.fork;

      await host.read("codex");
      await host.read("catalog-probe");

      harness.hub.unregisterDaemon(host.sessionId);

      const nextRequests = host.connect(
        seedSession(harness.deps, host.hostId).id,
      );

      const codex = requireRegistration(harness, "codex");
      harness.deps.providerRegistry.register({
        ...codex,
        pluginId: "unrelated-plugin",
        info: { ...codex.info, id: "unrelated-provider" },
      });
      probe.dispose();
      registerCatalogProbe(harness, { fork: fork === "none" ? "tip" : "none" });
      expect(
        resolveBridgeLaunchForProviderId(harness.deps, "catalog-probe")
          ?.capabilities.fork,
      ).not.toBe(fork);

      expect(modelIds(await host.read("codex"))).toEqual(["codex-model"]);
      expect(modelIds(await host.read("catalog-probe"))).toEqual([
        "catalog-probe-model",
      ]);
      expect(nextRequests()).toHaveLength(0);
    });
  });

  it("lists models with the environment plugins contribute for model lists on that host", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-model-list-env",
      });

      const poolEntry = {
        name: "CODEX_OPENAI_BASE_URL",
        value: { serverPath: "/api/v1/plugins/account-pool/http/v1" },
        source: { plugin: "account-pool" },
        reason: "Routed through the Account Pooler hub",
      };

      const asked: unknown[] = [];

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
        resolveProviderEnv: async ({ providerId, context }) => {
          asked.push({ providerId, context });

          return { entries: providerId === "codex" ? [poolEntry] : [] };
        },
      });

      try {
        expect(modelIds(await host.read("codex"))).toEqual(["codex-model"]);
        expect(asked).toEqual([
          {
            providerId: "codex",
            context: {
              purpose: "model-list",
              hostId: host.hostId,
              actorUserId: "local-owner",
            },
          },
        ]);
        expect(
          host.listRequests("codex").map((command) => command.contributedEnv),
        ).toEqual([[poolEntry]]);
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("treats a fingerprint change as a missing catalog and never serves the old models", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-fingerprint",
      });

      await host.read("claude-code");

      const artifact = harness.deps.pluginHostArtifacts.get(
        "provider-claude-code",
      );

      if (artifact === undefined) {
        throw new Error("Missing claude-code artifact");
      }

      harness.deps.pluginHostArtifacts.set("provider-claude-code", {
        ...artifact,
        digest: "b".repeat(64),
      });
      host.setAnswer(() => errorAnswer("command_failed"));

      const response = await host.read("claude-code");
      expect(response.modelLoadError).toEqual({
        providerId: "claude-code",
        code: "failed",
        detail: "model list command_failed",
      });
      expect(modelIds(response)).toEqual([]);
      expect(host.listRequests()).toHaveLength(2);
    });
  });

  it("serves a stale catalog at once with one background refresh and pushes only when the list changes", async () => {
    await withTestHarness(async (harness) => {
      const logLines = captureLogLines(harness);
      const host = setupCatalogHost(harness, { id: "host-catalog-stale" });
      await host.read("claude-code");
      await settleTimers();
      const pushes = capturePushes(harness);
      const held = createDeferredPromise<HostRpcHandlerResult>();

      host.clock.now += 30 * MINUTE;
      host.setAnswer(() => held.promise);

      const [first, second] = await Promise.all([
        host.read("claude-code"),
        host.read("claude-code"),
      ]);

      expect(modelIds(first)).toEqual(["claude-code-model"]);
      expect(modelIds(second)).toEqual(["claude-code-model"]);
      expect(host.listRequests()).toHaveLength(2);
      held.resolve(catalogAnswer(modelList("claude-next")));
      await vi.waitFor(async () => {
        expect(modelIds(await host.read("claude-code"))).toEqual([
          "claude-next",
        ]);
      });
      await settleTimers();
      expect(pushes).toEqual([host.hostId]);

      host.clock.now += 30 * MINUTE;
      host.setAnswer(() => catalogAnswer(modelList("claude-next")));
      await host.read("claude-code");
      await vi.waitFor(() => {
        expect(host.listRequests()).toHaveLength(3);
      });
      await settleTimers();
      expect(pushes).toEqual([host.hostId]);
      expect(
        logLines(SETTLED).map(({ level, outcome, changed }) => [
          level,
          outcome,
          changed,
        ]),
      ).toEqual([
        ["info", "success", true],
        ["info", "success", true],
        ["info", "success", false],
      ]);
      expect(logLines(SETTLED)[0]).toMatchObject({
        hostId: host.hostId,
        providerId: "claude-code",
        scope: "host",
        modelCount: 1,
        durationMs: expect.any(Number),
      });
    });
  });

  it.each([
    {
      label: "fails",
      answer: errorAnswer("command_failed"),
      level: "warn",
      outcome: "failed",
    },
    {
      label: "times out",
      answer: errorAnswer("command_timeout"),
      level: "warn",
      outcome: "timeout",
    },
    {
      label: "answers for another command type",
      answer: null,
      level: "error",
      outcome: "failed",
    },
  ])(
    "keeps serving the last good catalog when a refresh $label, without a push or a row rewrite",
    async ({ answer, level, outcome }) => {
      await withTestHarness(async (harness) => {
        const logLines = captureLogLines(harness);

        const host = setupCatalogHost(harness, {
          id: "host-catalog-last-good",
        });

        await host.read("claude-code");
        await settleTimers();
        const pushes = capturePushes(harness);

        const rowKey = {
          hostId: host.hostId,
          providerId: "claude-code",
          scopeKey: "",
        };

        const row = getStoredProviderModelCatalog(harness.db, rowKey);

        if (answer === null) {
          const request = harness.hub.requestHostOnlineRpc.bind(harness.hub);
          vi.spyOn(harness.hub, "requestHostOnlineRpc").mockImplementation(
            async (args) =>
              args.message.command.type === "provider.list_models"
                ? {
                    type: "host-rpc.response",
                    requestId: args.message.requestId,
                    commandType: "provider.installation.run",
                    ok: true,
                    result: { events: [] },
                  }
                : request(args),
          );
        } else {
          host.setAnswer(() => answer);
        }

        host.clock.now += 30 * MINUTE;
        await host.read("claude-code");
        await vi.waitFor(() => {
          expect(logLines(SETTLED)).toHaveLength(2);
        });
        await settleTimers();
        const response = await host.read("claude-code");
        expect(response.modelLoadError).toBeNull();
        expect(modelIds(response)).toEqual(["claude-code-model"]);
        expect(getStoredProviderModelCatalog(harness.db, rowKey)).toEqual(row);
        await settleTimers();
        expect(pushes).toEqual([]);
        expect(logLines(SETTLED)).toHaveLength(2);
        expect(logLines(SETTLED)[1]).toMatchObject({
          level,
          outcome,
          changed: false,
        });
      });
    },
  );

  it("answers recorded failures without waiting for 30 seconds, then refreshes expired auth_required and timeout failures in the background", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-negative-cache",
      });

      const held = createDeferredPromise<HostRpcHandlerResult>();
      const codexHeld = createDeferredPromise<HostRpcHandlerResult>();

      let codexAnswer: () =>
        | HostRpcHandlerResult
        | Promise<HostRpcHandlerResult> = () => errorAnswer("auth_required");

      let claudeAnswer = ():
        | HostRpcHandlerResult
        | Promise<HostRpcHandlerResult> => errorAnswer("command_timeout");

      host.setAnswer((command) =>
        command.providerId === "codex" ? codexAnswer() : claudeAnswer(),
      );

      const readError = async (providerId: string) =>
        (await host.read(providerId)).modelLoadError?.code;

      expect(await readError("codex")).toBe("auth_required");
      expect(await readError("claude-code")).toBe("timeout");
      host.clock.now += 29 * SECOND;
      expect(await readError("codex")).toBe("auth_required");
      expect(await readError("claude-code")).toBe("timeout");
      expect(host.listRequests()).toHaveLength(2);
      await settleTimers();

      const pushes = capturePushes(harness);
      host.clock.now += SECOND;
      codexAnswer = () => codexHeld.promise;
      claudeAnswer = () => held.promise;
      expect(await readError("codex")).toBe("auth_required");
      expect(await readError("claude-code")).toBe("timeout");
      expect(host.listRequests("codex")).toHaveLength(1);
      await vi.waitFor(() => {
        expect(host.listRequests("claude-code")).toHaveLength(2);
      });
      host.clock.now += 60 * MINUTE - 30 * SECOND;
      expect(await readError("codex")).toBe("auth_required");
      await vi.waitFor(() => {
        expect(host.listRequests("codex")).toHaveLength(2);
      });
      codexHeld.resolve(catalogAnswer(modelList("gpt-ready")));
      await vi.waitFor(async () => {
        expect(modelIds(await host.read("codex"))).toEqual(["gpt-ready"]);
      });
      await settleTimers();
      expect(pushes).toEqual([host.hostId]);
      held.resolve(errorAnswer("command_timeout"));

      host.clock.now += 30 * MINUTE;
      codexAnswer = () => errorAnswer("auth_required");
      expect(modelIds(await host.read("codex"))).toEqual(["gpt-ready"]);
      await vi.waitFor(() => {
        expect(host.listRequests("codex")).toHaveLength(3);
      });
      await settleTimers();
      const surfaced = await host.read("codex");
      expect(surfaced.modelLoadError).toEqual({
        providerId: "codex",
        code: "auth_required",
        detail: "model list auth_required",
      });
      expect(surfaced.models).toEqual([]);
    });
  });

  it("backs off repeated setup failures in the background while keeping validation and clearFailure immediate", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-setup-backoff",
      });

      const logLines = captureLogLines(harness);
      let answer = () => errorAnswer("auth_required");
      host.setAnswer(() => answer());

      const readError = async () =>
        (await host.read("acp-antigravity")).modelLoadError?.code;

      const waitSettled = async (count: number) => {
        await vi.waitFor(() => {
          expect(logLines(SETTLED)).toHaveLength(count);
        });
      };

      expect(await readError()).toBe("auth_required");
      expect(host.listRequests("acp-antigravity")).toHaveLength(1);

      let expectedRequests = 1;

      host.clock.now += 60 * MINUTE - SECOND;
      expect(await readError()).toBe("auth_required");
      expect(host.listRequests("acp-antigravity")).toHaveLength(
        expectedRequests,
      );

      answer = () => catalogAnswer(modelList("gemini-ready"));

      const blockedValidation = await resolveSystemProviderModels(
        harness.deps,
        {
          hostId: host.hostId,
          providerId: "acp-antigravity",
        },
      );

      expect(blockedValidation.modelLoadError?.code).toBe("auth_required");
      expect(host.listRequests("acp-antigravity")).toHaveLength(
        expectedRequests,
      );

      host.clock.now += SECOND;

      const validated = await resolveSystemProviderModels(harness.deps, {
        hostId: host.hostId,
        providerId: "acp-antigravity",
      });

      expect(validated.modelLoadError).toBeNull();
      expect(modelIds(validated)).toEqual(["gemini-ready"]);
      expectedRequests += 1;
      expect(host.listRequests("acp-antigravity")).toHaveLength(
        expectedRequests,
      );
      expect(modelIds(await host.read("acp-antigravity"))).toEqual([
        "gemini-ready",
      ]);

      host.store.markAllStale();
      answer = () => errorAnswer("missing_executable");
      expect(modelIds(await host.read("acp-antigravity"))).toEqual([
        "gemini-ready",
      ]);
      expectedRequests += 1;
      await waitSettled(expectedRequests);
      expect(await readError()).toBe("missing_executable");

      const expectedMissingCooldowns = [
        30 * SECOND,
        60 * SECOND,
        120 * SECOND,
        240 * SECOND,
        5 * MINUTE,
      ];

      for (const cooldown of expectedMissingCooldowns) {
        host.clock.now += cooldown - SECOND;
        expect(await readError()).toBe("missing_executable");
        expect(host.listRequests("acp-antigravity")).toHaveLength(
          expectedRequests,
        );

        host.clock.now += SECOND;
        expect(await readError()).toBe("missing_executable");
        expectedRequests += 1;
        await waitSettled(expectedRequests);
        expect(host.listRequests("acp-antigravity")).toHaveLength(
          expectedRequests,
        );
      }

      host.store.clearFailure(host.hostId, "acp-antigravity");
      answer = () => catalogAnswer(modelList("gemini-installed"));
      expect(modelIds(await host.read("acp-antigravity"))).toEqual([
        "gemini-ready",
      ]);
      expect(host.listRequests("acp-antigravity")).toHaveLength(
        expectedRequests + 1,
      );
      await vi.waitFor(async () => {
        expect(modelIds(await host.read("acp-antigravity"))).toEqual([
          "gemini-installed",
        ]);
      });
    });
  });

  it("waits through recorded failures for validation and refreshes a catalog at least a minute old that lacks the override's model", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-validation" });
      let codexAnswer = () => catalogAnswer(modelList("gpt-5"));
      host.setAnswer((command) =>
        command.providerId === "codex"
          ? codexAnswer()
          : errorAnswer("command_failed"),
      );
      await host.read("claude-code");
      await host.read("claude-code");
      expect(host.listRequests("claude-code")).toHaveLength(1);

      const validated = await resolveSystemProviderModels(harness.deps, {
        hostId: host.hostId,
        providerId: "claude-code",
      });

      expect(validated.modelLoadError?.code).toBe("failed");
      expect(host.listRequests("claude-code")).toHaveLength(2);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.hostId,
        path: "/tmp/catalog-override",
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.hostId,
        projectId: project.id,
        path: "/tmp/catalog-override",
      });

      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        providerId: "codex",
        status: "idle",
      });

      const override = (model: string) =>
        applyThreadExecutionOverride(harness.deps, {
          thread,
          patch: { model },
        });

      const invalidModel = { status: 400, body: { code: "invalid_request" } };
      await host.read("codex", environment.id);

      host.clock.now += 61 * SECOND;
      codexAnswer = () => catalogAnswer(modelList("gpt-5", "gpt-new"));
      await override("gpt-new");
      expect(host.listRequests("codex")).toHaveLength(2);

      host.clock.now += 30 * SECOND;
      codexAnswer = () => catalogAnswer(modelList("gpt-5", "gpt-newer"));
      await expect(override("gpt-newer")).rejects.toMatchObject(invalidModel);
      expect(host.listRequests("codex")).toHaveLength(2);

      host.clock.now += 31 * SECOND;
      await expect(override("gpt-unknown")).rejects.toMatchObject(invalidModel);
      expect(host.listRequests("codex")).toHaveLength(3);

      host.clock.now += 61 * SECOND;
      codexAnswer = () => errorAnswer("command_timeout");
      await expect(override("gpt-other")).rejects.toMatchObject(invalidModel);
      expect(host.listRequests("codex")).toHaveLength(4);
    });
  });

  it("serves a persisted catalog to a new store and treats a corrupt row as missing", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-persistence",
      });

      await host.read("codex");

      installCatalogStore(harness, { clock: host.clock });
      expect(modelIds(await host.read("codex"))).toEqual(["codex-model"]);
      expect(host.listRequests()).toHaveLength(1);

      harness.db.$client
        .prepare(
          "UPDATE provider_model_catalogs SET models_json = ? WHERE host_id = ?",
        )
        .run("{not json", host.hostId);
      installCatalogStore(harness, { clock: host.clock });
      expect(modelIds(await host.read("codex"))).toEqual(["codex-model"]);
      expect(host.listRequests()).toHaveLength(2);
    });
  });

  it("persists one row per workspace path for workspace-scoped providers and one host row otherwise", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-workspace" });

      const [environmentA, environmentB] = [
        "/tmp/catalog-pi-a",
        "/tmp/catalog-pi-b",
      ].map((path) => seedEnvironmentPath(harness, host.hostId, path));

      await host.read("pi", environmentA);
      await host.read("pi", environmentB);
      await host.read("pi", environmentA);
      await host.read("claude-code", environmentA);

      const rowExists = (providerId: string, scopeKey: string) =>
        getStoredProviderModelCatalog(harness.db, {
          hostId: host.hostId,
          providerId,
          scopeKey,
        }) !== null;

      expect([
        rowExists("pi", "/tmp/catalog-pi-a"),
        rowExists("pi", "/tmp/catalog-pi-b"),
        rowExists("pi", ""),
        rowExists("claude-code", ""),
      ]).toEqual([true, true, false, true]);
      expect(host.listRequests().map((command) => command.cwd)).toEqual([
        "/tmp/catalog-pi-a",
        "/tmp/catalog-pi-b",
        undefined,
      ]);
    });
  });

  it("records no failure and sends no push when a refresh fails after its daemon session changed or because the host is not active", async () => {
    await withTestHarness(async (harness) => {
      const logLines = captureLogLines(harness);

      const host = setupCatalogHost(harness, {
        id: "host-catalog-host-unavailable",
      });

      const pushes = capturePushes(harness);
      const lateFailure = createDeferredPromise<void>();
      const request = harness.hub.requestHostOnlineRpc.bind(harness.hub);
      let holdNextList = true;
      vi.spyOn(harness.hub, "requestHostOnlineRpc").mockImplementation(
        async (args) => {
          if (
            args.message.command.type !== "provider.list_models" ||
            !holdNextList
          ) {
            return request(args);
          }

          holdNextList = false;
          await lateFailure.promise;

          return {
            type: "host-rpc.response",
            requestId: args.message.requestId,
            commandType: "provider.list_models",
            ok: false,
            errorCode: "command_failed",
            errorMessage: "Runtime shutting down",
          };
        },
      );

      const pending = host.read("claude-code");
      await vi.waitFor(() => {
        expect(holdNextList).toBe(false);
      });

      const nextRequests = host.connect(
        seedSession(harness.deps, host.hostId).id,
      );

      lateFailure.resolve();
      const failed = await pending;
      expect(failed.modelLoadError?.code).toBe("failed");
      expect(failed.modelLoadError?.detail).toBe("Runtime shutting down");
      expect(modelIds(failed)).toEqual([]);

      updateHost(harness.db, harness.hub, host.hostId, { phase: "creating" });
      expect((await host.read("claude-code")).modelLoadError).toMatchObject({
        code: "failed",
        detail: "Host is not connected",
      });
      updateHost(harness.db, harness.hub, host.hostId, { phase: "active" });
      expect(modelIds(await host.read("claude-code"))).toEqual([
        "claude-code-model",
      ]);
      expect(nextRequests()).toHaveLength(1);
      await settleTimers();
      expect(pushes).toEqual([host.hostId]);
      expect(
        logLines(SETTLED).map(({ outcome, errorCode }) => [outcome, errorCode]),
      ).toEqual([
        ["host_unavailable", "command_failed"],
        ["host_unavailable", "host_unavailable"],
        ["success", undefined],
      ]);
    });
  });

  it("collapses and truncates a long failure message before serving it to the picker", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-detail" });
      host.setAnswer(() => ({
        ok: false,
        errorCode: "command_failed",
        errorMessage: `codex stderr:\n${"x".repeat(400)}`,
      }));

      const response = await host.read("claude-code");
      expect(response.modelLoadError?.detail).toBe(
        `codex stderr: ${"x".repeat(285)}\u2026`,
      );
      expect(response.modelLoadError?.detail).toHaveLength(300);
    });
  });

  it("ignores a refresh that settles after a later refresh under another fingerprint", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-superseded" });
      const base = requireRegistration(harness, "claude-code");
      const heldOne = createDeferredPromise<HostRpcHandlerResult>();
      const heldTwo = createDeferredPromise<HostRpcHandlerResult>();
      host.setAnswer((command) =>
        command.bridgeLaunch.providerOptions.catalogProbe === "one"
          ? heldOne.promise
          : heldTwo.promise,
      );

      const firstProbe = registerCatalogProbe(harness, {
        bridgeOptions: { ...base.bridgeOptions, catalogProbe: "one" },
      });

      const first = host.read("catalog-probe");
      await vi.waitFor(() => {
        expect(host.listRequests()).toHaveLength(1);
      });
      firstProbe.dispose();
      registerCatalogProbe(harness, {
        bridgeOptions: { ...base.bridgeOptions, catalogProbe: "two" },
      });
      const second = host.read("catalog-probe");
      await vi.waitFor(() => {
        expect(host.listRequests()).toHaveLength(2);
      });

      heldTwo.resolve(catalogAnswer(modelList("model-two")));
      expect(modelIds(await second)).toEqual(["model-two"]);
      heldOne.resolve(catalogAnswer(modelList("model-one")));
      await first;

      expect(modelIds(await host.read("catalog-probe"))).toEqual(["model-two"]);
      expect(host.listRequests()).toHaveLength(2);
      expect(
        getStoredProviderModelCatalog(harness.db, {
          hostId: host.hostId,
          providerId: "catalog-probe",
          scopeKey: "",
        })?.modelsJson,
      ).toContain("model-two");
    });
  });

  it.each(["refresh", "selected model"])(
    "surfaces the AGY session prerequisite over a cached catalog during %s",
    async (discovery) => {
      await withTestHarness(async (harness) => {
        const host = setupCatalogHost(harness, { id: "host-agy-session" });
        const providerId = "acp-antigravity";
        const query = { hostId: host.hostId, providerId };

        const models = modelList("previous").map((model) => ({
          ...model,
          reasoningDiscovery: "unknown" as const,
        }));

        host.setAnswer(() => catalogAnswer(models));
        expect(modelIds(await host.read(providerId))).toEqual(["previous"]);
        host.setAnswer(() => ({
          ok: false,
          errorCode:
            discovery === "refresh" ? "auth_required" : "command_failed",
          errorMessage: `Worker: ${ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED}`,
        }));

        if (discovery === "refresh") {
          host.clock.now += 30 * MINUTE;
          await host.read(providerId);
        } else {
          const selected = await resolveSystemExecutionOptions(harness.deps, {
            ...query,
            selectedModel: "previous",
          });

          expect(selected.modelLoadError?.code).toBe("failed");
        }

        await vi.waitFor(async () => {
          const blocked = await host.read(providerId);
          expect(modelIds(blocked)).not.toContain("previous");
          expect(blocked.modelLoadError).toEqual({
            providerId,
            code: "failed",
            detail: ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
          });
        });
        host.setAnswer(() => catalogAnswer(modelList("recovered")));
        const ready = await resolveSystemProviderModels(harness.deps, query);
        expect(ready.modelLoadError).toBeNull();
        expect(modelIds(ready)).toEqual(["recovered"]);
        expect(host.login).not.toHaveBeenCalled();
      });
    },
  );

  it.each([false, true])(
    "only clears a cached AGY auth failure on confirmed sign-in (verified %s)",
    async (verifiedAgy) => {
      await withTestHarness(async (harness) => {
        const host = setupCatalogHost(harness, {
          id: "host-agy-health",
          verifiedAgy,
        });

        const provider = "acp-antigravity";
        host.setAnswer(() => errorAnswer("auth_required"));
        expect((await host.read(provider)).modelLoadError?.code).toBe(
          "auth_required",
        );
        host.setAnswer(() => catalogAnswer(modelList("recovered")));
        await getProviderStates(harness.deps, { hostId: host.hostId });
        expect(host.listRequests(provider)).toHaveLength(1);
        const result = await host.read(provider);

        if (verifiedAgy) expect(modelIds(result)).toEqual(["recovered"]);
        else expect(result.modelLoadError?.code).toBe("auth_required");
        expect(host.login).not.toHaveBeenCalled();
      });
    },
  );

  it("consumes a private challenge once and recovers immediately from a cached AGY failure", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-agy" });
      const provider = "acp-antigravity";
      host.setAnswer(() => errorAnswer("auth_required"));
      expect((await host.read(provider)).modelLoadError?.code).toBe(
        "auth_required",
      );
      host.login.mockReturnValueOnce({
        ok: true,
        result: {
          status: "challenge",
          url: "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic",
        },
      });
      const post = (body: object) => postLogin(harness, host.hostId, body);
      const submit = { action: "submit", code: "synthetic-onetime-code" };
      expect(await (await post(submit)).json()).toEqual({ status: "expired" });
      const start = await post({ action: "start" });
      expect(start.status).toBe(200);
      expect(start.headers.get("cache-control")).toContain("no-store");
      expect(await start.json()).toMatchObject({ status: "challenge" });
      expect((await host.read(provider)).modelLoadError?.code).toBe(
        "auth_required",
      );
      let attempts = 0;
      host.setAnswer(() =>
        ++attempts === 1
          ? errorAnswer("command_failed")
          : catalogAnswer(modelList("gemini-ready")),
      );
      expect(await (await post(submit)).json()).toEqual({ status: "ready" });
      expect(await (await post(submit)).json()).toEqual({ status: "expired" });
      expect(host.login.mock.calls).toEqual([["start"], ["submit"]]);
      expect(modelIds(await host.read(provider))).toEqual(["gemini-ready"]);
      expect(host.listRequests(provider)).toHaveLength(3);
    });
  });

  it("ignores an older in-flight AGY failure after successful sign-in", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-agy-race" });
      const held = createDeferredPromise<HostRpcHandlerResult>();
      host.setAnswer(() => held.promise);
      const old = host.read("acp-antigravity");
      await vi.waitFor(() => expect(host.listRequests()).toHaveLength(1));
      host.setAnswer(() => catalogAnswer(modelList("gemini-ready")));

      const response = await postLogin(harness, host.hostId, {
        action: "start",
      });

      held.resolve(errorAnswer("auth_required"));
      await old;
      expect(await response.json()).toEqual({ status: "ready" });
      expect(modelIds(await host.read("acp-antigravity"))).toEqual([
        "gemini-ready",
      ]);
    });
  });

  it("does not send an unknown login command to a legacy worker", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-agy-legacy",
      });

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: () => errorAnswer("command_failed"),
      });

      const response = await postLogin(harness, host.id, { action: "start" });
      expect(await response.json()).toEqual({ status: "unavailable" });
      expect(responder.requests).toHaveLength(0);
    });
  });

  it("requires a fresh model list even when the AGY CLI is already signed in", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-agy-warm" });
      const provider = "acp-antigravity";
      await host.read(provider);
      await host.read("codex");
      host.setAnswer(() => errorAnswer("auth_required"));

      const response = await postLogin(harness, host.hostId, {
        action: "start",
      });

      expect(await response.json()).toEqual({ status: "unavailable" });
      expect((await host.read(provider)).modelLoadError?.code).toBe(
        "auth_required",
      );
      expect(host.listRequests(provider)).toHaveLength(2);
      await host.read("codex");
      expect(host.listRequests("codex")).toHaveLength(1);
    });
  });

  it("does not deliver an AGY code to a replacement worker or return raw worker errors", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-agy-changed" });
      host.login.mockReturnValueOnce({
        ok: true,
        result: {
          status: "challenge",
          url: "https://accounts.google.com/o/oauth2/auth?state=synthetic",
        },
      });
      const post = (input: object) => postLogin(harness, host.hostId, input);
      expect(await (await post({ action: "start" })).json()).toMatchObject({
        status: "challenge",
      });

      const replacement = seedSession(harness.deps, host.hostId, {
        instanceId: "replacement",
      });

      host.connect(replacement.id);
      expect(
        await (await post({ action: "submit", code: "synthetic-code" })).json(),
      ).toEqual({ status: "expired" });
      expect(host.login).toHaveBeenCalledTimes(1);
      host.login.mockReturnValueOnce({
        ok: false,
        errorCode: "command_failed",
        errorMessage: "synthetic-private-output",
      });
      expect(await (await post({ action: "start" })).json()).toEqual({
        status: "unavailable",
      });
    });
  });

  it("rejects non-app callers, cross-origin submissions and malformed codes before worker dispatch", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-agy-access" });

      const denied: Record<string, string>[] = [
        { "x-omnyo-gate-caller-surface": "cli" },
        {
          "x-omnyo-gate-auth": "machine",
          "x-omnyo-gate-machine-id": "machine",
        },
        { origin: "https://other.invalid" },
      ];

      for (const headers of denied) {
        const response = await postLogin(
          harness,
          host.hostId,
          { action: "start" },
          headers,
        );

        expect(response.status).toBe(403);
      }

      const invalid = await postLogin(harness, host.hostId, {
        action: "submit",
        code: "synthetic secret",
      });

      expect(invalid.status).toBe(400);
      expect(await invalid.text()).not.toContain("synthetic");
      expect(host.login).not.toHaveBeenCalled();
    });
  });

  it("clears a provider's recorded failure in every workspace scope after a successful install", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-install" });

      const environmentId = seedEnvironmentPath(
        harness,
        host.hostId,
        "/tmp/catalog-install",
      );

      host.setAnswer(() => errorAnswer("missing_executable"));
      await host.read("pi", environmentId);
      await host.read("pi", environmentId);
      expect(host.listRequests("pi")).toHaveLength(1);

      const install = await harness.app.request(
        `/api/v1/hosts/${host.hostId}/provider-clis/install`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider: "pi", actionKind: "install" }),
        },
      );

      expect(install.status).toBe(200);
      expect(await install.text()).toContain('"success":true');
      host.setAnswer(() => catalogAnswer(modelList("pi-installed")));

      expect(modelIds(await host.read("pi", environmentId))).toEqual([
        "pi-installed",
      ]);
      expect(host.listRequests("pi")).toHaveLength(2);
    });
  });

  it("marks catalogs stale and drops failures when the machine environment is saved, including a refresh that was in flight", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-machine-environment",
      });

      const held = createDeferredPromise<HostRpcHandlerResult>();
      let saved = false;
      host.setAnswer((command) => {
        if (saved) {
          return catalogAnswer(modelList(`${command.providerId}-after`));
        }

        switch (command.providerId) {
          case "claude-code":
            return errorAnswer("auth_required");
          case "pi":
            return held.promise;
          default:
            return catalogAnswer(modelList(`${command.providerId}-before`));
        }
      });
      await host.read("codex");
      await host.read("claude-code");
      const coldPi = host.read("pi");
      await vi.waitFor(() => {
        expect(host.listRequests("pi")).toHaveLength(1);
      });

      const response = await harness.app.request(
        "/api/v1/settings/machine-environment",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            variables: [{ name: "CATALOG_REGION", value: "two", note: null }],
          }),
        },
      );

      expect(response.status).toBe(200);
      held.resolve(catalogAnswer(modelList("pi-before")));
      expect(modelIds(await coldPi)).toEqual(["pi-before"]);
      saved = true;

      expect(modelIds(await host.read("claude-code"))).toEqual([
        "claude-code-after",
      ]);

      for (const providerId of ["codex", "pi"]) {
        expect(modelIds(await host.read(providerId))).toEqual([
          `${providerId}-before`,
        ]);
        await vi.waitFor(async () => {
          expect(modelIds(await host.read(providerId))).toEqual([
            `${providerId}-after`,
          ]);
        });
        expect(host.listRequests(providerId)).toHaveLength(2);
      }
    });
  });

  it("never evicts an entry with an in-flight refresh and reloads evicted entries from SQLite", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-eviction",
        memoryEntryLimit: 2,
      });

      const held = createDeferredPromise<HostRpcHandlerResult>();
      host.setAnswer((command) =>
        command.providerId === "claude-code"
          ? held.promise
          : catalogAnswer(modelList(`${command.providerId}-model`)),
      );
      const heldRead = host.read("claude-code");
      await vi.waitFor(() => {
        expect(host.listRequests("claude-code")).toHaveLength(1);
      });
      await host.read("codex");
      await host.read("acp-cursor");
      const joinedRead = host.read("claude-code");
      await settleTimers();
      expect(host.listRequests("claude-code")).toHaveLength(1);
      held.resolve(catalogAnswer(modelList("claude-held")));
      expect(modelIds(await heldRead)).toEqual(["claude-held"]);
      expect(modelIds(await joinedRead)).toEqual(["claude-held"]);

      harness.db.$client
        .prepare(
          "UPDATE provider_model_catalogs SET models_json = ? WHERE host_id = ? AND provider_id = 'codex'",
        )
        .run(JSON.stringify(modelList("codex-from-sqlite")), host.hostId);
      expect(modelIds(await host.read("codex"))).toEqual(["codex-from-sqlite"]);
      expect(host.listRequests("codex")).toHaveLength(1);
    });
  });

  it("forgets a removed host's catalogs, persists and pushes nothing for its in-flight refreshes, and never persists ephemeral hosts", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, { id: "host-catalog-forget" });

      const environmentId = seedEnvironmentPath(
        harness,
        host.hostId,
        "/tmp/catalog-forget",
      );

      await host.read("pi", environmentId);
      await host.read("claude-code");
      const held = createDeferredPromise<HostRpcHandlerResult>();
      host.setAnswer(() => held.promise);
      const pending = host.read("codex");
      await vi.waitFor(() => {
        expect(host.listRequests("codex")).toHaveLength(1);
      });
      const pushes = capturePushes(harness);

      const rowCount = () =>
        harness.db.$client
          .prepare(
            "SELECT COUNT(*) AS count FROM provider_model_catalogs WHERE host_id = ?",
          )
          .get(host.hostId);

      host.store.forgetHost(harness.deps, host.hostId);
      expect(rowCount()).toEqual({ count: 0 });
      held.resolve(catalogAnswer(modelList("late-model")));
      expect((await pending).modelLoadError?.code).toBe("failed");
      await settleTimers();
      expect(pushes).toEqual([]);
      expect(rowCount()).toEqual({ count: 0 });
      await host.read("claude-code");
      expect(host.listRequests("claude-code")).toHaveLength(2);

      const ephemeral = seedHostSession(harness.deps, {
        id: "host-catalog-ephemeral",
      });

      updateHost(harness.db, harness.hub, ephemeral.host.id, {
        type: "ephemeral",
      });
      registerHostRpcResponder(harness, {
        hostId: ephemeral.host.id,
        sessionId: ephemeral.session.id,
        handle: (request) =>
          request.command.type === "provider.list_models"
            ? catalogAnswer(modelList("gpt-5"))
            : healthAnswer("not_installed"),
      });

      const response = await resolveSystemExecutionOptions(harness.deps, {
        hostId: ephemeral.host.id,
        providerId: "codex",
      });

      expect(modelIds(response)).toEqual(["gpt-5"]);
      expect(
        getStoredProviderModelCatalog(harness.db, {
          hostId: ephemeral.host.id,
          providerId: "codex",
          scopeKey: "",
        }),
      ).toBeNull();
    });
  });

  it("serves a refresh completed during a server move without storing it", async () => {
    await withTestHarness(async (harness) => {
      const logLines = captureLogLines(harness);
      const host = setupCatalogHost(harness, { id: "host-catalog-frozen" });
      const held = createDeferredPromise<HostRpcHandlerResult>();
      const provider = requireRegistration(harness, "claude-code").info;

      host.setAnswer(() => held.promise);

      const read = () =>
        host.store.read(harness.deps, {
          hostId: host.hostId,
          provider,
          cwd: null,
          access: { kind: "picker" },
        });

      const pending = read();

      await vi.waitFor(() => {
        expect(host.listRequests("claude-code")).toHaveLength(1);
      });

      setServerMoveFrozen(harness.db, true);

      try {
        held.resolve(catalogAnswer(modelList("claude-code-model")));
        expect(await pending).toMatchObject({
          kind: "catalog",
          models: [{ model: "claude-code-model" }],
        });
        await vi.waitFor(() => {
          expect(logLines(SETTLED)).toHaveLength(1);
        });
        await settleTimers();

        expect(await read()).toMatchObject({
          kind: "catalog",
          models: [{ model: "claude-code-model" }],
        });
        expect(host.listRequests("claude-code")).toHaveLength(1);
        expect(
          getStoredProviderModelCatalog(harness.db, {
            hostId: host.hostId,
            providerId: "claude-code",
            scopeKey: "",
          }),
        ).toBeNull();
      } finally {
        setServerMoveFrozen(harness.db, false);
      }
    });
  });

  it("caches profiled Claude catalogs through providerModelCatalogs and invalidates on forgetClaudeProfile", async () => {
    await withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (harness) => {
        const host = setupCatalogHost(harness, { id: "host-catalog-profile" });
        const profileId = "11111111-1111-4111-8111-111111111111";

        await writeFile(
          join(harness.deps.config.dataDir, HOST_ID_FILE_NAME),
          host.hostId,
        );
        vi.spyOn(harness.deps.hub, "getDaemonPlatformForHost").mockReturnValue(
          "darwin",
        );
        setNativeClaudeProfilesOwnerPilot(harness.db, true);

        const originalRequest = harness.deps.hub.requestHostOnlineRpc.bind(
          harness.deps.hub,
        );

        vi.spyOn(harness.deps.hub, "requestHostOnlineRpc").mockImplementation(
          async (call) => {
            if (
              call.message.command.type === "claude-profile/manage" &&
              call.message.command.request.action === "status"
            ) {
              return {
                type: "host-rpc.response",
                requestId: call.message.requestId,
                commandType: "claude-profile/manage",
                ok: true,
                result: {
                  action: "status",
                  profile: {
                    id: profileId,
                    label: "Work",
                    status: "ready",
                    loginExpiresAt: null,
                  },
                },
              };
            }

            return originalRequest(call);
          },
        );

        let fetchIndex = 0;

        host.setAnswer(() => {
          fetchIndex += 1;

          return catalogAnswer(modelList(`claude-catalog-${fetchIndex}`));
        });

        const profiledQuery = {
          hostId: host.hostId,
          providerId: "claude-code",
          claudeProfileId: profileId,
        };

        const first = await resolveSystemExecutionOptions(
          harness.deps,
          profiledQuery,
        );

        const second = await resolveSystemExecutionOptions(
          harness.deps,
          profiledQuery,
        );

        expect(modelIds(first)).toEqual(["claude-catalog-1"]);
        expect(modelIds(second)).toEqual(["claude-catalog-1"]);
        expect(host.listRequests("claude-code")).toHaveLength(1);

        const unprofiled = await resolveSystemExecutionOptions(harness.deps, {
          hostId: host.hostId,
          providerId: "claude-code",
        });

        expect(modelIds(unprofiled)).toEqual(["claude-catalog-2"]);
        expect(host.listRequests("claude-code")).toHaveLength(2);

        host.store.forgetClaudeProfile(harness.deps, host.hostId, profileId);
        await settleTimers();

        const third = await resolveSystemExecutionOptions(
          harness.deps,
          profiledQuery,
        );

        expect(modelIds(third)).toEqual(["claude-catalog-3"]);
        expect(host.listRequests("claude-code")).toHaveLength(3);
      },
    );
  });

  it("isolates model catalog caches and plugin env resolution by actorUserId", async () => {
    await withTestHarness(async (harness) => {
      const host = setupCatalogHost(harness, {
        id: "host-catalog-actor-isolation",
      });

      const askedActors: Array<string | undefined> = [];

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
        resolveProviderEnv: async ({ context }) => {
          if (context.purpose !== "model-list") {
            return { entries: [] };
          }

          askedActors.push(context.actorUserId);

          return {
            entries: [
              {
                name: "CODEX_POOL_AUTH_TOKEN",
                value: `token-${context.actorUserId ?? "none"}`,
                source: { plugin: "account-pool" },
                reason: "Actor-scoped pool token",
              },
            ],
          };
        },
      });

      host.setAnswer((command) => {
        const token = command.contributedEnv.find(
          (entry) => entry.name === "CODEX_POOL_AUTH_TOKEN",
        )?.value;

        return catalogAnswer(modelList(`codex-${String(token)}`));
      });

      try {
        const codex = requireRegistration(harness, "codex").info;

        const ownerResult = await host.store.read(harness.deps, {
          hostId: host.hostId,
          provider: codex,
          cwd: null,
          actorUserId: "local-owner",
          access: { kind: "picker" },
        });

        const memberCatalogResult = await host.store.read(harness.deps, {
          hostId: host.hostId,
          provider: codex,
          cwd: null,
          actorUserId: "user-a",
          access: { kind: "picker" },
        });

        expect(ownerResult).toMatchObject({
          kind: "catalog",
          models: [{ model: "codex-token-local-owner" }],
        });
        expect(memberCatalogResult).toMatchObject({
          kind: "catalog",
          models: [{ model: "codex-token-user-a" }],
        });

        const memberHost = upsertHost(harness.db, harness.hub, {
          id: "host-catalog-member-owner",
          name: "Member Host",
          ownerUserId: "user-a",
        });

        const memberSession = seedSession(harness.deps, memberHost.id);

        registerHostRpcResponder(harness, {
          hostId: memberHost.id,
          sessionId: memberSession.id,
          handle: (request) => {
            if (request.command.type === "provider.list_models") {
              const token = request.command.contributedEnv.find(
                (entry) => entry.name === "CODEX_POOL_AUTH_TOKEN",
              )?.value;

              return catalogAnswer(modelList(`codex-${String(token)}`));
            }

            return healthAnswer("ready");
          },
        });

        const memberExecutionOptions = await resolveSystemExecutionOptions(
          harness.deps,
          {
            hostId: memberHost.id,
            providerId: "codex",
            ownerUserId: "user-a",
          },
        );

        expect(modelIds(memberExecutionOptions)).toEqual([
          "codex-token-user-a",
        ]);
        expect(askedActors).toEqual(["local-owner", "user-a", "user-a"]);
        expect(host.listRequests("codex")).toHaveLength(2);
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });
});

import {
  createFakePluginHost,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import { maintenanceCaller } from "../../../src/services/plugins/maintenance-caller.js";

describe("Core unattended maintenance proof", () => {
  it("binds only the two approved plugin routes to the live built-in registrations", () => {
    let replaced = "";

    const directory: Pick<BotSourceDirectory, "inspect"> = {
      inspect(pluginId) {
        return {
          kind: "active",
          pluginId,
          publisher: "Omnyo",
          version: "1.0.0",
          artifact: "bundled",
          registrationId: pluginId + (replaced === pluginId ? "-new" : ""),
          adapter: null,
        };
      },
    };

    const provider = { kind: "plugin", pluginId: "provider-codex" } as const;
    const automations = { kind: "plugin", pluginId: "automations" } as const;
    const target = "account-pool";
    const dispatch = "workflowModelComplete";
    const pin = "workflowMaintenanceAccount";
    expect(maintenanceCaller(target, pin, automations, directory)?.()).toBe(
      "automations",
    );
    expect(maintenanceCaller(target, pin, provider, directory)).toBeNull();
    expect(
      maintenanceCaller(target, dispatch, automations, directory),
    ).toBeNull();
    expect(
      maintenanceCaller("tasks", dispatch, provider, directory),
    ).toBeNull();
    expect(
      maintenanceCaller(target, "account.add", provider, directory),
    ).toBeNull();
    expect(
      maintenanceCaller(target, dispatch, { kind: "client" }, directory),
    ).toBeNull();
    expect(maintenanceCaller(target, dispatch, provider, undefined)).toBeNull();
    expect(
      maintenanceCaller(target, dispatch, provider, {
        inspect: () => ({ kind: "untrusted" }),
      }),
    ).toBeNull();

    for (const id of [
      "automations",
      "provider-codex",
      "state-machines",
      "account-pool",
    ]) {
      replaced = "";
      const check = maintenanceCaller(target, dispatch, provider, directory);

      const review = maintenanceCaller(
        target,
        "workflowModelCapabilities",
        provider,
        directory,
      );

      expect(check?.()).toBe("provider-codex");
      expect(review?.()).toBe("provider-codex");
      replaced = id;
      expect(check?.()).toBeNull();
      expect(review?.()).toBeNull();
    }
  });
});

const pluginSource = (path: string) =>
  import(new URL("../../../../../" + path + ".ts", import.meta.url).href);

it("forwards a pinned text job through all registered services with no delegated human", async () => {
  const [
    { registerMaintenanceText, digest },
    { registerImportedWorkflows },
    { ImportedWorkflowService },
    { createImportedTextRunner },
    { registerWorkflowModelService },
    { registerMaintenanceAccount, registerWorkflowService },
  ] = await Promise.all([
    pluginSource("plugins/automations/src/bot-maintenance-text"),
    pluginSource("standalone-plugins/state-machines/src/imported/rpc"),
    pluginSource("standalone-plugins/state-machines/src/imported/service"),
    pluginSource("standalone-plugins/state-machines/src/imported/provider"),
    pluginSource("plugins/provider-codex/src/workflow-model-service"),
    pluginSource("plugins/account-pool/src/workflow-service"),
  ]);

  const hosts = new Map<string, FakePluginHost>();
  const phases: string[] = [];
  const sends: unknown[] = [];

  const account = {
    id: crypto.randomUUID(),
    accountUuid: crypto.randomUUID(),
    codexAccountId: "fixture",
    ownerUserId: "local-owner",
    kind: "oauth",
    provider: "codex",
    enabled: true,
    subscriptionType: "promax",
    createdAt: 1,
  };

  const directory: Pick<BotSourceDirectory, "inspect"> = {
    inspect: (pluginId) => ({
      kind: "active",
      pluginId,
      version: "1.0.0",
      publisher: "Omnyo",
      registrationId: pluginId,
      artifact: "builtin",
      adapter: null,
    }),
  };

  let validate: (phase: string) => Promise<void>;
  const attemptId = "one";
  const text = '{"changes":[]}';

  function host(pluginId: string) {
    const current = createFakePluginHost({
      pluginId,
      sdk: {
        plugins: {
          async callRpc(request) {
            const recipient = hosts.get(request.pluginId);

            if (!recipient) throw new Error("Missing registered plugin");
            const caller = { kind: "plugin", pluginId } as const;

            const live = maintenanceCaller(
              request.pluginId,
              request.method,
              caller,
              directory,
            );

            return recipient.harness.callRpc(request.method, request.input, {
              experimental_caller: caller,
              experimental_callerUser: null,
              get experimental_maintenanceCaller() {
                return live?.() ?? null;
              },
            });
          },
        },
      },
      async experimental_callHostRpc(call) {
        expect(pluginId).toBe("account-pool");
        await validate("handoff");
        sends.push(call.input);
        await validate("result");

        return { ok: true, attemptId, text };
      },
    });

    hosts.set(pluginId, current);

    return current;
  }

  try {
    const auto = host("automations"),
      pool = host("account-pool"),
      state = host("state-machines"),
      provider = host("provider-codex");

    pool.harness.sdk.stub("hosts.get", async () => ({
      status: "connected",
      lifecycle: { phase: "active" },
    }));
    pool.harness.sdk.stub("system.config", async () => ({
      primaryHostId: "host",
    }));
    pool.harness.sdk.stub("providers.models", async () => ({
      models: [{ model: "codex" }],
    }));
    const routing = { isProviderEnabled: async () => true };
    registerMaintenanceAccount(pool.api, { get: async () => account }, routing);
    registerWorkflowService(
      pool.api,
      {
        hasWorkflowAccounts: async () => true,
        workflowAccount: async () => account,
        async prepareWorkflow(
          _request: unknown,
          _signal: AbortSignal,
          owner: string,
          check: typeof validate,
        ) {
          expect(owner).toBe("local-owner");
          validate = check;
          await check("prepare");

          return {
            capability: "fixture",
            revoke() {},
            verified: (output: string) => output === text,
          };
        },
      },
      routing,
    );
    registerWorkflowModelService(provider.api);
    registerImportedWorkflows(
      state.api,
      new ImportedWorkflowService(
        state.api.storage.database(),
        createImportedTextRunner(state.api),
      ),
    );
    const maintenance = registerMaintenanceText(auto.api);
    const pin = await maintenance.pin(account.id);
    const prompt = "Review the changed facts.";

    const request = {
      hostId: "host",
      model: "codex",
      attemptId,
      prompt,
      timeoutMs: 10000,
      maxOutputBytes: 400,
      maintenance: {
        ...pin,
        attemptId,
        slotId: "slot",
        purpose: "cleanup",
        manifestDigest: "a".repeat(64),
        promptDigest: digest(prompt),
      },
    };

    expect(
      await maintenance.complete(
        request,
        async (phase: string) => {
          phases.push(phase);

          return true;
        },
        new AbortController().signal,
      ),
    ).toEqual({ ok: true, attemptId, text });
    expect(phases).toEqual(["prepare", "handoff", "result"]);
    expect(sends).toMatchObject([
      { ...request, route: { kind: "pool" }, providerId: "codex" },
    ]);
  } finally {
    await Promise.all(
      [...hosts.values()].map(({ harness }) => harness.dispose()),
    );
  }
});

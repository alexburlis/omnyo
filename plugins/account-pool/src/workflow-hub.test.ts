import { createFakePluginHost as unattendedHost } from "@omnyo/plugin-sdk/testing";
import {
  registerMaintenanceAccount,
  registerWorkflowService,
} from "./workflow-service.js";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import { createHash } from "node:crypto";
import { maintenanceAccountRevision } from "./workflow-allowance.js";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost } from "./fixtures/owner-host.js";
import { createHub } from "./hub.js";
import { DEFAULT_ACCOUNT_POOL_CONFIG } from "./contracts.js";
import {
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  QUOTA_MIGRATIONS,
  QuotaStore,
} from "./store.js";
import {
  CLAUDE_WORKFLOW_UNAVAILABLE,
  WORKFLOW_SYSTEM_PROMPT,
  workflowHostContract,
  type PoolWorkflowInput,
} from "./workflow-contract.js";
import { syntheticStream } from "./fixtures/workflow-stream.js";
import {
  composerPredictionSchema,
  predictionResult,
} from "./prediction-contract.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(kind: "oauth" | "api-key" = "oauth") {
  const { api, harness } = createFakePluginHost({ pluginId: "account-pool" });
  const accounts = new AccountStore(api.storage.kv, api.experimental_secrets);
  const tokens = new HubTokenStore(api.experimental_secrets);
  await tokens.initialize();
  const db = api.storage.database();
  api.storage.migrate(db, QUOTA_MIGRATIONS);
  const quotas = new QuotaStore(db);
  const now = Date.now();

  const account = await accounts.add(
    {
      provider: "codex",
      kind,
      label: "fixture",
      email: null,
      accountUuid: crypto.randomUUID(),
      subscriptionType: "promax",
      codexAccountId: "fixture-account",
      rateLimitTier: null,
      enabled: true,
      priority: 1,
    },
    kind === "oauth"
      ? {
          kind,
          accessToken: "fixture-oauth",
          refreshToken: "fixture-refresh",
          expiresAt: now + 3600000,
        }
      : { kind, apiKey: "fixture-key" },
  );

  const usage = {
    account_id: "fixture-account",
    plan_type: "promax",
    credits: { has_credits: false, unlimited: false, balance: "0" },
    rate_limit: {
      allowed: true,
      limit_reached: false,
      primary_window: {
        used_percent: 20,
        reset_at: (now + 3600000) / 1000,
        limit_window_seconds: 18000,
      },
    },
  };

  let rawUsage: unknown = usage;
  let responseText = "Wire verified";

  const calls: { headers: Headers; body: unknown }[] = [];

  const settings = { ...DEFAULT_ACCOUNT_POOL_CONFIG };

  const hub = createHub({
    accounts,
    quotas,
    affinity: new PoolAffinityStore(db),
    hubTokens: tokens,
    getSettings: () => settings,
    drainTimeoutMs: 100,
    fetch: async (url, init) => {
      if (String(url).endsWith("/responses")) {
        calls.push({
          headers: new Headers(init?.headers),
          body: JSON.parse(new TextDecoder().decode(init?.body as ArrayBuffer)),
        });

        return new Response(syntheticStream("codex", responseText), {
          headers: { "content-type": "text/event-stream" },
        });
      }

      return Response.json(rawUsage);
    },
  });

  const stop = new AbortController();
  void hub.start(stop.signal);
  cleanups.push(async () => {
    stop.abort();
    await hub.stop();
    await harness.dispose();
  });

  const input: PoolWorkflowInput = {
    hostId: "host",
    providerId: "codex",
    attemptId: "attempt",
    model: "gpt-6-luna",
    prompt: "Draft",
    timeoutMs: 1000,
    maxOutputBytes: 1000,
  };

  const send = (capability: string, route = "/v1/responses") =>
    hub.handle(
      new Request(`http://fixture${route}`, {
        method: "POST",
        headers: {
          "x-omnyo-workflow-token": capability,
          session_id: "native-client-session",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: input.model,
          stream: true,
          tools: [],
          input: [
            {
              type: "message",
              role: "developer",
              content: [{ type: "input_text", text: WORKFLOW_SYSTEM_PROMPT }],
            },
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: input.prompt }],
            },
          ],
        }),
      }),
      "codex",
      route,
    );

  return {
    hub,
    account,
    accounts,
    quotas,
    input,
    send,
    calls,
    usage,
    changeUpstream: () => {
      settings.codexUpstreamBaseUrl = "https://other.invalid";
    },
    setResponseText: (value: string) => {
      responseText = value;
    },
    setRawUsage: (value: unknown) => {
      rawUsage = value;
    },
  };
}

describe("workflow included-only lease", () => {
  it("preserves official headers, permits one exact text request and revokes the lease", async () => {
    const test = await setup();

    const lease = await test.hub.prepareWorkflow(
      test.input,
      new AbortController().signal,
    );

    const response = await test.send(lease.capability);
    expect(response.status).toBe(200);
    await response.text();
    expect(test.calls).toHaveLength(1);
    expect(test.calls[0]?.headers.get("session_id")).toBe(
      "native-client-session",
    );
    expect((await test.send(lease.capability)).status).toBe(409);
    lease.revoke();
    expect((await test.send(lease.capability)).status).toBe(401);
  });
  it("does not trust a fresh rejected normalized quota without explicit raw credit evidence", async () => {
    const test = await setup();
    test.setRawUsage({ ...test.usage, credits: undefined });
    await expect(
      test.hub.prepareWorkflow(test.input, new AbortController().signal),
    ).rejects.toThrow();
    expect(test.calls).toHaveLength(0);
  });
  it("never uses API keys", async () => {
    const test = await setup("api-key");
    await expect(
      test.hub.prepareWorkflow(test.input, new AbortController().signal),
    ).rejects.toThrow();
    expect(test.calls).toHaveLength(0);
  });
  it.each(["credits", "stale", "disabled"])(
    "rechecks %s at actual dispatch",
    async (change) => {
      const test = await setup();

      const lease = await test.hub.prepareWorkflow(
        test.input,
        new AbortController().signal,
      );

      const quota = test.quotas.get(test.account.id);

      if (change === "disabled")
        await test.accounts.setEnabled(test.account.id, false);
      else
        test.quotas.put({
          ...quota,
          ...(change === "stale"
            ? { observedAt: Date.now() - 60001 }
            : {
                extraUsage: {
                  status: "allowed",
                  hasCredits: true,
                  unlimited: false,
                  observedAt: Date.now(),
                  source: "usage",
                },
              }),
        });
      expect((await test.send(lease.capability)).status).toBe(429);
      expect(test.calls).toHaveLength(0);
      lease.revoke();
    },
  );
  it("refuses Claude workflow leases even with accounts configured", async () => {
    const test = await setup();
    await expect(
      test.hub.prepareWorkflow(
        { ...test.input, providerId: "claude-code", model: "claude-haiku-4-5" },
        new AbortController().signal,
      ),
    ).rejects.toThrow(CLAUDE_WORKFLOW_UNAVAILABLE);
    expect(test.calls).toHaveLength(0);
  });
  it.each(["extra-usage", "stale", "disabled"])(
    "rechecks %s at actual dispatch",
    async (change) => {
      const test = await setup();

      const lease = await test.hub.prepareWorkflow(
        test.input,
        new AbortController().signal,
      );

      const quota = test.quotas.get(test.account.id);

      if (change === "disabled")
        await test.accounts.setEnabled(test.account.id, false);
      else
        test.quotas.put({
          ...quota,
          ...(change === "stale"
            ? { observedAt: Date.now() - 60001 }
            : {
                extraUsage: {
                  status: "allowed",
                  hasCredits: true,
                  unlimited: false,
                  observedAt: Date.now(),
                  source: "usage",
                },
              }),
        });
      expect((await test.send(lease.capability)).status).toBe(429);
      expect(test.calls).toHaveLength(0);
      lease.revoke();
    },
  );
});

async function maintenance() {
  const fixture = await setup();
  const { account, input } = fixture;

  const pin = {
    purpose: "cleanup",
    route: "pool",
    accountId: account.id,
    accountRevision: maintenanceAccountRevision(account),
    slotId: "slot",
    attemptId: input.attemptId,
    manifestDigest: "a".repeat(64),
    promptDigest: createHash("sha256").update(input.prompt).digest("hex"),
  } as const;

  const signal = new AbortController().signal;

  const prepare = (check: (phase: string) => Promise<void>) =>
    fixture.hub.prepareWorkflow(
      { ...input, maintenance: pin },
      signal,
      "local-owner",
      check,
    );

  return { ...fixture, pin, signal, prepare };
}

describe("reviewed bot maintenance", () => {
  it.each(["local", "remote", "revoked", "disabled", "unattended", "replaced"])(
    "checks the live %s subscription lease at forwarding",
    async (mode) => {
      const f = await maintenance();
      let enabled = true;
      const phases: string[] = [];

      const unattended = mode === "unattended" || mode === "replaced";
      const host = unattended ? unattendedHost : createFakePluginHost;
      let current = true;

      const { api, harness } = host({
        pluginId: "account-pool",
        appUrl: mode === "local" ? null : "https://omnyo.invalid",
        sdk: {
          plugins: {
            callRpc(request) {
              expect(request.pluginId).toBe("automations");
              expect(request.method).toBe("bot_maintenance_check");
              const check = workflow.maintenanceCheck.parse(request.input);
              expect(check.maintenance).toEqual(f.pin);
              phases.push(check.phase);

              return {
                allowed: mode !== "revoked" || check.phase !== "handoff",
              };
            },
          },
        },
        async experimental_callHostRpc(call) {
          const input = workflowHostContract.workflowModelComplete.input.parse(
            call.input,
          );

          if (input.route.kind !== "pool") throw new Error("Unreviewed route");

          if (mode === "disabled") enabled = false;

          if (mode === "replaced") current = false;
          const response = await f.send(input.route.capability);
          await response.text();

          return {
            ok: true,
            attemptId: f.input.attemptId,
            text: "Wire verified",
          };
        },
      });

      cleanups.push(() => harness.dispose());
      harness.sdk.stub("hosts.get", async () => ({
        status: "connected",
        lifecycle: { phase: "active" },
      }));
      harness.sdk.stub("system.config", async () => ({
        primaryHostId: "host",
      }));
      harness.sdk.stub("providers.models", async () => ({
        models: [{ model: f.input.model }],
      }));
      registerWorkflowService(api, f.hub, {
        isProviderEnabled: async () => enabled,
      });

      const request = { ...f.input, maintenance: f.pin };
      const provider = { kind: "plugin", pluginId: "provider-codex" } as const;

      const options = {
        experimental_caller: provider,
        get experimental_maintenanceCaller() {
          return unattended && current ? ("provider-codex" as const) : null;
        },
      };

      if (unattended) {
        registerMaintenanceAccount(api, f.accounts, {
          isProviderEnabled: async () => enabled,
        });
        const query = { accountId: f.pin.accountId };
        const actor = { kind: "plugin", pluginId: "automations" } as const;
        await expect(
          harness.callRpc("workflowMaintenanceAccount", query, {
            experimental_caller: actor,
          }),
        ).rejects.toThrow();
        expect(
          await harness.callRpc("workflowMaintenanceAccount", query, {
            experimental_caller: actor,
            experimental_maintenanceCaller: "automations",
          }),
        ).toEqual({
          route: "pool",
          accountId: f.pin.accountId,
          accountRevision: f.pin.accountRevision,
        });
        await expect(
          harness.callRpc("workflowModelComplete", request, {
            experimental_caller: provider,
          }),
        ).rejects.toThrow();
        await expect(
          harness.callRpc("workflowModelComplete", request, {
            ...options,
            experimental_callerUser: { userId: "member", role: "member" },
          }),
        ).rejects.toThrow();
        await expect(
          harness.callRpc("workflowModelComplete", f.input, options),
        ).rejects.toThrow();
        expect(
          await harness.callRpc(
            "workflowModelCapabilities",
            {
              model: f.input.model,
              hostId: f.input.hostId,
              providerId: "codex",
              maintenance: f.pin,
            },
            options,
          ),
        ).toEqual({ available: true });
        expect(f.calls).toHaveLength(0);
      }

      const result = await harness.callRpc(
        "workflowModelComplete",
        request,
        options,
      );

      const allowed =
        mode === "local" || mode === "remote" || mode === "unattended";

      expect(result).toMatchObject({ ok: allowed });
      expect(f.calls).toHaveLength(allowed ? 1 : 0);
      expect(phases).toEqual(
        allowed
          ? ["prepare", "handoff", "result"]
          : mode === "revoked"
            ? ["prepare", "handoff"]
            : ["prepare"],
      );
    },
  );

  it("rejects a changed upstream even during the last source check", async () => {
    const f = await maintenance();

    const lease = await f.prepare(async (phase) => {
      if (phase === "handoff") f.changeUpstream();
    });

    expect((await f.send(lease.capability)).status).toBe(429);
    expect(f.calls).toHaveLength(0);
    lease.revoke();
    await expect(f.prepare(async () => {})).rejects.toThrow();
  });

  it("uses A when B moves ahead and binds the text to the upstream response", async () => {
    const f = await maintenance();
    expect(
      (await f.hub.workflowAccount("codex", f.signal, "local-owner", f.pin)).id,
    ).toBe(f.account.id);
    await f.accounts.add(
      {
        provider: "codex",
        kind: "oauth",
        label: "Preferred",
        email: null,
        accountUuid: crypto.randomUUID(),
        subscriptionType: "promax",
        codexAccountId: "other",
        rateLimitTier: null,
        enabled: true,
        priority: 0,
      },
      {
        kind: "oauth",
        accessToken: "fixture-other",
        refreshToken: "fixture-refresh",
        expiresAt: Date.now() + 3600000,
      },
    );
    const phases: string[] = [];

    const lease = await f.prepare(async (phase) => {
      phases.push(phase);
    });

    expect(lease.verified("Wire verified")).toBe(false);
    expect((await f.send(lease.capability)).status).toBe(200);
    expect(phases).toEqual(["prepare", "handoff", "result"]);
    expect(f.calls[0]?.headers.get("chatgpt-account-id")).toBe(
      "fixture-account",
    );
    expect(f.calls[0]?.body).toMatchObject({
      tools: [],
      tool_choice: "none",
      store: false,
    });
    expect(lease.verified("Wire verified")).toBe(true);
    expect(lease.verified("forged")).toBe(false);
    expect((await f.send(lease.capability)).status).toBe(409);
    expect(f.calls).toHaveLength(1);
    lease.revoke();
  });

  it.each(["handoff", "result"])(
    "withdraws on revocation at %s without replay",
    async (when) => {
      const f = await maintenance();

      const lease = await f.prepare(async (phase) => {
        if (phase === when) throw new Error("Forgotten");
      });

      const result = await f.send(lease.capability);
      expect(result.ok).toBe(false);
      expect(await result.text()).not.toContain("Wire verified");
      expect(lease.verified("Wire verified")).toBe(false);
      expect((await f.send(lease.capability)).status).toBe(409);
      expect(f.calls).toHaveLength(when === "handoff" ? 0 : 1);
      lease.revoke();
    },
  );

  it("blocks missing checks, changed attempts, account revisions and unknown upstream identity", async () => {
    const f = await maintenance();
    const input = { ...f.input, maintenance: f.pin };
    await expect(f.hub.prepareWorkflow(input, f.signal)).rejects.toThrow();
    await expect(
      f.hub.prepareWorkflow(
        { ...input, attemptId: "other" },
        f.signal,
        "local-owner",
        async () => {},
      ),
    ).rejects.toThrow();
    await expect(
      f.hub.workflowAccount("codex", f.signal, "local-owner", {
        ...f.pin,
        accountRevision: "0".repeat(64),
      }),
    ).rejects.toThrow();
    const lease = await f.prepare(async () => {});
    f.setRawUsage({ ...f.usage, account_id: undefined });
    expect((await f.send(lease.capability)).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
    lease.revoke();
  });
});

describe("pooled composer prediction", () => {
  const result = {
    suggestion: "Check the update.",
    noSuggestionReason: null,
    archiveReadiness: {
      ready: false,
      reason: "The update still needs checking.",
    },
  };

  it("uses the Codex subscription and constrains the upstream request to structured text", async () => {
    const test = await setup();
    test.setResponseText(JSON.stringify(result));

    const text = await test.hub.completePrediction(
      test.input,
      composerPredictionSchema([], true),
      new AbortController().signal,
      async () => {},
    );

    expect(predictionResult(text, [], true).text).toBe(result.suggestion);
    expect(test.calls).toHaveLength(1);
    expect(test.calls[0]?.headers.get("chatgpt-account-id")).toBe(
      "fixture-account",
    );
    expect(test.calls[0]?.headers.has("x-omnyo-workflow-token")).toBe(false);
    expect(test.calls[0]?.body).toMatchObject({
      model: test.input.model,
      store: false,
      stream: true,
      tools: [],
      tool_choice: "none",
      text: { format: { type: "json_schema", strict: true } },
      input: expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: [{ type: "input_text", text: test.input.prompt }],
        }),
      ]),
    });
  });

  it("does not use a Claude account when it is the only enabled account", async () => {
    const test = await setup();
    await test.accounts.setEnabled(test.account.id, false);
    await test.accounts.add(
      {
        provider: "claude",
        kind: "api-key",
        label: "Anthropic fixture",
        email: null,
        accountUuid: crypto.randomUUID(),
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 0,
      },
      { kind: "api-key", apiKey: "fixture-key" },
    );

    await expect(
      test.hub.completePrediction(
        test.input,
        composerPredictionSchema(),
        new AbortController().signal,
        async () => {},
      ),
    ).rejects.toThrow("fresh included Codex allowance");
    expect(test.calls).toHaveLength(0);
  });

  it.each(["api-key", "credits", "unknown credits", "source changed"] as const)(
    "sends no inference when %s prevents admission",
    async (blocker) => {
      const test = await setup(blocker === "api-key" ? "api-key" : "oauth");

      if (blocker === "credits" || blocker === "unknown credits")
        test.setRawUsage({
          ...test.usage,
          credits:
            blocker === "credits"
              ? { has_credits: true, unlimited: false, balance: "5" }
              : undefined,
        });

      await expect(
        test.hub.completePrediction(
          test.input,
          composerPredictionSchema(),
          new AbortController().signal,
          async () => {
            if (blocker === "source changed")
              throw new Error("Prediction source changed");
          },
        ),
      ).rejects.toThrow();

      expect(test.calls).toHaveLength(0);
    },
  );
});

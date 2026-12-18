import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import {
  createFakePluginHost,
  makeThreadResponse,
  makeTurnFailedEvent,
} from "@omnyo/plugin-sdk/testing";
import plugin from "./server.ts";
import { snapshotSchema, USAGE_CHANGED_CHANNEL } from "./contract.ts";
import {
  NATIVE_CLAUDE_KIND,
  type AccountSummary,
} from "./lib/pool-contracts.ts";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

function createHost(options: Parameters<typeof createFakePluginHost>[0]) {
  const host = createFakePluginHost(options);
  host.harness.sdk.stub("system.config", () => ({
    primaryHostId: null,
    primaryHostPlatform: null,
  }));
  host.harness.sdk.stub("hosts.list", () => []);
  host.harness.sdk.stub("experimental_inbox.snapshot", () => ({ inbox: [] }));
  hosts.push(host);

  return host;
}

afterEach(async () => {
  await Promise.all(
    hosts.splice(0).map(({ harness }) => harness.lifecycle.dispose()),
  );
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const account: AccountSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  provider: "claude",
  kind: "oauth",
  enabled: true,
  label: null,
  email: null,
  subscriptionType: null,
  priority: 1,
  lastUsedAt: null,
  fiveHourUtilization: null,
  fiveHourResetAt: null,
  fiveHourStatus: null,
  sevenDayUtilization: 0.25,
  sevenDayResetAt: Date.now() + 3 * 86_400_000,
  sevenDayStatus: "allowed",
  familyWeekly: {},
  limitWindows: [],
  observedAt: 1793782800000,
  heldUntil: null,
  error: null,
  inFlight: 0,
  status: "ready",
};

const status = {
  accepting: true,
  inFlight: 0,
  enabledAccountCount: 0,
  routing: { claude: true, codex: true },
  accounts: [],
};

describe("native Claude profile usage", () => {
  it.each(["live", "existing"])(
    "keeps a %s subscription denial separate from quota and other machines",
    async (source) => {
      const { api, harness } = createHost({
        pluginId: "omnyo--account-usage",
        sdk: {
          plugins: {
            callRpc: ({ method }) =>
              method === "status.get" ? status : { switchThreshold: 0.98 },
          },
        },
      });

      const binding = { hostId: "mac", profileId: account.id };

      const thread = makeThreadResponse({
        providerId: "claude-code",
        claudeProfileBinding: binding,
      });

      harness.sdk.stub("threads.get", () => thread);
      harness.sdk.stub("system.config", () => ({
        primaryHostId: "mac",
        primaryHostPlatform: "darwin",
      }));
      harness.sdk.stub("hosts.list", () => [
        { id: "mac", name: "Mac" },
        { id: "linux", name: "Linux" },
      ]);
      harness.sdk.stub("providers.claudeProfiles.list", () => ({
        action: "list",
        supported: true,
        profiles: [{ id: account.id, label: "Same", status: "ready" }],
      }));
      harness.sdk.stub("providers.claudeProfiles.usage", () => ({
        action: "usage",
        usage: {
          status: "ok",
          accountEmail: null,
          planLabel: "Max",
          windows: [{ label: "7D", usedPercent: 48, resetsAt: null }],
        },
      }));

      const errorInfo = {
        category: "policy" as const,
        providerCode: "oauth_not_allowed_for_organization",
        httpStatusCode: 403,
      };

      if (source === "existing") {
        harness.sdk.stub("experimental_inbox.snapshot", () => ({
          inbox: [{ reason: { kind: "failure", threadId: thread.id } }],
        }));
        harness.sdk.stub("threads.list", () => [
          { ...thread, status: "error" },
        ]);
        const scope = { kind: "turn", turnId: "turn_1" };
        harness.sdk.stub("threads.events.list", () => [
          { type: "turn/completed", data: { status: "failed" }, scope },
          {
            type: "provider/error",
            createdAt: Date.now() - 1,
            data: { errorInfo },
            scope,
          },
        ]);
      }

      plugin(api);

      const read = async () =>
        snapshotSchema.parse(await harness.callRpc("refresh", null)).groups[0]!;

      if (source === "live") {
        expect((await read()).readyCount).toBe(2);
        await harness.behavior.emitThreadEvent(
          "turn.failed",
          makeTurnFailedEvent({ threadId: thread.id, errorInfo }),
        );
      }

      const blocked = await read();
      expect(blocked.readyCount).toBe(1);
      expect(
        blocked.accounts.find((row) => row.id === "mac:" + account.id),
      ).toMatchObject({
        status: "error",
        error: expect.stringMatching(/subscription/i),
        canSignInAgain: true,
      });
      expect(
        blocked.weeklyBars.find((row) => row.accountId === "mac:" + account.id)
          ?.remainingPercent,
      ).toBe(52);
      expect(
        blocked.accounts.find((row) => row.id === "linux:" + account.id)
          ?.status,
      ).toBe("ready");
      harness.sdk.stub("threads.events.list", () => [
        {
          type: "turn/completed",
          createdAt: Date.now() + 1,
          data: { status: "completed" },
        },
      ]);
      await harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "OK",
      });
      expect((await read()).readyCount).toBe(2);
    },
  );

  it("keeps identically named profiles separate when one worker goes offline", async () => {
    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) =>
            method === "status.get" ? status : { switchThreshold: 0.98 },
        },
      },
    });

    harness.sdk.stub("system.config", () => ({
      primaryHostId: "mac",
      primaryHostPlatform: "darwin",
    }));
    harness.sdk.stub("hosts.list", () => [
      { id: "mac", name: "Mac" },
      { id: "linux", name: "Fedora" },
    ]);
    let offline = false;
    harness.sdk.stub("providers.claudeProfiles.list", ({ hostId }) =>
      offline && hostId === "linux"
        ? {
            action: "list",
            supported: false,
            profiles: [],
            unavailableReason: "host-disconnected",
          }
        : {
            action: "list",
            supported: true,
            profiles: [{ id: account.id, label: "Shared", status: "ready" }],
          },
    );

    const usage = vi.fn(({ hostId }: { hostId: string }) => ({
      action: "usage",
      usage: {
        status: "ok",
        accountEmail: "work@example.test",
        planLabel: "Max",
        windows: [
          {
            label: "7D",
            usedPercent: hostId === "linux" ? 45 : offline ? 35 : 20,
            resetsAt: null,
          },
        ],
      },
    }));

    harness.sdk.stub("providers.claudeProfiles.usage", usage);
    plugin(api);

    const read = async () =>
      snapshotSchema.parse(await harness.callRpc("refresh", null)).groups[0];

    const first = await read();
    expect(first?.weeklyBars).toMatchObject([
      { name: "work@example.test · Fedora", remainingPercent: 55 },
      { name: "work@example.test · Mac", remainingPercent: 80 },
    ]);
    expect(new Set(first?.accounts.map((row) => row.id)).size).toBe(2);
    offline = true;
    const updated = await read();
    expect(updated?.accounts).toMatchObject([
      { stale: true, statusLabel: "Last known" },
      { stale: false },
    ]);
    expect(updated?.weeklyBars.map((bar) => bar.remainingPercent)).toEqual([
      55, 65,
    ]);
    expect(updated?.readyCount).toBe(1);
    expect(usage).toHaveBeenCalledTimes(3);

    harness.sdk.stub("hosts.list", () => {
      throw new Error("Machine list unavailable");
    });
    const unavailable = await read();
    expect(unavailable?.readyCount).toBe(0);
    expect(unavailable?.accounts).toMatchObject([
      { stale: true, statusLabel: "Last known" },
      { stale: true, statusLabel: "Last known" },
    ]);
    expect(usage).toHaveBeenCalledTimes(3);
  });

  it("includes profile-scoped Claude limits alongside pooled Codex and refreshes them on request", async () => {
    const profileId = "2c678519-c7a7-4272-8126-3c992678940a";
    const hostId = "host_primary";

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) =>
            method === "status.get"
              ? { ...status, accounts: [{ ...account, provider: "codex" }] }
              : { switchThreshold: 0.98 },
        },
      },
    });

    harness.sdk.stub("system.config", () => ({
      primaryHostId: hostId,
      primaryHostPlatform: "darwin",
    }));
    harness.sdk.stub("providers.claudeProfiles.list", () => ({
      action: "list",
      supported: true,
      profiles: [{ id: profileId, label: "Claude account", status: "ready" }],
    }));

    const usage = vi.fn(
      ({
        profileId: requestedId,
        hostId: requestedHost,
      }: {
        profileId: string;
        hostId: string;
      }) => {
        expect(requestedId).toBe(profileId);
        expect(requestedHost).toBe(hostId);

        return {
          action: "usage",
          usage: {
            status: "ok",
            accountEmail: "claude@example.test",
            planLabel: "Max",
            windows: [{ label: "7D", usedPercent: 34, resetsAt: null }],
          },
        };
      },
    );

    harness.sdk.stub("providers.claudeProfiles.usage", usage);
    plugin(api);

    const snapshot = snapshotSchema.parse(
      await harness.callRpc("snapshot", null),
    );

    expect(snapshot.groups).toMatchObject([
      {
        providerId: "claude-code",
        weeklyBars: [{ name: "claude@example.test", remainingPercent: 66 }],
      },
      { providerId: "codex", totalCount: 1 },
    ]);
    await harness.callRpc("snapshot", null);
    expect(usage).toHaveBeenCalledTimes(1);
    await harness.callRpc("refresh", null);
    expect(usage).toHaveBeenCalledTimes(2);

    harness.sdk.stub("providers.claudeProfiles.usage", () => ({
      action: "usage",
      usage: {
        status: "ok",
        accountEmail: "claude@example.test",
        planLabel: "Free",
        windows: [],
      },
    }));
    await expect(harness.callRpc("refresh", null)).resolves.toMatchObject({
      groups: [
        {
          providerId: "claude-code",
          readyCount: 0,
          accounts: [{ plan: "Free", status: "no-access", error: null }],
          weeklyBars: [{ remainingPercent: null, resetAt: null }],
        },
        { providerId: "codex" },
      ],
    });

    harness.sdk.stub("providers.claudeProfiles.usage", () => ({
      action: "usage",
      usage: {
        status: "error",
        accountEmail: "claude@example.test",
        planLabel: "Max",
        message: "Claude Code could not read the subscription limits.",
      },
    }));
    await expect(harness.callRpc("refresh", null)).resolves.toMatchObject({
      groups: [
        {
          providerId: "claude-code",
          readyCount: 0,
          accounts: [
            { name: "claude@example.test", plan: null, status: "error" },
          ],
        },
        { providerId: "codex" },
      ],
    });

    harness.sdk.stub("providers.claudeProfiles.usage", usage);
    await harness.callRpc("refresh", null);

    harness.sdk.stub("providers.claudeProfiles.list", () => {
      throw new Error("Host went offline");
    });
    await expect(harness.callRpc("refresh", null)).resolves.toMatchObject({
      claudeError: "Claude accounts could not be loaded.",
      groups: [
        {
          providerId: "claude-code",
          weeklyBars: [{ name: "claude@example.test", remainingPercent: 66 }],
        },
        { providerId: "codex", totalCount: 1 },
      ],
    });
    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      claudeError: "Claude accounts could not be loaded.",
      groups: [
        {
          providerId: "claude-code",
          weeklyBars: [{ name: "claude@example.test", remainingPercent: 66 }],
        },
        { providerId: "codex", totalCount: 1 },
      ],
    });
  });

  it("does not cache empty when primaryHostPlatform is null during host reconnect", async () => {
    const profileId = "2c678519-c7a7-4272-8126-3c992678940a";
    const hostId = "host_primary";
    let platform: "darwin" | null = null;

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) =>
            method === "status.get"
              ? { ...status, accounts: [{ ...account, provider: "codex" }] }
              : { switchThreshold: 0.98 },
        },
      },
    });

    harness.sdk.stub("system.config", () => ({
      primaryHostId: hostId,
      primaryHostPlatform: platform,
    }));
    harness.sdk.stub("providers.claudeProfiles.list", () => ({
      action: "list",
      supported: true,
      profiles: [{ id: profileId, label: "Claude account", status: "ready" }],
    }));
    harness.sdk.stub("providers.claudeProfiles.usage", () => ({
      action: "usage",
      usage: {
        status: "ok",
        accountEmail: "claude@example.test",
        planLabel: "Max",
        windows: [{ label: "7D", usedPercent: 25, resetsAt: null }],
      },
    }));
    plugin(api);

    const disconnected = snapshotSchema.parse(
      await harness.callRpc("snapshot", null),
    );

    expect(disconnected.claudeError).toBeUndefined();
    expect(disconnected.groups.map((group) => group.providerId)).toEqual([
      "codex",
    ]);

    platform = "darwin";

    const reconnected = snapshotSchema.parse(
      await harness.callRpc("snapshot", null),
    );

    expect(reconnected.groups).toMatchObject([
      {
        providerId: "claude-code",
        weeklyBars: [{ name: "claude@example.test", remainingPercent: 75 }],
      },
      { providerId: "codex", totalCount: 1 },
    ]);
  });

  it("retains Claude accounts without claudeError across unavailableReason host-disconnected and refreshes on reconnect", async () => {
    const profileId = "2c678519-c7a7-4272-8126-3c992678940a";
    const hostId = "host_primary";
    let disconnected = false;
    let usedPercent = 34;

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) =>
            method === "status.get"
              ? { ...status, accounts: [{ ...account, provider: "codex" }] }
              : { switchThreshold: 0.98 },
        },
      },
    });

    harness.sdk.stub("system.config", () => ({
      primaryHostId: hostId,
      primaryHostPlatform: "darwin",
    }));
    harness.sdk.stub("providers.claudeProfiles.list", () =>
      disconnected
        ? {
            action: "list",
            supported: false,
            profiles: [],
            defaultSelection: { kind: "unprofiled" },
            unavailableReason: "host-disconnected",
          }
        : {
            action: "list",
            supported: true,
            profiles: [
              { id: profileId, label: "Claude account", status: "ready" },
            ],
          },
    );
    harness.sdk.stub("providers.claudeProfiles.usage", () => ({
      action: "usage",
      usage: {
        status: "ok",
        accountEmail: "claude@example.test",
        planLabel: "Max",
        windows: [{ label: "7D", usedPercent, resetsAt: null }],
      },
    }));
    plugin(api);

    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      groups: [
        {
          providerId: "claude-code",
          weeklyBars: [{ remainingPercent: 66 }],
        },
        { providerId: "codex" },
      ],
    });

    disconnected = true;

    const retained = snapshotSchema.parse(
      await harness.callRpc("refresh", null),
    );

    expect(retained.claudeError).toBeUndefined();
    expect(retained.groups).toMatchObject([
      {
        providerId: "claude-code",
        weeklyBars: [{ remainingPercent: 66 }],
      },
      { providerId: "codex" },
    ]);

    disconnected = false;
    usedPercent = 50;

    await expect(harness.callRpc("refresh", null)).resolves.toMatchObject({
      groups: [
        {
          providerId: "claude-code",
          weeklyBars: [{ remainingPercent: 50 }],
        },
        { providerId: "codex" },
      ],
    });
  });

  it("decouples slow cold Claude probes from Codex and publishes usage-changed when ready", async () => {
    vi.useFakeTimers();
    const profileId = "2c678519-c7a7-4272-8126-3c992678940a";
    const hostId = "host_primary";

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) =>
            method === "status.get"
              ? { ...status, accounts: [{ ...account, provider: "codex" }] }
              : { switchThreshold: 0.98 },
        },
      },
    });

    harness.sdk.stub("system.config", () => ({
      primaryHostId: hostId,
      primaryHostPlatform: "darwin",
    }));
    harness.sdk.stub("providers.claudeProfiles.list", () => ({
      action: "list",
      supported: true,
      profiles: [{ id: profileId, label: "Claude account", status: "ready" }],
    }));
    harness.sdk.stub(
      "providers.claudeProfiles.usage",
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              action: "usage",
              usage: {
                status: "ok",
                accountEmail: "claude@example.test",
                planLabel: "Max",
                windows: [{ label: "7D", usedPercent: 40, resetsAt: null }],
              },
            });
          }, 5_000);
        }),
    );
    plugin(api);

    const pending = harness.callRpc("snapshot", null);
    await vi.advanceTimersByTimeAsync(2_600);

    const first = snapshotSchema.parse(await pending);

    expect(first.groups.map((group) => group.providerId)).toEqual(["codex"]);
    expect(harness.inspection.realtimeSignals).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2_500);
    await vi.waitFor(() =>
      expect(harness.inspection.realtimeSignals).toContainEqual(
        expect.objectContaining({ channel: USAGE_CHANGED_CHANNEL }),
      ),
    );

    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      groups: [
        {
          providerId: "claude-code",
          weeklyBars: [{ remainingPercent: 60 }],
        },
        { providerId: "codex" },
      ],
    });
  });

  it("hydrates persisted native Claude accounts from KV while disconnected", async () => {
    const profileId = "2c678519-c7a7-4272-8126-3c992678940a";
    const hostId = "host_primary";

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: () => {
            throw new Error("HTTP 503: plugin disabled");
          },
        },
      },
    });

    await api.storage.kv.set("native-claude-accounts:v1", [
      {
        ...account,
        id: profileId,
        kind: NATIVE_CLAUDE_KIND,
        provider: "claude",
        label: "Work",
        email: "persisted@example.test",
        subscriptionType: "Max",
        priority: 0,
        sevenDayUtilization: 0.2,
      },
      {
        ...account,
        id: "3c678519-c7a7-4272-8126-3c992678940a",
        kind: NATIVE_CLAUDE_KIND,
        email: "unverified@example.test",
        subscriptionType: "Max",
        sevenDayUtilization: null,
        sevenDayResetAt: null,
        error: "Claude Code could not read the subscription limits.",
        status: "error",
      },
    ]);

    harness.sdk.stub("system.config", () => ({
      primaryHostId: hostId,
      primaryHostPlatform: "darwin",
    }));
    harness.sdk.stub("providers.claudeProfiles.list", () => ({
      action: "list",
      supported: false,
      profiles: [],
      defaultSelection: { kind: "unprofiled" },
      unavailableReason: "host-disconnected",
    }));
    plugin(api);

    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      error: null,
      poolUnavailable: true,
      groups: [
        {
          providerId: "claude-code",
          readyCount: 0,
          weeklyBars: [
            {
              name: "persisted@example.test",
              plan: "Max",
              remainingPercent: 80,
            },
            { name: "unverified@example.test", plan: null, status: "error" },
          ],
        },
      ],
    });
  });
});

describe("usage snapshot failure visibility", () => {
  it("surfaces a failed configuration read instead of guessing the routing threshold", async () => {
    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) => {
            if (method === "status.get") return status;
            throw new Error("Pool configuration unavailable");
          },
        },
      },
    });

    plugin(api);
    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      error: "Pool configuration unavailable",
      poolUnavailable: false,
      groups: [],
    });
  });

  it("retains the reading after a manual refresh fails without repeating the provider action", async () => {
    let refreshes = 0;

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method }) => {
            if (method === "status.get")
              return {
                ...status,
                enabledAccountCount: 1,
                accounts: [{ ...account, provider: "codex" }],
              };

            if (method === "config.get") return { switchThreshold: 0.98 };
            refreshes += 1;
            throw new Error("Provider usage refresh unavailable");
          },
        },
      },
    });

    plugin(api);

    const previous = snapshotSchema.parse(
      await harness.callRpc("snapshot", null),
    );

    await expect(harness.callRpc("refresh", null)).resolves.toEqual({
      ...previous,
      error: "Provider usage refresh unavailable",
    });
    await harness.callRpc("snapshot", null);
    expect(refreshes).toBe(1);
  });

  it("rejects missing configuration fields instead of presenting default routing policy", async () => {
    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: ({ method, outputSchema }) =>
            outputSchema.parse(method === "status.get" ? status : {}),
        },
      },
    });

    plugin(api);
    const snapshot = await harness.callRpc("snapshot", null);
    expect(snapshot).toMatchObject({
      poolUnavailable: false,
      groups: [],
      error: expect.any(String),
    });
  });

  it.each([
    ["status.get", "fetch failed"],
    ["config.get", "fetch failed"],
    [
      "status.get",
      'HTTP 503: plugin "account-pool" is not running (status: running — another action is disabled)',
    ],
  ])(
    "keeps the last successful reading and its timestamp when %s fails with %s, then recovers",
    async (failedMethod, failureMessage) => {
      vi.useFakeTimers();
      vi.setSystemTime(1793782800000);
      let failing = false;
      let current = { ...status, enabledAccountCount: 1, accounts: [account] };

      const { api, harness } = createHost({
        pluginId: "omnyo--account-usage",
        sdk: {
          plugins: {
            callRpc: ({ method }) => {
              if (failing && method === failedMethod)
                throw new TypeError(failureMessage);

              return method === "status.get"
                ? current
                : { switchThreshold: 0.98 };
            },
          },
        },
      });

      plugin(api);

      const previous = snapshotSchema.parse(
        await harness.callRpc("snapshot", null),
      );

      expect(previous.groups[0]?.accounts[0]?.id).toBe(account.id);
      vi.setSystemTime(1793782830000);
      failing = true;
      await expect(harness.callRpc("snapshot", null)).resolves.toEqual({
        ...previous,
        error: failureMessage,
      });
      failing = false;
      current = {
        ...current,
        accounts: [{ ...account, sevenDayUtilization: 0.4 }],
      };

      const recovered = snapshotSchema.parse(
        await harness.callRpc("snapshot", null),
      );

      expect(recovered.error).toBeNull();
      expect(recovered.fetchedAt).toBe(1793782830000);
      expect(recovered.groups).not.toEqual(previous.groups);
    },
  );

  it.each([
    "HTTP 404: unknown plugin",
    "HTTP 503: plugin disabled",
    'HTTP 503: plugin "account-pool" is not running (status: disabled)',
  ])(
    "clears retained readings when the pool is authoritatively unavailable: %s",
    async (message) => {
      let failing = false;

      const { api, harness } = createHost({
        pluginId: "omnyo--account-usage",
        sdk: {
          plugins: {
            callRpc: ({ method }) => {
              if (failing && method === "status.get") throw new Error(message);

              return method === "status.get"
                ? { ...status, enabledAccountCount: 1, accounts: [account] }
                : { switchThreshold: 0.98 };
            },
          },
        },
      });

      plugin(api);
      await harness.callRpc("snapshot", null);
      failing = true;
      await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
        error: null,
        poolUnavailable: true,
        groups: [],
      });
      failing = false;
      harness.sdk.stub("plugins.callRpc", () => {
        throw new TypeError("fetch failed");
      });
      await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
        error: "fetch failed",
        poolUnavailable: false,
        groups: [],
      });
    },
  );

  it("shares an unfinished read across concurrent clients", async () => {
    let reads = 0;

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: async ({ method }) => {
            if (method === "config.get") return { switchThreshold: 0.98 };
            reads += 1;
            await new Promise((resolve) => setTimeout(resolve, 5));

            return status;
          },
        },
      },
    });

    plugin(api);

    const snapshots = await Promise.all([
      harness.callRpc("snapshot", null),
      harness.callRpc("snapshot", null),
    ]);

    expect(reads).toBe(1);
    expect(snapshots[0]).toEqual(snapshots[1]);
    await harness.callRpc("snapshot", null);
    expect(reads).toBe(2);
  });

  describe("on a busy machine", () => {
    function slowPool(statusDelayMs: number | null) {
      vi.useFakeTimers();
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(
          () =>
            controller.abort(
              new DOMException(
                "The operation was aborted due to timeout",
                "TimeoutError",
              ),
            ),
          ms,
        );

        return controller.signal;
      });

      const { api, harness } = createHost({
        pluginId: "omnyo--account-usage",
        sdk: {
          plugins: {
            callRpc: ({ method, signal }) => {
              if (method === "config.get") return { switchThreshold: 0.98 };

              return new Promise((resolve, reject) => {
                if (statusDelayMs !== null)
                  setTimeout(
                    () =>
                      resolve({
                        ...status,
                        enabledAccountCount: 1,
                        accounts: [account],
                      }),
                    statusDelayMs,
                  );
                signal?.addEventListener("abort", () => reject(signal.reason));
              });
            },
          },
        },
      });

      plugin(api);

      return harness;
    }

    it("waits for a slow pool answer instead of reporting a failure", async () => {
      const harness = slowPool(16_000);
      const reading = harness.callRpc("snapshot", null);
      await vi.advanceTimersByTimeAsync(16_000);
      await expect(reading).resolves.toMatchObject({
        error: null,
        groups: [expect.objectContaining({ poolProvider: "claude" })],
      });
    });

    it("reports a pool that never answers in plain words", async () => {
      const harness = slowPool(null);
      const reading = harness.callRpc("snapshot", null);
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(reading).resolves.toMatchObject({
        error: "no answer within 30 seconds",
        groups: [],
      });
    });
  });

  it("reads post-refresh usage after an older status request finishes", async () => {
    let reads = 0;
    let refreshes = 0;
    let release: (() => void) | undefined;

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: async ({ method }) => {
            if (method === "config.get") return { switchThreshold: 0.98 };

            if (method === "account.refreshUsage") {
              refreshes += 1;

              return null;
            }

            reads += 1;

            const reading = {
              ...status,
              enabledAccountCount: 1,
              accounts: [
                {
                  ...account,
                  provider: "codex",
                  limitWindows: [
                    {
                      windowMinutes: 7 * 24 * 60,
                      utilization: refreshes > 0 ? 0.4 : 0.25,
                      resetAt: account.sevenDayResetAt,
                      status: "allowed",
                    },
                  ],
                },
              ],
            };

            if (reads > 1) return reading;
            await new Promise<void>((resolve) => {
              release = resolve;
            });

            return reading;
          },
        },
      },
    });

    plugin(api);
    const pending = harness.callRpc("snapshot", null);
    await vi.waitFor(() => expect(reads).toBe(1));
    const refreshed = harness.callRpc("refresh", null);
    await vi.waitFor(() => expect(refreshes).toBe(1));

    if (release === undefined)
      throw new Error("The initial usage read did not start");
    release();
    const before = snapshotSchema.parse(await pending);
    const after = snapshotSchema.parse(await refreshed);
    expect(before.groups[0]?.weeklyBars[0]?.remainingPercent).toBe(75);
    expect(after.groups[0]?.weeklyBars[0]?.remainingPercent).toBe(60);
    expect(refreshes).toBe(1);
  });

  it("preserves nested socket diagnostics without logging arbitrary request or socket data", async () => {
    const socketError = Object.assign(
      new Error("connect ECONNRESET 127.0.0.1:38886"),
      {
        code: "ECONNRESET",
        errno: -54,
        syscall: "connect",
        address: "127.0.0.1",
        port: 38886,
        request: { body: "private diagnostic payload" },
        socket: { privateData: "private socket payload" },
      },
    );

    const failure = new TypeError("fetch failed", {
      cause: new AggregateError([
        socketError,
        Object.assign(new Error("connect ECONNREFUSED ::1:38886"), {
          code: "ECONNREFUSED",
          syscall: "connect",
          address: "::1",
          port: 38886,
        }),
      ]),
    });

    socketError.cause = failure;

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: () => {
            throw failure;
          },
        },
      },
    });

    plugin(api);
    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      error: "fetch failed",
      groups: [],
    });

    const diagnostic = harness.inspection.logEntries
      .map((entry) => entry.message)
      .join("\n");

    for (const value of [
      "ECONNRESET",
      "ECONNREFUSED",
      "127.0.0.1",
      "::1",
      "38886",
      '"errno":-54',
      '"syscall":"connect"',
      '"method":"status.get"',
    ]) {
      expect(diagnostic).toContain(value);
    }

    expect(diagnostic).not.toContain("private diagnostic payload");
    expect(diagnostic).not.toContain("private socket payload");
  });

  it("retains the native socket error from a real disconnected HTTP request", async () => {
    const server = createServer((request) => request.socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    try {
      const address = server.address();

      if (address === null || typeof address === "string")
        throw new Error("The local diagnostic server did not bind TCP");

      const { api, harness } = createHost({
        pluginId: "omnyo--account-usage",
        sdk: {
          plugins: {
            callRpc: async () =>
              fetch(`http://127.0.0.1:${address.port}`, {
                method: "POST",
                body: "{}",
                signal: AbortSignal.timeout(3_000),
              }),
          },
        },
      });

      plugin(api);
      await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
        error: "fetch failed",
        groups: [],
      });

      const diagnostic = harness.inspection.logEntries
        .map((entry) => entry.message)
        .join("\n");

      expect(diagnostic).toMatch(/"code":"(?:UND_ERR_SOCKET|ECONNRESET)"/);
      expect(diagnostic).toContain('"method":"status.get"');
      expect(diagnostic).toContain('"operation":"snapshot"');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) =>
          error === undefined ? resolve() : reject(error),
        ),
      );
    }
  });

  it("hydrates persisted Codex pool accounts across cold-start failure and clears KV when disabled", async () => {
    let message = "fetch failed";

    const { api, harness } = createHost({
      pluginId: "omnyo--account-usage",
      sdk: {
        plugins: {
          callRpc: () => {
            throw new TypeError(message);
          },
        },
      },
    });

    await api.storage.kv.set("pool-status:v1", {
      status: {
        ...status,
        enabledAccountCount: 1,
        accounts: [{ ...account, provider: "codex" }],
      },
      switchThreshold: 0.98,
      fetchedAt: 1793782800000,
    });
    plugin(api);

    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      fetchedAt: 1793782800000,
      error: "fetch failed",
      poolUnavailable: false,
      groups: [{ providerId: "codex", totalCount: 1 }],
    });

    message = "HTTP 503: plugin disabled";
    await expect(harness.callRpc("snapshot", null)).resolves.toMatchObject({
      error: null,
      poolUnavailable: true,
      groups: [],
    });
    await expect(api.storage.kv.get("pool-status:v1")).resolves.toBeUndefined();
  });
});

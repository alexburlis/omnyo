import Database from "better-sqlite3";
import type { PluginKvStorage } from "@omnyo/plugin-sdk";
import { createFakePluginHost } from "./fixtures/owner-host.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account } from "./contracts.js";
import {
  AccountStore,
  HubTokenStore,
  pruneTelemetryTables,
  QUOTA_MIGRATIONS,
  QuotaStore,
} from "./store.js";
import { TELEMETRY_MIGRATION } from "./telemetry.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function delayedAccountReads(kv: PluginKvStorage): PluginKvStorage {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const value = await kv.get<T>(key);

      if (key === "accounts:v1") {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      return value;
    },
    set: (key, value) => kv.set(key, value),
    delete: (key) => kv.delete(key),
    list: (prefix) => kv.list(prefix),
  };
}

describe("AccountStore", () => {
  it("loads account metadata written before account UUIDs were stored", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });

    const store = new AccountStore(
      host.api.storage.kv,
      host.api.experimental_secrets,
    );

    await host.api.storage.kv.set("accounts:v1", [
      {
        id: "11111111-1111-4111-8111-111111111111",
        provider: "claude",
        kind: "oauth",
        label: "existing",
        email: null,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 100,
        createdAt: 1,
      },
    ]);
    cleanups.push(() => host.harness.lifecycle.dispose());

    expect(await store.list()).toEqual([
      expect.objectContaining({ accountUuid: null }),
    ]);
  });

  it("preserves both accounts added concurrently", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });

    const store = new AccountStore(
      delayedAccountReads(host.api.storage.kv),
      host.api.experimental_secrets,
    );

    cleanups.push(() => host.harness.lifecycle.dispose());

    const account = (
      label: string,
    ): Omit<Account, "id" | "createdAt" | "lastUsedAt" | "lastUsedHostId"> => ({
      ownerUserId: "local-owner",
      audience: "personal",
      allowedUserIds: [],
      provider: "claude",
      kind: "api-key",
      label,
      email: null,
      accountUuid: null,
      subscriptionType: null,
      rateLimitTier: null,
      enabled: true,
      priority: 100,
    });

    const [first, second] = await Promise.all([
      store.add(account("first"), { kind: "api-key", apiKey: "sk-first" }),
      store.add(account("second"), { kind: "api-key", apiKey: "sk-second" }),
    ]);

    expect((await store.list()).map((entry) => entry.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });

  it("keeps each account's credentials in its own secret and removes them with the account", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });
    cleanups.push(() => host.harness.lifecycle.dispose());
    const secrets = host.api.experimental_secrets;
    const store = new AccountStore(host.api.storage.kv, secrets);

    const account = await store.add(
      {
        ownerUserId: "local-owner",
        audience: "personal",
        allowedUserIds: [],
        provider: "claude",
        kind: "api-key",
        label: "work",
        email: null,
        accountUuid: null,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 100,
      },
      { kind: "api-key", apiKey: "sk-work" },
    );

    const name = `accounts/account-${account.id}.json`;
    expect(await secrets.get(name)).toBe(
      `${JSON.stringify({ kind: "api-key", apiKey: "sk-work" })}\n`,
    );
    expect(await store.readSecret(account)).toEqual({
      kind: "api-key",
      apiKey: "sk-work",
    });

    await store.writeSecret(account.id, { kind: "api-key", apiKey: "sk-next" });
    expect(await store.readSecret(account)).toEqual({
      kind: "api-key",
      apiKey: "sk-next",
    });

    expect(await store.remove(account.id)).toBe(true);
    expect(await secrets.list()).toEqual([]);
    await expect(store.readSecret(account)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      store.writeSecret(account.id, { kind: "api-key", apiKey: "sk-late" }),
    ).rejects.toThrow("no longer exists");
    expect(await secrets.list()).toEqual([]);
  });

  it("reads a secret left by the earlier file layout under the same name", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });
    cleanups.push(() => host.harness.lifecycle.dispose());
    const id = "11111111-1111-4111-8111-111111111111";

    await host.api.experimental_secrets.set(
      `accounts/account-${id}.json`,
      `${JSON.stringify({ kind: "api-key", apiKey: "sk-legacy" })}\n`,
    );
    await host.api.experimental_secrets.set(
      "accounts/hub-token-host-one.json",
      `${JSON.stringify({
        hostId: "host-one",
        value: "B".repeat(43),
        mintedAt: 5,
        lastUsedAt: null,
        previous: [],
      })}\n`,
    );

    const store = new AccountStore(
      host.api.storage.kv,
      host.api.experimental_secrets,
    );

    const tokens = new HubTokenStore(host.api.experimental_secrets);

    const legacy: Account = {
      id,
      ownerUserId: "local-owner",
      audience: "personal",
      allowedUserIds: [],
      provider: "claude",
      kind: "api-key",
      label: "Existing API key",
      email: null,
      accountUuid: null,
      subscriptionType: null,
      rateLimitTier: null,
      enabled: true,
      priority: 100,
      createdAt: 1,
      lastUsedAt: null,
      lastUsedHostId: null,
    };

    expect(await store.readSecret(legacy)).toEqual({
      kind: "api-key",
      apiKey: "sk-legacy",
    });
    expect(await tokens.authenticate("B".repeat(43))).toBe("host-one");
    expect(await tokens.forHost("host-one")).toBe("B".repeat(43));
  });

  it("validates actor-codex-pool run tokens strictly for codex with null sessionId", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });
    cleanups.push(() => host.harness.lifecycle.dispose());
    const tokens = new HubTokenStore(host.api.experimental_secrets);

    const pooled = await tokens.forRun({
      actorUserId: "local-owner",
      hostId: "host-one",
      provider: "codex",
      purpose: "actor-codex-pool",
      sessionId: null,
    });

    expect(await tokens.authenticateRun(pooled)).toMatchObject({
      actorUserId: "local-owner",
      hostId: "host-one",
      provider: "codex",
      purpose: "actor-codex-pool",
      sessionId: null,
    });

    await expect(
      tokens.forRun({
        actorUserId: "local-owner",
        hostId: "host-one",
        provider: "claude",
        purpose: "actor-codex-pool",
        sessionId: null,
      }),
    ).rejects.toThrow();

    await expect(
      tokens.forRun({
        actorUserId: "local-owner",
        hostId: "host-one",
        provider: "codex",
        purpose: "actor-codex-pool",
        sessionId: "thread-1",
      }),
    ).rejects.toThrow();

    await expect(
      tokens.forRun({
        actorUserId: "local-owner",
        hostId: "host-one",
        provider: "codex",
        sessionId: null,
      }),
    ).rejects.toThrow();
  });
});

describe("QuotaStore", () => {
  it("migrates an existing quota table to family observations", () => {
    const database = new Database(":memory:");
    const initial = QUOTA_MIGRATIONS[0];
    const familyMigration = QUOTA_MIGRATIONS[1];
    const windowMigration = QUOTA_MIGRATIONS[2];

    if (
      initial === undefined ||
      familyMigration === undefined ||
      windowMigration === undefined
    ) {
      throw new Error("Expected quota migrations.");
    }

    database.exec(initial);
    database
      .prepare(
        `INSERT INTO account_quota (
          account_id, seven_day_utilization, bucket_exhaustion_json
        ) VALUES (?, ?, ?)`,
      )
      .run(
        "11111111-1111-4111-8111-111111111111",
        0.5,
        '{"7d_oi":4102452000000}',
      );
    database.exec(familyMigration);
    database.exec(windowMigration);

    for (const migration of QUOTA_MIGRATIONS.slice(3)) database.exec(migration);
    const quotas = new QuotaStore(database);

    const migrated = quotas.get("11111111-1111-4111-8111-111111111111");
    expect(migrated.sevenDayUtilization).toBe(0.5);
    expect(migrated.limitWindows).toEqual([]);
    expect(migrated.extraUsage).toBeNull();
    expect(migrated.familyWeekly).toEqual({
      fable: null,
      sonnet: null,
      opus: null,
      haiku: null,
      other: null,
    });
    quotas.put({
      ...migrated,
      familyWeekly: {
        ...migrated.familyWeekly,
        fable: {
          utilization: 1,
          resetAt: 4_102_452_000_000,
          status: "rejected",
          observedAt: 10,
          source: "usage",
        },
      },
    });
    expect(
      quotas.get("11111111-1111-4111-8111-111111111111").familyWeekly.fable,
    ).toMatchObject({ utilization: 1, source: "usage" });
    quotas.put({
      ...migrated,
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 10_080,
          utilization: 0.48,
          resetAt: 4_102_452_000_000,
          status: "allowed",
          observedAt: 10,
          source: "usage",
        },
      ],
    });
    expect(
      quotas.get("11111111-1111-4111-8111-111111111111").limitWindows,
    ).toEqual([
      {
        slot: "primary",
        windowMinutes: 10_080,
        utilization: 0.48,
        resetAt: 4_102_452_000_000,
        status: "allowed",
        observedAt: 10,
        source: "usage",
      },
    ]);
    database.close();
  });
});

describe("AccountStore cache & pooled token TTL", () => {
  it("caches account reads in memory and refreshes on mutation", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });
    cleanups.push(() => host.harness.lifecycle.dispose());
    const getSpy = vi.spyOn(host.api.storage.kv, "get");

    const store = new AccountStore(
      host.api.storage.kv,
      host.api.experimental_secrets,
    );

    expect(await store.list()).toEqual([]);
    expect(await store.list()).toEqual([]);
    expect(getSpy).toHaveBeenCalledTimes(1);

    const added = await store.add(
      {
        provider: "codex",
        kind: "api-key",
        label: "Cached key",
        email: null,
        accountUuid: null,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 1,
      },
      { kind: "api-key", apiKey: "sk-cached" },
    );

    expect(store.revision).toBeGreaterThan(0);
    const listed = await store.list();
    expect(listed.map((account) => account.id)).toEqual([added.id]);
    expect(getSpy).toHaveBeenCalledTimes(1);

    listed[0]!.allowedUserIds.push("mutated-user");
    expect((await store.list())[0]!.allowedUserIds).toEqual([]);

    const sibling = new AccountStore(
      host.api.storage.kv,
      host.api.experimental_secrets,
    );

    expect((await sibling.list()).map((account) => account.id)).toEqual([
      added.id,
    ]);
    expect(sibling.revision).toBe(store.revision);

    const addedBySibling = await sibling.add(
      {
        provider: "codex",
        kind: "api-key",
        label: "Sibling key",
        email: null,
        accountUuid: null,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 2,
      },
      { kind: "api-key", apiKey: "sk-sibling" },
    );

    expect((await store.list()).map((account) => account.id)).toEqual([
      added.id,
      addedBySibling.id,
    ]);
    expect(store.revision).toBe(sibling.revision);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("quantizes actor-codex-pool tokens to 12h windows with 36h expiry", async () => {
    const host = createFakePluginHost({ pluginId: "account-pool" });
    cleanups.push(() => host.harness.lifecycle.dispose());
    const baseMs = Date.UTC(2026, 11, 25, 13, 5, 0);

    const tokens = new HubTokenStore(
      host.api.experimental_secrets,
      () => baseMs,
    );

    const laterSameWindowMs = Date.UTC(2026, 11, 25, 18, 45, 0);

    const tokensLater = new HubTokenStore(
      host.api.experimental_secrets,
      () => laterSameWindowMs,
    );

    const t1 = await tokens.forRun({
      actorUserId: "local-owner",
      hostId: "host-one",
      provider: "codex",
      purpose: "actor-codex-pool",
      sessionId: null,
    });

    const t2 = await tokensLater.forRun({
      actorUserId: "local-owner",
      hostId: "host-one",
      provider: "codex",
      purpose: "actor-codex-pool",
      sessionId: null,
    });

    const id1 = await tokens.authenticateRun(t1);
    const id2 = await tokensLater.authenticateRun(t2);
    expect(id1?.expiresAt).toBe(id2?.expiresAt);
    expect(id1!.expiresAt - baseMs).toBeGreaterThan(24 * 3600_000);
  });
});

describe("pruneTelemetryTables", () => {
  it("prunes rows older than maxAgeMs and enforces maxRows in bounded batches", () => {
    const db = new Database(":memory:");

    try {
      db.exec(TELEMETRY_MIGRATION);
      const nowMs = Date.UTC(2026, 11, 29, 8, 0, 0);
      const dayMs = 86_400_000;

      const insertMeasurement = db.prepare(
        "INSERT INTO pool_measurements (id, account, started, ended, metadata, result) VALUES (?, ?, ?, NULL, '{}', NULL)",
      );

      const insertQuota = db.prepare(
        "INSERT INTO pool_quota_observations (account, slot, at, minutes, reset, used) VALUES (?, ?, ?, NULL, NULL, 10)",
      );

      for (let i = 0; i < 3; i += 1) {
        insertMeasurement.run(`old-${i}`, "acct", nowMs - (8 + i) * dayMs);
        insertQuota.run("acct", `slot-old-${i}`, nowMs - (8 + i) * dayMs);
      }

      for (let i = 0; i < 5; i += 1) {
        insertMeasurement.run(`new-${i}`, "acct", nowMs - (5 - i) * 1_000);
        insertQuota.run("acct", `slot-new-${i}`, nowMs - (5 - i) * 1_000);
      }

      const first = pruneTelemetryTables(db, {
        nowMs,
        maxAgeMs: 7 * dayMs,
        maxRows: 3,
        batchSize: 2,
        maxBatchesPerRun: 1,
      });

      expect(first).toEqual({
        measurementsDeleted: 2,
        quotaObservationsDeleted: 2,
        hasMore: true,
      });

      const second = pruneTelemetryTables(db, {
        nowMs,
        maxAgeMs: 7 * dayMs,
        maxRows: 3,
        batchSize: 2,
        maxBatchesPerRun: 10,
      });

      expect(second).toEqual({
        measurementsDeleted: 3,
        quotaObservationsDeleted: 3,
        hasMore: false,
      });

      expect(
        db
          .prepare("SELECT id FROM pool_measurements ORDER BY started ASC")
          .all(),
      ).toEqual([{ id: "new-2" }, { id: "new-3" }, { id: "new-4" }]);
      expect(
        db
          .prepare("SELECT slot FROM pool_quota_observations ORDER BY at ASC")
          .all(),
      ).toEqual([
        { slot: "slot-new-2" },
        { slot: "slot-new-3" },
        { slot: "slot-new-4" },
      ]);

      expect(
        pruneTelemetryTables(db, {
          nowMs,
          maxAgeMs: 7 * dayMs,
          maxRows: 3,
          batchSize: 2,
          maxBatchesPerRun: 10,
        }),
      ).toEqual({
        measurementsDeleted: 0,
        quotaObservationsDeleted: 0,
        hasMore: false,
      });
    } finally {
      db.close();
    }
  });
});

import { cliCommand, defineCli } from "@omnyo/plugin-sdk";
import { housekeepingCliCommands } from "./housekeeping-cli.js";
import fs from "node:fs/promises";
import { scratchDirectory, revokedQuarantine } from "./managed-test-fixture.js";
import type { ManagedAllocation } from "./managed-contract.js";
import { afterEach, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@omnyo/plugin-sdk/testing";
import {
  createHousekeepingService,
  describeBlockedScratch,
  summarizeCleanup,
} from "./housekeeping-service.js";
import { createHousekeepingHost } from "./housekeeping-host.js";
import { NATIVE_HOUSEKEEPING_STAGES } from "./housekeeping/index.js";
import {
  defaultHousekeepingBudget,
  housekeepingHostContract,
  type HousekeepingStage,
} from "./housekeeping-contract.js";

const stubNativeStages = async (): Promise<HousekeepingStage[]> =>
  NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
    name,
    state: "complete" as const,
    reason: "skipped_not_due: test-stub",
    items: 0,
    bytes: 0,
  }));

const directories: string[] = [];

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

const releases: (() => void)[] = [];

const completions: Promise<void>[] = [];

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await Promise.all(completions.splice(0));
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));

  for (const directory of directories.splice(0)) {
    await fs.rm(directory, { recursive: true });
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

async function fixture(
  options: {
    tempBacklog?: boolean;
    loseTempReceipt?: boolean;
    slowCachePreview?: boolean;
    slowManaged?: boolean;
    machine?: boolean;
    managedFailures?: { hostId: string; message: string }[];
    allocations?: ManagedAllocation[];
    lostStartResponse?: boolean;
    gated?: boolean;
    legacyPrune?: boolean;
    lostPruneResponse?: boolean;
    reconcileWorktrees?: (
      hostId: string,
      mode: "preview" | "apply",
    ) => Promise<HousekeepingStage>;
    hostsList?: ReturnType<typeof makeHostResponse>[];
  } = {},
) {
  const directory = await scratchDirectory("housekeeping-service-fixture-");

  directories.push(directory);
  let clock = 1000;
  let release = () => {};

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  releases.push(release);

  if (!options.gated) release();
  let finished = () => {};

  const closed = new Promise<void>((resolve) => {
    finished = resolve;
  });

  let started = false;
  let unavailable = false;
  let recoveries = 0;
  let inspections = 0;
  const managedHosts: string[] = [];
  let loseResponse = options.lostStartResponse ?? false;
  const calls: string[] = [];

  const prune: {
    dryRun: boolean | undefined;
    maxItems: number | undefined;
    maxBytes: number | undefined;
  }[] = [];

  const native = createHousekeepingHost({
    dataDir: directory,
    now: () => clock,
    runNativeStages: stubNativeStages,
    retainWorker: () => {
      let done = () => {};

      const child = new Promise<void>((resolve) => {
        done = resolve;
      });

      completions.push(child);

      return {
        dispose() {
          done();
          finished();
        },
      };
    },
    recoverTemps: async ({ limit = 100 } = {}) => {
      recoveries++;
      await gate;

      if (options.loseTempReceipt)
        throw new Error("Receipt lost after recovery");

      return options.tempBacklog
        ? Array.from({ length: limit }, (_, i) => ({
            allocationId: String(i),
            pluginId: "fixture",
            origin: "host-worker" as const,
            tempDir: "/fixture",
            status: "removed" as const,
            reason: "fixture",
            sizeBytes: 1,
          }))
        : [];
    },
    inspectTemps: async () => {
      inspections++;

      return [];
    },
  });

  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      calls.push(call.method);

      if (unavailable) throw new Error("The host is temporarily unavailable.");

      switch (call.method) {
        case "housekeepingHostState":
          return native.state();
        case "housekeepingHostStart": {
          if (!started) {
            started = true;
            completions.push(closed);
          }

          const result = await native.start(
            housekeepingHostContract.housekeepingHostStart.input.parse(
              call.input,
            ),
          );

          if (loseResponse) {
            loseResponse = false;
            throw new Error("The launch response was lost.");
          }

          return result;
        }

        case "housekeepingHostRun":
          return native.run(
            housekeepingHostContract.housekeepingHostRun.input.parse(
              call.input,
            ),
          );
        case "housekeepingHostAdapterPreview":
          return native.adapterPreview(
            housekeepingHostContract.housekeepingHostAdapterPreview.input.parse(
              call.input,
            ),
          );
        case "housekeepingHostAdapterAdopt":
          return native.adapterAdopt(
            housekeepingHostContract.housekeepingHostAdapterAdopt.input.parse(
              call.input,
            ),
          );
        case "housekeepingHostAdapterRemove":
          return native.adapterRemove(
            housekeepingHostContract.housekeepingHostAdapterRemove.input.parse(
              call.input,
            ),
          );
        default:
          throw new Error(`Unexpected housekeeping host method ${call.method}`);
      }
    },
    sdk: {
      hosts: {
        list: async () =>
          options.hostsList ?? [
            makeHostResponse({ id: "host_test", status: "connected" }),
          ],
      },
      plugins: {
        experimental_pruneCache: async (input) => {
          prune.push({
            dryRun: input?.dryRun,
            maxItems: input?.maxItems,
            maxBytes: input?.maxBytes,
          });

          if (input?.dryRun && options.slowCachePreview) clock += 60_000;

          if (!input?.dryRun && options.lostPruneResponse)
            throw new Error("The prune response was lost.");

          return {
            dryRun: input?.dryRun ?? false,
            removed: [],
            bytes: 0,
            ...(!options.legacyPrune
              ? {
                  budget: {
                    maxItems: input?.maxItems ?? null,
                    maxBytes: input?.maxBytes ?? null,
                  },
                }
              : {}),
          };
        },
      },
    },
  });

  hosts.push(host);

  const settings = {
    mode: "review",
    expiryEnabledAt: null,
    excludedThreads: ["thr_keep"],
  };

  await host.api.storage.kv.set("managed-cleanup.policy.v1", settings);

  const reconcileManaged = async (hostId: string) => {
    managedHosts.push(hostId);

    if (options.slowManaged) clock += 20_000;

    return {
      failures: options.managedFailures ?? [],
      allocations: options.allocations ?? [],
      ...(options.machine
        ? {
            policy: {
              revision: 1,
              mode: "owner-approved" as const,
              automaticExpiry: true,
              expiryEnabledAt: 1,
              quarantineBudgetBytes: 4096,
              budgetScope: "machine" as const,
            },
          }
        : {}),
    };
  };

  let service = createHousekeepingService(host.api, {
    now: () => clock,
    reconcileManaged,
    reconcileWorktrees: options.reconcileWorktrees,
  });

  return {
    dataDir: directory,
    native,
    host,
    calls,
    prune,
    closed,
    release,
    settings,
    get service() {
      return service;
    },
    managedHosts,
    counts: () => ({ recoveries, inspections, managed: managedHosts.length }),
    unavailable: (value: boolean) => {
      unavailable = value;
    },
    advance: () => {
      clock += 2 * 60 * 60_000;
    },
    restart: async () => {
      const replacement = await host.harness.reload((api) => {
        service = createHousekeepingService(api, {
          now: () => clock,
          reconcileManaged,
          reconcileWorktrees: options.reconcileWorktrees,
        });
      });

      hosts.splice(hosts.indexOf(host), 1, replacement);

      return replacement;
    },
  };
}

it("status has no adapter defaults, performs no cleanup, and preserves managed settings", async () => {
  const f = await fixture();
  expect(await f.service.status()).toMatchObject({
    hosts: [
      {
        hostId: "host_test",
        registration: null,
        currentRun: null,
        lastRun: null,
        nextRunAt: null,
      },
    ],
    failures: [],
  });
  expect(f.counts()).toEqual({ recoveries: 0, inspections: 0, managed: 0 });
  expect(f.prune).toEqual([]);
  expect(await f.host.api.storage.kv.get("managed-cleanup.policy.v1")).toEqual(
    f.settings,
  );
  const signals = f.host.harness.realtimeSignals.length;
  await f.service.status();
  expect(f.host.harness.realtimeSignals.length).toBe(signals);
});

it("coalesces simultaneous starts and recovers a lost response with the original UUID", async () => {
  const f = await fixture({ gated: true, lostStartResponse: true });

  const input = {
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  };

  const [first, second] = await Promise.all([
    f.service.run(input),
    f.service.run(input),
  ]);

  expect(first.currentRun?.id).toBe(second.currentRun?.id);
  expect(
    f.calls.filter((name) => name === "housekeepingHostStart"),
  ).toHaveLength(1);
  expect(first.currentRun?.reason).toContain("uncertain");
  expect((await f.service.status()).hosts[0]?.currentRun?.id).toBe(
    first.currentRun?.id,
  );
  f.release();
  await f.closed;
  await f.service.reconcile();
  const result = await f.service.status();
  expect(result.hosts[0]).toMatchObject({
    currentRun: null,
    lastRun: {
      id: first.currentRun?.id,
      state: "completed",
      stages: [
        { name: "process-private-temp" },
        ...NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
          name,
          state: "complete",
        })),
        { name: "unused-plugin-artifacts", state: "complete" },
        { name: "managed-scratch", state: "complete" },
      ],
    },
  });
  expect(f.counts()).toEqual({ recoveries: 1, inspections: 0, managed: 1 });
  expect(f.prune).toEqual([
    { dryRun: true, maxItems: 100, maxBytes: 10 * 1024 ** 3 },
    { dryRun: false, maxItems: 100, maxBytes: 10 * 1024 ** 3 },
  ]);
  expect(await f.host.api.storage.kv.get("managed-cleanup.policy.v1")).toEqual(
    f.settings,
  );
});

it("reports revoked quarantine without a hold and counts only local logical sizes", async () => {
  const f = await fixture({
    allocations: [
      revokedQuarantine(),
      { ...revokedQuarantine(), hostId: "host_peer" },
    ],
  });

  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  await f.closed;
  await f.service.reconcile();
  const run = (await f.service.status()).hosts[0]?.lastRun;
  const stage = run?.stages.find((entry) => entry.name === "managed-scratch");
  expect(stage).toMatchObject({
    state: "held",
    bytes: null,
    reason: expect.stringContaining("150 recorded logical bytes"),
  });
});

it("reports an incomplete global managed inventory as held without leaking host details", async () => {
  const f = await fixture({
    managedFailures: [
      { hostId: "host_test", message: "inventory-unavailable" },
      { hostId: "host_peer", message: "Private host details" },
    ],
  });

  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  await f.closed;
  await f.service.reconcile();
  const run = (await f.service.status()).hosts[0]?.lastRun;
  expect(run?.state).toBe("held");
  const stage = run?.stages.find((entry) => entry.name === "managed-scratch");
  expect(stage).toMatchObject({
    state: "held",
    items: null,
    bytes: null,
    reason: expect.stringContaining("2 failures"),
  });
  expect(JSON.stringify(stage)).not.toContain("Private host details");
});

it("preview never removes or registers external policy and uses the supported bounded prune path", async () => {
  const f = await fixture();

  const started = await f.service.preview({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });

  await f.closed;
  await f.host.harness.experimental_emitHostSignal("host_test", "changed", {
    runId: started.currentRun!.id,
  });
  const status = await f.service.status();
  expect(status.hosts[0]).toMatchObject({
    currentRun: null,
    nextRunAt: null,
    lastRun: {
      mode: "preview",
      stages: [
        { name: "process-private-temp" },
        ...NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
          name,
          state: "complete",
        })),
        { name: "unused-plugin-artifacts", state: "complete" },
        { name: "managed-scratch", state: "deferred" },
      ],
    },
  });
  expect(f.counts()).toEqual({ recoveries: 0, inspections: 1, managed: 0 });
  expect(f.prune).toEqual([
    { dryRun: true, maxItems: 100, maxBytes: 10 * 1024 ** 3 },
  ]);
});

it("restart reconciles a completed original host run without dispatching another run", async () => {
  const f = await fixture({ lostStartResponse: true });

  const started = await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });

  await f.closed;
  await f.restart();
  await f.service.reconcile();
  const status = await f.service.status();
  expect(status.hosts[0]?.lastRun?.id).toBe(started.currentRun?.id);
  expect(status.hosts[0]?.currentRun).toBeNull();
  expect(
    f.calls.filter((name) => name === "housekeepingHostStart"),
  ).toHaveLength(1);
  expect(f.counts().recoveries).toBe(1);
  expect(f.prune).toHaveLength(2);
});

it("the installed server routes CLI and typed RPC through the same coordinator runner", async () => {
  const f = await fixture({ gated: true });
  const { default: storagePlugin } = await import("./server.js");
  storagePlugin(f.host.api);

  const rejected = await f.host.harness.runCli([
    "housekeeping",
    "run",
    "--machine",
    "host_test",
  ]);

  expect(rejected.exitCode).toBe(1);
  expect(f.counts().recoveries).toBe(0);
  await expect(
    f.host.harness.callRpc("housekeepingRun", {
      hostId: "host_test",
      executable: "/arbitrary-command",
      path: "/arbitrary-deletion",
    }),
  ).rejects.toThrow();

  const preview = await f.host.harness.runCli([
    "housekeeping",
    "preview",
    "--machine",
    "host_test",
  ]);

  expect(preview.exitCode).toBe(0);
  const started = JSON.parse(preview.stdout ?? "null");
  const status = await f.host.harness.callRpc("housekeepingStatus", null);
  expect(status).toMatchObject({
    hosts: [{ currentRun: { id: started.currentRun.id, mode: "preview" } }],
  });
  await f.closed;
  await f.host.harness.experimental_emitHostSignal("host_test", "changed", {
    runId: started.currentRun.id,
  });
  const terminal = await f.host.harness.callRpc("housekeepingStatus", null);
  expect(terminal).toMatchObject({
    hosts: [
      {
        currentRun: null,
        lastRun: { id: started.currentRun.id, mode: "preview" },
      },
    ],
  });
  expect(
    f.calls.filter((name) => name === "housekeepingHostStart"),
  ).toHaveLength(1);
  expect(f.counts()).toEqual({ recoveries: 0, inspections: 1, managed: 0 });
  expect(f.prune.every((call) => call.dryRun)).toBe(true);
});

it("an older coordinator that drops budget arguments is held before any plugin cache apply", async () => {
  const f = await fixture({ legacyPrune: true });
  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  await f.closed;
  await f.service.reconcile();
  const status = await f.service.status();
  expect(status.hosts[0]?.lastRun).toMatchObject({
    state: "held",
    stages: expect.arrayContaining([
      {
        name: "unused-plugin-artifacts",
        state: "held",
        reason: "Coordinator update required for bounded plugin cache cleanup.",
        items: 0,
        bytes: 0,
      },
    ]),
  });
  expect(f.prune).toEqual([
    { dryRun: true, maxItems: 100, maxBytes: 10 * 1024 ** 3 },
  ]);
});

it("an ambiguous coordinator prune retains its reservation through restart and never applies again", async () => {
  const f = await fixture({ lostPruneResponse: true });
  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  await f.closed;
  await f.service.reconcile();
  const first = await f.service.status();
  expect(first.hosts[0]?.currentRun).toMatchObject({
    state: "held",
    reserved: { items: 100, bytes: 10 * 1024 ** 3 },
  });
  await f.restart();
  const restarted = await f.service.status();
  expect(restarted.hosts[0]?.currentRun?.id).toBe(
    first.hosts[0]?.currentRun?.id,
  );
  expect(restarted.hosts[0]?.currentRun?.reserved).toEqual({
    items: 100,
    bytes: 10 * 1024 ** 3,
  });
  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  expect(f.prune.filter((call) => !call.dryRun)).toHaveLength(1);
  expect(f.counts().managed).toBe(1);
});

it("discovers a connected persistent host with an empty registry and runs only built-in maintenance once", async () => {
  const f = await fixture();
  expect(
    await f.host.api.storage.kv.get("housekeeping.hosts.v1"),
  ).toBeUndefined();
  await f.service.reconcile();
  await f.closed;
  await f.service.reconcile();
  const result = await f.service.status();
  expect(result.hosts[0]).toMatchObject({
    registration: null,
    currentRun: null,
    lastRun: {
      mode: "apply",
      state: "completed",
      stages: [
        { name: "process-private-temp", state: "complete" },
        ...NATIVE_HOUSEKEEPING_STAGES.map((name) => ({
          name,
          state: "complete",
        })),
        { name: "unused-plugin-artifacts", state: "complete" },
        { name: "managed-scratch", state: "complete" },
      ],
    },
  });
  expect(f.counts()).toEqual({ recoveries: 1, inspections: 0, managed: 1 });
  expect(f.calls).not.toContain("housekeepingHostAdapterPreview");
  expect(f.calls).not.toContain("housekeepingHostAdapterAdopt");
  expect(await f.host.api.storage.kv.get("managed-cleanup.policy.v1")).toEqual(
    f.settings,
  );
  await f.service.reconcile();
  expect(
    f.calls.filter((method) => method === "housekeepingHostStart"),
  ).toHaveLength(1);
});

it("limits reconnect discovery and managed cleanup to the requested machine", async () => {
  const f = await fixture({
    hostsList: [
      makeHostResponse({ id: "host_a", status: "connected" }),
      makeHostResponse({ id: "host_b", status: "connected" }),
    ],
  });

  await f.service.reconcile("host_b");
  await f.closed;
  await f.service.reconcile("host_b");

  expect(f.managedHosts).toEqual(["host_b"]);
  expect(
    f.calls.filter((method) => method === "housekeepingHostStart"),
  ).toHaveLength(1);
});

it("records a scheduled host failure durably and preserves the exact unknown run until reconnect", async () => {
  const f = await fixture({ gated: true });

  const started = await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });

  f.unavailable(true);
  await f.service.reconcile();
  const pending = await f.service.status();
  expect(pending.hosts[0]?.currentRun?.id).toBe(started.currentRun?.id);
  expect(pending.failures).toMatchObject([
    { hostId: "host_test", message: expect.stringContaining("without replay") },
  ]);
  await f.restart();
  expect((await f.service.status()).failures).toHaveLength(1);
  expect(
    f.calls.filter((method) => method === "housekeepingHostStart"),
  ).toHaveLength(1);
  f.release();
  await f.closed;
  f.unavailable(false);
  await f.service.reconcile();
  const recovered = await f.service.status();
  expect(recovered.hosts[0]?.lastRun?.id).toBe(started.currentRun?.id);
  expect(recovered.failures).toEqual([]);
});

it("admits plugin cleanup when process-temp recovery fills every offered item", async () => {
  const f = await fixture({ tempBacklog: true });
  await f.service.run({
    hostId: "host_test",
    budget: { maxItems: 100, maxBytes: 100, budgetSeconds: 60 },
  });
  await f.closed;
  await f.service.reconcile();
  const run = (await f.service.status()).hosts[0]?.lastRun;
  expect(run?.stages).toContainEqual(
    expect.objectContaining({
      name: "unused-plugin-artifacts",
      state: "complete",
    }),
  );
  expect(f.prune).toContainEqual({ dryRun: false, maxItems: 50, maxBytes: 50 });
  expect(run?.stages[0]?.items).toBe(50);
});

it("keeps an uncertain temp allowance charged across coordinator restart", async () => {
  const f = await fixture({ loseTempReceipt: true });
  await f.service.run({
    hostId: "host_test",
    budget: { maxItems: 9, maxBytes: 11, budgetSeconds: 60 },
  });
  await f.closed;
  await f.restart();
  await f.service.reconcile();
  const receipt = (await f.service.status()).hosts[0]?.lastRun;
  expect(receipt?.stages[0]).toMatchObject({
    state: "held",
    items: null,
    bytes: null,
  });
  expect(f.prune).toContainEqual({ dryRun: false, maxItems: 4, maxBytes: 5 });
  expect(f.counts().recoveries).toBe(1);
});

it("defers cache apply when the dry run uses the remaining admission window", async () => {
  const f = await fixture({ slowCachePreview: true });
  await f.service.run({
    hostId: "host_test",
    budget: { maxItems: 9, maxBytes: 11, budgetSeconds: 60 },
  });
  await f.closed;
  await f.service.reconcile();
  const receipt = (await f.service.status()).hosts[0]?.lastRun;
  expect(
    receipt?.stages.find((entry) => entry.name === "unused-plugin-artifacts"),
  ).toMatchObject({ state: "deferred" });
  expect(receipt?.reserved).toEqual({ items: 0, bytes: 0 });
  expect(f.prune.map((call) => call.dryRun)).toEqual([true]);
});

it("admits cache cleanup before independent scratch reconciliation can consume a short run window", async () => {
  const f = await fixture({ slowManaged: true });
  await f.service.run({
    hostId: "host_test",
    budget: { maxItems: 10, maxBytes: 10, budgetSeconds: 5 },
  });
  await f.closed;
  await f.service.reconcile();
  const receipt = (await f.service.status()).hosts[0]?.lastRun;
  expect(receipt?.stages).toContainEqual(
    expect.objectContaining({
      name: "unused-plugin-artifacts",
      state: "complete",
    }),
  );
  expect(f.counts().managed).toBe(1);
});

it("isolates offline peers and counts each terminal apply once", async () => {
  const f = await fixture({
    machine: true,
    managedFailures: [{ hostId: "host_offline", message: "offline" }],
  });

  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  await f.closed;
  await f.service.reconcile();
  const run = (await f.service.status()).hosts[0]!.lastRun!;
  expect(run.stages.find((s) => s.name === "managed-scratch")?.state).toBe(
    "complete",
  );
  const first = (await f.service.health())[0]!;
  expect(first.runId).toBe(run.id);
  expect(first.issues).toEqual([]);

  const deferred = summarizeCleanup("host_test", {
    ...run,
    id: "adapter-deferred",
    registrationRevision: 1,
    stages: [
      {
        name: "local-policy",
        state: "deferred",
        reason: "Time limit",
        items: 0,
        bytes: 0,
      },
    ],
  });

  expect(deferred?.issues).toEqual([
    { name: "local-policy", reason: "Time limit", runs: 1 },
  ]);

  const blocked = {
    ...run,
    id: "second",
    stages: [
      {
        name: "worktrees",
        state: "held" as const,
        reason: "busy",
        items: 0,
        bytes: null,
      },
    ],
  };

  const second = summarizeCleanup("host_test", blocked, first)!;
  expect(second.issues[0]?.runs).toBe(1);
  expect(summarizeCleanup("host_test", blocked, second)).toBe(second);
  expect(
    summarizeCleanup(
      "host_test",
      { ...blocked, id: "preview", mode: "preview" },
      second,
    ),
  ).toBe(second);

  const third = summarizeCleanup(
    "host_test",
    { ...blocked, id: "third" },
    second,
  )!;

  expect(third.issues[0]?.runs).toBe(2);
  expect(third.unmeasured).toBe(true);
  expect(third.lastRemovalAt).toBe(first.lastRemovalAt);
  expect(
    summarizeCleanup("host_test", { ...run, id: "recovered" }, third)?.issues,
  ).toEqual([]);
});

it("excludes vanished payloads from the recorded size of blocked scratch", () => {
  const message = describeBlockedScratch([
    { hold: { code: "path-missing" }, snapshot: { logicalBytes: 100000 } },
    { hold: { code: "path-missing" }, snapshot: { logicalBytes: 200000 } },
    { hold: { code: "coordinator-hold" }, snapshot: { logicalBytes: 180 } },
  ]);

  expect(message).toContain("3 approved allocations held");
  expect(message).toContain(
    "2 missing paths excluded from 180 recorded logical bytes",
  );
  expect(describeBlockedScratch([])).toBe("");
});

it("reads saved cleanup health via the CLI without probing any machine or starting cleanup", async () => {
  const f = await fixture();
  f.host.api.cli.register(
    defineCli({
      name: "storage",
      summary: "Storage",
      root: cliCommand({
        summary: "Help",
        run: ({ help }) => ({ exitCode: 0, stdout: help }),
      }),
      commands: housekeepingCliCommands(f.service),
    }),
  );

  const args = ["housekeeping", "health"];
  const result = await f.host.harness.runCli(args);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout ?? "")).toEqual([]);
  expect((await f.host.harness.runCli([...args, "--yes"])).exitCode).toBe(1);
  expect(f.calls).toEqual([]);
  expect(f.counts()).toEqual({ recoveries: 0, inspections: 0, managed: 0 });
});

it("status is strictly read-only, skips offline/ephemeral hosts, preserves currentRun, and surfaces real error messages", async () => {
  const f = await fixture({
    gated: true,
    hostsList: [
      makeHostResponse({
        id: "host_test",
        status: "connected",
        type: "persistent",
      }),
      makeHostResponse({
        id: "host_offline",
        status: "disconnected",
        type: "persistent",
      }),
      makeHostResponse({
        id: "host_ephemeral",
        status: "connected",
        type: "ephemeral",
      }),
    ],
  });

  const started = await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });

  const storedBefore = await f.host.api.storage.kv.get("housekeeping.hosts.v1");

  const failuresBefore = await f.host.api.storage.kv.get(
    "housekeeping.failures.v1",
  );

  const callsBefore = f.calls.length;

  f.unavailable(true);
  const status = await f.service.status();

  expect(f.calls.slice(callsBefore)).toEqual(["housekeepingHostState"]);
  expect(status.hosts.map((h) => h.hostId)).toEqual(["host_test"]);
  expect(status.failures).toMatchObject([
    {
      hostId: "host_test",
      message: expect.stringContaining("temporarily unavailable"),
    },
  ]);
  expect(status.hosts[0]?.currentRun?.id).toBe(started.currentRun?.id);
  expect(status.hosts[0]?.currentRun?.state).toBe("planned");
  expect(await f.host.api.storage.kv.get("housekeeping.hosts.v1")).toEqual(
    storedBefore,
  );
  expect(await f.host.api.storage.kv.get("housekeeping.failures.v1")).toEqual(
    failuresBefore,
  );

  f.release();
  await f.closed;
  f.unavailable(false);
});

it("routes housekeeping worktree reconciliation through the native TS callback", async () => {
  const calls: { hostId: string; mode: "preview" | "apply" }[] = [];

  const f = await fixture({
    reconcileWorktrees: async (hostId, mode) => {
      calls.push({ hostId, mode });

      return {
        name: "worktrees",
        state: "complete",
        reason: "skipped_not_due: native-ts-scan-clean",
        items: 0,
        bytes: 0,
      };
    },
  });

  await f.service.run({
    hostId: "host_test",
    budget: { ...defaultHousekeepingBudget },
  });
  await f.closed;
  await f.service.reconcile();
  const status = await f.service.status();

  expect(calls).toEqual([{ hostId: "host_test", mode: "apply" }]);
  expect(status.hosts[0]?.lastRun?.state).toBe("completed");
  expect(status.hosts[0]?.lastRun?.stages).toContainEqual({
    name: "worktrees",
    state: "complete",
    reason: "skipped_not_due: native-ts-scan-clean",
    items: 0,
    bytes: 0,
  });
});

it("recovers a dangling running worktrees coordinator stage to held without replaying it", async () => {
  let worktreeCalls = 0;

  const f = await fixture({
    reconcileWorktrees: async () => {
      worktreeCalls++;

      return {
        name: "worktrees",
        state: "complete",
        reason: null,
        items: 0,
        bytes: 0,
      };
    },
  });

  const runId = "11111111-1111-4111-8111-111111111111";

  const danglingRun = {
    id: runId,
    mode: "apply" as const,
    state: "completed" as const,
    startedAt: 1000,
    finishedAt: null,
    registrationRevision: null,
    bindingsDigest: null,
    budget: { ...defaultHousekeepingBudget },
    reserved: { items: 0, bytes: 0 },
    stages: [
      {
        name: "process-private-temp",
        state: "complete" as const,
        reason: null,
        items: 0,
        bytes: 0,
      },
      {
        name: "unused-plugin-artifacts",
        state: "complete" as const,
        reason: null,
        items: 0,
        bytes: 0,
      },
      {
        name: "managed-scratch",
        state: "complete" as const,
        reason: null,
        items: 0,
        bytes: 0,
      },
      {
        name: "worktrees",
        state: "running" as const,
        reason: null,
        items: 0,
        bytes: 0,
      },
    ],
    reason: null,
  };

  await f.host.api.storage.kv.set("housekeeping.hosts.v1", [
    {
      hostId: "host_test",
      registration: null,
      currentRun: danglingRun,
      lastRun: null,
      nextRunAt: 1000,
    },
  ]);

  await fs.mkdir(`${f.dataDir}/housekeeping-v1`, { recursive: true });
  await fs.writeFile(
    `${f.dataDir}/housekeeping-v1/run-${runId}.json`,
    JSON.stringify({
      ...danglingRun,
      stages: [danglingRun.stages[0]!],
    }),
  );

  await f.service.reconcile();
  const status = await f.service.status();
  expect(worktreeCalls).toBe(0);
  expect(status.hosts[0]?.lastRun?.state).toBe("held");
  expect(
    status.hosts[0]?.lastRun?.stages.find((s) => s.name === "worktrees"),
  ).toMatchObject({
    name: "worktrees",
    state: "held",
    reason: "The previous coordinator stopped before its receipt.",
  });
});

it("clears a stale unknown currentRun when the host reports it unknown instead of retrying forever", async () => {
  const f = await fixture();

  const staleRun = {
    id: "00000000-0000-4000-8000-000000000001",
    mode: "apply" as const,
    state: "held" as const,
    startedAt: 500,
    finishedAt: null,
    registrationRevision: null,
    bindingsDigest: null,
    budget: { ...defaultHousekeepingBudget },
    reserved: { items: 0, bytes: 0 },
    stages: [],
    reason: "lost",
  };

  await f.host.api.storage.kv.set("housekeeping.hosts.v1", [
    {
      hostId: "host_test",
      registration: null,
      currentRun: staleRun,
      lastRun: null,
      nextRunAt: Date.now() + 60_000,
    },
  ]);

  await f.service.reconcile();
  const status = await f.service.status();
  expect(status.hosts[0]?.currentRun).toBeNull();
  expect(status.failures).toEqual([]);

  const runCallsBefore = f.calls.filter(
    (name) => name === "housekeepingHostRun",
  ).length;

  await f.service.reconcile();

  const runCallsAfter = f.calls.filter(
    (name) => name === "housekeepingHostRun",
  ).length;

  expect(runCallsAfter).toBe(runCallsBefore);
});

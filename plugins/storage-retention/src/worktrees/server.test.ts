import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { makeSystemConfig } from "../../../../apps/app/src/test/fixtures/system-config.js";
import plugin from "../server.js";
import { INITIAL_SCAN_DELAY_MS, registerWorktrees } from "./server.js";

it("imports the standalone worktree history once without approving cleanup", async () => {
  const { api, harness } = createFakePluginHost({
    pluginId: "omnyo--storage-retention",
    experimental_hostEntry: true,
  });

  plugin(api);

  const item = {
    projectId: "proj_fixture",
    projectName: "Fixture",
    repo: "/fixture/repo",
    kind: "branch",
    target: "merged",
    head: "ab".repeat(20),
    base: "main",
    estimatedBytes: null,
  };

  const previous = {
    snapshot: {
      id: "imported-scan",
      scannedAt: "2026-11-23T12:00:00Z",
      durationMs: 150,
      entries: [],
      issues: [],
      items: [item],
    },
    lastError: "Previous scan error",
    lastCleanup: {
      finishedAt: "2026-11-23T12:01:00Z",
      removed: [{ ...item, freedBytes: null }],
      skipped: [],
    },
  };

  try {
    await expect(
      harness.behavior.callRpc("importWorktreeHistory", previous),
    ).resolves.toEqual({ snapshot: true, receipt: true });
    await expect(
      harness.behavior.callRpc("savedScan", null),
    ).resolves.toMatchObject({
      ...previous,
      snapshot: { ...previous.snapshot, items: [] },
    });
    await expect(
      harness.behavior.callRpc("cleanSaved", {
        snapshotId: previous.snapshot.id,
      }),
    ).rejects.toThrow("No safe items remain");
    await expect(
      harness.behavior.callRpc("importWorktreeHistory", {
        ...previous,
        lastCleanup: {
          ...previous.lastCleanup,
          finishedAt: "2025-01-01T00:00:00Z",
        },
      }),
    ).resolves.toEqual({ snapshot: false, receipt: false });
    expect(
      api.storage.database().prepare("SELECT imported FROM saved_scan").get(),
    ).toEqual({
      imported: 1,
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("delays initial-scan by 45s and aborts cleanly on dispose without scanning", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let inventoryCalls = 0;

  const { api, harness } = createFakePluginHost({
    pluginId: "omnyo--storage-retention",
    experimental_hostEntry: true,
    sdk: {
      system: {
        config: async () => makeSystemConfig({ primaryHostId: "host_fixture" }),
      },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
    },
    experimental_callHostRpc: () => {
      inventoryCalls += 1;

      return { entries: [], issues: [], scannedAt: "2026-12-28T00:00:00Z" };
    },
  });

  api.storage
    .database()
    .exec(
      "CREATE TABLE IF NOT EXISTS saved_scan (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, imported INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS git_retention (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);",
    );

  registerWorktrees(api, () => {});

  try {
    const running = harness.behavior.runService("initial-scan");
    await vi.advanceTimersByTimeAsync(INITIAL_SCAN_DELAY_MS - 1);
    expect(inventoryCalls).toBe(0);

    await harness.lifecycle.dispose();
    await running.done;
    expect(inventoryCalls).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("supports overriding initialScanDelayMs for immediate test runs", async () => {
  let inventoryCalls = 0;

  const { api, harness } = createFakePluginHost({
    pluginId: "omnyo--storage-retention",
    experimental_hostEntry: true,
    sdk: {
      system: {
        config: async () => makeSystemConfig({ primaryHostId: "host_fixture" }),
      },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
    },
    experimental_callHostRpc: () => {
      inventoryCalls += 1;

      return { entries: [], issues: [], scannedAt: "2026-12-28T00:00:00Z" };
    },
  });

  api.storage
    .database()
    .exec(
      "CREATE TABLE IF NOT EXISTS saved_scan (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, imported INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS git_retention (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);",
    );

  registerWorktrees(api, () => {}, { initialScanDelayMs: 0 });

  try {
    await harness.behavior.runService("initial-scan").done;
    expect(inventoryCalls).toBe(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("aligns nextScanAt to minute 49 of the staggered 3-hour scan schedule", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });

  try {
    vi.setSystemTime(new Date("2026-12-28T10:15:00.000Z"));

    const { api, harness } = createFakePluginHost({
      pluginId: "omnyo--storage-retention",
      experimental_hostEntry: true,
    });

    api.storage
      .database()
      .exec(
        "CREATE TABLE IF NOT EXISTS saved_scan (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, imported INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS git_retention (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);",
      );

    registerWorktrees(api, () => {});

    try {
      const state = (await harness.behavior.callRpc("savedScan", null)) as {
        nextScanAt: string;
      };

      const next = new Date(state.nextScanAt);
      expect(next.getMinutes()).toBe(49);
      expect(next.getSeconds()).toBe(0);
      expect(next.getTime()).toBeGreaterThan(Date.now());
    } finally {
      await harness.lifecycle.dispose();
    }
  } finally {
    vi.useRealTimers();
  }
});

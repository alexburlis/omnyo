// @vitest-environment jsdom

import {
  beginPluginFrontendDiscoveryPass,
  finishPluginFrontendDiscoveryPass,
  getPluginFrontendDiscoverySnapshot,
  markPluginFrontendBootStarted,
  resetPluginFrontendBootStateForTest,
  settlePluginFrontendDiscoveryPlugin,
} from "./plugin-frontend-boot-state";
import { createBootReads, installBootReads } from "./boot-reads";
import { markEnabledPluginListStale } from "@/hooks/cache-owners/plugin-cache-owner";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { definePluginApp } from "./plugin-app-definition";
import {
  createPluginFrontendReconcileState,
  createPluginStartupRecovery,
  fetchFrontendCandidates,
  reconcilePluginFrontends,
  type PluginFrontendReconcileDeps,
} from "./plugin-frontend";

const bundle = {
  jsUrl: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
  cssUrl: null,
  jsBytes: 100,
  hash: "0123456789abcdef",
  sdkMajor: 0,
  sdkVersion: "0.1.0",
  compatible: true,
};

const running = makeInstalledPlugin({
  id: "omnyo--account-usage",
  app: { hasApp: true, bundle },
});

const starting = {
  ...running,
  status: "starting" as const,
  statusDetail: null,
  app: { hasApp: true, bundle: null },
};

function makeHarness() {
  let listed: unknown[] = [running];

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ plugins: listed })),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } },
  });

  const state = createPluginFrontendReconcileState();

  const deps = {
    fetchCandidates: () => fetchFrontendCandidates(queryClient),
    discovery: {
      beginPass: beginPluginFrontendDiscoveryPass,
      settlePlugin: settlePluginFrontendDiscoveryPlugin,
      finishPass: finishPluginFrontendDiscoveryPass,
    },
    importModule: vi.fn(async () => ({ default: definePluginApp(() => {}) })),
    applyCss: () => {},
    retainCss: () => () => {},
    resetCrashedSlots: () => {},
    setRegistrations: vi.fn(),
    removeRegistrations: vi.fn(),
    beginSlotBatch: () => () => {},
    warn: () => {},
    routePluginId: () => null,
  } satisfies PluginFrontendReconcileDeps;

  return {
    state,
    deps,
    list: (plugins: unknown[]) => {
      listed = plugins;
    },
    reconcile: async () => {
      await markEnabledPluginListStale({ queryClient });
      await reconcilePluginFrontends(state, deps);
    },
  };
}

afterEach(() => {
  resetPluginFrontendBootStateForTest();
  vi.useRealTimers();
  installBootReads(null);
  vi.unstubAllGlobals();
});

describe("plugin frontends across a server restart", () => {
  it("does not replay a partial page boot when checking again for Chat Topics", async () => {
    const harness = makeHarness();
    vi.useFakeTimers();
    const chat = { ...running, id: "chat-topics" };
    harness.list([chat]);
    installBootReads(
      createBootReads({
        origin: window.location.origin,
        page: {
          startedAt: Date.now(),
          settled: true,
          outcome: Promise.resolve({
            kind: "ok",
            receivedAt: Date.now(),
            response: {
              version: 1,
              serverIdentity: "a".repeat(64),
              parts: {
                plugins: {
                  status: 200,
                  body: { plugins: [{ ...starting, id: chat.id }] },
                },
              },
            },
          }),
        },
        requestBoot: vi.fn(),
      }),
    );

    const recovery = createPluginStartupRecovery(() => void check());

    async function check() {
      await harness.reconcile();
      recovery.afterPass(
        getPluginFrontendDiscoverySnapshot().startingPluginIds.size > 0,
      );
    }

    await check();
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.deps.importModule).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(harness.state.activeGenerations.has(chat.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("finishes discovery from a slow initial inventory without a second request", async () => {
    vi.useFakeTimers();
    markPluginFrontendBootStarted();
    const harness = makeHarness();
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(
            () => resolve(Response.json({ plugins: [running] })),
            11_200,
          );
        }),
    );

    const discovery = harness.reconcile();
    await Promise.all([discovery, vi.advanceTimersByTimeAsync(11_200)]);

    expect(fetch).toHaveBeenCalledOnce();
    expect(getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(true);
    expect(harness.state.activeGenerations.has(running.id)).toBe(true);
  });

  it.each([
    { initial: true, seconds: 15 },
    { initial: false, seconds: 10 },
  ])(
    "bounds a stalled inventory at $seconds seconds (initial=$initial)",
    async ({ initial, seconds }) => {
      vi.useFakeTimers();
      const harness = makeHarness();

      markPluginFrontendBootStarted();

      if (!initial) await harness.reconcile();
      vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>(() => {}));

      await Promise.all([
        expect(harness.reconcile()).rejects.toMatchObject({
          code: "timeout",
          message: `Plugin inventory timed out after ${seconds} seconds.`,
        }),
        vi.advanceTimersByTimeAsync(seconds * 1_000),
      ]);
      expect(getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(
        !initial,
      );
    },
  );

  it("keeps discovery pending across a failed inventory refresh", async () => {
    const harness = makeHarness();
    harness.list([starting]);
    await harness.reconcile();

    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    await expect(harness.reconcile()).rejects.toThrow();
    expect(getPluginFrontendDiscoverySnapshot().startingPluginIds).toContain(
      starting.id,
    );

    harness.list([running]);
    await harness.reconcile();
    expect(getPluginFrontendDiscoverySnapshot().startingPluginIds.size).toBe(0);
  });

  it("cancels retries when a notification wins or the page closes", () => {
    vi.useFakeTimers();
    const schedule = vi.fn();
    const recovery = createPluginStartupRecovery(schedule);
    recovery.afterPass(true);
    recovery.afterPass(false);
    vi.advanceTimersByTime(60_000);
    recovery.afterPass(true);
    recovery.reset();
    vi.advanceTimersByTime(60_000);
    expect(schedule).not.toHaveBeenCalled();
  });

  it("bounds retries for an inventory that stays partial", () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    beginPluginFrontendDiscoveryPass({
      passToken: Symbol(),
      startingPluginIds: new Set([starting.id]),
      pendingEagerPluginIds: new Set(),
    });
    const schedule = vi.fn(() => recovery.afterPass(true));
    const recovery = createPluginStartupRecovery(schedule);

    try {
      recovery.afterPass(true);
      vi.advanceTimersByTime(120_000);
      expect(schedule).toHaveBeenCalledTimes(6);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(getPluginFrontendDiscoverySnapshot().startingPluginIds.size).toBe(
        0,
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps a mounted plugin while the restarted server is still loading it", async () => {
    const harness = makeHarness();
    await harness.reconcile();
    expect(harness.state.activeGenerations.has("omnyo--account-usage")).toBe(
      true,
    );

    harness.list([starting]);
    await harness.reconcile();

    expect(harness.deps.removeRegistrations).not.toHaveBeenCalled();
    expect(harness.state.activeGenerations.has("omnyo--account-usage")).toBe(
      true,
    );

    harness.list([running]);
    await harness.reconcile();

    expect(harness.deps.importModule).toHaveBeenCalledTimes(1);
    expect(harness.deps.removeRegistrations).not.toHaveBeenCalled();
  });

  it("waits to import a plugin until the server reports it running", async () => {
    const harness = makeHarness();
    harness.list([starting]);
    await harness.reconcile();

    expect(harness.deps.importModule).not.toHaveBeenCalled();

    harness.list([running]);
    await harness.reconcile();

    expect(harness.deps.importModule).toHaveBeenCalledWith(bundle.jsUrl);
    expect(harness.state.activeGenerations.has("omnyo--account-usage")).toBe(
      true,
    );
  });

  it("still removes a plugin the server no longer runs", async () => {
    const harness = makeHarness();
    await harness.reconcile();

    harness.list([]);
    await harness.reconcile();

    expect(harness.deps.removeRegistrations).toHaveBeenCalledWith(
      "omnyo--account-usage",
    );
    expect(harness.state.activeGenerations.has("omnyo--account-usage")).toBe(
      false,
    );
  });
});

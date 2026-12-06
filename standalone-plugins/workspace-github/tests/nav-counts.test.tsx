// @vitest-environment jsdom
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { PluginRpcResult } from "@omnyo/plugin-sdk/app";
import { resetGithubReadModelsForTest } from "../data";
import type { githubRpcContract } from "../server.js";

afterEach(() => {
  cleanup();
  resetGithubReadModelsForTest();
});

interface PendingCounts {
  resolve: ((value: Counts) => void) | null;
}

type Counts = PluginRpcResult<(typeof githubRpcContract)["counts"]>;

it("publishes real SDK counts with review-only attention, plain icon and honest stale/failed labels", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const panel = app.navPanels[0];
  const overlay = app.appOverlays.find((entry) => entry.id === "navigation-counts");
  const useBadge = panel?.experimental_useBadge;

  if (!overlay || !useBadge) throw new Error("Missing GitHub SDK badge owner");
  expect(panel.icon).toBe("Github");
  let result: Counts = { issues: 0, prs: 0, needsReview: null, lastSyncedAt: null, stale: true };
  let failure = false;
  let calls = 0;

  const owner = renderSlot(
    overlay,
    {},
    {
      rpc: {
        counts: () => {
          calls++;

          if (failure) throw new Error("Network unavailable");

          return { ...result };
        },
      },
    },
  );

  function BadgeSnapshot() {
    return (
      <output role="status" aria-label="Badge snapshot">
        {JSON.stringify(useBadge?.())}
      </output>
    );
  }

  const value = renderSlot({ component: BadgeSnapshot }, {});

  const read = () =>
    JSON.parse(value.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null");

  try {
    await waitFor(() =>
      expect(read()).toMatchObject({
        tone: "info",
        stale: true,
        label: "GitHub counts unavailable until the first sync",
      }),
    );
    result = {
      issues: 4,
      prs: 2,
      needsReview: 0,
      lastSyncedAt: "2026-10-11T10:00:00Z",
      stale: false,
    };
    await owner.behavior.emitRealtime("data-changed", {});
    expect(read()).toMatchObject({ count: 6, tone: "info", stale: false });
    result = { ...result, needsReview: 2 };
    await owner.behavior.emitRealtime("data-changed", {});
    expect(read()).toMatchObject({
      count: 2,
      tone: "attention",
      label: expect.stringContaining("2 open pull requests · 4 open issues · 2 need your review"),
    });
    result = { ...result, needsReview: 1, stale: true };
    await owner.behavior.emitRealtime("data-changed", {});
    expect(read()).toMatchObject({ count: 1, tone: "attention", stale: true });
    failure = true;
    await owner.behavior.emitRealtime("data-changed", {});
    expect(read()).toMatchObject({
      tone: "info",
      stale: true,
      label: expect.stringContaining("counts unavailable"),
    });
    failure = false;
    const before = calls;
    await owner.behavior.setRealtimeConnectionState("reconnecting");
    await owner.behavior.setRealtimeConnectionState("connected");
    expect(calls).toBe(before + 1);
  } finally {
    value.lifecycle.unmount();
    owner.lifecycle.unmount();
  }
});

it.each(["connected", "reconnecting"] as const)(
  "keeps a delayed count stale across reconnect from %s",
  async (initialConnection) => {
    const app = await loadPluginApp(() => import("../app"));
    const overlay = app.appOverlays.find((entry) => entry.id === "navigation-counts");
    const useBadge = app.navPanels[0]?.experimental_useBadge;

    if (!overlay || !useBadge) throw new Error("Missing badge hook");
    const pending: PendingCounts = { resolve: null };

    const owner = renderSlot(
      overlay,
      {},
      {
        realtimeConnectionState: initialConnection,
        rpc: {
          counts: () =>
            new Promise<Counts>((resolve) => {
              pending.resolve = resolve;
            }),
        },
      },
    );

    function BadgeSnapshot() {
      return (
        <output role="status" aria-label="Badge snapshot">
          {JSON.stringify(useBadge?.())}
        </output>
      );
    }

    const value = renderSlot({ component: BadgeSnapshot }, {});

    try {
      await waitFor(() => expect(pending.resolve).not.toBeNull());
      await act(async () => {
        await owner.behavior.setRealtimeConnectionState("reconnecting");
        pending.resolve?.({
          issues: 3,
          prs: 1,
          needsReview: 0,
          lastSyncedAt: "2026-10-11T10:00:00Z",
          stale: false,
        });
      });
      await waitFor(() =>
        expect(
          JSON.parse(value.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null"),
        ).toMatchObject({
          count: 4,
          tone: "info",
          stale: true,
        }),
      );
    } finally {
      value.lifecycle.unmount();
      owner.lifecycle.unmount();
    }
  },
);

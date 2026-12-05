import { act } from "react";
import { expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { statusSchema } from "../contract";

it("loads only badge data in the global rail, keeps newer counts across delayed status, and exposes refresh errors", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const useBadge = app.navPanels.find((entry) => entry.id === "sentry")?.experimental_useBadge;

  if (!useBadge) throw new Error("Missing Sentry SDK badge hook");

  function BadgeSnapshot() {
    return (
      <output role="status" aria-label="Badge snapshot">
        {JSON.stringify(useBadge?.())}
      </output>
    );
  }

  let statusCalls = 0;
  let badgeCalls = 0;
  let fail = false;
  const badge = { count: 3, watchedRoutes: 1, freshness: "live", lastSyncedAt: null };

  const fullStatus = statusSchema.parse({
    connected: false,
    syncing: false,
    apiOrigin: "https://fixture.invalid",
    lastError: null,
    routes: [],
    badge: { ...badge },
    projectPolicies: [],
    projectIssueCounts: [],
    batches: [],
    incidents: [],
    runs: [],
    syncs: [],
    notificationLimit: "",
  });

  let finishStatus: (value: typeof fullStatus) => void = () => {};

  const heldStatus = new Promise<typeof fullStatus>((resolve) => {
    finishStatus = resolve;
  });

  const options = {
    resourceScope: {},
    rpc: {
      badge: () => {
        badgeCalls++;

        if (fail) throw new Error("Offline");

        return badge;
      },
      targets: () => ({ projects: [], hosts: [] }),
      status: () => {
        statusCalls++;

        return heldStatus;
      },
    },
  };

  const slot = renderSlot({ component: BadgeSnapshot }, {}, options);

  try {
    await act(async () => {});
    await expect.poll(() => badgeCalls).toBe(1);
    expect(statusCalls).toBe(0);
    expect(
      JSON.parse(slot.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null"),
    ).toMatchObject({
      count: 3,
      tone: "info",
    });
    const settings = app.settingsSections[0];

    if (!settings) throw new Error("Missing Sentry settings");
    const panel = renderSlot(settings, {}, options);

    try {
      await act(async () => {});
      await expect.poll(() => statusCalls).toBe(1);
      badge.count = 5;
      await slot.emitRealtime("changed", {});
      expect(
        JSON.parse(slot.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null"),
      ).toMatchObject({
        count: 5,
        tone: "info",
      });
      await act(async () => finishStatus(fullStatus));
      expect(
        JSON.parse(slot.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null"),
      ).toMatchObject({
        count: 5,
        tone: "info",
      });
      expect(panel.getByText("Not connected")).toBeDefined();
    } finally {
      panel.lifecycle.unmount();
    }

    fail = true;
    await slot.emitRealtime("changed", {});
    expect(
      JSON.parse(slot.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null"),
    ).toMatchObject({
      count: 5,
      tone: "info",
      stale: true,
    });
    expect(
      JSON.parse(slot.getByRole("status", { name: "Badge snapshot" }).textContent ?? "null"),
    ).toMatchObject({
      count: 5,
      tone: "info",
    });
    expect(statusCalls).toBe(1);
  } finally {
    slot.lifecycle.unmount();
  }
});

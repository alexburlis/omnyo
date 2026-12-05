import { createOwnerHost } from "./owner-host";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSentryPlugin } from "../server";
import { SentryStore } from "../src/store";
import { SentryWorkflow } from "../src/workflow";
import { SentryRunner } from "../src/runner";
import { autoSolveSetupInputSchema, workflowPolicySchema } from "../src/workflow-contract";
import { createSentryAutoSolveDraft } from "../../state-machines/templates/sentry-auto-solve";
import { route } from "./fixtures";

const disposers: Array<() => Promise<void>> = [];

const minute = 60_000;

const secret = "synthetic-webhook-secret";

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture(
  interval?: number,
  fetchSentry = vi.fn<typeof fetch>(async () => Response.json([])),
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));

  const host = createOwnerHost({
    pluginId: "sentry",
    settings: { apiToken: "synthetic-token", webhookSecret: secret },
  });

  disposers.push(() => host.harness.lifecycle.dispose());
  await createSentryPlugin(fetchSentry)(host.api);

  if (interval !== undefined)
    await host.harness.behavior.setSettings({ discoveryIntervalMs: interval });
  const store = new SentryStore(host.api.storage);
  const target = store.saveRoute(route());
  store.workflow.savePolicy(
    workflowPolicySchema.parse({
      routeId: target.id,
      environmentId: "env_synthetic",
      authorityReference: "Synthetic test authority",
      enabled: true,
      machineId: "machine_synthetic",
      versionId: "version_synthetic",
      projectId: target.projectId,
      repository: "acme/client",
      routeVersion: target.version,
      createdAt: new Date().toISOString(),
    }),
  );
  const tick = (name = "workflow-reconcile") => host.harness.behavior.runSchedule(name);
  const advance = (minutes: number) => vi.setSystemTime(Date.now() + minutes * minute);

  return { host, store, target, tick, advance, fetchSentry };
}

describe("deterministic Sentry discovery cadence", () => {
  it("defaults only new Auto-Solve configurations to fifteen minutes and preserves explicit intervals", () => {
    expect(autoSolveSetupInputSchema.parse({ projectId: "proj_app" }).checkEveryMs).toBe(
      15 * minute,
    );
    expect(
      autoSolveSetupInputSchema.parse({ projectId: "proj_app", checkEveryMs: 2 * minute })
        .checkEveryMs,
    ).toBe(2 * minute);

    for (const interval of [undefined, 2 * minute]) {
      const draft = createSentryAutoSolveDraft({
        machineId: "machine_test",
        checkEveryMs: interval,
      });

      const watch = draft.states.find((state) => state.id === "watch");
      expect(watch).toMatchObject({
        kind: "wait",
        triggers: expect.arrayContaining([{ kind: "check", everyMs: interval ?? 15 * minute }]),
      });
      expect(draft.states.find((state) => state.id === "check-issues")?.kind).toBe("command");
    }
  });

  it("shares the fifteen-minute due check across both real schedules without starting agents", async () => {
    const reconcile = vi.spyOn(SentryWorkflow.prototype, "reconcile");
    const sync = vi.spyOn(SentryRunner.prototype, "sync");
    const f = await fixture();
    await f.tick("sync");
    expect(f.fetchSentry).toHaveBeenCalledTimes(1);

    for (let index = 1; index < 15; index++) {
      f.advance(1);
      await f.tick();
      await f.tick("sync");
    }

    expect(f.fetchSentry).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls.length).toBeGreaterThanOrEqual(15);
    expect(sync).toHaveBeenCalledTimes(1);
    f.advance(1);
    await Promise.all([f.tick(), f.tick("sync")]);
    expect(f.fetchSentry).toHaveBeenCalledTimes(2);
    expect(f.host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
    expect(f.host.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    expect(f.store.listRuns()).toHaveLength(0);
  });

  it("keeps an explicit interval, validates settings, and uses the durable watermark after reload", async () => {
    const f = await fixture(3 * minute);
    await f.tick();
    f.advance(2);
    await f.tick("sync");
    expect(f.fetchSentry).toHaveBeenCalledTimes(1);
    const reloaded = new SentryStore(f.host.api.storage);
    expect(reloaded.sync(f.target.id).completedAt).toBe("2026-12-01T12:00:00.000Z");
    f.advance(1);
    await f.tick("sync");
    expect(f.fetchSentry).toHaveBeenCalledTimes(2);
    await expect(f.host.harness.behavior.setSettings({ discoveryIntervalMs: 0 })).rejects.toThrow();
    await expect(
      f.host.harness.behavior.setSettings({ discoveryIntervalMs: 30_000 }),
    ).rejects.toThrow();
    await f.host.harness.behavior.setSettings({ discoveryIntervalMs: 5 * minute });
    f.advance(4);
    await f.tick();
    expect(f.fetchSentry).toHaveBeenCalledTimes(2);
    f.advance(1);
    await f.tick();
    expect(f.fetchSentry).toHaveBeenCalledTimes(3);
  });

  it("refreshes immediately for manual sync and a signed webhook inside the interval", async () => {
    const f = await fixture();
    await f.tick();
    f.advance(1);
    await f.host.harness.behavior.callRpc("sync", { dryRun: false });
    expect(f.fetchSentry).toHaveBeenCalledTimes(2);

    const body = JSON.stringify({
      action: "created",
      data: { issue: { id: "123", project: { id: "100" } } },
    });

    const response = await f.host.harness.behavior.fetchHttp("POST", "/webhook", {
      body,
      headers: {
        "request-id": "synthetic-event",
        "sentry-hook-signature": createHmac("sha256", secret).update(body).digest("hex"),
      },
    });

    expect(response.status).toBe(202);
    await f.tick();
    expect(f.fetchSentry).toHaveBeenCalledTimes(3);
    await f.tick("sync");
    expect(f.fetchSentry).toHaveBeenCalledTimes(3);
  });

  it("keeps rate-limited routes out of sync until Sentry permits discovery again", async () => {
    const sync = vi.spyOn(SentryRunner.prototype, "sync");
    const fetchSentry = vi.fn<typeof fetch>(async () => Response.json([]));
    fetchSentry.mockImplementationOnce(
      async () =>
        new Response(null, {
          status: 429,
          headers: { "x-sentry-rate-limit-reset": String((Date.now() + 4 * minute) / 1000) },
        }),
    );
    const f = await fixture(undefined, fetchSentry);
    await f.tick();
    f.advance(1);
    await f.tick("sync");
    expect(sync).toHaveBeenCalledTimes(1);
    f.advance(3);
    await f.tick();
    expect(fetchSentry).toHaveBeenCalledTimes(2);
  });

  it("rechecks due routes after a concurrent narrower scan finishes", async () => {
    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const fetchSentry = vi.fn<typeof fetch>(async () => {
      await gate;

      return Response.json([]);
    });

    const f = await fixture(undefined, fetchSentry);
    const workflow = f.tick();
    await vi.waitFor(() => expect(fetchSentry).toHaveBeenCalledTimes(1));
    const allRoutes = f.tick("sync");
    release();
    await Promise.all([workflow, allRoutes]);
    expect(fetchSentry).toHaveBeenCalledTimes(1);
  });
});

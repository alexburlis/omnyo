import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { MachineDefinition } from "../src/contracts/definition.js";
import { HomeWorkSync } from "../src/home-work.js";
import { createStateMachineRpcHandlers } from "../src/rpc.js";
import { ownerRpcContext } from "./rpc-context.js";
import { agentGraph, publish, setup } from "./runtime-fixtures.js";

const openFixtures: ReturnType<typeof setup>[] = [];

const openHosts: Array<ReturnType<typeof createFakePluginHost>> = [];

const signalsEnvelopeSchema = z
  .object({
    contribution: z.object({
      kind: z.literal("signals"),
      signals: z
        .object({
          handledChildThreadIds: z.array(z.string()).optional(),
          notices: z
            .array(
              z
                .object({
                  id: z.string(),
                  text: z.string(),
                  sourceId: z.string().nullable(),
                })
                .loose(),
            )
            .optional(),
          waits: z.array(z.object({ reason: z.string() }).loose()),
        })
        .loose(),
    }),
  })
  .loose();

function createFixture() {
  const f = setup();
  openFixtures.push(f);

  const handlers = createStateMachineRpcHandlers(f.service, {
    listEnvironments: async () => [],
  });

  return { ...f, handlers };
}

afterEach(async () => {
  for (const host of openHosts.splice(0)) await host.harness.lifecycle.dispose();

  for (const f of openFixtures.splice(0)) f.database.close();
});

function skipOnFailureGraph(definition: MachineDefinition): MachineDefinition {
  const graph = agentGraph(definition);
  const agent = graph.states.find((state) => state.kind === "agent")!;
  const wait = graph.states.find((state) => state.kind === "wait")!;

  return {
    ...graph,
    transitions: graph.transitions.map((edge) =>
      edge.from === agent.id &&
      (edge.trigger.kind === "failed" || edge.trigger.kind === "no-result")
        ? { ...edge, to: wait.id }
        : edge,
    ),
  };
}

function enqueueSignal(
  service: ReturnType<typeof setup>["service"],
  instanceId: string,
  payload: Record<string, string>,
  eventId: string,
) {
  const inspect = service.inspectInstance({ instanceId });

  const subscription =
    service.eventCatalog({ instanceId }).find((entry) => entry.eventType === "check.requested") ??
    service.eventCatalog({ instanceId })[0]!;

  return service.signalInstance({
    instanceId,
    entryId: inspect.entryId,
    subscriptionId: subscription.subscriptionId,
    epoch: subscription.epoch,
    sourceId: "test",
    eventId,
    subject: payload.shortId ?? "fixture-subject",
    type: subscription.eventType,
    payload,
  });
}

describe("HomeWorkSync", () => {
  it("lazily backfills failureReason, publishes handledChildThreadIds + notices, and clears notices after dismiss", async () => {
    const f = createFixture();
    const { service, handlers, adapter, advance } = f;

    const { instance } = await publish(f, skipOnFailureGraph, {
      kind: "new",
      title: "Omnyo Sentry Auto-Solve",
    });

    enqueueSignal(
      service,
      instance.instanceId,
      {
        shortId: "OMNYO-N",
        runId: "asrun_n1",
        issueTitle: "Daybreak failure",
      },
      "ev-1",
    );

    await service.tick();

    const startInv = adapter.starts[0]!;
    const stepThreadId = `thread-${startInv.attemptId}`;

    // Simulate an older persisted failure before failureReason caching existed.
    adapter.settle(startInv, {
      status: "quiescent",
      confirmedLive: false,
      threadId: stepThreadId,
      result: { type: "no-result", payload: {} },
    });
    advance();
    await service.tick();

    const host = createFakePluginHost({
      pluginId: "state-machines",
      sdk: {
        threads: {
          experimental_publishWork: () => ({}),
          events: { list: () => [] },
        },
        experimental_inbox: {
          failures: () => ({
            failures: [
              {
                id: "fail_1",
                threadId: stepThreadId,
                turnId: "turn_1",
                requestId: "req_1",
                state: "actionable",
                reason: "Hardware key required for Daybreak Blue.",
                resolvedBy: null,
              },
            ],
          }),
        },
      },
    });

    openHosts.push(host);

    const sync = new HomeWorkSync(
      host.api.sdk,
      { warn: () => undefined },
      service,
      () => 2_000_000,
    );

    await sync.sync();

    const calls = host.harness.sdk.callsTo("threads.experimental_publishWork");
    expect(calls).toHaveLength(1);

    const firstSignals = signalsEnvelopeSchema.parse(calls[0]?.[0]).contribution.signals;

    expect(firstSignals.handledChildThreadIds).toEqual([stepThreadId]);
    expect(firstSignals.waits).toHaveLength(1);
    expect(firstSignals.notices).toEqual([
      expect.objectContaining({
        id: `sm-skip:${startInv.invocationId}`,
        text: "Hardware key required for Daybreak Blue.",
        sourceId: stepThreadId,
      }),
    ]);

    const sidebarRes = await handlers.sm_sidebar_list({ projectId: null }, ownerRpcContext);
    expect(sidebarRes.ok).toBe(true);

    if (sidebarRes.ok) {
      expect(sidebarRes.value[0]?.instances[0]?.skippedExceptionCount).toBe(1);
      expect(sidebarRes.value[0]?.instances[0]?.cycles?.[0]?.steps[0]?.failureReason).toBe(
        "Hardware key required for Daybreak Blue.",
      );
    }

    const dismissRes = await handlers.sm_exception_dismiss(
      { instanceId: instance.instanceId, invocationId: startInv.invocationId },
      ownerRpcContext,
    );

    expect(dismissRes).toEqual({
      ok: true,
      value: { dismissedAt: expect.any(Number) },
    });

    await sync.sync();

    const updatedCalls = host.harness.sdk.callsTo("threads.experimental_publishWork");
    expect(updatedCalls).toHaveLength(2);

    const afterDismiss = signalsEnvelopeSchema.parse(updatedCalls[1]?.[0]).contribution.signals;
    expect(afterDismiss.handledChildThreadIds).toEqual([stepThreadId]);
    expect(afterDismiss.notices).toBeUndefined();
  });

  it("falls back to v1 signal payload when an older server rejects handledChildThreadIds/notices with HTTP 400", async () => {
    const f = createFixture();
    const { service, adapter, advance } = f;

    const { instance } = await publish(f, skipOnFailureGraph, {
      kind: "new",
      title: "Legacy Home",
    });

    enqueueSignal(service, instance.instanceId, { shortId: "OMNYO-2" }, "ev-2");

    await service.tick();

    const inv = adapter.starts[0]!;
    adapter.settle(inv, {
      status: "quiescent",
      confirmedLive: false,
      threadId: `thread-${inv.attemptId}`,
      result: { type: "failed", payload: { reason: "Boom" } },
      reason: "Boom",
    });
    advance();
    await service.tick();

    const host = createFakePluginHost({
      pluginId: "state-machines",
      sdk: {
        threads: {
          experimental_publishWork: (rawInput) => {
            const parsed = signalsEnvelopeSchema.parse(rawInput);

            if (
              parsed.contribution.signals.handledChildThreadIds !== undefined ||
              parsed.contribution.signals.notices !== undefined
            ) {
              throw Object.assign(new Error("Invalid request"), { status: 400 });
            }

            return {};
          },
          events: { list: () => [] },
        },
        experimental_inbox: { failures: () => ({ failures: [] }) },
      },
    });

    openHosts.push(host);

    const sync = new HomeWorkSync(
      host.api.sdk,
      { warn: () => undefined },
      service,
      () => 3_000_000,
    );

    await sync.sync();

    const calls = host.harness.sdk.callsTo("threads.experimental_publishWork");
    expect(calls).toHaveLength(2);

    const firstSignals = signalsEnvelopeSchema.parse(calls[0]?.[0]).contribution.signals;
    const secondSignals = signalsEnvelopeSchema.parse(calls[1]?.[0]).contribution.signals;

    expect(firstSignals.handledChildThreadIds).toBeDefined();
    expect(secondSignals.handledChildThreadIds).toBeUndefined();
    expect(secondSignals.notices).toBeUndefined();
  });

  it("tombstones missing home threads on HTTP 404 for 24h with a single warning and retries after TTL or active-set exit", async () => {
    const f = createFixture();
    const { service, adapter, advance } = f;

    const { instance } = await publish(f, skipOnFailureGraph, {
      kind: "new",
      title: "Deleted Home",
    });

    enqueueSignal(service, instance.instanceId, { shortId: "OMNYO-404" }, "ev-404");
    await service.tick();

    const inv = adapter.starts[0]!;
    adapter.settle(inv, {
      status: "quiescent",
      confirmedLive: false,
      threadId: `thread-${inv.attemptId}`,
      result: { type: "failed", payload: { reason: "Boom" } },
      reason: "Boom",
    });
    advance();
    await service.tick();

    let missing = true;

    const host = createFakePluginHost({
      pluginId: "state-machines",
      sdk: {
        threads: {
          experimental_publishWork: () => {
            if (missing) {
              throw Object.assign(new Error("HTTP 404: Thread not found"), {
                status: 404,
                body: { status: 404 },
              });
            }

            return {};
          },
          events: { list: () => [] },
        },
        experimental_inbox: { failures: () => ({ failures: [] }) },
      },
    });

    openHosts.push(host);

    let now = 10_000_000;
    const warn = vi.fn();
    let hideHome = false;
    const originalListHomeInstances = service.listHomeInstances.bind(service);

    vi.spyOn(service, "listHomeInstances").mockImplementation(() =>
      hideHome ? [] : originalListHomeInstances(),
    );

    const sync = new HomeWorkSync(host.api.sdk, { warn }, service, () => now);

    // First sync gets 404, tombstones for 24h, and logs exactly one warning.
    await sync.sync();
    expect(host.harness.sdk.callsTo("threads.experimental_publishWork")).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("24h");

    // Repeated syncs within 24h skip publishing and do not emit extra warnings.
    now += 60 * 60_000;
    await sync.sync();
    now += 22 * 60 * 60_000;
    await sync.sync();
    expect(host.harness.sdk.callsTo("threads.experimental_publishWork")).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);

    // Once 24h elapses, publishing is retried.
    now += 60 * 60_000;
    await sync.sync();
    expect(host.harness.sdk.callsTo("threads.experimental_publishWork")).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(2);

    // Leaving the active set prunes the tombstone so returning later retries immediately.
    hideHome = true;
    await sync.sync();
    hideHome = false;
    missing = false;
    now += 1_000;
    await sync.sync();
    expect(host.harness.sdk.callsTo("threads.experimental_publishWork")).toHaveLength(3);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

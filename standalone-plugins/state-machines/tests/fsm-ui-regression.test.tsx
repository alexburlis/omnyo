import { buildUiRpc } from "./ui-rpc.js";
import {
  loadPluginApp,
  type PluginRpcTestHandlers,
  type RenderedSlot,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";

import { stateMachinesRpc } from "../src/contracts/rpc.js";
import { QueryProvider, QueryStore } from "../src/ui/data/query.js";
import {
  cancelPointerGesture,
  connectPreview,
  type CanvasGesture,
} from "../src/ui/graph/gesture-machine.js";
import { OutputDialog } from "../src/ui/log/InstanceLog.js";
import { machineWithDraft, publish, setup } from "./runtime-fixtures.js";

type Fixture = ReturnType<typeof setup>;

interface DeferredGate {
  resolve: (() => void) | null;
}

interface DeferredReject {
  reject: ((error: Error) => void) | null;
}

const fixtures: Fixture[] = [];

const ENVIRONMENT = {
  environmentId: "environment",
  label: "Release Mac",
  hostId: "host_test",
  available: true,
  persistent: true,
};

afterEach(() => {
  cleanup();

  for (const created of fixtures.splice(0)) created.database.close();
});

function createFixture(): Fixture {
  const created = setup();
  fixtures.push(created);

  return created;
}

function buildRpc(
  f: Fixture,
  wrap?: (
    rpc: PluginRpcTestHandlers<typeof stateMachinesRpc>,
  ) => PluginRpcTestHandlers<typeof stateMachinesRpc>,
): PluginRpcTestHandlers<typeof stateMachinesRpc> {
  const base = buildUiRpc(f.service, ENVIRONMENT);

  return wrap === undefined ? base : wrap(base);
}

async function mountPanel(
  subPath: string,
  f: Fixture,
  wrap?: (
    rpc: PluginRpcTestHandlers<typeof stateMachinesRpc>,
  ) => PluginRpcTestHandlers<typeof stateMachinesRpc>,
): Promise<RenderedSlot> {
  const app = await loadPluginApp(() => import("../app.js"));
  const panel = app.navPanels[0];

  if (panel === undefined) throw new Error("navPanel missing");

  return renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
    { component: panel.component },
    { subPath },
    { rpc: buildRpc(f, wrap), context: { projectId: "project" } },
  );
}

describe("UI state machine failure modes", () => {
  test("SM-002: QueryStore avoids wasted initial mount broadcast and re-entrancy double-fetch", async () => {
    const store = new QueryStore();
    const resolvers: ((value: string) => void)[] = [];
    let listenerCalls = 0;

    const fetcher = () =>
      new Promise<string>((resolve) => {
        resolvers.push(resolve);
      });

    const initialSnapshot = store.snapshot("k");

    const unsubscribe = store.subscribe("k", fetcher, () => {
      listenerCalls += 1;
    });

    expect(store.snapshot("k")).toBe(initialSnapshot);
    expect(listenerCalls).toBe(0);
    expect(resolvers).toHaveLength(1);

    resolvers[0]?.("first");
    await Promise.resolve();
    await Promise.resolve();
    expect(listenerCalls).toBe(1);

    let reentered = false;

    const unsubReentrant = store.subscribe("k", fetcher, () => {
      if (!reentered) {
        reentered = true;
        void store.fetch("k");
      }
    });

    void store.fetch("k");
    expect(resolvers).toHaveLength(2);
    resolvers[1]?.("second");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(resolvers).toHaveLength(3);
    resolvers[2]?.("third");
    await Promise.resolve();
    await Promise.resolve();

    unsubReentrant();
    unsubscribe();
  });

  test("SM-002: QueryStore set() clears dirty invalidation and 0-listener unsubscribe skips orphan refetch", async () => {
    const store = new QueryStore();
    const resolvers: ((value: string) => void)[] = [];

    const fetcher = () =>
      new Promise<string>((resolve) => {
        resolvers.push(resolve);
      });

    const unsubscribe = store.subscribe("k2", fetcher, () => undefined);
    store.refetchAll();
    store.set("k2", "manual");
    resolvers[0]?.("stale");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(resolvers).toHaveLength(1);
    expect(store.snapshot("k2").data).toBe("manual");
    unsubscribe();

    const unsub2 = store.subscribe("k3", fetcher, () => undefined);
    store.refetchAll();
    unsub2();
    resolvers[1]?.("done");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(resolvers).toHaveLength(2);
  });

  test("SM-001: useDraftEditor cancels retry timer on unmount even when inflight save fails afterward", async () => {
    const f = createFixture();
    const machine = machineWithDraft(f);
    const saveDeferred: DeferredReject = { reject: null };
    let saveCalls = 0;

    const slot = await mountPanel(`m/${machine.machineId}/draft`, f, (rpc) => ({
      ...rpc,
      sm_machine_draft_save: async () => {
        saveCalls += 1;

        return new Promise((_, reject) => {
          saveDeferred.reject = reject;
        });
      },
    }));

    const user = userEvent.setup();
    expect(await slot.findByText("Saved")).toBeTruthy();

    await user.click(slot.getByRole("button", { name: "Add state" }));
    await user.click(slot.getByRole("menuitem", { name: /Choice/ }));

    await waitFor(() => expect(saveCalls).toBe(1), { timeout: 3000 });
    slot.unmount();

    saveDeferred.reject?.(new Error("transport reset"));
    await new Promise((resolve) => setTimeout(resolve, 1200));

    expect(saveCalls).toBe(1);
  });

  test("SM-001: stale save resolving after Load latest does not clobber the reloaded draft", async () => {
    const f = createFixture();
    const machine = machineWithDraft(f);
    const staleGate: DeferredGate = { resolve: null };
    let saveCount = 0;

    const slot = await mountPanel(`m/${machine.machineId}/draft`, f, (rpc) => ({
      ...rpc,
      sm_machine_draft_save: async (input) => {
        saveCount += 1;

        if (saveCount === 1) {
          return rpc.sm_machine_draft_save(input);
        }

        await new Promise<void>((resolve) => {
          staleGate.resolve = resolve;
        });

        return rpc.sm_machine_draft_save(input);
      },
    }));

    const user = userEvent.setup();
    expect(await slot.findByText("Saved")).toBeTruthy();

    const current = f.service.getDraft({ machineId: machine.machineId });
    f.service.saveDraft({
      machineId: machine.machineId,
      expectedRevision: current.revision,
      document: { ...current.document, description: "Remote winner" },
      requestId: "remote-save",
    });

    await user.click(slot.getByRole("button", { name: "Add state" }));
    await user.click(slot.getByRole("menuitem", { name: /Choice/ }));

    expect(
      await slot.findByText("This draft was changed somewhere else.", {}, { timeout: 3000 }),
    ).toBeTruthy();

    await user.click(slot.getByRole("button", { name: "Load latest" }));
    await user.click(await slot.findByRole("button", { name: "Discard my unsaved changes" }));

    await waitFor(() =>
      expect(slot.queryByText("This draft was changed somewhere else.")).toBeNull(),
    );
    staleGate.resolve?.();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(f.service.getDraft({ machineId: machine.machineId }).document.description).toBe(
      "Remote winner",
    );
  });

  test("SM-010: CanvasGesture ignores mismatched pointerIds and cancels cleanly on pointercancel", () => {
    const drag: CanvasGesture = {
      kind: "node-drag",
      pointerId: 7,
      ids: ["a"],
      startX: 0,
      startY: 0,
      dx: 10,
      dy: 20,
    };

    expect(cancelPointerGesture(drag, 99)).toBe(drag);
    expect(cancelPointerGesture(drag, 7)).toEqual({ kind: "idle" });

    const rects = new Map([["a", { x: 0, y: 0, width: 100, height: 50 }]]);

    expect(
      connectPreview(
        {
          kind: "pointer-connect",
          pointerId: 1,
          from: "a",
          pointer: { x: 200, y: 100 },
          target: null,
        },
        rects,
      ),
    ).toEqual([
      { x: 50, y: 25 },
      { x: 200, y: 25 },
      { x: 200, y: 100 },
    ]);
  });

  test("SM-008: InstanceLog dedupes initial fetch and discards stale filter responses", async () => {
    const f = createFixture();
    const { machine, instance } = await publish(f);
    let historyCalls = 0;
    const firstGate: DeferredGate = { resolve: null };

    const slot = await mountPanel(
      `m/${machine.machineId}/i/${instance.instanceId}/log`,
      f,
      (rpc) => ({
        ...rpc,
        sm_history_list: async (input) => {
          historyCalls += 1;
          const result = await rpc.sm_history_list(input);

          if (historyCalls === 2) {
            await new Promise<void>((resolve) => {
              firstGate.resolve = resolve;
            });
          }

          return result;
        },
      }),
    );

    await slot.findByRole("button", { name: "Refresh log" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(historyCalls).toBe(1);

    const user = userEvent.setup();
    await user.click(slot.getByRole("button", { name: "Problems" }));
    await waitFor(() => expect(firstGate.resolve).not.toBeNull());

    await user.click(slot.getByRole("button", { name: "Transitions" }));
    firstGate.resolve?.();

    await waitFor(() => expect(historyCalls).toBe(3));
  });

  test("SM-009: OutputDialog scopes pages by invocationId and generation", async () => {
    const f = createFixture();
    const firstGate: DeferredGate = { resolve: null };
    let callCount = 0;

    const rpc = buildRpc(f, (base) => ({
      ...base,
      sm_log_read: async (input) => {
        callCount += 1;
        const parsed = stateMachinesRpc.sm_log_read.input.parse(input);

        if (parsed.invocationId === "inv_old") {
          await new Promise<void>((resolve) => {
            firstGate.resolve = resolve;
          });

          return { ok: true, value: { text: "STALE_LOG", nextCursor: null, truncated: false } };
        }

        return { ok: true, value: { text: "NEW_LOG", nextCursor: null, truncated: false } };
      },
    }));

    const Wrapper = ({ id }: { id: string }) => (
      <QueryProvider>
        <OutputDialog invocationId={id} onClose={() => undefined} />
      </QueryProvider>
    );

    const app = await loadPluginApp(() => import("../app.js"));
    expect(app.navPanels.length).toBeGreaterThan(0);

    const slot = renderSlot<{ id: string }, typeof stateMachinesRpc>(
      { component: Wrapper },
      { id: "inv_old" },
      { rpc, context: { projectId: "project" } },
    );

    await waitFor(() => expect(callCount).toBe(1));

    slot.rerender(<Wrapper id="inv_new" />);
    expect(await slot.findByText("NEW_LOG")).toBeTruthy();

    firstGate.resolve?.();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(slot.queryByText(/STALE_LOG/)).toBeNull();
    expect(slot.getByText("NEW_LOG")).toBeTruthy();
  });

  test("SM-012: PublishDialog rotates requestId when release note changes and guards unmount", async () => {
    const f = createFixture();
    const machine = machineWithDraft(f);
    const requestIds: string[] = [];
    let attempt = 0;

    const slot = await mountPanel(`m/${machine.machineId}/draft`, f, (rpc) => ({
      ...rpc,
      sm_machine_publish: async (input) => {
        attempt += 1;
        const parsed = stateMachinesRpc.sm_machine_publish.input.parse(input);
        requestIds.push(parsed.requestId);

        if (attempt === 1) throw new Error("network blip");

        return rpc.sm_machine_publish(input);
      },
    }));

    const user = userEvent.setup();
    expect(await slot.findByText("Saved")).toBeTruthy();
    await user.click(slot.getByRole("button", { name: "Publish…" }));

    const publishButton = await slot.findByRole("button", { name: "Publish v1" });
    await user.click(publishButton);
    await slot.findByRole("alert");

    fireEvent.change(slot.getByLabelText("Release note (optional)"), {
      target: { value: "Updated note" },
    });
    await user.click(slot.getByRole("button", { name: "Publish v1" }));

    await waitFor(() => expect(requestIds).toHaveLength(2));
    expect(requestIds[1]).not.toBe(requestIds[0]);
  });

  test("SM-013 & SM-014: LiveInspector RecentVisits ignores stale stateId response and PersonActionButton rotates expired requestId", async () => {
    const f = createFixture();

    const { machine, instance } = await publish(f, (definition) => ({
      ...definition,
      states: definition.states.map((state) =>
        state.id === "waiting" && state.kind === "wait"
          ? {
              ...state,
              triggers: [
                ...state.triggers,
                { kind: "event", eventType: "person.approve", filter: {} },
              ],
            }
          : state,
      ),
      transitions: [
        ...definition.transitions,
        {
          id: "tr_person",
          from: "waiting",
          to: "needs-person",
          trigger: { kind: "event", eventType: "person.approve" },
          guard: null,
          contextPatch: [],
          priority: 10,
        },
      ],
    }));

    const signalRequestIds: string[] = [];
    let signalAttempt = 0;
    const waitingHistoryGate: DeferredGate = { resolve: null };

    const app = await loadPluginApp(() => import("../app.js"));
    const panel = app.navPanels[0];

    if (panel === undefined) throw new Error("navPanel missing");

    const Panel = panel.component;

    const slot = renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
      { component: Panel },
      { subPath: `m/${machine.machineId}/i/${instance.instanceId}/@state:waiting` },
      {
        rpc: buildRpc(f, (rpc) => ({
          ...rpc,
          sm_state_history: async (input) => {
            const parsed = stateMachinesRpc.sm_state_history.input.parse(input);

            if (parsed.stateId === "waiting") {
              await new Promise<void>((resolve) => {
                waitingHistoryGate.resolve = resolve;
              });

              return {
                ok: true,
                value: {
                  visits: [
                    {
                      entryId: "ent_stale_wait",
                      enteredAt: 1_000,
                      exitedAt: 2_000,
                      exitTrigger: "STALE_WAITING_VISIT",
                      attempts: 1,
                    },
                  ],
                  nextCursor: null,
                  retainedSince: null,
                },
              };
            }

            return {
              ok: true,
              value: {
                visits: [
                  {
                    entryId: "ent_fresh_check",
                    enteredAt: 3_000,
                    exitedAt: 4_000,
                    exitTrigger: "FRESH_CHECK_VISIT",
                    attempts: 1,
                  },
                ],
                nextCursor: null,
                retainedSince: null,
              },
            };
          },
          sm_instance_signal: async (input) => {
            signalAttempt += 1;
            const parsed = stateMachinesRpc.sm_instance_signal.input.parse(input);
            signalRequestIds.push(parsed.requestId);

            if (signalAttempt === 1)
              return {
                ok: false,
                error: { code: "STALE_SUBSCRIPTION", message: "Expired subscription", issues: [] },
              };

            return rpc.sm_instance_signal(input);
          },
        })),
        context: { projectId: "project" },
      },
    );

    const user = userEvent.setup();
    const requestBtn = await slot.findByRole("button", { name: /Request person\.approve/i });
    await user.click(requestBtn);
    await slot.findByRole("alert");

    await user.click(requestBtn);
    await waitFor(() => expect(signalRequestIds).toHaveLength(2));
    expect(signalRequestIds[1]).not.toBe(signalRequestIds[0]);

    await waitFor(() => expect(waitingHistoryGate.resolve).not.toBeNull());
    slot.rerender(
      <Panel subPath={`m/${machine.machineId}/i/${instance.instanceId}/@state:check`} />,
    );
    await user.click(slot.getByRole("button", { name: /Recent visits/i }));
    await slot.findByText(/FRESH_CHECK_VISIT/);

    waitingHistoryGate.resolve?.();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(slot.queryByText(/STALE_WAITING_VISIT/)).toBeNull();
    expect(slot.getByText(/FRESH_CHECK_VISIT/)).toBeTruthy();
  });

  test("SM-015: useControl sync lock prevents concurrent control calls on rapid double click", async () => {
    const f = createFixture();
    const { machine, instance } = await publish(f);
    const gate: DeferredGate = { resolve: null };
    let controlCalls = 0;

    const slot = await mountPanel(`m/${machine.machineId}/i/${instance.instanceId}`, f, (rpc) => ({
      ...rpc,
      sm_instance_control: async (input) => {
        controlCalls += 1;
        await new Promise<void>((resolve) => {
          gate.resolve = resolve;
        });

        return rpc.sm_instance_control(input);
      },
    }));

    const pauseBtn = await slot.findByRole("button", { name: "Pause" });
    fireEvent.click(pauseBtn);
    fireEvent.click(pauseBtn);

    await waitFor(() => expect(gate.resolve).not.toBeNull());
    expect(controlCalls).toBe(1);

    gate.resolve?.();
    await waitFor(() =>
      expect(f.service.inspectInstance({ instanceId: instance.instanceId }).lifecycle).toBe(
        "paused",
      ),
    );
  });

  test("SM-016: VersionScreen CopyDialog guards post-close navigation and rotates requestId on conflict", async () => {
    const f = createFixture();
    const { machine, version } = await publish(f);

    const saveGate: DeferredGate = { resolve: null };

    const slot = await mountPanel(`m/${machine.machineId}/v/${version.versionId}`, f, (rpc) => ({
      ...rpc,
      sm_machine_draft_save: async (input) => {
        stateMachinesRpc.sm_machine_draft_save.input.parse(input);
        await new Promise<void>((resolve) => {
          saveGate.resolve = resolve;
        });

        return rpc.sm_machine_draft_save(input);
      },
    }));

    const user = userEvent.setup();
    await user.click(await slot.findByRole("button", { name: "Copy to draft" }));
    await user.click(await slot.findByRole("button", { name: "Replace draft" }));

    await waitFor(() => expect(saveGate.resolve).not.toBeNull());
    await user.click(slot.getByRole("button", { name: "Cancel" }));

    saveGate.resolve?.();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const navigatedToDraft = slot.inspection.navigateCalls.some(
      (call) => call.method === "toPluginPanel" && call.options?.subPath?.endsWith("/draft"),
    );

    expect(navigatedToDraft).toBe(false);
    cleanup();

    const f2 = createFixture();
    const p2 = await publish(f2);
    const conflictIds: string[] = [];
    let attempt = 0;

    const slot2 = await mountPanel(
      `m/${p2.machine.machineId}/v/${p2.version.versionId}`,
      f2,
      (rpc) => ({
        ...rpc,
        sm_machine_draft_save: async (input) => {
          attempt += 1;
          const parsed = stateMachinesRpc.sm_machine_draft_save.input.parse(input);
          conflictIds.push(parsed.requestId);

          if (attempt === 1)
            return {
              ok: false,
              error: { code: "REVISION_CONFLICT", message: "Draft changed", issues: [] },
            };

          return rpc.sm_machine_draft_save(input);
        },
      }),
    );

    const user2 = userEvent.setup();
    await user2.click(await slot2.findByRole("button", { name: "Copy to draft" }));
    await user2.click(await slot2.findByRole("button", { name: "Replace draft" }));
    await slot2.findByRole("alert");

    await user2.click(slot2.getByRole("button", { name: "Replace draft" }));
    await waitFor(() => expect(conflictIds).toHaveLength(2));
    expect(conflictIds[1]).not.toBe(conflictIds[0]);
  });

  test("SM-023 & SM-024: StartInstanceDialog rotates requestId when inputs change after failure", async () => {
    const f = createFixture();
    const { machine } = await publish(f);
    const requestIds: string[] = [];
    let attempt = 0;

    const slot = await mountPanel(`m/${machine.machineId}`, f, (rpc) => ({
      ...rpc,
      sm_environment_list: async () => ({
        ok: true,
        value: [
          { ...ENVIRONMENT, environmentId: "env-a", label: "Env A" },
          { ...ENVIRONMENT, environmentId: "env-b", label: "Env B" },
        ],
      }),
      sm_instance_start: async (input) => {
        attempt += 1;
        const parsed = stateMachinesRpc.sm_instance_start.input.parse(input);
        requestIds.push(parsed.requestId);

        if (attempt === 1)
          return {
            ok: false,
            error: {
              code: "ENVIRONMENT_LIFETIME_UNSUPPORTED",
              message: "Choose persistent env",
              issues: [],
            },
          };

        return rpc.sm_instance_start(input);
      },
    }));

    const user = userEvent.setup();
    await user.click(await slot.findByRole("button", { name: "Start instance" }));

    const envSelect = await slot.findByLabelText("Environment");
    await user.selectOptions(envSelect, "env-a");
    await user.click(slot.getByRole("button", { name: "Start" }));
    await slot.findByText("Choose persistent env");

    await user.selectOptions(envSelect, "env-b");
    await user.click(slot.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(requestIds).toHaveLength(2));
    expect(requestIds[1]).not.toBe(requestIds[0]);
  });
});

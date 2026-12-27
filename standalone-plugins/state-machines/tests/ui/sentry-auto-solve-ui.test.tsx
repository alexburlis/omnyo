import { buildUiRpc } from "../ui-rpc.js";
import { loadPluginApp, type RenderedSlot, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";

import { stateMachinesRpc } from "../../src/contracts/rpc.js";
import { createSentryAutoSolveDraft } from "../../templates/index.js";
import { setup } from "../runtime-fixtures.js";

type Fixture = ReturnType<typeof setup>;

const fixtures: Fixture[] = [];

const ENVIRONMENT = {
  environmentId: "environment",
  label: "Primary Repo",
  hostId: "host_test",
  available: true,
  persistent: true,
};

afterEach(() => {
  cleanup();

  for (const f of fixtures.splice(0)) f.database.close();
});

function fixture(): Fixture {
  const created = setup();
  fixtures.push(created);

  return created;
}

async function mount(subPath: string, f: Fixture): Promise<RenderedSlot> {
  const app = await loadPluginApp(() => import("../../app.js"));
  const panel = app.navPanels[0];

  if (!panel) throw new Error("navPanel is not registered");

  const rpc = buildUiRpc(f.service, ENVIRONMENT);

  return renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
    { component: panel.component },
    { subPath },
    {
      rpc,
      context: { projectId: "project" },
      providers: {
        providers: [
          {
            id: "codex",
            pluginId: "provider-codex",
            available: true,
            displayName: "Codex",
            logoUrl: null,
            maintenance: { health: false, usage: false, installation: false },
            composerActions: [],
            completedTurnDisplay: "collapse",
            capabilities: {
              supportsThreadArchive: true,
              supportsThreadRename: true,
              supportsServiceTier: true,
              supportsNativeUserQuestion: true,
              supportsFork: true,
              supportsSessionRewind: true,
              permissionModes: ["full"],
              modelCatalogScope: "host",
            },
          },
        ],
      },
      sdk: {
        providers: {
          models: async () => ({
            providers: [],
            permissionCeiling: "full",
            modelLoadError: null,
            modelNotice: null,
            selectedOnlyModels: [],
            models: ["first", "preferred"].map((id) => ({
              id,
              model: id,
              displayName: id,
              description: id,
              isDefault: id === "preferred",
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Low" },
                { reasoningEffort: "high", description: "High" },
              ],
            })),
          }),
        },
      },
    },
  );
}

describe("Sentry Auto-Solve UI", () => {
  test("opens /new/sentry-auto-solve with quick config and creates configured machine", async () => {
    const f = fixture();
    const slot = await mount("new/sentry-auto-solve", f);
    const user = userEvent.setup();

    expect(await slot.findByText("Auto-Solve Configuration")).toBeTruthy();

    await user.selectOptions(slot.getByLabelText("Delivery mode"), "pr-auto-merge");
    await user.type(slot.getByLabelText("Target branch"), "release");
    await user.selectOptions(slot.getByLabelText("Merge method"), "rebase");
    await user.selectOptions(slot.getByLabelText("Sentry issue triage"), "resolve");
    await user.selectOptions(slot.getByLabelText("Check schedule"), "300000");

    await user.click(slot.getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(
        slot.inspection.navigateCalls.some(
          (call) =>
            call.method === "toPluginPanel" &&
            /^m\/mch_[A-Za-z0-9_-]+\/draft$/u.test(call.options?.subPath ?? ""),
        ),
      ).toBe(true),
    );

    const machines = f.service.listMachines({ projectId: "project" });
    expect(machines).toHaveLength(1);
    const created = f.service.getDraft({ machineId: machines[0]!.machineId });

    const executions = created.document.states.flatMap((state) =>
      state.kind === "agent" ? [state.action.execution] : [],
    );

    expect(executions).toHaveLength(3);

    for (const execution of executions) {
      expect(execution).toMatchObject({
        providerId: "codex",
        model: "preferred",
        reasoningLevel: "high",
      });
    }

    expect(created.document.initialContext).toMatchObject({
      deliveryMode: "pr-auto-merge",
      targetBranch: "release",
      mergeMethod: "rebase",
      sentryTriage: "resolve",
    });

    const watch = created.document.states.find((state) => state.id === "watch");
    expect(watch?.kind === "wait" ? watch.triggers[0] : null).toEqual({
      kind: "check",
      everyMs: 300_000,
    });
  });

  test("imports a Sentry Auto-Solve definition JSON from /new", async () => {
    const f = fixture();
    const slot = await mount("new", f);
    const user = userEvent.setup();

    const exported = createSentryAutoSolveDraft({
      machineId: "mch_source",
      name: "Imported Sentry Flow",
      environmentId: "environment",
      defaultExecution: { providerId: "codex", model: "gpt-6.1-sol", reasoningLevel: "max" },
    });

    await user.click(slot.getByText("Or import a state machine JSON file"));
    await user.type(slot.getByLabelText("Title"), "Imported Sentry Flow");
    await user.click(slot.getByPlaceholderText("Paste state machine definition JSON (optional)…"));
    await user.paste(JSON.stringify(exported));
    await user.click(slot.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(f.service.listMachines({ projectId: "project" })).toHaveLength(1));

    const draft = f.service.getDraft({
      machineId: f.service.listMachines({ projectId: "project" })[0]!.machineId,
    });

    expect(draft.document.name).toBe("Imported Sentry Flow");
    expect(draft.document.machineId).toBe(draft.machineId);
    expect(draft.document.states.some((state) => state.id === "check-issues")).toBe(true);
  });

  test("ContextEditor edits configuration defaults and StartInstanceDialog overrides config with Sentry authority messaging", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Editable Sentry Auto-Solve",
      template: "sentry-auto-solve",
      environmentId: "environment",
      defaultExecution: { providerId: "codex", model: "gpt-6.1-sol", reasoningLevel: "max" },
      requestId: "create-edit-test",
    });

    const draftSlot = await mount(`m/${machine.machineId}/draft`, f);
    const user = userEvent.setup();

    await user.click(await draftSlot.findByRole("button", { name: "Configure & details" }));
    const inspector = await draftSlot.findByRole("complementary", { name: "Inspector" });

    expect(within(inspector).getByText("Configuration defaults")).toBeTruthy();
    await user.selectOptions(within(inspector).getByLabelText("Delivery mode"), "pr-auto-merge");

    await waitFor(() =>
      expect(
        f.service.getDraft({ machineId: machine.machineId }).document.initialContext,
      ).toMatchObject({
        deliveryMode: "pr-auto-merge",
      }),
    );

    f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: f.service.getDraft({ machineId: machine.machineId }).revision,
      requestId: "publish-edit-test",
    });

    cleanup();

    const hubSlot = await mount(`m/${machine.machineId}`, f);
    await user.click(await hubSlot.findByRole("button", { name: "Start instance" }));

    const dialog = await hubSlot.findByRole("dialog", { name: "Start instance" });
    expect(within(dialog).getByText("Configuration")).toBeTruthy();
    expect(
      within(dialog).getAllByText(/Authorized through your Sentry plugin route/).length,
    ).toBeGreaterThan(0);

    await user.selectOptions(within(dialog).getByLabelText(/Delivery mode/), "local");
    await user.click(within(dialog).getByRole("button", { name: "Start" }));

    await waitFor(() =>
      expect(f.service.listInstances({ machineId: machine.machineId })).toHaveLength(1),
    );
    const instance = f.service.listInstances({ machineId: machine.machineId })[0]!;
    const insp = f.service.inspectInstance({ instanceId: instance.instanceId });
    expect(insp.context.find((entry) => entry.path === "deliveryMode")?.value).toBe("local");
  });
});

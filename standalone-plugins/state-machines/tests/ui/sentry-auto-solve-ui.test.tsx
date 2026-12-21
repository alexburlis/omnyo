import { ownerRpcContext } from "../rpc-context.js";
import {
  loadPluginApp,
  type PluginRpcTestHandlers,
  type RenderedSlot,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";

import { stateMachinesRpc } from "../../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../../src/rpc.js";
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

  const handlers = createStateMachineRpcHandlers(f.service, {
    listEnvironments: async () => [ENVIRONMENT],
  });

  const rpc: PluginRpcTestHandlers<typeof stateMachinesRpc> = {
    sm_machine_list: async (input) =>
      stateMachinesRpc.sm_machine_list.output.parse(
        await handlers.sm_machine_list(
          stateMachinesRpc.sm_machine_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_sidebar_list: async (input) =>
      stateMachinesRpc.sm_sidebar_list.output.parse(
        await handlers.sm_sidebar_list(
          stateMachinesRpc.sm_sidebar_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_create: async (input) =>
      stateMachinesRpc.sm_machine_create.output.parse(
        await handlers.sm_machine_create(
          stateMachinesRpc.sm_machine_create.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_draft_get: async (input) =>
      stateMachinesRpc.sm_machine_draft_get.output.parse(
        await handlers.sm_machine_draft_get(
          stateMachinesRpc.sm_machine_draft_get.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_draft_save: async (input) =>
      stateMachinesRpc.sm_machine_draft_save.output.parse(
        await handlers.sm_machine_draft_save(
          stateMachinesRpc.sm_machine_draft_save.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_validate: async (input) =>
      stateMachinesRpc.sm_machine_validate.output.parse(
        await handlers.sm_machine_validate(
          stateMachinesRpc.sm_machine_validate.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_publish: async (input) =>
      stateMachinesRpc.sm_machine_publish.output.parse(
        await handlers.sm_machine_publish(
          stateMachinesRpc.sm_machine_publish.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_versions: async (input) =>
      stateMachinesRpc.sm_machine_versions.output.parse(
        await handlers.sm_machine_versions(
          stateMachinesRpc.sm_machine_versions.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_version_get: async (input) =>
      stateMachinesRpc.sm_machine_version_get.output.parse(
        await handlers.sm_machine_version_get(
          stateMachinesRpc.sm_machine_version_get.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_export: async (input) =>
      stateMachinesRpc.sm_machine_export.output.parse(
        await handlers.sm_machine_export(
          stateMachinesRpc.sm_machine_export.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_list: async (input) =>
      stateMachinesRpc.sm_instance_list.output.parse(
        await handlers.sm_instance_list(
          stateMachinesRpc.sm_instance_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_start: async (input) =>
      stateMachinesRpc.sm_instance_start.output.parse(
        await handlers.sm_instance_start(
          stateMachinesRpc.sm_instance_start.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_inspect: async (input) =>
      stateMachinesRpc.sm_instance_inspect.output.parse(
        await handlers.sm_instance_inspect(
          stateMachinesRpc.sm_instance_inspect.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_control: async (input) =>
      stateMachinesRpc.sm_instance_control.output.parse(
        await handlers.sm_instance_control(
          stateMachinesRpc.sm_instance_control.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_signal: async (input) =>
      stateMachinesRpc.sm_instance_signal.output.parse(
        await handlers.sm_instance_signal(
          stateMachinesRpc.sm_instance_signal.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_attention_list: async (input) =>
      stateMachinesRpc.sm_attention_list.output.parse(
        await handlers.sm_attention_list(
          stateMachinesRpc.sm_attention_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_attention_resolve: async (input) =>
      stateMachinesRpc.sm_attention_resolve.output.parse(
        await handlers.sm_attention_resolve(
          stateMachinesRpc.sm_attention_resolve.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_history_list: async (input) =>
      stateMachinesRpc.sm_history_list.output.parse(
        await handlers.sm_history_list(
          stateMachinesRpc.sm_history_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_state_history: async (input) =>
      stateMachinesRpc.sm_state_history.output.parse(
        await handlers.sm_state_history(
          stateMachinesRpc.sm_state_history.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_events_catalog: async (input) =>
      stateMachinesRpc.sm_events_catalog.output.parse(
        await handlers.sm_events_catalog(
          stateMachinesRpc.sm_events_catalog.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_log_read: async (input) =>
      stateMachinesRpc.sm_log_read.output.parse(
        await handlers.sm_log_read(
          stateMachinesRpc.sm_log_read.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_environment_list: async (input) =>
      stateMachinesRpc.sm_environment_list.output.parse(
        await handlers.sm_environment_list(
          stateMachinesRpc.sm_environment_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_exception_dismiss: async (input) =>
      stateMachinesRpc.sm_exception_dismiss.output.parse(
        await handlers.sm_exception_dismiss(
          stateMachinesRpc.sm_exception_dismiss.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_cycle_inspect: async (input) =>
      stateMachinesRpc.sm_cycle_inspect.output.parse(
        await handlers.sm_cycle_inspect(
          stateMachinesRpc.sm_cycle_inspect.input.parse(input),
          ownerRpcContext,
        ),
      ),
  };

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

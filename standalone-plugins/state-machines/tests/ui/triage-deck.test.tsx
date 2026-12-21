import { ownerRpcContext } from "../rpc-context.js";
import {
  loadPluginApp,
  type PluginRpcTestHandlers,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";

import type { EditorDraft } from "../../src/definition/draft.js";
import { stateMachinesRpc } from "../../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../../src/rpc.js";
import { createLocalCheckLoop, createSentryAutoSolveDraft } from "../../templates/index.js";
import { publish, setup, signal } from "../runtime-fixtures.js";

type Fixture = ReturnType<typeof setup>;

const fixtures: Fixture[] = [];

const ENVIRONMENT = {
  environmentId: "environment",
  label: "Mac Pro",
  hostId: "host_test",
  available: true,
  persistent: true,
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();

  for (const fixture of fixtures.splice(0)) fixture.database.close();
});

function fixture(): Fixture {
  const created = setup();
  fixtures.push(created);

  return created;
}

function buildRpc(f: Fixture): PluginRpcTestHandlers<typeof stateMachinesRpc> {
  const handlers = createStateMachineRpcHandlers(f.service, {
    listEnvironments: async () => [ENVIRONMENT],
  });

  return {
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
}

async function mountMachine(machineId: string, f: Fixture) {
  const app = await loadPluginApp(() => import("../../app.js"));
  const panel = app.navPanels[0]!;

  return renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
    { component: panel.component },
    { subPath: `m/${machineId}` },
    { rpc: buildRpc(f), context: { projectId: "project" } },
  );
}

describe("Tinder-style TriageDeck", () => {
  test("renders gate check-offs with 1-click decision resolution and all-clear state", async () => {
    const f = fixture();
    const { machine, instance } = await publish(f);
    signal(f.service, instance.instanceId);
    await f.service.tick();

    const inv = f.adapter.starts[0]!;
    f.adapter.settle(inv, {
      status: "quiescent",
      confirmedLive: false,
      result: { type: "failed", payload: { reason: "Canary failed on macOS arm64" } },
    });
    f.advance();
    await f.service.tick();

    const slot = await mountMachine(machine.machineId, f);
    const user = userEvent.setup();

    expect(await slot.findByText("Needs your attention")).toBeTruthy();
    expect(slot.getByText("Needs input")).toBeTruthy();

    await user.click(slot.getByRole("button", { name: "Retry check" }));
    fireEvent.change(slot.getByLabelText(/What confirms the previous step ended/i), {
      target: { value: "Verified previous check stopped." },
    });
    await user.click(slot.getByRole("button", { name: "Retry check" }));

    expect(slot.queryByRole("alert")).toBeNull();
    expect(await slot.findByText("All clear · Everything is running or green")).toBeTruthy();
  }, 40_000);

  test("renders green manual check-off gates separately and clears in one click", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "PR Merge Gate",
      requestId: "create-merge-gate",
    });

    const baseDraft = createLocalCheckLoop({
      machineId: machine.machineId,
      environmentId: "environment",
      name: "PR Merge Gate",
    });

    const mergeGateState: Extract<EditorDraft["states"][number], { kind: "manual" }> = {
      id: "merge-gate",
      kind: "manual",
      title: "Approve PR merge",
      subtitle: "human check-off",
      prompt: "Confirm CI checks passed and approve merging the PR.",
      decisions: [
        {
          id: "approve-merge",
          label: "Approve & merge",
          evidenceRequired: false,
          evidencePrompt: "",
        },
      ],
    };

    const mergeApproveTransition: EditorDraft["transitions"][number] = {
      id: "tr_merge_approve",
      from: "merge-gate",
      to: "waiting",
      trigger: { kind: "decision", decisionId: "approve-merge" },
      guard: null,
      contextPatch: [],
      priority: 10,
    };

    const checkoffDraft: EditorDraft = {
      ...baseDraft,
      states: [...baseDraft.states, mergeGateState],
      transitions: [
        ...baseDraft.transitions.map((tr) =>
          tr.id === "tr_check_ok" ? { ...tr, to: "merge-gate" } : tr,
        ),
        mergeApproveTransition,
      ],
      layout: {
        ...baseDraft.layout,
        nodes: {
          ...baseDraft.layout.nodes,
          "merge-gate": { x: 464, y: 200 },
        },
      },
    };

    f.service.saveDraft({
      machineId: machine.machineId,
      expectedRevision: 0,
      document: checkoffDraft,
      requestId: "save-merge-gate",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 1,
      requestId: "publish-merge-gate",
    });

    const inst = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "start-merge-gate",
    });

    signal(f.service, inst.instanceId);
    await f.service.tick();

    const checkInv = f.adapter.starts.at(-1);
    expect(checkInv?.state.id).toBe("check");
    f.adapter.settle(checkInv!, {
      status: "quiescent",
      confirmedLive: false,
      result: { type: "succeeded", payload: {} },
    });
    f.advance(35_000);
    await f.service.tick();
    await f.service.tick();

    const handlers = createStateMachineRpcHandlers(f.service, {
      listEnvironments: async () => [ENVIRONMENT],
    });

    const sidebarRes = stateMachinesRpc.sm_sidebar_list.output.parse(
      await handlers.sm_sidebar_list({ projectId: "project" }, ownerRpcContext),
    );

    if (!sidebarRes.ok) throw new Error(sidebarRes.error.message);

    const sidebarInst = sidebarRes.value[0]?.instances[0];
    expect(sidebarInst?.openCheckoffCount).toBe(1);
    expect(sidebarInst?.openBlockedCount).toBe(0);
    expect(sidebarInst?.cycles[0]?.attentionKind).toBe("checkoff");

    const slot = await mountMachine(machine.machineId, f);
    const user = userEvent.setup();

    expect(await slot.findByRole("heading", { name: "Approve PR merge" })).toBeTruthy();
    expect(slot.getAllByText("Ready to check off").length).toBeGreaterThanOrEqual(1);
    expect(slot.getByText("1 check-off")).toBeTruthy();

    await user.click(slot.getByRole("button", { name: "Approve & merge" }));

    expect(await slot.findByText("All clear · Everything is running or green")).toBeTruthy();
  }, 40_000);

  test("cycles skipped warnings and dismisses them cleanly", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Sentry Triage Deck",
      requestId: "create-sentry-deck",
    });

    const draft = createSentryAutoSolveDraft({
      machineId: machine.machineId,
      environmentId: "environment",
      defaultExecution: {
        providerId: "codex",
        model: "gpt-6.1-sol",
        reasoningLevel: "max",
      },
    });

    f.service.saveDraft({
      machineId: machine.machineId,
      expectedRevision: 0,
      document: draft,
      requestId: "save-sentry-deck",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 1,
      requestId: "publish-sentry-deck",
    });

    const inst = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "start-sentry-deck",
    });

    await f.service.tick();
    const checkInv = f.adapter.starts.at(-1)!;

    f.adapter.settle(checkInv, {
      status: "quiescent",
      confirmedLive: false,
      result: {
        type: "result",
        outcome: "issue-found",
        payload: {
          runId: "run_deck_1",
          activeRouteId: "route_1",
          issueKey: "OMNYO-91",
          issueId: "91",
          shortId: "OMNYO-91",
          issueTitle: "Sidebar crash on empty cycle",
          issueUrl: "https://sentry.io/issues/91/",
          issueSummary: "Null dereference on panel open",
          worktreePath: "/tmp/wt",
          branch: "fix/omnyo-91",
          baseBranch: "main",
          baseSha: "a".repeat(40),
          githubRepository: "example/omnyo",
        },
      },
    });
    f.advance(35_000);
    await f.service.tick();
    await f.service.tick();

    const reproInv = f.adapter.starts.at(-1)!;
    expect(reproInv.state.id).toBe("reproduce");
    f.adapter.settle(reproInv, {
      status: "quiescent",
      confirmedLive: false,
      result: { type: "failed", payload: { reason: "Timed out spinning test harness" } },
    });
    f.advance(35_000);
    await f.service.tick();
    await f.service.tick();

    const cleanupInv = f.adapter.starts.at(-1)!;
    expect(cleanupInv.state.id).toBe("cleanup");
    f.adapter.settle(cleanupInv, {
      status: "quiescent",
      confirmedLive: false,
      result: { type: "result", outcome: "cleaned", payload: {} },
    });
    f.advance(35_000);
    await f.service.tick();
    await f.service.tick();

    const slot = await mountMachine(machine.machineId, f);

    expect(await slot.findByText("Skipped run")).toBeTruthy();
    expect(slot.getAllByText(/Sidebar crash on empty cycle/).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(slot.getByRole("button", { name: "Dismiss warning" }));

    await waitFor(() =>
      expect(slot.queryByText("All clear · Everything is running or green")).toBeTruthy(),
    );

    const view = f.service.inspectInstance({ instanceId: inst.instanceId });
    expect(view.machineId).toBe(machine.machineId);
  });

  test("dismisses all skipped warnings in one click when multiple skipped items exist", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Sentry Multi Skip",
      requestId: "create-sentry-multi-skip",
    });

    const draft = createSentryAutoSolveDraft({
      machineId: machine.machineId,
      environmentId: "environment",
      defaultExecution: {
        providerId: "codex",
        model: "gpt-6.1-sol",
        reasoningLevel: "max",
      },
    });

    f.service.saveDraft({
      machineId: machine.machineId,
      expectedRevision: 0,
      document: draft,
      requestId: "save-sentry-multi-skip",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 1,
      requestId: "publish-sentry-multi-skip",
    });

    await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "start-sentry-multi-skip",
    });

    const skipIssue = async (runId: string, issueId: string, title: string) => {
      await f.service.tick();
      const checkInv = f.adapter.starts.at(-1)!;
      expect(checkInv.state.id).toBe("check-issues");
      f.adapter.settle(checkInv, {
        status: "quiescent",
        confirmedLive: false,
        result: {
          type: "result",
          outcome: "issue-found",
          payload: {
            runId,
            activeRouteId: "route_1",
            issueKey: `OMNYO-${issueId}`,
            issueId,
            shortId: `OMNYO-${issueId}`,
            issueTitle: title,
            issueUrl: `https://sentry.io/issues/${issueId}/`,
            issueSummary: title,
            worktreePath: "/tmp/wt",
            branch: `fix/omnyo-${issueId}`,
            baseBranch: "main",
            baseSha: "a".repeat(40),
            githubRepository: "example/omnyo",
          },
        },
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();

      const reproInv = f.adapter.starts.at(-1)!;
      expect(reproInv.state.id).toBe("reproduce");
      f.adapter.settle(reproInv, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "failed", payload: { reason: "Timed out spinning test harness" } },
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();

      const cleanupInv = f.adapter.starts.at(-1)!;
      expect(cleanupInv.state.id).toBe("cleanup");
      f.adapter.settle(cleanupInv, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "result", outcome: "cleaned", payload: {} },
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();
    };

    await skipIssue("run_skip_1", "101", "First skipped bug");
    f.advance(960_000);
    await f.service.tick();
    await skipIssue("run_skip_2", "102", "Second skipped bug");

    const slot = await mountMachine(machine.machineId, f);
    const dismissAll = await slot.findByRole("button", { name: "Dismiss all warnings (2)" });
    fireEvent.click(dismissAll);

    await waitFor(() =>
      expect(slot.queryByText("All clear · Everything is running or green")).toBeTruthy(),
    );
  }, 40_000);
});

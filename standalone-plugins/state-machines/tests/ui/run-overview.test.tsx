import { ownerRpcContext } from "../rpc-context.js";
import {
  loadPluginApp,
  type PluginRpcTestHandlers,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { stateMachinesRpc } from "../../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../../src/rpc.js";
import { createSentryAutoSolveDraft } from "../../templates/index.js";
import { setup } from "../runtime-fixtures.js";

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

describe("CTO RunOverviewScreen", () => {
  test("renders root cause, replication strategy, fix, gates, and navigates step chats", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Omnyo Sentry Auto-Solve",
      requestId: "create-overview",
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
      requestId: "save-overview",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 1,
      requestId: "publish-overview",
    });

    const inst = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "start-overview",
    });

    const completeStep = async (
      expectedStateId: string,
      outcome: string,
      payload: Record<string, string | number | boolean> = {},
    ) => {
      await f.service.tick();
      const inv = f.adapter.starts.at(-1)!;
      expect(inv.state.id).toBe(expectedStateId);
      f.adapter.settle(inv, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "result", outcome, payload },
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();

      return inv;
    };

    await completeStep("check-issues", "issue-found", {
      runId: "run_cto_42",
      activeRouteId: "route_1",
      issueKey: "OMNYO-M",
      issueId: "42",
      shortId: "OMNYO-M",
      issueTitle: "Provider request failed: unknown",
      issueUrl: "https://sentry.io/issues/42/",
      issueSummary: "codex/provider.ts:88 throws unhandled unknown error",
      worktreePath: "/tmp/wt",
      branch: "fix/omnyo-m",
      baseBranch: "main",
      baseSha: "a".repeat(40),
      githubRepository: "example/omnyo",
    });

    const reproInv = await completeStep("reproduce", "reproduced", {
      reproEnvironment: "Mac Pro · node 24",
      reproCommand: "pnpm test tests/provider.test.ts -t unknown",
      rootCause: "Fallback switch in provider.ts drops unknown error code.",
    });

    await completeStep("solve", "fixed", {
      commitSha: "b".repeat(40),
      summary: "Map unknown provider rejection into structured error.",
      verificationReport: "14/14 vitest provider tests passed.",
    });

    const app = await loadPluginApp(() => import("../../app.js"));
    const panel = app.navPanels[0]!;

    const slot = await renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
      { component: panel.component },
      { subPath: `m/${machine.machineId}/i/${inst.instanceId}/run/run_cto_42` },
      { rpc: buildRpc(f), context: { projectId: "project" } },
    );

    expect(await slot.findByText("Provider request failed: unknown")).toBeTruthy();
    expect(slot.getByText("1 · Root cause")).toBeTruthy();
    expect(slot.getByText("2 · Replication strategy")).toBeTruthy();
    expect(slot.getByText("3 · Root cause fix")).toBeTruthy();
    expect(slot.getByText("4 · Final result & gates")).toBeTruthy();
    expect(slot.getByText("Fallback switch in provider.ts drops unknown error code.")).toBeTruthy();
    expect(slot.getByText("pnpm test tests/provider.test.ts -t unknown")).toBeTruthy();
    expect(
      slot.getAllByText("Map unknown provider rejection into structured error.").length,
    ).toBeGreaterThanOrEqual(1);
    expect(slot.getByText("Replicated")).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: /Open repro chat/i }));
    expect(slot.inspection.navigateCalls).toContainEqual(
      expect.objectContaining({
        method: "toThread",
        threadId: `thread-${reproInv.attemptId}`,
      }),
    );
  });

  test("marks uncertain reproduction failed without leaking raw env id or error code into root cause", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Omnyo Sentry Auto-Solve",
      requestId: "create-overview-uncertain",
    });

    const draft = createSentryAutoSolveDraft({
      machineId: machine.machineId,
      environmentId: "env_qqxmx2mmse",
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
      requestId: "save-overview-uncertain",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 1,
      requestId: "publish-overview-uncertain",
    });

    const inst = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "env_qqxmx2mmse",
      home: { kind: "none" },
      requestId: "start-overview-uncertain",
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
          runId: "run_cto_uncertain",
          activeRouteId: "route_1",
          issueKey: "OMNYO-21",
          issueId: "21",
          shortId: "OMNYO-21",
          issueTitle: "Broken model startup",
          issueUrl: "https://sentry.io/issues/21/",
          issueSummary: "Pre-launch rejection",
          worktreePath: "/tmp/wt",
          branch: "fix/omnyo-21",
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
      status: "uncertain",
      confirmedLive: false,
      reason: "CAPABILITY_UNAVAILABLE: selected model or reasoning level unavailable",
    });
    f.advance(35_000);
    await f.service.tick();
    await f.service.tick();

    const handlers = createStateMachineRpcHandlers(f.service, {
      listEnvironments: async () => [ENVIRONMENT],
    });

    const cycleRes = stateMachinesRpc.sm_cycle_inspect.output.parse(
      await handlers.sm_cycle_inspect(
        { instanceId: inst.instanceId, cycleKey: "run_cto_uncertain" },
        ownerRpcContext,
      ),
    );

    if (!cycleRes.ok) throw new Error(cycleRes.error.message);

    expect(cycleRes.value.reproduction.status).toBe("failed");
    expect(cycleRes.value.reproduction.environment).toBeNull();
    expect(cycleRes.value.rootCause.summary).toBeNull();

    const app = await loadPluginApp(() => import("../../app.js"));
    const panel = app.navPanels[0]!;

    const slot = await renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
      { component: panel.component },
      { subPath: `m/${machine.machineId}/i/${inst.instanceId}/run/run_cto_uncertain` },
      { rpc: buildRpc(f), context: { projectId: "project" } },
    );

    expect(await slot.findByText("Broken model startup")).toBeTruthy();
    expect(slot.getAllByText("Failed").length).toBeGreaterThanOrEqual(1);
    expect(slot.getAllByText("Selected AI model isn't available").length).toBeGreaterThanOrEqual(1);
    expect(
      slot.getByText("Not reached yet — this run stopped before identifying the bug's root cause."),
    ).toBeTruthy();
    expect(slot.queryByText("env_qqxmx2mmse")).toBeNull();
  });
});

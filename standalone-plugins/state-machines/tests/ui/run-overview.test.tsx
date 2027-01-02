import { ownerRpcContext } from "../rpc-context.js";
import { buildUiRpc } from "../ui-rpc.js";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { stateMachinesRpc } from "../../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../../src/rpc.js";
import { setup, startSentryMachine } from "../runtime-fixtures.js";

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

describe("CTO RunOverviewScreen", () => {
  test("renders root cause, replication strategy, fix, gates, and navigates step chats", async () => {
    const f = fixture();

    const { machine, inst } = await startSentryMachine(f, {
      name: "Omnyo Sentry Auto-Solve",
      requestSuffix: "overview",
      environmentId: "environment",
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

    f.adapter.agentAdmission = async () =>
      "Mac Pro is busy. Work will start automatically when capacity returns.";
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

    const queued = f.service.inspectInstance({ instanceId: inst.instanceId });
    expect(queued).toMatchObject({ stateId: "reproduce", phase: "queued", unknownOutcomes: [] });
    expect(f.service.listAttention()).toEqual([]);
    expect(f.adapter.starts.map((entry) => entry.state.id)).toEqual(["check-issues"]);

    const app = await loadPluginApp(() => import("../../app.js"));
    const panel = app.navPanels[0]!;

    const waiting = await renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
      { component: panel.component },
      { subPath: `m/${machine.machineId}/i/${inst.instanceId}/run/run_cto_42` },
      { rpc: buildUiRpc(f.service, ENVIRONMENT), context: { projectId: "project" } },
    );

    expect(
      await waiting.findByText(/Mac Pro is busy\. Work will start automatically/),
    ).toBeTruthy();
    expect(waiting.queryByText("Needs your input")).toBeNull();
    expect(waiting.queryByText("Running checks")).toBeNull();
    cleanup();
    f.adapter.agentAdmission = async () => null;

    const reproInv = await completeStep("reproduce", "reproduced", {
      reproEnvironment: "Mac Pro · node 24",
      reproCommand: "pnpm test tests/provider.test.ts -t unknown",
      rootCause: "Fallback switch in provider.ts drops unknown error code.",
    });

    expect(reproInv.attemptId).toBe(queued.steps[0]?.attemptId);
    expect(f.adapter.starts.filter((entry) => entry.state.id === "reproduce")).toHaveLength(1);
    await completeStep("solve", "fixed", {
      commitSha: "b".repeat(40),
      summary: "Map unknown provider rejection into structured error.",
      verificationReport: "14/14 vitest provider tests passed.",
    });

    const slot = await renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
      { component: panel.component },
      { subPath: `m/${machine.machineId}/i/${inst.instanceId}/run/run_cto_42` },
      { rpc: buildUiRpc(f.service, ENVIRONMENT), context: { projectId: "project" } },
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

    const { machine, inst } = await startSentryMachine(f, {
      name: "Omnyo Sentry Auto-Solve",
      requestSuffix: "overview-uncertain",
      environmentId: "env_qqxmx2mmse",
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
      { rpc: buildUiRpc(f.service, ENVIRONMENT), context: { projectId: "project" } },
    );

    expect(await slot.findByText("Broken model startup")).toBeTruthy();
    expect(slot.getAllByText("Failed").length).toBeGreaterThanOrEqual(1);
    expect(slot.getByText("Couldn't confirm whether this step ran")).toBeTruthy();
    expect(slot.queryByRole("button", { name: "Check outcome" })).toBeNull();
    expect(slot.queryByText("Input required")).toBeNull();
    expect(slot.queryByText("Needs your input")).toBeNull();
    expect(
      slot.getByText("Not reached yet — this run stopped before identifying the bug's root cause."),
    ).toBeTruthy();
    expect(slot.queryByText("env_qqxmx2mmse")).toBeNull();
  });
});

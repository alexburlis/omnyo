import { ownerRpcContext } from "../rpc-context.js";
import { buildUiRpc } from "../ui-rpc.js";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";

import type { EditorDraft } from "../../src/definition/draft.js";
import { stateMachinesRpc } from "../../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../../src/rpc.js";
import { createLocalCheckLoop } from "../../templates/index.js";
import { publish, setup, signal, startSentryMachine } from "../runtime-fixtures.js";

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

async function mountMachine(machineId: string, f: Fixture) {
  const app = await loadPluginApp(() => import("../../app.js"));
  const panel = app.navPanels[0]!;

  return renderSlot<PluginNavPanelProps, typeof stateMachinesRpc>(
    { component: panel.component },
    { subPath: `m/${machineId}` },
    { rpc: buildUiRpc(f.service, ENVIRONMENT), context: { projectId: "project" } },
  );
}

async function skipIssue(
  f: Fixture,
  runId: string,
  issueId: string,
  title: string,
  issueSummary = title,
) {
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
        issueSummary,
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

    const { machine, inst } = await startSentryMachine(f, {
      name: "Sentry Triage Deck",
      requestSuffix: "sentry-deck",
      environmentId: "environment",
    });

    await skipIssue(
      f,
      "run_deck_1",
      "91",
      "Sidebar crash on empty cycle",
      "Null dereference on panel open",
    );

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

    const { machine } = await startSentryMachine(f, {
      name: "Sentry Multi Skip",
      requestSuffix: "sentry-multi-skip",
      environmentId: "environment",
    });

    await skipIssue(f, "run_skip_1", "101", "First skipped bug");
    f.advance(960_000);
    await f.service.tick();
    await skipIssue(f, "run_skip_2", "102", "Second skipped bug");

    const slot = await mountMachine(machine.machineId, f);
    const dismissAll = await slot.findByRole("button", { name: "Dismiss all warnings (2)" });
    fireEvent.click(dismissAll);

    await waitFor(() =>
      expect(slot.queryByText("All clear · Everything is running or green")).toBeTruthy(),
    );
  }, 40_000);
});

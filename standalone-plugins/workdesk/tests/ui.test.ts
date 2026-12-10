import "./dom-setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { act, fireEvent, waitFor } from "@testing-library/react";
import plugin from "../server";
import type { rpcContract } from "../server";

const app = await loadPluginApp(() => import("../views"));
async function setup(t: { after: (fn: () => void | Promise<void>) => void }) {
  const h = createFakePluginHost({
    pluginId: "workdesk",
    sdk: {
      threads: {
        get: async () =>
          makeThreadResponse({
            id: "source-a",
            projectId: "project-a",
            title: "Release approval",
          }),
      },
      projects: { get: async () => ({ id: "project-a", name: "Nimbus" }) },
    },
  });
  await plugin(h.api);
  t.after(() => h.harness.lifecycle.dispose());
  const action = JSON.parse(
    (await h.harness.behavior.callAgentTool(
      "workdesk_report",
      {
        kind: "action",
        key: "approve-v24",
        area: "Mac release",
        summary:
          "Approve v2.4 website and updater publication; release is blocked.",
        reason: "Only Sam can approve production publication.",
        priority: 1,
      },
      { threadId: "source-a" },
    )) as string,
  );
  const rpc: any = Object.fromEntries(
    ["list", "overview", "edit", "decide"].map((method) => [
      method,
      (input: unknown) => h.harness.behavior.callRpc(method, input),
    ]),
  );
  return { h, action, rpc };
}
test("overview supports priority override, completion and archived source navigation", async (t) => {
  const { h, action, rpc } = await setup(t);
  await h.harness.behavior.emitThreadEvent("thread.archived", {
    thread: makeThreadResponse({ id: "source-a" }),
  });
  const view = renderSlot(app.navPanels[0], { subPath: "" }, { rpc });
  t.after(() => view.unmount());
  await view.findByText(action.summary);
  assert.ok(view.getByText("P1", { selector: "span.wd-priority" }));
  fireEvent.click(view.getByText(action.summary));
  fireEvent.change(view.getByLabelText(`Priority for ${action.summary}`), {
    target: { value: "3" },
  });
  await waitFor(() =>
    assert.ok(view.getByText("P3", { selector: "span.wd-priority" })),
  );
  fireEvent.click(view.getByRole("button", { name: /Open chat/ }));
  assert.deepEqual(view.navigateCalls.at(-1), {
    method: "toThread",
    threadId: "source-a",
  });
  fireEvent.click(
    view.getByRole("button", { name: `Complete: ${action.summary}` }),
  );
  await waitFor(() => assert.ok(view.getByText("No actions in this view.")));
  fireEvent.change(view.getByLabelText("Action status"), {
    target: { value: "done" },
  });
  await view.findByText(action.summary);
});
test("reconnection refreshes missed changes and project filters send scoped queries", async (t) => {
  const { h, rpc } = await setup(t);
  const view = renderSlot(app.navPanels[0], { subPath: "" }, { rpc });
  t.after(() => view.unmount());
  await view.findByText(/Approve v2.4/);
  await view.behavior.setRealtimeConnectionState("reconnecting");
  await h.harness.behavior.callAgentTool(
    "workdesk_report",
    {
      kind: "work",
      key: "verified-sync",
      area: "Sync",
      summary: "Verified reconnect on the physical iPhone.",
      outcome: "verified",
      evidence: "Physical iPhone 14 Pro reconnect succeeded.",
    },
    { threadId: "source-a" },
  );
  await view.behavior.setRealtimeConnectionState("connected");
  await view.findByText("Verified reconnect on the physical iPhone.");
  fireEvent.change(view.getByLabelText("Project"), {
    target: { value: "project-a" },
  });
  await waitFor(() =>
    assert.ok(
      view.rpcCalls.some(
        (c: any) => c.method === "list" && c.input.projectId === "project-a",
      ),
    ),
  );
});
test("sidebar footer opens the drawer without a floating launcher and navigates to the overview", async (t) => {
  const { action, rpc } = await setup(t);
  const view = renderSlot(app.appOverlays[0], {}, { rpc });
  t.after(() => view.unmount());
  assert.equal(view.container.querySelector(".wd-global, .wd-launcher"), null);
  assert.equal(view.queryByRole("button"), null);
  const footer = app.experimentalSidebarFooterItems.find(
    (item) => item.id === "actions",
  );
  assert.equal(footer?.kind, "action");
  assert.equal(footer.label, "Your actions");
  await act(async () => {
    await footer.onActivate({ openPluginDetails() {} });
  });
  await view.findByRole("dialog");
  await view.findByText(action.summary);
  fireEvent.click(view.getByRole("button", { name: "Open Workdesk" }));
  assert.deepEqual(view.navigateCalls.at(-1), {
    method: "toPluginPanel",
    path: "overview",
  });
});

test("chat resolution updates open dashboard; dashboard reopen returns to fresh chat context", async (t) => {
  const { h, action, rpc } = await setup(t);
  const page = renderSlot(app.navPanels[0], { subPath: "" }, { rpc });
  t.after(() => page.unmount());
  await page.findByText(action.summary);
  const evidence =
    "Sam approved v2.4 website and updater publication in the source chat.";
  await h.harness.behavior.callAgentTool(
    "workdesk_resolve",
    { id: action.id, revision: action.revision, evidence },
    { threadId: "source-a" },
  );
  assert.ok(
    h.harness.inspection.realtimeSignals.some((s) => s.channel === "changed"),
  );
  await page.behavior.emitRealtime("changed", {});
  await page.findByText("No actions in this view.");
  fireEvent.change(page.getByLabelText("Action status"), {
    target: { value: "done" },
  });
  await page.findByText(action.summary);
  fireEvent.click(page.getByText(action.summary));
  await page.findByText(evidence);
  fireEvent.click(page.getByRole("button", { name: "Reopen" }));
  await page.findByText("No actions in this view.");
  const context = JSON.parse(
    (await h.harness.behavior.callAgentTool(
      "workdesk_context",
      {},
      { threadId: "source-a" },
    )) as string,
  );
  assert.equal(context.items[0].status, "open");
  assert.equal(context.items[0].resolution, null);
});

test("approval controls deliver the scoped choice and remove it from the open inbox", async (t) => {
  const { h, rpc } = await setup(t);
  const summary = "Approve exact v2.5 release to the website only.";
  await h.harness.behavior.callAgentTool(
    "workdesk_report",
    {
      kind: "action",
      key: "approval-v25",
      area: "Release",
      summary,
      reason: "Publication requires Sam",
      approval: true,
    },
    { threadId: "source-a" },
  );
  h.harness.inspection.sdk.stub("threads.send", () => ({
    ok: true,
    delivery: "sent",
  }));
  const view = renderSlot(app.navPanels[0], { subPath: "" }, { rpc });
  t.after(() => view.unmount());
  await view.findByText(summary);
  assert.ok(view.getByRole("button", { name: `Decline: ${summary}` }));
  assert.equal(
    view.queryByRole("button", { name: `Complete: ${summary}` }),
    null,
  );
  fireEvent.click(view.getByRole("button", { name: `Approve: ${summary}` }));
  await waitFor(() => assert.ok(!view.queryByText(summary)));
  const calls = h.harness.inspection.sdk.callsTo("threads.send");
  assert.equal(calls.length, 1);
  fireEvent.change(view.getByLabelText("Action status"), {
    target: { value: "done" },
  });
  await view.findByText(summary);
  await view.findByText("Approved");
});

test("decline removes the card and updates counts and drawer without a realtime event", async (t) => {
  const { h, rpc } = await setup(t);
  const summary = "Publish v2.5 website release";
  await h.harness.behavior.callAgentTool(
    "workdesk_report",
    {
      kind: "action",
      key: "silent-decline",
      area: "Release",
      summary,
      reason: "Publication needs approval",
      approval: true,
    },
    { threadId: "source-a" },
  );
  const page = renderSlot(app.navPanels[0], { subPath: "" }, { rpc });
  t.after(() => page.unmount());
  await page.findByText(summary);
  assert.equal(page.container.querySelector(".wd-status b")?.textContent, "2");
  fireEvent.click(page.getByRole("button", { name: `Decline: ${summary}` }));
  await waitFor(() => {
    assert.ok(!page.queryByText(summary));
    assert.equal(
      page.container.querySelector(".wd-status b")?.textContent,
      "1",
    );
  });
  assert.equal(h.harness.inspection.sdk.callsTo("threads.send").length, 0);
  assert.equal(h.harness.inspection.sdk.callsTo("threads.unarchive").length, 0);
  page.unmount();
  const drawer = renderSlot(app.appOverlays[0], {}, { rpc });
  t.after(() => drawer.unmount());
  const footer = app.experimentalSidebarFooterItems.find(
    (item) => item.id === "actions",
  );
  assert.equal(footer?.kind, "action");
  await act(async () => {
    await footer.onActivate({ openPluginDetails() {} });
  });
  await drawer.findByRole("dialog");
  await waitFor(() =>
    assert.equal(
      drawer.getByRole("dialog").querySelectorAll(".wd-card").length,
      1,
    ),
  );
  assert.ok(!drawer.queryByText(summary));
});

test("returning to Workdesk refreshes missed edits and long notes use bounded bullets", async (t) => {
  const { h, action, rpc } = await setup(t);
  const note =
    "Confirm the existing account settings. " +
    "Detailed supporting context. ".repeat(30);
  const db = h.api.storage.database();
  db.prepare(
    "UPDATE records SET data=json_set(data,'$.details',?) WHERE id=?",
  ).run(note, action.id);
  const page = renderSlot(app.navPanels[0], { subPath: "" }, { rpc });
  t.after(() => page.unmount());
  await page.findByText(action.summary);
  assert.ok(
    (page.container.querySelector(".wd-notes")?.textContent?.length ?? 1000) <
      note.length * 0.2,
  );
  assert.ok(
    page.container
      .querySelector(".wd-full-notes .wd-pre")
      ?.textContent?.includes(note),
  );
  assert.equal(
    page.container.querySelector(".wd-full-notes")?.hasAttribute("open"),
    false,
  );
  await h.harness.behavior.callRpc("edit", {
    id: action.id,
    operation: "done",
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await page.findByText("No actions in this view.");
  assert.equal(page.container.querySelector(".wd-status b")?.textContent, "0");
});

test("SM-004: RecordRow locks concurrent submissions and guards unmounted completion", async (t) => {
  const { h, rpc } = await setup(t);
  const summary = "Approve v2.6 exact release.";
  await h.harness.behavior.callAgentTool(
    "workdesk_report",
    {
      kind: "action",
      key: "approve-v26",
      area: "Release",
      summary,
      reason: "Needs approval",
      approval: true,
    },
    { threadId: "source-a" },
  );

  let releaseDecide: (() => void) | null = null;
  let decideCalls = 0;
  const wrappedRpc = {
    ...rpc,
    decide(input: unknown) {
      decideCalls++;
      return new Promise((resolve) => {
        releaseDecide = () => resolve(rpc.decide(input));
      });
    },
  };
  h.harness.inspection.sdk.stub("threads.send", () => ({
    ok: true,
    delivery: "sent",
  }));

  const page = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    { rpc: wrappedRpc },
  );
  t.after(() => page.unmount());
  const approveButton = await page.findByRole("button", {
    name: `Approve: ${summary}`,
  });

  fireEvent.click(approveButton);
  fireEvent.click(approveButton);
  assert.equal(decideCalls, 1);

  page.unmount();
  await act(async () => {
    releaseDecide?.();
  });
});

test("SM-005: importantOnly clears until even when custom To date was set, and toggling off restores it", async (t) => {
  const { h, rpc } = await setup(t);
  await h.harness.behavior.callAgentTool(
    "workdesk_report",
    {
      kind: "work",
      key: "shipped-v26",
      area: "Release",
      summary: "Shipped v2.6.",
      outcome: "shipped",
      evidence: "Released cleanly.",
      important: true,
      reason: "Major release.",
    },
    { threadId: "source-a" },
  );

  const listCalls: Array<Record<string, unknown>> = [];
  const wrappedRpc = {
    ...rpc,
    list(input: Record<string, unknown>) {
      listCalls.push(input);
      return rpc.list(input);
    },
  };

  const page = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    { rpc: wrappedRpc },
  );
  t.after(() => page.unmount());
  await page.findByText("Work ledger");

  fireEvent.click(page.getByRole("button", { name: "Custom" }));
  fireEvent.change(page.getByLabelText("From date"), {
    target: { value: "2026-09-01T00:00" },
  });
  fireEvent.change(page.getByLabelText("To date"), {
    target: { value: "2026-09-10T00:00" },
  });

  await waitFor(() =>
    assert.ok(
      listCalls.some(
        (c) => c.kind === "work" && c.since !== null && c.until !== null,
      ),
    ),
  );

  const countBefore = listCalls.length;
  fireEvent.click(page.getByRole("button", { name: /Important/ }));

  await waitFor(() => {
    const importantCalls = listCalls
      .slice(countBefore)
      .filter((c) => c.kind === "work" && c.importantOnly === true);
    assert.ok(importantCalls.length >= 1);
    assert.equal(importantCalls.at(-1)?.since, null);
    assert.equal(importantCalls.at(-1)?.until, null);
  });

  const countBeforeRestore = listCalls.length;
  fireEvent.click(page.getByRole("button", { name: /Important/ }));
  await waitFor(() => {
    const restoredCalls = listCalls
      .slice(countBeforeRestore)
      .filter((c) => c.kind === "work" && c.importantOnly === false);
    assert.ok(restoredCalls.length >= 1);
    assert.ok(restoredCalls.at(-1)?.since !== null);
    assert.ok(restoredCalls.at(-1)?.until !== null);
  });
});

test("SM-006: changing filters from page > 0 fetches offset 0 once without a stale-page RPC", async (t) => {
  const { rpc } = await setup(t);
  const items = Array.from({ length: 50 }, (_, index) => ({
    id: `act-${index}`,
    key: `act-${index}`,
    kind: "action",
    projectId: "project-a",
    projectName: "Nimbus",
    area: "Core",
    repo: "",
    summary: `Action item ${index}`,
    details: "",
    reason: "User check required",
    evidence: "",
    outcome: "identified",
    priority: 2,
    userPriority: null,
    status: "open",
    snoozedUntil: null,
    dueAt: null,
    important: false,
    seenAt: null,
    createdAt: "2026-09-21T10:00:00Z",
    updatedAt: "2026-09-21T10:00:00Z",
    revision: `rev-${index}`,
    approval: false,
    approvalThreadId: null,
    decision: null,
    resolution: null,
    sources: [],
  }));

  const actionListCalls: Array<Record<string, unknown>> = [];
  const wrappedRpc = {
    ...rpc,
    list(input: Record<string, unknown>) {
      if (input.kind === "action") {
        actionListCalls.push(input);
        return Promise.resolve({
          items: input.offset === 0 ? items : items.slice(0, 5),
          total: 55,
        });
      }
      return rpc.list(input);
    },
    overview() {
      return Promise.resolve({
        open: 55,
        urgent: 0,
        important: 0,
        startedAt: "2026-09-20T00:00:00Z",
        projects: [{ id: "project-a", name: "Nimbus" }],
        missing: [],
      });
    },
  };

  const page = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    { rpc: wrappedRpc },
  );
  t.after(() => page.unmount());
  await page.findByText("1–50 of 55");

  fireEvent.click(page.getByRole("button", { name: "Next" }));
  await page.findByText("51–55 of 55");

  const callsBeforeFilter = actionListCalls.length;
  fireEvent.change(page.getByLabelText("Search actions and work"), {
    target: { value: "needle" },
  });

  await page.findByText("1–50 of 55");
  const filterCalls = actionListCalls.slice(callsBeforeFilter);
  assert.equal(filterCalls.length, 1);
  assert.equal(filterCalls[0]?.search, "needle");
  assert.equal(filterCalls[0]?.offset, 0);
});

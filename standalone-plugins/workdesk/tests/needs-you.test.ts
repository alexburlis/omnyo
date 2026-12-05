import "./dom-setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { act, waitFor } from "@testing-library/react";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import plugin from "../server";

test("real Workdesk actions stay global; Archive and Undo preserve approval authority", async (t) => {
  const host = createFakePluginHost({
    pluginId: "workdesk",
    sdk: {
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({
            id: threadId,
            projectId: threadId === "source-a" ? "alpha" : "beta",
            title: "Source",
          }),
      },
      projects: {
        get: async ({ projectId }) => ({ id: projectId, name: projectId }),
      },
    },
  });

  await plugin(host.api);
  t.after(() => host.harness.lifecycle.dispose());

  for (const [threadId, approval] of [
    ["source-a", false],
    ["source-b", true],
  ] as const) {
    await host.harness.behavior.callAgentTool(
      "workdesk_report",
      {
        kind: "action",
        key: threadId,
        area: "Release",
        summary: approval ? "Approval action" : "Ordinary action",
        reason: "Only the owner can decide",
        priority: 1,
        approval,
      },
      { threadId },
    );
  }

  const app = await loadPluginApp(() => import("../views"));

  const source = app.needsYouSources.find(
    (entry) => entry.id === "open-actions",
  );

  assert.ok(source);
  const useSourceItems = source.useItems;
  let current: readonly ExperimentalNeedsYouItem[] = [];

  function Source() {
    current = useSourceItems();

    return React.createElement(
      "output",
      { "aria-label": "Workdesk source" },
      current.map((item) => item.title).join("|"),
    );
  }

  const slot = renderSlot(
    { component: Source },
    {},
    {
      projectScope: { projectId: "alpha" },
      rpc: {
        list: (input) => host.harness.behavior.callRpc("list", input),
        edit: (input) => host.harness.behavior.callRpc("edit", input),
      },
    },
  );

  t.after(() => slot.lifecycle.unmount());
  await waitFor(() => assert.equal(current.length, 2));
  assert.deepEqual(
    new Set(current.map((item) => item.projectId)),
    new Set(["alpha", "beta"]),
  );
  const ordinary = current.find((item) => item.title === "Ordinary action");
  assert.ok(ordinary);
  const undo = await act(async () => ordinary.dismiss());
  await waitFor(() => assert.equal(current.length, 1));
  await act(async () => undo());
  await waitFor(() => assert.equal(current.length, 2));
  const approval = current.find((item) => item.title === "Approval action");
  assert.ok(approval);

  const editsBefore = slot.inspection.rpcCalls.filter(
    (call) => call.method === "edit",
  ).length;

  const restore = await act(async () => approval.dismiss());
  await waitFor(() => assert.equal(current.length, 1));
  assert.equal(
    slot.inspection.rpcCalls.filter((call) => call.method === "edit").length,
    editsBefore,
  );
  await act(async () => restore());
  await waitFor(() => assert.equal(current.length, 2));
  assert.equal(
    slot.inspection.rpcCalls.some((call) => call.method === "decide"),
    false,
  );
});

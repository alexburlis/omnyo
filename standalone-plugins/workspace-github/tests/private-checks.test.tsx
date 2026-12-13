// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { watchContract } from "../bot-watch-contract.js";
import { fixture, owner } from "../testing/watch.js";
import { resetGithubReadModelsForTest } from "../data.js";

afterEach(() => {
  cleanup();
  resetGithubReadModelsForTest();
});

it("watches the selected assignment, keeps a dismissed draft dated and returns focus on cancel", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const f = fixture();
  f.state.draft = true;
  const repo = "acme/web";

  const detail = {
    repo,
    number: 84,
    title: "Review",
    state: "DRAFT",
    author: "author",
    body: "Body",
    labels: [],
    assignees: [],
    url: "https://github.com/acme/web/pull/84",
    updatedAt: "2026-10-23T00:00:00Z",
    comments: [],
    checks: [],
    files: [],
    reviews: [],
    reviewThreads: [],
    reviewRequests: [],
    baseRefName: "base",
    headRefName: "main",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: "",
    mergeStateStatus: "CLEAN",
  };

  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "pulls/acme/web/84" },
    {
      rpc: {
        status: () => ({
          ghOk: true,
          ghState: "ready",
          repos: [{ repo, projectId: "web" }],
          projects: [{ id: "web", name: "Web" }],
          warnings: [],
          notices: [],
        }),
        listItems: () => ({ items: [] }),
        listLinks: () => ({ links: {} }),
        viewer: () => ({ login: "author" }),
        getPull: () => ({ pull: detail }),
        itemActions: () => ({
          canClose: false,
          canReopen: false,
          canMerge: false,
          mergeMethods: [],
          headOid: f.state.head,
          mergeBlockReason: null,
        }),
        privateChecks: async (raw) =>
          f.service.privateChecks(watchContract.privateChecks.input.parse(raw), owner),
      },
    },
  );

  try {
    const toggle = await slot.findByRole("button", { name: "Watch checks privately" });
    fireEvent.click(toggle);
    const select = await slot.findByRole("combobox", { name: "Project, bot and account" });
    expect(f.calls).toHaveLength(0);
    fireEvent.change(select, { target: { value: "grant-1" } });
    fireEvent.click(slot.getByText("Watch all checks"));
    await slot.findByText(/Draft · Watch only/);
    expect(slot.queryByRole("button", { name: "Investigate" })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: /Dismiss this attempt for A/ }));
    await slot.findByText("Attempt dismissed.");
    expect((await f.row()).evidence?.checks.find((c) => c.name === "A")?.dismissed).toBe(true);
    f.state.partial = true;
    fireEvent.click(slot.getByText("Refresh now"));
    await slot.findByText(/Stale evidence/);
    expect(
      slot.getByRole("button", { name: /Dismiss this attempt for B/ }).hasAttribute("disabled"),
    ).toBe(true);
    f.state.partial = false;
    f.state.head = "b".repeat(40);
    f.state.attempt = 2;
    f.state.draft = false;
    fireEvent.click(slot.getByText("Refresh now"));
    fireEvent.click(await slot.findByText("Acknowledge bbbbbbbb"));
    await waitFor(() => expect(slot.queryByText("Acknowledge bbbbbbbb")).toBeNull());
    const stop = slot.getByText("Stop watching");
    fireEvent.click(stop);
    const cancel = slot.getByText("Cancel");
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(document.activeElement).toBe(stop);
    expect((await f.row()).state).toBe("watching");
    fireEvent.click(stop);
    fireEvent.click(slot.getByText("Confirm stop"));
    await slot.findByText("Watch stopped.");
    expect((await f.row()).state).toBe("stopped");
    fireEvent.keyDown(slot.getByText("Watch all checks"), { key: "Escape" });
    expect(document.activeElement).toBe(toggle);
  } finally {
    slot.lifecycle.unmount();
    f.db.close();
  }
});

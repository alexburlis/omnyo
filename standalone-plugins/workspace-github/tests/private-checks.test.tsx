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

it.each([false, true])(
  "keeps the selected assignment through review and focus return (Work=%s)",
  async (work) => {
    const app = await loadPluginApp(() => import("../app"));
    const f = fixture();
    f.state.draft = true;
    const repo = "acme/web";

    const actions: string[] = [];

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
      { subPath: "pulls/acme/web/84" + (work ? "/work/task-1" : "") },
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
          privateInvestigation: (raw) => {
            const { action, revision, head, taskId } =
              watchContract.privateInvestigation.input.parse(raw);

            expect(taskId).toBe(work ? "task-1" : undefined);
            actions.push(action.kind);

            const base = {
              head,
              project: "Web",
              bot: "Reviewer",
              repo,
              prNumber: 84,
              checks: [{ name: "A", revision, url: detail.url, attempt: 2 }],
            };

            if (action.kind === "review")
              return {
                ...base,
                kind: "finding",
                review: {
                  decisionId: "d8ba729e-2524-41f2-837a-b87ed7b8faac",
                  host: "Mac",
                  model: "model",
                  reads: 1,
                  wallMs: 120000,
                  destination: "private details",
                },
                evidence: ["Selected steps"],
                checkout: null,
              };

            return {
              ...base,
              kind: "report",
              historical: false,
              edit: null,
              canShare: false,
              report: {
                observed: "Missing fixture",
                likelyCause: "Setup",
                next: "Inspect setup",
                classification: "insufficient-evidence",
                uncertainty: "Log only",
                reproduction: { kind: "skipped", reason: "Needs writable setup." },
              },
            };
          },
          privateChecks: async (raw) =>
            f.service.privateChecks(watchContract.privateChecks.input.parse(raw), owner),
        },
      },
    );

    try {
      const toggle = await slot.findByRole("button", { name: "Watch checks privately" });

      if (!work) fireEvent.click(toggle);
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
      const trigger = await slot.findByRole("button", { name: /^Investigate A · Attempt 2/ });
      fireEvent.click(trigger);
      await waitFor(() => expect(actions).toEqual(["review"]));
      const start = await slot.findByText("Investigate once");
      fireEvent.click(start);
      fireEvent.click(start);
      await slot.findByText(/Needs writable setup/);
      expect(actions).toEqual(["review", "diagnose"]);
      expect(slot.queryByText("Share with Work")).toBeNull();
      fireEvent.click(slot.getByText("Request a local fix"));
      const file = slot.getByLabelText("File in this pull request");
      expect(document.activeElement).toBe(file);
      fireEvent.keyDown(file, { key: "Escape" });
      expect(document.activeElement).toBe(slot.getByText("Request a local fix"));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(document.activeElement).toBe(trigger);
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
  },
);

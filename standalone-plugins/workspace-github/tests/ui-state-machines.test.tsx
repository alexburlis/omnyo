// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { useState } from "react";
import { LaunchStatus } from "../components/launch-status";
import { BulkMergeDialog } from "../components/bulk-merge";
import { ItemActions } from "../components/item-actions";
import { resetGithubReadModelsForTest, useViewer } from "../data";
import type { Item } from "../app-logic";

if (Element.prototype.scrollIntoView === undefined) {
  Element.prototype.scrollIntoView = () => {};
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetGithubReadModelsForTest();
});

function deferred<Value>() {
  let resolve: (value: Value) => void = () => {};

  let reject: (reason: Error) => void = () => {};

  const promise = new Promise<Value>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

function makePull(number: number): Item {
  return {
    repo: "acme/widgets",
    number,
    kind: "pr",
    title: `PR #${number}`,
    state: "OPEN",
    author: "octocat",
    labels: [],
    assignees: [],
    url: `https://github.com/acme/widgets/pull/${number}`,
    body: "",
    updatedAt: "2026-11-20T00:00:00Z",
  };
}

it("clears prior thread PR when PullPanelTab switches to an unlinked thread", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const tab = app.threadPanelActions[0]!;
  const Tab = tab.component;

  const pullDetail = {
    repo: "acme/widgets",
    number: 10,
    title: "Linked PR",
    state: "OPEN",
    author: "octocat",
    body: "",
    url: "https://github.com/acme/widgets/pull/10",
    createdAt: "2026-11-20T00:00:00Z",
    updatedAt: "2026-11-20T00:00:00Z",
    baseRefName: "main",
    headRefName: "fix",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    labels: [],
    assignees: [],
    reviewDecision: "",
    mergeStateStatus: "CLEAN",
    reviewRequests: [],
    checks: [],
    comments: [],
    reviews: [],
    reviewThreads: [],
    files: [],
  };

  const slot = renderSlot(
    tab,
    { threadId: "thread-a", params: null },
    {
      rpc: {
        pullForThread: (input) =>
          JSON.stringify(input).includes("thread-a")
            ? { pull: { repo: "acme/widgets", number: 10, environmentId: null } }
            : { pull: null },
        getPull: () => ({ pull: pullDetail }),
        listItems: () => ({ items: [] }),
        listLinks: () => ({ links: {} }),
        itemActions: () => ({
          canClose: true,
          canReopen: false,
          canMerge: false,
          mergeMethods: [],
          headOid: "a".repeat(40),
          mergeBlockReason: null,
        }),
      },
    },
  );

  try {
    expect(await slot.findByRole("heading", { name: "Linked PR" })).toBeTruthy();

    await act(async () => {
      slot.lifecycle.rerender(<Tab threadId="thread-b" params={null} />);
    });

    expect(
      await slot.findByText("No pull request is linked to this chat yet. Pick one:"),
    ).toBeTruthy();
    expect(slot.queryByRole("heading", { name: "Linked PR" })).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("recovers PickerMenu from initial load failure and avoids out-of-order IssueInspector clobber", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const panel = app.navPanels[0]!;
  let assigneeLoads = 0;
  const firstWrite = deferred<{ ok: true; assignees: string[] }>();
  const secondWrite = deferred<{ ok: true; assignees: string[] }>();
  let writeCount = 0;

  const issue = {
    repo: "acme/widgets",
    number: 12,
    title: "Editable issue",
    state: "OPEN",
    author: "octocat",
    body: "Body",
    labels: [],
    assignees: [],
    url: "https://github.com/acme/widgets/issues/12",
    updatedAt: "2026-11-20T00:00:00Z",
    comments: [],
  };

  const slot = renderSlot(
    panel,
    { subPath: "issues/acme/widgets/12" },
    {
      rpc: {
        status: () => ({
          ghOk: true,
          ghState: "ready",
          ghError: null,
          repos: [{ repo: "acme/widgets", projectId: null }],
          projects: [],
          lastSyncedAt: "2026-11-20T00:00:00Z",
          warnings: [],
          notices: [],
        }),
        listItems: () => ({ items: [] }),
        listLinks: () => ({ links: {} }),
        viewer: () => ({ login: "octocat" }),
        getIssue: () => ({ issue }),
        itemActions: () => ({
          canClose: true,
          canReopen: false,
          canMerge: false,
          mergeMethods: [],
          headOid: null,
          mergeBlockReason: null,
        }),
        assignableUsers: () => {
          assigneeLoads += 1;

          if (assigneeLoads === 1) throw new Error("Temporary assignee error");

          return { users: ["alice", "bob"] };
        },
        setAssignees: () => {
          writeCount += 1;

          return writeCount === 1 ? firstWrite.promise : secondWrite.promise;
        },
      },
    },
  );

  try {
    const editAssignees = await slot.findByRole("button", { name: "Edit assignees" });

    await act(async () => {
      fireEvent.keyDown(editAssignees, { key: "Enter" });
    });
    expect(await slot.findByText("Temporary assignee error")).toBeTruthy();

    await act(async () => {
      fireEvent.keyDown(slot.getByRole("menu"), { key: "Escape" });
    });
    await act(async () => {
      fireEvent.keyDown(editAssignees, { key: "Enter" });
    });

    const aliceItem = await slot.findByRole("menuitemcheckbox", { name: /alice/u });
    expect(slot.queryByText("Temporary assignee error")).toBeNull();

    await act(async () => {
      fireEvent.click(aliceItem);
      fireEvent.click(slot.getByRole("menuitemcheckbox", { name: /bob/u }));
    });

    await act(async () => {
      firstWrite.reject(new Error("first write failed"));
      await Promise.resolve();
    });

    expect(
      slot.getByRole("menuitemcheckbox", { name: /alice/u }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(slot.getByRole("menuitemcheckbox", { name: /bob/u }).getAttribute("aria-checked")).toBe(
      "true",
    );

    await act(async () => {
      secondWrite.resolve({ ok: true, assignees: ["alice", "bob"] });
      await Promise.resolve();
    });
  } finally {
    slot.lifecycle.unmount();
  }
});

it("coalesces RepositorySettings data-changed into one reload RPC per toggle and guards double-click", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const settingsSection = app.settingsSections[0]!;
  let settingsLoads = 0;
  let excludedWrites = 0;
  const pendingWrite = deferred<{ ok: true }>();
  let excluded = false;

  const slot = renderSlot(
    settingsSection,
    {},
    {
      rpc: {
        repositorySettings: () => {
          settingsLoads += 1;

          return {
            repos: [{ repo: "acme/widgets", projectId: null, excluded, available: true }],
            projects: [],
            warnings: [],
          };
        },
        setRepoExcluded: () => {
          excludedWrites += 1;
          excluded = true;

          return pendingWrite.promise;
        },
      },
    },
  );

  try {
    const toggleBtn = await slot.findByRole("switch", { name: "Include acme/widgets" });
    expect(settingsLoads).toBe(1);

    await act(async () => {
      fireEvent.click(toggleBtn);
      fireEvent.click(toggleBtn);
    });

    await slot.behavior.emitRealtime("data-changed", {});

    expect(excludedWrites).toBe(1);
    expect(settingsLoads).toBe(1);

    await act(async () => {
      pendingWrite.resolve({ ok: true });
      await Promise.resolve();
    });

    await waitFor(() => expect(settingsLoads).toBe(2));
  } finally {
    slot.lifecycle.unmount();
  }
});

it("deduplicates concurrent useViewer callers into one RPC", async () => {
  const pendingViewer = deferred<{ login: string }>();
  let viewerCalls = 0;

  function ViewerSubscriber() {
    const { login } = useViewer();

    return <span>{login ?? "pending"}</span>;
  }

  function Harness() {
    return (
      <div>
        <ViewerSubscriber />
        <ViewerSubscriber />
        <ViewerSubscriber />
        <ViewerSubscriber />
        <ViewerSubscriber />
      </div>
    );
  }

  const slot = renderSlot(
    { component: Harness },
    {},
    {
      rpc: {
        viewer: () => {
          viewerCalls += 1;

          return pendingViewer.promise;
        },
      },
    },
  );

  try {
    await waitFor(() => expect(viewerCalls).toBe(1));

    await act(async () => {
      pendingViewer.resolve({ login: "octocat" });
      await Promise.resolve();
    });

    expect(await slot.findAllByText("octocat")).toHaveLength(5);
    expect(viewerCalls).toBe(1);
  } finally {
    slot.lifecycle.unmount();
  }
});

it("prevents ItemActions cross-PR headOid overwrite, clears leaked dialogs, and preserves merge method on failure", async () => {
  const firstPrActions = deferred<{
    canClose: boolean;
    canReopen: boolean;
    canMerge: boolean;
    mergeMethods: ("squash" | "merge" | "rebase")[];
    headOid: string;
    mergeBlockReason: string | null;
  }>();

  const secondPrActions = deferred<{
    canClose: boolean;
    canReopen: boolean;
    canMerge: boolean;
    mergeMethods: ("squash" | "merge" | "rebase")[];
    headOid: string;
    mergeBlockReason: string | null;
  }>();

  let actionCalls = 0;
  let pr2CheckCount = 0;
  const mergeInputs: unknown[] = [];

  function ActionsHarness() {
    const [prNumber, setPrNumber] = useState(1);

    return (
      <div>
        <button type="button" onClick={() => setPrNumber(2)}>
          Switch PR
        </button>
        <ItemActions
          kind="pr"
          repo="acme/widgets"
          number={prNumber}
          state="OPEN"
          onChanged={() => {}}
        />
      </div>
    );
  }

  const slot = renderSlot(
    { component: ActionsHarness },
    {},
    {
      rpc: {
        itemActions: (input) => {
          actionCalls += 1;

          if (JSON.stringify(input).includes('"number":1')) return firstPrActions.promise;

          pr2CheckCount += 1;

          if (pr2CheckCount === 1) return secondPrActions.promise;

          return {
            canClose: true,
            canReopen: false,
            canMerge: true,
            mergeMethods: ["squash", "rebase"],
            headOid: "b".repeat(40),
            mergeBlockReason: null,
          };
        },
        mergePull: (input) => {
          mergeInputs.push(input);
          throw new Error("Merge conflict");
        },
      },
    },
  );

  try {
    await waitFor(() => expect(actionCalls).toBe(1));

    await act(async () => {
      fireEvent.click(slot.getByRole("button", { name: "Switch PR" }));
    });
    await waitFor(() => expect(actionCalls).toBe(2));

    await act(async () => {
      secondPrActions.resolve({
        canClose: true,
        canReopen: false,
        canMerge: true,
        mergeMethods: ["squash", "rebase"],
        headOid: "b".repeat(40),
        mergeBlockReason: null,
      });
      firstPrActions.resolve({
        canClose: true,
        canReopen: false,
        canMerge: true,
        mergeMethods: ["squash"],
        headOid: "a".repeat(40),
        mergeBlockReason: null,
      });
      await Promise.resolve();
    });

    const mergeBtn = await slot.findByRole("button", { name: "Merge pull request" });
    await act(async () => {
      fireEvent.click(mergeBtn);
    });

    expect(await slot.findByText("Commit bbbbbbb")).toBeTruthy();

    await act(async () => {
      fireEvent.click(slot.getByRole("combobox", { name: "Merge method" }));
    });
    await act(async () => {
      fireEvent.click(await slot.findByRole("option", { name: "Rebase and merge" }));
    });

    await act(async () => {
      fireEvent.click(slot.getByRole("button", { name: "Confirm merge" }));
    });

    expect(await slot.findByRole("alert")).toHaveProperty("textContent", "Merge conflict");
    expect(slot.getByRole("combobox", { name: "Merge method" }).textContent).toContain(
      "Rebase and merge",
    );
    expect(mergeInputs).toEqual([
      { repo: "acme/widgets", number: 2, method: "rebase", headOid: "b".repeat(40) },
    ]);
  } finally {
    slot.lifecycle.unmount();
  }
});

it("keeps BulkMergeDialog active session intact across pulls prop churn and prevents double submit", async () => {
  const firstMerge = deferred<{ ok: true }>();
  let mergeCalls = 0;

  function BulkHarness() {
    const [pulls, setPulls] = useState([makePull(1), makePull(2)]);

    return (
      <div>
        <button type="button" onClick={() => setPulls([makePull(1), makePull(2), makePull(3)])}>
          Churn pulls
        </button>
        <BulkMergeDialog pulls={pulls} open onOpenChange={() => {}} />
      </div>
    );
  }

  const slot = renderSlot(
    { component: BulkHarness },
    {},
    {
      rpc: {
        itemActions: () => ({
          canClose: true,
          canReopen: false,
          canMerge: true,
          mergeMethods: ["squash"],
          headOid: "c".repeat(40),
          mergeBlockReason: null,
        }),
        mergePull: () => {
          mergeCalls += 1;

          return mergeCalls === 1 ? firstMerge.promise : { ok: true };
        },
      },
    },
  );

  try {
    const mergeBtn = await slot.findByRole("button", { name: "Merge 2 pull requests" });
    await waitFor(() => expect(mergeBtn).toHaveProperty("disabled", false));

    await act(async () => {
      fireEvent.click(mergeBtn);
      fireEvent.click(mergeBtn);
    });

    expect(mergeCalls).toBe(1);

    await act(async () => {
      fireEvent.click(slot.getByRole("button", { name: "Churn pulls", hidden: true }));
    });

    expect(slot.queryByText("PR #3")).toBeNull();
    expect(slot.getByRole("button", { name: "Merging…" })).toBeTruthy();

    await act(async () => {
      firstMerge.resolve({ ok: true });
      await Promise.resolve();
    });

    await waitFor(() => expect(slot.getAllByText("Merged")).toHaveLength(2));
  } finally {
    slot.lifecycle.unmount();
  }
});

it("follows one readable investigation and removes the link when access changes", async () => {
  const head = "a".repeat(40);
  let readable = true;
  const pending = deferred<void>();
  let checks = 0;

  const slot = renderSlot(
    { component: () => <LaunchStatus repo="acme/app" number={41} head={head} /> },
    {},
    {
      rpc: {
        githubLaunchStatus: async () => {
          if (++checks > 1) await pending.promise;

          return readable
            ? {
                kind: "follow",
                source: "auto",
                head,
                purpose: "diagnose",
                threadId: "private-home",
                state: "active",
              }
            : { kind: "busy" };
        },
      },
    },
  );

  try {
    const follow = await slot.findByRole("button", { name: "Follow current run for acme/app #41" });
    expect(slot.getByText(/Investigation only/)).toBeTruthy();
    fireEvent.click(follow);
    fireEvent.click(follow);
    expect(follow.getAttribute("aria-busy")).toBe("true");
    expect(follow.hasAttribute("disabled")).toBe(true);
    await act(async () => pending.resolve());
    expect(checks).toBe(2);
    await waitFor(() =>
      expect(slot.inspection.navigateCalls).toEqual([
        { method: "toThread", threadId: "private-home" },
      ]),
    );
    readable = false;
    fireEvent.click(follow);
    expect(await slot.findByText("Work is already in progress.")).toBeTruthy();
    expect(slot.queryByRole("button")).toBeNull();
    expect(slot.queryByText(/Auto Solve|private-home|aaaaaaa/)).toBeNull();
    expect(slot.inspection.navigateCalls).toHaveLength(1);
  } finally {
    slot.lifecycle.unmount();
  }
});

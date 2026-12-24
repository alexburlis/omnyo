// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { resetGithubReadModelsForTest } from "../data";

type FixtureItem = {
  repo: string;
  number: number;
  kind: "issue" | "pr";
  title: string;
  state: string;
  author?: string;
  labels?: string[];
  updatedAt?: string;
  pullMerge?: string;
  pullReview?: string;
  checks?: "success" | "failure" | "pending";
};

function item(fixture: FixtureItem) {
  return {
    author: "octocat",
    labels: [],
    assignees: [],
    url: `https://github.com/${fixture.repo}/${fixture.kind === "pr" ? "pull" : "issues"}/${fixture.number}`,
    body: "",
    updatedAt: "2026-11-20T00:00:00Z",
    ...fixture,
  };
}

const status = {
  ghOk: true,
  ghState: "ready",
  ghError: null,
  repos: [
    { repo: "acme/widgets", projectId: "widgets" },
    { repo: "acme/tools", projectId: "tools" },
  ],
  projects: [
    { id: "widgets", name: "Widgets" },
    { id: "tools", name: "Tools" },
  ],
  lastSyncedAt: "2026-11-23T00:00:00Z",
  warnings: [],
  notices: [],
};

const items = [
  item({
    repo: "acme/widgets",
    number: 1,
    kind: "pr",
    title: "Update tailwind",
    state: "OPEN",
    pullReview: "approved",
    pullMerge: "CLEAN",
    checks: "success",
    updatedAt: "2026-11-22T00:00:00Z",
  }),
  item({
    repo: "acme/tools",
    number: 2,
    kind: "pr",
    title: "Bump next [SECURITY]",
    state: "OPEN",
    labels: ["dependency-security"],
    pullReview: "approved",
    pullMerge: "CLEAN",
    checks: "success",
    updatedAt: "2026-11-01T00:00:00Z",
  }),
  item({
    repo: "acme/widgets",
    number: 3,
    kind: "pr",
    title: "Update nextjs",
    state: "OPEN",
    pullReview: "open",
    pullMerge: "BLOCKED",
    checks: "failure",
  }),
  item({
    repo: "acme/widgets",
    number: 4,
    kind: "pr",
    title: "Prototype refactor",
    state: "OPEN",
    pullReview: "draft",
  }),
  item({
    repo: "acme/tools",
    number: 5,
    kind: "pr",
    title: "Bump undici",
    state: "OPEN",
    author: "app/dependabot",
    pullReview: "open",
    pullMerge: "UNKNOWN",
  }),
  item({ repo: "acme/tools", number: 6, kind: "issue", title: "Fix crash", state: "OPEN" }),
  item({ repo: "acme/widgets", number: 7, kind: "pr", title: "Old merge", state: "MERGED" }),
  item({ repo: "acme/widgets", number: 8, kind: "issue", title: "Old issue", state: "CLOSED" }),
];

const pullDetail = {
  repo: "acme/widgets",
  number: 3,
  title: "Update nextjs",
  state: "OPEN",
  author: "octocat",
  body: "Release notes",
  url: "https://github.com/acme/widgets/pull/3",
  createdAt: "2026-11-20T00:00:00Z",
  updatedAt: "2026-11-20T00:00:00Z",
  baseRefName: "main",
  headRefName: "renovate/nextjs-monorepo",
  additions: 106,
  deletions: 106,
  changedFiles: 5,
  labels: [],
  assignees: [],
  reviewDecision: "",
  mergeStateStatus: "BLOCKED",
  reviewRequests: [],
  checks: [
    { name: "renovate/stability-days", status: "success", url: "" },
    { name: "renovate/artifacts", status: "failure", url: "" },
  ],
  comments: [],
  reviews: [],
  reviewThreads: [],
  files: [],
};

const actions = {
  canClose: true,
  canReopen: false,
  canMerge: false,
  mergeMethods: [],
  headOid: "a".repeat(40),
  mergeBlockReason: "Required checks are failing.",
};

type RpcHandlers = NonNullable<NonNullable<Parameters<typeof renderSlot>[2]>["rpc"]>;

function rpc(overrides: RpcHandlers = {}): RpcHandlers {
  return {
    status: () => status,
    listItems: (input) => {
      expect(input).toEqual({ includeBody: false });

      return { items: items.map((entry) => ({ ...entry })) };
    },
    listLinks: () => ({ links: {} }),
    viewer: () => ({ login: "octocat" }),
    getPull: () => ({ pull: pullDetail }),
    itemActions: () => actions,
    ...overrides,
  };
}

function groupToggle(slot: ReturnType<typeof renderSlot>, label: RegExp) {
  return slot.getByRole("button", { name: label, expanded: true });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetGithubReadModelsForTest();
});

async function withPanel(
  subPath: string,
  overrides: RpcHandlers,
  fn: (
    slot: ReturnType<typeof renderSlot>,
    Panel: Awaited<ReturnType<typeof loadPluginApp>>["navPanels"][number]["component"],
  ) => Promise<void>,
) {
  window.localStorage.clear();
  resetGithubReadModelsForTest();
  const app = await loadPluginApp(() => import("../app"));
  const Panel = app.navPanels[0]!.component;
  const slot = renderSlot(app.navPanels[0]!, { subPath }, { rpc: rpc(overrides) });

  try {
    await fn(slot, Panel);
  } finally {
    slot.lifecycle.unmount();
    window.sessionStorage.clear();
    resetGithubReadModelsForTest();
  }
}

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
}

async function changeValue(element: Element, value: string) {
  await act(async () => {
    fireEvent.change(element, { target: { value } });
  });
}

it("starts with full-width newest rows and follows GitHub type and state searches", async () => {
  await withPanel("", {}, async (slot) => {
    await slot.findByText("Update tailwind");
    expect(slot.queryByRole("region", { name: "Inspector" })).toBeNull();

    const rows = () => [
      ...slot.getByTestId("github-workbench").querySelectorAll<HTMLButtonElement>("[data-row-key]"),
    ];

    expect(rows()[0]?.dataset.rowKey).toBe("pr:acme/widgets#1");
    expect(rows()[0]?.textContent).toContain("#1");
    expect(rows()[0]?.textContent).toContain("octocat");
    await click(slot.getByRole("button", { name: "Newest" }));
    expect(rows()[0]?.dataset.rowKey).toBe("pr:acme/tools#2");
    const search = slot.getByRole("combobox", { name: "Filter work" });
    await changeValue(search, "is:pr state:open");
    expect(rows()).toHaveLength(5);
    expect(slot.queryByText("Fix crash")).toBeNull();
    await changeValue(search, "is:issue is:open");
    expect(rows().map((row) => row.dataset.rowKey)).toEqual(["issue:acme/tools#6"]);
    await changeValue(search, "is:pr is:closed");
    expect(rows().map((row) => row.dataset.rowKey)).toEqual(["pr:acme/widgets#7"]);
    await click(slot.getByRole("button", { name: /^Open\s*5$/u }));
    expect(rows()).toHaveLength(5);
    expect(search).toHaveProperty("value", "is:pr");
  });
}, 30_000);

it("lists issues and pull requests in one attention-ordered view and keeps history separate", async () => {
  await withPanel("pulls", {}, async (slot) => {
    await slot.findByText("Update tailwind");
    await click(slot.getByRole("button", { name: /^Launchpad\s*6$/u }));
    const list = slot.getByRole("region", { name: "Launchpad · 6 items" });

    const titles = within(list)
      .getAllByRole("button")
      .flatMap((button) => (button.dataset.rowKey === undefined ? [] : [button.dataset.rowKey]));

    expect(titles).toEqual([
      "pr:acme/tools#2",
      "pr:acme/widgets#1",
      "pr:acme/widgets#3",
      "pr:acme/tools#5",
      "pr:acme/widgets#4",
      "issue:acme/tools#6",
    ]);
    expect(groupToggle(slot, /Ready to merge\s*2/u)).toBeTruthy();
    expect(groupToggle(slot, /Blocked\s*1/u)).toBeTruthy();
    expect(groupToggle(slot, /Open issues\s*1/u)).toBeTruthy();
    expect(slot.getAllByText("Checks failing").length).toBeGreaterThan(0);
    expect(slot.getByText("security")).toBeTruthy();
    expect(slot.queryByText("Old merge")).toBeNull();
    expect(slot.getByRole("button", { name: "Review acme/widgets#1 with agent" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "Work on acme/tools#6 with agent" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "Merge #1…" })).toBeTruthy();
    expect(slot.queryByRole("button", { name: "Merge #3…" })).toBeNull();

    const views = slot.getByRole("navigation", { name: "Views" });
    expect(within(views).getByRole("button", { name: /Launchpad\s*6/u })).toBeTruthy();
    expect(within(views).getByRole("button", { name: /Recently closed\s*2/u })).toBeTruthy();
    expect(within(views).queryByRole("button", { name: /Ready to merge/u })).toBeNull();
    expect(within(views).queryByRole("button", { name: /Blocked/u })).toBeNull();
    const types = slot.getByRole("group", { name: "Item type" });
    expect(within(types).getByRole("button", { name: /^Pull requests\s*5$/u })).toBeTruthy();

    await click(within(types).getByRole("button", { name: /^Issues\s*1$/u }));
    expect(slot.queryByText("Update tailwind")).toBeNull();
    expect(slot.getByText("Fix crash")).toBeTruthy();

    await click(within(types).getByRole("button", { name: /^All\s*\d+$/u }));
    await click(within(views).getByRole("button", { name: /Recently closed\s*2/u }));
    expect(slot.getByText("Old merge")).toBeTruthy();
    expect(slot.getByText("Old issue")).toBeTruthy();
    expect(slot.queryByText("Update tailwind")).toBeNull();
    expect(slot.queryByRole("button", { name: "Review acme/widgets#7 with agent" })).toBeNull();
  });
}, 30_000);

it("scopes by repository and filter text, remembers the scope and offers a reset", async () => {
  await withPanel("", {}, async (slot, Panel) => {
    await slot.findByText("Update tailwind");
    const repos = slot.getByRole("region", { name: "Repositories" });
    const tools = within(repos).getByRole("button", { name: /tools\s*3/u });

    expect(slot.queryByRole("button", { name: "New pull request" })).toBeNull();
    await click(tools);
    await click(slot.getByRole("button", { name: "New pull request" }));
    expect(slot.inspection.navigateCalls.at(-1)).toEqual({
      method: "openUrl",
      url: "https://github.com/acme/tools/compare",
    });
    expect(tools.getAttribute("aria-pressed")).toBe("true");
    expect(slot.queryByText("Update tailwind")).toBeNull();
    expect(slot.getByText("Bump undici")).toBeTruthy();

    await changeValue(slot.getByRole("combobox", { name: "Filter work" }), "nothing-matches");
    expect(slot.getByText("Nothing matches")).toBeTruthy();

    await changeValue(slot.getByRole("combobox", { name: "Filter work" }), "");
    await act(async () => {
      slot.lifecycle.rerender(<Panel key="remount" subPath="" />);
    });
    expect(await slot.findByText("Bump undici")).toBeTruthy();
    expect(slot.queryByText("Update tailwind")).toBeNull();

    await click(slot.getByRole("button", { name: "Clear repository scope" }));
    expect(await slot.findByText("Update tailwind")).toBeTruthy();
  });
}, 30_000);

it("inspects a selected item beside the list, steps with j and closes with Escape", async () => {
  window.localStorage.clear();
  const app = await loadPluginApp(() => import("../app"));
  const Panel = app.navPanels[0]!.component;
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc: rpc() });

  try {
    await click(await slot.findByRole("button", { name: /^Launchpad\s*6$/u }));
    const row = await slot.findByRole("button", { name: /Update nextjs/u });

    await act(async () => {
      fireEvent.click(row);
    });
    expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({
      method: "toPluginPanel",
      options: { subPath: "pulls/acme/widgets/3", replace: false },
    });

    await act(async () => {
      slot.lifecycle.rerender(<Panel subPath="pulls/acme/widgets/3" />);
    });
    const inspector = slot.getByRole("region", { name: "Inspector" });
    expect(await within(inspector).findByRole("heading", { name: "Update nextjs" })).toBeTruthy();
    expect(within(inspector).getByText("Blocked — 1 of 2 checks failing")).toBeTruthy();
    expect(within(inspector).getByText("renovate/artifacts")).toBeTruthy();
    expect(within(inspector).getByText("renovate/nextjs-monorepo")).toBeTruthy();
    expect(slot.getByText("Update tailwind")).toBeTruthy();

    const selected = slot.getByRole("button", { name: /Update nextjs/u, current: true });

    for (const [key, subPath] of [
      ["d", "pulls/acme/widgets/3/files"],
      ["Enter", "pulls/acme/widgets/3/conversation"],
      [" ", ""],
    ]) {
      fireEvent.keyDown(selected, { key });
      expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({ options: { subPath } });
    }

    await act(async () => {
      fireEvent.keyDown(selected, { key: "j" });
    });
    expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({
      options: { subPath: "pulls/acme/tools/5", replace: true },
    });

    await act(async () => {
      fireEvent.keyDown(selected, { key: "Escape" });
    });
    expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({ options: { subPath: "" } });
  } finally {
    slot.lifecycle.unmount();
  }
}, 30_000);

it("says honestly that only issues you created are cached when none are open", async () => {
  await withPanel(
    "",
    { listItems: () => ({ items: items.filter((entry) => entry.kind === "pr") }) },
    async (slot) => {
      await slot.findByText("Update tailwind");
      await click(
        within(slot.getByRole("group", { name: "Item type" })).getByRole("button", {
          name: /^Issues\s*0$/u,
        }),
      );
      expect(slot.getByText("No open issues you created")).toBeTruthy();
    },
  );
}, 30_000);

it("shows retained PR details immediately on reopen while a new read is still pending", async () => {
  const app = await loadPluginApp(() => import("../app"));

  const pull = {
    ...pullDetail,
    repo: "acme/cache",
    number: 77,
    title: "Retained PR details",
    mergeStateStatus: "CLEAN",
    checks: [],
  };

  let calls = 0;
  let fail = false;
  let finish: (value: { pull: typeof pull }) => void = () => {};

  const held = new Promise<{ pull: typeof pull }>((resolve) => {
    finish = resolve;
  });

  const handlers = rpc({
    listItems: () => ({ items: [] }),
    getPull: () => {
      calls++;

      if (fail) throw new Error("Offline");

      return calls === 1 ? Promise.resolve({ pull }) : held;
    },
    counts: () => ({ issues: 0, prs: 0, lastSyncedAt: null, stale: false }),
  });

  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const subPath = "pulls/acme/cache/77";
  let current = renderSlot(app.navPanels[0]!, { subPath }, { rpc: handlers });

  try {
    await current.findByRole("heading", { name: /Retained PR details/u });
    current.lifecycle.unmount();
    current = renderSlot(app.navPanels[0]!, { subPath }, { rpc: handlers });
    expect(current.getByRole("heading", { name: /Retained PR details/u })).toBeDefined();
    await act(async () => {});
    expect(calls).toBe(1);
    current.lifecycle.unmount();
    now += 30_001;
    current = renderSlot(app.navPanels[0]!, { subPath }, { rpc: handlers });
    expect(current.getByRole("heading", { name: /Retained PR details/u })).toBeDefined();
    await act(async () => {});
    expect(calls).toBe(2);
    await act(async () => finish({ pull: { ...pull, title: "Revalidated PR details" } }));
    expect(current.getByRole("heading", { name: /Revalidated PR details/u })).toBeDefined();
    current.lifecycle.unmount();
    const overlay = app.appOverlays[0];

    if (!overlay) throw new Error("Missing global count owner");
    const owner = renderSlot(overlay, {}, { rpc: handlers });

    try {
      await owner.emitRealtime("data-changed", {});
      current = renderSlot(app.navPanels[0]!, { subPath }, { rpc: handlers });
      expect(current.getByRole("heading", { name: /Revalidated PR details/u })).toBeDefined();
      await act(async () => {});
      expect(calls).toBe(3);
    } finally {
      owner.lifecycle.unmount();
    }

    fail = true;
    await current.emitRealtime("data-changed", {});
    const inspector = current.getByRole("region", { name: "Inspector" });
    expect(within(inspector).getByRole("alert").textContent).toContain("Offline");
    expect(current.getByRole("heading", { name: /Revalidated PR details/u })).toBeDefined();
  } finally {
    current.lifecycle.unmount();
    clock.mockRestore();
  }
}, 30_000);

it("groups paused repositories and shows a local retry time only in details", async () => {
  await withPanel(
    "",
    {
      status: () => ({
        ...status,
        warnings: [
          "Sync paused for acme/tools until 2026-12-20T14:33:10.975Z; any displayed rows are from the previous sync.",
        ],
      }),
    },
    async (slot) => {
      const summary = await slot.findByRole("button", { name: /Sync issues/u });
      expect(slot.queryByText(/2026-12-20T/u)).toBeNull();
      await click(summary);
      const paused = slot.getByRole("region", { name: "Paused repositories" });
      expect(paused.textContent).toContain("acme/tools");
      expect(paused.textContent).not.toContain("T14:");
    },
  );
});

it("batches equivalent sync problems, remembers dismissal, and reopens for changed failures", async () => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  const app = await loadPluginApp(() => import("../app"));
  const panel = app.navPanels[0]!;

  const missing = "Could not inspect /Volumes/Backup/acme: ENOENT: scandir";
  const failed = "Sync failed for acme/widgets; any displayed rows are from the previous sync.";
  let warnings = [missing, failed, missing];

  const handlers = rpc({
    status: () => ({
      ...status,
      warnings: [...warnings],
      notices: ["Build PC is offline. Showing its repositories found on 23 Nov."],
    }),
    listItems: () => ({ items: [] }),
  });

  let slot = renderSlot(panel, { subPath: "" }, { rpc: handlers });

  try {
    await act(async () => {
      await slot.behavior.emitRealtime("data-changed", {});
    });
    const summary = await slot.findByRole("button", { name: /Sync issues \(3\)/u });
    expect(await slot.findByText("Nothing here in the cache")).toBeTruthy();
    expect(slot.queryByText("You’re all caught up")).toBeNull();
    await click(summary);
    expect(slot.getByRole("region", { name: "Missing folders" })).toBeTruthy();
    expect(slot.getAllByText("/Volumes/Backup/acme")).toHaveLength(1);
    expect(slot.queryByText(/ENOENT/u)).toBeNull();

    await click(slot.getByRole("button", { name: "Dismiss GitHub sync notice" }));
    expect(slot.queryByRole("region", { name: "Missing folders" })).toBeNull();
    expect(document.activeElement).toBe(slot.getByRole("button", { name: /Sync issues \(3\)/u }));

    slot.lifecycle.unmount();
    warnings = [failed, missing];
    slot = renderSlot(panel, { subPath: "" }, { rpc: handlers });
    await slot.findByRole("button", { name: /^Sync issues \(3\)$/u });
    expect(slot.queryByRole("button", { name: "Dismiss GitHub sync notice" })).toBeNull();

    warnings.push("Sync failed for acme/docs; any displayed rows are from the previous sync.");
    await act(async () => {
      await slot.behavior.emitRealtime("data-changed", {});
    });
    expect(await slot.findByRole("button", { name: "Dismiss GitHub sync notice" })).toBeTruthy();
    expect(slot.getByRole("button", { name: /Sync issues \(4\)/u })).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
    window.sessionStorage.clear();
  }
}, 30_000);

it("shows a pending assignment on the issue row, blocks repeat writes and restores the menu on failure", async () => {
  let reject!: (reason: Error) => void;

  const setAssignees = vi.fn(
    () =>
      new Promise((_resolve, refuse) => {
        reject = refuse;
      }),
  );

  const app = await loadPluginApp(() => import("../app"));

  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: rpc({
        listItems: () => ({ items: items.filter((entry) => entry.kind === "issue") }),
        setAssignees,
      }),
    },
  );

  const menu = await slot.findByRole("button", { name: "Actions for #6" });
  const open = () => fireEvent.keyDown(menu, { key: "Enter" });
  open();
  await click(await slot.findByRole("menuitem", { name: "Assign to me" }));
  expect(slot.getByText("Assigning…").getAttribute("role")).toBe("status");
  open();
  const pending = await slot.findByRole("menuitem", { name: "Assign to me" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(setAssignees).toHaveBeenCalledOnce();
  await act(async () => reject(new Error("Denied")));
  expect(slot.queryByText("Assigning…")).toBeNull();
  expect(
    slot.getByRole("menuitem", { name: "Assign to me" }).getAttribute("aria-disabled"),
  ).not.toBe("true");
});

it("keeps menu keys out of list navigation and explains when the type filter hides a view", async () => {
  window.localStorage.clear();
  const app = await loadPluginApp(() => import("../app"));

  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    { rpc: rpc({ listItems: () => ({ items: items.filter((entry) => entry.kind === "issue") }) }) },
  );

  try {
    const menu = await slot.findByRole("button", { name: "Actions for #6" });
    const before = slot.inspection.navigateCalls.length;

    await act(async () => {
      fireEvent.keyDown(menu, { key: "Enter" });
    });
    const item = await slot.findByRole("menuitem", { name: "Copy link" });

    await act(async () => {
      fireEvent.keyDown(item, { key: "ArrowDown" });
      fireEvent.keyDown(item, { key: "j" });
    });
    expect(slot.inspection.navigateCalls.length).toBe(before);
    await act(async () => {
      fireEvent.keyDown(item, { key: "Escape" });
    });

    const types = slot.getByRole("group", { name: "Item type" });

    await click(within(types).getByRole("button", { name: /^Pull requests\s*\d+$/u }));
    expect(slot.getByText("No pull requests in Open")).toBeTruthy();
    await click(slot.getByRole("button", { name: "Show all types" }));
    expect(slot.getByText("Fix crash")).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
}, 30_000);

it("saves the current filter as a view, shows coverage with Sync now and opens the shortcut sheet", async () => {
  let refreshes = 0;

  await withPanel(
    "",
    {
      refresh: () => {
        refreshes += 1;

        return { repos: 2, items: 8 };
      },
    },
    async (slot) => {
      await slot.findByText("Update tailwind");
      const filter = slot.getByRole("combobox", { name: "Filter work" });

      await changeValue(filter, "tailwind");
      await click(slot.getByRole("button", { name: "Save this view" }));
      await changeValue(slot.getByRole("textbox", { name: "Saved view name" }), "Tailwind");
      await act(async () => {
        fireEvent.submit(slot.getByRole("textbox", { name: "Saved view name" }));
      });

      const views = slot.getByRole("navigation", { name: "Views" });
      const saved = within(views).getByRole("button", { name: /^Tailwind\s*1$/u });

      expect(saved.getAttribute("aria-pressed")).toBe("true");
      await changeValue(filter, "");
      expect(saved.getAttribute("aria-pressed")).toBe("false");
      await click(saved);
      expect(slot.getByRole("combobox", { name: "Filter work" })).toHaveProperty(
        "value",
        "tailwind",
      );
      expect(slot.queryByText("Fix crash")).toBeNull();
      await click(within(views).getByRole("button", { name: /^Launchpad\s*\d+$/u }));
      expect(slot.getByRole("combobox", { name: "Filter work" })).toHaveProperty("value", "");
      expect(slot.getByText("Fix crash")).toBeTruthy();

      await act(async () => {
        fireEvent.keyDown(slot.getByRole("button", { name: "Recent cache" }), { key: "Enter" });
      });
      expect(
        await slot.findByText(/up to 50 open and 30 recently closed pull requests/u),
      ).toBeTruthy();
      await click(await slot.findByRole("menuitem", { name: "Sync now" }));
      expect(refreshes).toBe(1);

      await act(async () => {
        fireEvent.keyDown(slot.getByTestId("github-workbench"), { key: "?" });
      });
      expect(await slot.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    },
  );
}, 30_000);

it("merges the ready group in one confirmed batch and skips pull requests GitHub refuses", async () => {
  const merges: unknown[] = [];

  await withPanel(
    "",
    {
      itemActions: (input) =>
        JSON.stringify(input).includes('"number":1')
          ? {
              canClose: true,
              canReopen: false,
              canMerge: true,
              mergeMethods: ["merge", "squash"],
              headOid: "b".repeat(40),
              mergeBlockReason: null,
            }
          : {
              canClose: true,
              canReopen: false,
              canMerge: false,
              mergeMethods: ["squash"],
              headOid: "c".repeat(40),
              mergeBlockReason: "Required review is missing.",
            },
      mergePull: (input) => {
        merges.push(input);

        return { ok: true };
      },
    },
    async (slot) => {
      await slot.findByText("Update tailwind");
      await click(slot.getByRole("button", { name: /^Launchpad\s*6$/u }));
      await click(slot.getByRole("button", { name: "Merge all 2…" }));
      const dialog = await slot.findByRole("dialog", { name: "Merge ready pull requests" });

      expect(await within(dialog).findByText("Required review is missing.")).toBeTruthy();
      expect(within(dialog).getByRole("checkbox", { name: "Merge acme/tools#2" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(within(dialog).getByRole("checkbox", { name: "Merge acme/widgets#1" })).toHaveProperty(
        "checked",
        true,
      );
      expect(merges).toEqual([]);
      await click(within(dialog).getByRole("button", { name: "Merge 1 pull request" }));
      expect(merges).toEqual([
        { repo: "acme/widgets", number: 1, method: "squash", headOid: "b".repeat(40) },
      ]);
      expect(await within(dialog).findByText("Merged")).toBeTruthy();
    },
  );
}, 30_000);

it("rechecks the head commit each time the merge dialog opens", async () => {
  let checks = 0;

  await withPanel(
    "pulls/acme/widgets/3",
    {
      itemActions: () => {
        checks += 1;

        return {
          canClose: true,
          canReopen: false,
          canMerge: true,
          mergeMethods: ["squash"],
          headOid: (checks === 1 ? "a" : "e").repeat(40),
          mergeBlockReason: null,
        };
      },
    },
    async (slot) => {
      const merge = await slot.findByRole("button", { name: "Merge pull request" });

      await vi.waitFor(() => expect(merge).toHaveProperty("disabled", false));
      await click(merge);
      const dialog = await slot.findByRole("dialog", { name: "Merge pull request #3?" });

      expect(within(dialog).getByText("Commit eeeeeee")).toBeTruthy();
      expect(within(dialog).getByText(/1 of 2 checks failing/u)).toBeTruthy();
    },
  );
}, 30_000);

it("scopes the thread Pull Requests tab to the thread project's repositories", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const tab = app.threadPanelActions[0]!;

  const slot = renderSlot(
    tab,
    { threadId: "thr-widgets", params: null },
    {
      rpc: rpc({
        pullForThread: () => ({ pull: null }),
        threadRepos: () => ({ repos: ["acme/widgets"] }),
      }),
    },
  );

  try {
    expect(await slot.findByText("Update tailwind")).toBeTruthy();
    expect(slot.queryByText("Bump next [SECURITY]")).toBeNull();
    expect(slot.getByRole("combobox", { name: "Repository" })).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
}, 30_000);

const pullInputSchema = z.object({ number: z.number().int().positive() });

it("shows Draft / Draft PR indicators only on draft PRs without cluttering non-draft rows", async () => {
  await withPanel(
    "pulls/acme/widgets/4",
    {
      getPull: (input) => {
        const { number } = pullInputSchema.parse(input);

        return {
          pull: {
            ...pullDetail,
            number,
            title: "Prototype refactor",
            state: number === 4 ? "DRAFT" : "OPEN",
          },
        };
      },
    },
    async (slot) => {
      await slot.findByText("Update tailwind");
      const list = slot.getByRole("region", { name: "Open · 6 items" });

      const draftRowButton = within(list)
        .getAllByRole("button")
        .find((button) => button.dataset.rowKey === "pr:acme/widgets#4");

      const openRowButton = within(list)
        .getAllByRole("button")
        .find((button) => button.dataset.rowKey === "pr:acme/widgets#1");

      expect(draftRowButton).toBeTruthy();
      expect(within(draftRowButton!).getByText("Draft")).toBeTruthy();
      expect(within(openRowButton!).queryByText("Draft")).toBeNull();

      const inspector = await slot.findByRole("article", { name: "Pull request #4" });
      expect(within(inspector).getByText("Draft PR")).toBeTruthy();
    },
  );
}, 30_000);

it("shows an actionable Team settings banner when the team GitHub App is disconnected", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url === "/api/v1/team/me") {
        return Response.json({ hasTeam: true });
      }

      if (url === "/api/v1/github-app/status") {
        return Response.json({ connected: false });
      }

      return new Response(null, { status: 404 });
    }),
  );

  try {
    await withPanel(
      "",
      {
        status: () => ({
          ...status,
          ghOk: false,
          ghState: "needs_configuration",
          ghError: "Connect the workspace GitHub App",
        }),
      },
      async (slot) => {
        const banner = await slot.findByRole("region", {
          name: "Workspace GitHub App status",
        });

        expect(banner.textContent).toContain("Workspace GitHub App is not connected");
        const link = within(banner).getByRole("link", { name: "Team settings" });
        expect(link.getAttribute("href")).toBe("/settings/team");
      },
    );
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

it("renders shared cached items immediately on mount while background refresh settles", async () => {
  window.localStorage.clear();
  resetGithubReadModelsForTest();

  const app = await loadPluginApp(() => import("../app"));
  const source = app.needsYouSources.find((entry) => entry.id === "review-requests");
  const navPanel = app.navPanels[0];

  if (!source || !navPanel) throw new Error("Missing plugin slots");

  const useSourceItems = source.useItems;

  const cachedReview = {
    ...item({
      repo: "acme/widgets",
      number: 11,
      kind: "pr",
      title: "Warm cache review PR",
      state: "OPEN",
      updatedAt: "2026-11-22T00:00:00Z",
    }),
    reviewers: [{ login: "octocat", state: "requested" }],
  };

  function NeedsYouWarmup() {
    const itemsList = useSourceItems();

    return <output aria-label="Warmup count">{itemsList.length}</output>;
  }

  const warmup = renderSlot(
    { component: NeedsYouWarmup },
    {},
    {
      rpc: rpc({
        listItems: () => ({ items: [cachedReview] }),
      }),
    },
  );

  await waitFor(() => expect(warmup.getByLabelText("Warmup count").textContent).toBe("1"));
  warmup.lifecycle.unmount();

  let resolveRefresh!: (value: { items: typeof items }) => void;

  const refreshedPromise = new Promise<{ items: typeof items }>((resolve) => {
    resolveRefresh = resolve;
  });

  const panelSlot = renderSlot(
    navPanel,
    { subPath: "pulls" },
    {
      rpc: rpc({
        listItems: () => refreshedPromise,
      }),
    },
  );

  expect(panelSlot.getByText("Warm cache review PR")).toBeTruthy();

  await panelSlot.behavior.emitRealtime("data-changed", {});

  expect(panelSlot.getByText("Warm cache review PR")).toBeTruthy();

  await act(async () => {
    resolveRefresh({
      items: [
        cachedReview,
        item({
          repo: "acme/widgets",
          number: 12,
          kind: "pr",
          title: "Freshly refreshed PR",
          state: "OPEN",
        }),
      ],
    });
    await Promise.resolve();
  });

  expect(await panelSlot.findByText("Freshly refreshed PR")).toBeTruthy();
  panelSlot.lifecycle.unmount();
});

it("reviews a specific revision with keyboard tabs, inline threads, files and guarded actions", async () => {
  const head = "a".repeat(40);
  const base = "b".repeat(40);

  const file = {
    path: "src/data.ts",
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: "@@ -1 +1 @@\n-old\n+new\n",
  };

  const pull = {
    ...pullDetail,
    headRefOid: head,
    baseRefOid: base,
    changedFiles: 2,
    files: [file, { ...file, path: "src/ui.ts" }],
    reviewThreads: [
      {
        id: 42,
        path: file.path,
        line: 1,
        side: "RIGHT",
        diffHunk: file.patch,
        comments: [{ author: "pat", body: "Please verify this", createdAt: pullDetail.createdAt }],
      },
    ],
  };

  const submitReview = vi.fn(() => ({ ok: true }));
  const startReview = vi.fn(() => ({ threadId: "thr_review" }));

  const reviewContext = () => ({
    personal: true,
    login: "pat",
    previous: "c".repeat(40),
    partial: false,
    commits: [
      {
        commit: {
          oid: head,
          url: pull.url,
          messageHeadline: "Fix selection",
          committedDate: pull.createdAt,
        },
      },
    ],
    threads: [{ id: 42, outdated: false, resolved: false }],
  });

  await withPanel(
    "pulls/acme/widgets/3/files",
    {
      getPull: () => ({ pull }),
      reviewContext,
      reviewChanges: () => ({ paths: ["src/ui.ts"] }),
      submitReview,
      startReview,
    },
    async (slot) => {
      const explain = await slot.findByRole("button", { name: /^Explain hunk/ });
      expect(slot.getByRole("button", { name: "Address with agent" })).toBeTruthy();
      fireEvent.click(explain);
      await waitFor(() => expect(startReview).toHaveBeenCalledOnce());
      expect(startReview.mock.calls[0]).toContainEqual(
        expect.objectContaining({
          focus: { head, target: { kind: "explain", path: file.path, hunk: "@@ -1 +1 @@" } },
        }),
      );
      fireEvent.click(slot.getByRole("button", { name: "Split" }));
      const next = slot.getByRole("button", { name: "Next file" });
      fireEvent.keyDown(next, { key: "]" });
      expect(slot.getByRole("combobox", { name: "Changed file" })).toHaveProperty(
        "value",
        "src/ui.ts",
      );
      fireEvent.keyDown(next, { key: "n" });
      expect(slot.getByRole("combobox", { name: "Changed file" })).toHaveProperty(
        "value",
        "src/data.ts",
      );
      const fold = slot.getByRole("button", { name: /src.data.ts/, expanded: true });
      fireEvent.keyDown(document.activeElement!, { key: "x" });
      expect(document.activeElement).toBe(fold);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      fireEvent.keyDown(document.activeElement!, { key: "x" });
      expect(fold.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(document.activeElement!, { key: "/" });
      expect(document.activeElement).toBe(slot.getByLabelText("Filter changed files"));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(document.activeElement?.hasAttribute("data-review-files")).toBe(true);
      fireEvent.click(slot.getByRole("button", { name: "Since my last review" }));
      await waitFor(() =>
        expect(slot.getByRole("combobox", { name: "Changed file" })).toHaveProperty(
          "value",
          "src/ui.ts",
        ),
      );
      fireEvent.keyDown(next, { key: "3" });
      expect(slot.getByText("Fix selection")).toBeTruthy();
      fireEvent.click(slot.getByRole("button", { name: /^Checks/ }));
      expect(slot.getByRole("button", { name: "Fix with agent" })).toBeTruthy();
      fireEvent.click(slot.getByRole("button", { name: "Review changes" }));
      fireEvent.change(slot.getByRole("combobox", { name: "Review decision" }), {
        target: { value: "APPROVE" },
      });
      expect(submitReview).not.toHaveBeenCalled();
      fireEvent.click(slot.getByRole("button", { name: "Approve on GitHub" }));
      await waitFor(() => expect(submitReview).toHaveBeenCalledOnce());
      expect(submitReview.mock.calls[0]).toContainEqual(
        expect.objectContaining({
          head,
          base,
          login: "pat",
          action: { kind: "APPROVE" },
        }),
      );
    },
  );
}, 30000);

const revision = {
  headRefOid: "a".repeat(40),
  baseRefOid: "b".repeat(40),
  reviewRequests: ["lee"],
  changedFiles: 1,
  files: [
    {
      path: "example.ts",
      status: "modified",
      patch: "@@ -1 +1,2 @@\n before\n+after\n",
      additions: 1,
      deletions: 0,
    },
  ],
};

const reviewContext = () => ({
  login: "pat",
  personal: true,
  partial: false,
  commits: [],
  threads: [],
  previous: null,
});

const reviewPath = "pulls/acme/widgets/3/files";

it("keeps a failed draft through reload and requires confirmation against the new head", async () => {
  let head = revision.headRefOid;

  const submitReview = vi
    .fn()
    .mockRejectedValueOnce(new Error("Revision changed"))
    .mockResolvedValue({ ok: true });

  await withPanel(
    reviewPath,
    {
      getPull: () => ({ pull: { ...pullDetail, ...revision, headRefOid: head } }),
      reviewContext,
      submitReview,
    },
    async (slot) => {
      await click(await slot.findByRole("button", { name: "Review changes" }));
      const message = slot.getByLabelText("Review message");
      await changeValue(message, "Keep my notes");
      const post = slot.getByRole("button", { name: "Post comment on GitHub" });
      await click(post);
      await slot.findByText(/Revision changed/);
      expect(post).toHaveProperty("disabled", true);
      head = "d".repeat(40);
      await click(slot.getByText("Reload"));
      const verify = await slot.findByText("I verified this was not sent");
      await waitFor(() => expect(verify).toHaveProperty("disabled", false));
      await click(verify);
      expect(post).toHaveProperty("disabled", true);
      await click(slot.getByText("Use revision dddddddd"));
      expect(message).toHaveProperty("value", "Keep my notes");
      await click(post);
      expect(submitReview.mock.calls.at(-1)).toContainEqual(
        expect.objectContaining({ head, action: { kind: "COMMENT", body: "Keep my notes" } }),
      );
    },
  );
});

it("requires a fresh line after a revision change and keeps the message", async () => {
  let head = revision.headRefOid;
  const submitReview = vi.fn(() => ({ ok: true }));
  await withPanel(
    reviewPath,
    {
      getPull: () => ({ pull: { ...pullDetail, ...revision, headRefOid: head } }),
      reviewContext,
      submitReview,
    },
    async (slot) => {
      await changeValue(await slot.findByLabelText(/Comment on line in example/), "0");
      await changeValue(slot.getByLabelText("Review message"), "Line feedback");
      await click(slot.getByText("Hide draft"));
      head = "e".repeat(40);
      await click(slot.getByText("Reload"));
      const picker = await slot.findByLabelText(/Move draft to line in example/);
      expect(submitReview).not.toHaveBeenCalled();
      await changeValue(picker, "1");
      expect(slot.getByLabelText("Review message")).toHaveProperty("value", "Line feedback");
      await click(slot.getByText("Post comment on GitHub"));
      expect(submitReview.mock.calls[0]).toContainEqual(
        expect.objectContaining({
          head,
          action: {
            kind: "COMMENT",
            body: "Line feedback",
            anchor: { path: "example.ts", side: "RIGHT", line: 2 },
          },
        }),
      );
    },
  );
});

it("never infers removal from a login or writes on implicit form submission", async () => {
  const submitReview = vi.fn(() => ({ ok: true }));
  await withPanel(
    reviewPath,
    { getPull: () => ({ pull: { ...pullDetail, ...revision } }), reviewContext, submitReview },
    async (slot) => {
      await click(await slot.findByText("Reviewers", {}, { timeout: 5000 }));
      const input = slot.getByLabelText("GitHub login");
      await changeValue(input, "lee");
      fireEvent.submit(slot.getByRole("form", { name: "Submit GitHub review" }));
      expect(slot.getByText("Request review on GitHub")).toHaveProperty("disabled", true);
      await changeValue(input, "jo");
      fireEvent.submit(slot.getByRole("form", { name: "Submit GitHub review" }));
      expect(submitReview).not.toHaveBeenCalled();
      await click(slot.getByText("Remove @lee…"));
      await click(slot.getByText("Remove @lee on GitHub"));
      expect(submitReview.mock.calls[0]).toContainEqual(
        expect.objectContaining({ action: { kind: "reviewer", login: "lee", remove: true } }),
      );
    },
  );
});

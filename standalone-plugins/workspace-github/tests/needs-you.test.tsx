// @vitest-environment jsdom
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import type { Item } from "../app-logic";
import { resetGithubReadModelsForTest, viewerModels } from "../data";

function pull(number: number, repo: string, reviewer = "octocat"): Item {
  return {
    repo,
    number,
    kind: "pr",
    title: `Review ${repo} ${number}`,
    state: "OPEN",
    author: "octocat",
    labels: [],
    assignees: [],
    url: `https://github.com/${repo}/pull/${number}`,
    body: "",
    updatedAt: "2026-11-20T00:00:00Z",
    reviewers: [{ login: reviewer, state: "requested" }],
    pullMerge: "BLOCKED",
  };
}

const status = {
  ghOk: true,
  ghState: "ready",
  ghError: null,
  repos: [
    { repo: "acme/alpha", projectId: "alpha" },
    { repo: "acme/beta", projectId: "beta" },
  ],
  projects: [
    { id: "alpha", name: "Alpha" },
    { id: "beta", name: "Beta" },
  ],
  lastSyncedAt: "2026-11-20T00:00:00Z",
  warnings: [],
  notices: [],
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetGithubReadModelsForTest();
});

it("contributes only the owner's requested reviews globally, with local Archive and Undo", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const source = app.needsYouSources.find((entry) => entry.id === "review-requests");

  if (!source) throw new Error("Missing real review source");
  const useSourceItems = source.useItems;
  let current: readonly ExperimentalNeedsYouItem[] = [];

  function Source() {
    current = useSourceItems();

    return (
      <output aria-label="Review source">{current.map((item) => item.title).join("|")}</output>
    );
  }

  const slot = renderSlot(
    { component: Source },
    {},
    {
      projectScope: { projectId: "alpha" },
      rpc: {
        status: () => status,
        viewer: () => ({ login: "octocat" }),
        listItems: () => ({
          items: [
            pull(1, "acme/alpha"),
            pull(2, "acme/beta"),
            pull(3, "acme/alpha", "someone-else"),
            { ...pull(4, "acme/alpha"), pullReview: "draft" },
          ],
        }),
      },
    },
  );

  try {
    await waitFor(() => expect(current).toHaveLength(2));
    expect(current.map((item) => item.projectId)).toEqual(["alpha", "beta"]);
    const first = current[0];

    if (!first) throw new Error("Missing requested review");
    expect(first).toMatchObject({
      id: "pr:acme/alpha#1",
      experimental_review: {
        repository: "acme/alpha",
        number: 1,
        reviewer: "octocat",
        source: "github",
      },
    });
    first.open();
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "github",
      options: { subPath: "pulls/acme/alpha/1" },
    });
    const undo = await act(async () => first.dismiss());
    await waitFor(() => expect(current).toHaveLength(1));
    await act(async () => undo());
    await waitFor(() => expect(current).toHaveLength(2));
    expect(
      slot.inspection.rpcCalls.every((call) =>
        ["listItems", "viewer", "status"].includes(call.method),
      ),
    ).toBe(true);
  } finally {
    slot.lifecycle.unmount();
  }
});

it("reports an unavailable GitHub viewer while keeping the review source mounted", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const source = app.needsYouSources.find((entry) => entry.id === "review-requests");

  if (!source) throw new Error("Missing real review source");
  const useSourceItems = source.useItems;

  function Source() {
    const items = useSourceItems();

    return <output aria-label="Review source">{items.length}</output>;
  }

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  const slot = renderSlot(
    { component: Source },
    {},
    {
      rpc: {
        status: () => status,
        viewer: async () => {
          throw new Error("No connected host daemon");
        },
        listItems: () => ({ items: [pull(1, "acme/alpha")] }),
      },
    },
  );

  try {
    await waitFor(() =>
      expect(viewerModels.getSnapshot("viewer").error).toBe("No connected host daemon"),
    );
    expect(slot.getByLabelText("Review source").textContent).toBe("0");
    expect(warn.mock.calls).toEqual([
      [
        "[plugin:workspace-github] needsYou:review-requests unavailable: GitHub owner identity lookup failed",
      ],
    ]);
  } finally {
    slot.lifecycle.unmount();
    warn.mockRestore();
  }
});

it("filters the real GitHub page by the host project without narrowing source data", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const panel = app.navPanels.find((entry) => entry.id === "github");

  if (!panel) throw new Error("Missing real GitHub page");

  const slot = renderSlot(
    panel,
    { subPath: "" },
    {
      projectScope: { projectId: "alpha" },
      rpc: {
        status: () => status,
        viewer: () => ({ login: "octocat" }),
        listItems: () => ({ items: [pull(1, "acme/alpha"), pull(2, "acme/beta")] }),
        listLinks: () => ({ links: {} }),
      },
    },
  );

  try {
    await slot.findByText("Review acme/alpha 1");
    expect(slot.queryByText("Review acme/beta 2")).toBeNull();
    expect(slot.getByLabelText("Project scope: Alpha")).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("retains the archived version across mounts and resurfaces a changed review request", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const source = app.needsYouSources.find((entry) => entry.id === "review-requests");

  if (!source) throw new Error("Missing real review source");
  const useSourceItems = source.useItems;
  let current: readonly ExperimentalNeedsYouItem[] = [];
  let requested = pull(1, "acme/alpha");

  function Source() {
    current = useSourceItems({ includeArchivedReviewClaims: true });

    return <output aria-label="Review source">{current.length}</output>;
  }

  const options = {
    rpc: {
      status: () => status,
      viewer: () => ({ login: "octocat" }),
      listItems: () => ({ items: [requested] }),
    },
  };

  const first = renderSlot({ component: Source }, {}, options);
  await waitFor(() => expect(current).toHaveLength(1));
  const item = current[0];

  if (!item) throw new Error("Missing requested review");
  await act(async () => item.dismiss());
  await waitFor(() =>
    expect(current[0]).toMatchObject({
      since: Date.parse(requested.updatedAt),
      experimental_review: { archived: true },
    }),
  );
  first.lifecycle.unmount();
  const next = renderSlot({ component: Source }, {}, options);

  try {
    await waitFor(() => expect(current[0]?.experimental_review?.archived).toBe(true));
    expect(next.inspection.rpcCalls.some((call) => call.method === "listItems")).toBe(false);
    requested = { ...requested, updatedAt: "2026-11-21T00:00:00Z" };
    await next.behavior.emitRealtime("data-changed", {});
    await waitFor(() =>
      expect(next.inspection.rpcCalls.some((call) => call.method === "listItems")).toBe(true),
    );
    await waitFor(() =>
      expect(current[0]).toMatchObject({
        since: Date.parse(requested.updatedAt),
        experimental_review: { archived: false },
      }),
    );
  } finally {
    next.lifecycle.unmount();
  }
});

it("keeps the review source mounted when the viewer lookup fails", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const source = app.needsYouSources.find((entry) => entry.id === "review-requests");

  if (!source) throw new Error("Missing real review source");
  const useSourceItems = source.useItems;
  let rejectViewer: (reason: Error) => void = () => {};

  const viewer = new Promise<never>((_resolve, reject) => {
    rejectViewer = reject;
  });

  function Source() {
    return <output aria-label="Review count">{useSourceItems().length}</output>;
  }

  const slot = renderSlot(
    { component: Source },
    {},
    {
      rpc: {
        status: () => status,
        viewer: () => viewer,
        listItems: () => ({ items: [pull(1, "acme/alpha")] }),
      },
    },
  );

  try {
    await waitFor(() =>
      expect(slot.inspection.rpcCalls.some((call) => call.method === "viewer")).toBe(true),
    );
    await act(async () => rejectViewer(new Error("Service unavailable")));
    expect(slot.getByLabelText("Review count").textContent).toBe("0");
  } finally {
    slot.lifecycle.unmount();
  }
});

it("keeps stale reviews hidden while a failed list refresh retries", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const source = app.needsYouSources.find((entry) => entry.id === "review-requests");

  if (!source) throw new Error("Missing real review source");
  const useSourceItems = source.useItems;

  let resolveRetry: (result: { items: Item[] }) => void = () => {};

  const retry = new Promise<{ items: Item[] }>((resolve) => {
    resolveRetry = resolve;
  });

  const listItems = vi
    .fn()
    .mockResolvedValueOnce({ items: [pull(1, "acme/alpha")] })
    .mockRejectedValueOnce(new Error("Service unavailable"))
    .mockReturnValueOnce(retry);

  function Source() {
    const items = useSourceItems();

    return <output aria-label="Review source">{items.map((item) => item.title).join("|")}</output>;
  }

  const slot = renderSlot(
    { component: Source },
    {},
    { rpc: { status: () => status, viewer: () => ({ login: "octocat" }), listItems } },
  );

  const shownReviews = () => slot.getByLabelText("Review source").textContent;

  try {
    await waitFor(() => expect(shownReviews()).toBe("Review acme/alpha 1"));
    await slot.behavior.emitRealtime("data-changed", {});
    await waitFor(() => expect(shownReviews()).toBe(""));
    await slot.behavior.emitRealtime("data-changed", {});
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(3));
    expect(shownReviews()).toBe("");
    await act(async () => resolveRetry({ items: [pull(2, "acme/alpha")] }));
    await waitFor(() => expect(shownReviews()).toBe("Review acme/alpha 2"));
  } finally {
    slot.lifecycle.unmount();
  }
});

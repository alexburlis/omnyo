// @vitest-environment jsdom

import { act, cleanup, waitFor } from "@testing-library/react";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { GitReview } from "../contract.js";

const app = await loadPluginApp(() => import("../../../app.js"));

const useItems = app.needsYouSources.find(
  ({ id }) => id === "git-cleanup",
)?.useItems;

if (!useItems) throw new Error("Missing Git cleanup source");

const review: GitReview = {
  checkedAt: "2026-12-07T10:00:00.000Z",
  items: [
    {
      projectId: "a",
      repo: "example/a",
      branch: "old-topic",
      reason: "No open PR",
    },
    {
      projectId: "b",
      repo: "example/b",
      branch: "old-fix",
      reason: "Inactive PR #14",
    },
  ],
  issues: [],
};

function renderReview(getGitReview: () => GitReview | null) {
  let items: readonly ExperimentalNeedsYouItem[] = [];

  function Attention() {
    items = useItems!();

    return null;
  }

  const slot = renderSlot(
    { component: Attention },
    {},
    { pluginId: "omnyo--storage-retention", rpc: { getGitReview } },
  );

  return {
    items: () => items,
    refresh: () => slot.behavior.emitRealtime("scan-changed", {}),
    navigateCalls: slot.navigateCalls,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it("groups projects in one weekly review, opens worktrees and clears when empty or disabled", async () => {
  let report: GitReview | null = review;
  const slot = renderReview(() => report);
  await waitFor(() => expect(slot.items()).toHaveLength(1));
  const item = slot.items()[0]!;
  expect(item.projectId).toBeNull();
  expect(item.description).toContain("2 items in 2 projects");
  item.open();
  expect(slot.navigateCalls).toEqual([
    {
      method: "toPluginPanel",
      path: "storage",
      options: { subPath: "worktrees" },
    },
  ]);
  report = { ...review, items: [], issues: ["A scan failed"] };
  await slot.refresh();
  await waitFor(() => expect(slot.items()).toHaveLength(0));
  report = { ...review, items: review.items.slice(0, 1) };
  await slot.refresh();
  await waitFor(() =>
    expect(slot.items()[0]?.description).toContain("1 item in 1 project"),
  );
  expect(slot.items()[0]?.id).toBe(item.id);
  report = null;
  await slot.refresh();
  await waitFor(() => expect(slot.items()).toHaveLength(0));
});

it("keeps a dismissal through Sunday across remounts and protects a later week from stale Undo", async () => {
  const first = renderReview(() => review);
  await waitFor(() => expect(first.items()).toHaveLength(1));
  const item = first.items()[0]!;
  const undo = await act(async () => item.dismiss());
  await waitFor(() => expect(first.items()).toHaveLength(0));
  cleanup();

  let report = { ...review, checkedAt: "2026-12-13T23:59:59.999Z" };
  const read = vi.fn(() => report);
  const next = renderReview(read);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(next.items()).toHaveLength(0);
  report = { ...review, checkedAt: "2026-12-14T00:00:00.000Z" };
  await next.refresh();
  await waitFor(() => expect(next.items()).toHaveLength(1));
  const newItem = next.items()[0]!;
  expect(newItem.id).not.toBe(item.id);
  const restore = await act(async () => newItem.dismiss());
  await act(async () => undo());
  expect(next.items()).toHaveLength(0);
  await act(async () => restore());
  await waitFor(() => expect(next.items()[0]?.id).toBe(newItem.id));
});

it("reports a failed read and recovers on the next scan", async () => {
  const failure = vi
    .spyOn(toast, "error")
    .mockReturnValue("failed-review-read");

  const slot = renderReview(
    vi
      .fn(() => review)
      .mockImplementationOnce(() => {
        throw new Error("Review unavailable");
      }),
  );

  await waitFor(() => expect(failure).toHaveBeenCalledOnce());
  expect(slot.items()).toHaveLength(0);
  await slot.refresh();
  await waitFor(() => expect(slot.items()).toHaveLength(1));
});

// @vitest-environment jsdom

import { act, cleanup, waitFor } from "@testing-library/react";
import type {
  ExperimentalNeedsYouItem,
  ExperimentalPluginNavPanelBadge,
} from "@omnyo/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { WorkReviewAttentionItem } from "../../shared/work-contract";

const app = await loadPluginApp(() => import("../../app"));

const useItems = app.needsYouSources.find(
  ({ id }) => id === "work-reviews",
)?.useItems;

const useBadge = app.navPanels.find(
  ({ path }) => path === "tasks",
)?.experimental_useBadge;

if (!useItems || !useBadge)
  throw new Error("Missing Work attention registration");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const first = {
  key: "review:github:acme/alpha#1:usr_owner",
  repo: "acme/alpha",
  number: 1,
  url: "https://github.com/acme/alpha/pull/1",
  taskKey: "ALPHA-1",
  title: "First review",
  appProjectId: "alpha",
  appProjectIds: ["alpha", "beta"],
  reviewerLogin: "octocat",
  requestedAt: "2026-12-05T10:00:00.000Z",
  dismissed: false,
} satisfies WorkReviewAttentionItem;

const second = {
  ...first,
  key: "review:github:acme/beta#2:usr_owner",
  repo: "acme/beta",
  number: 2,
  url: "https://github.com/acme/beta/pull/2",
  taskKey: "BETA-1",
  title: "Second review",
  appProjectId: "beta",
  appProjectIds: ["beta"],
} satisfies WorkReviewAttentionItem;

it("keeps the review claim and badge in sync during dismissal, failure and Undo", async () => {
  let current: readonly ExperimentalNeedsYouItem[] = [];
  let badge: ExperimentalPluginNavPanelBadge | null = null;
  let dismissed = false;
  let finish!: () => void;
  let refuse!: (error: Error) => void;

  const wait = () =>
    new Promise<void>((resolve, reject) => {
      finish = resolve;
      refuse = reject;
    });

  function Attention() {
    current = useItems!();
    badge = useBadge!();

    return null;
  }

  const slot = renderSlot(
    { component: Attention },
    {},
    {
      pluginId: "tasks",
      rpc: {
        listWorkReviewAttention: () => ({ items: [{ ...first, dismissed }] }),
        dismissNeedsYou: async () => {
          await wait();
          dismissed = true;

          return { token: "first" };
        },
        restoreNeedsYou: async () => {
          await wait();
          dismissed = false;

          return { ok: true };
        },
      },
    },
  );

  await waitFor(() => expect(current).toHaveLength(1));

  const expectDismissed = (hidden: boolean) => {
    expect(current[0]?.experimental_review?.archived).toBe(hidden);
    expect(badge).toEqual(hidden ? null : { count: 1, tone: "attention" });
  };

  const dismiss = async () => current[0]!.dismiss();
  let pending!: ReturnType<typeof dismiss>;
  act(() => {
    pending = dismiss();
  });
  expectDismissed(true);
  await slot.behavior.emitRealtime("work:changed", {});
  expectDismissed(true);
  await act(async () => {
    refuse(new Error("Offline"));
    await expect(pending).rejects.toThrow("Offline");
  });
  expectDismissed(false);
  act(() => {
    pending = dismiss();
  });

  const undo = await act(async () => {
    finish();

    return await pending;
  });

  expectDismissed(true);
  let restoring!: Promise<void>;
  act(() => {
    restoring = Promise.resolve(undo());
  });
  expectDismissed(false);
  await act(async () => {
    finish();
    await restoring;
  });
  expectDismissed(false);
});

it("contributes global reviews and scopes the shared resource's badge to the selected project", async () => {
  let current: readonly ExperimentalNeedsYouItem[] = [];
  let badge: ExperimentalPluginNavPanelBadge | null = null;
  let dismissed = false;
  const projectScope: { projectId: string | null } = { projectId: "alpha" };

  function Attention() {
    current = useItems!();
    badge = useBadge!();

    return null;
  }

  const slot = renderSlot(
    { component: Attention },
    {},
    {
      pluginId: "tasks",
      projectScope,
      rpc: {
        listWorkReviewAttention: () => ({
          items: [{ ...first, dismissed }, second],
        }),
        dismissNeedsYou: () => {
          dismissed = true;

          return { token: "archive-1" };
        },
        restoreNeedsYou: () => {
          dismissed = false;

          return { ok: true };
        },
      },
    },
  );

  await waitFor(() => expect(current).toHaveLength(2));
  expect(current.map(({ projectId }) => projectId)).toEqual(["alpha", "beta"]);
  expect(badge).toEqual({ count: 1, tone: "attention" });
  expect(
    slot.rpcCalls.filter(({ method }) => method === "listWorkReviewAttention"),
  ).toHaveLength(1);

  const item = current[0];

  if (!item) throw new Error("Missing first review");
  expect(item.experimental_review).toEqual({
    repository: "acme/alpha",
    number: 1,
    reviewer: "octocat",
    source: "work",
    archived: false,
  });
  item.open();
  await item.actions?.[0]?.run();
  expect(slot.navigateCalls).toEqual([
    {
      method: "toPluginPanel",
      path: "tasks",
      options: { subPath: "work/needs_review?item=ALPHA-1" },
    },
    { method: "openUrl", url: first.url },
  ]);

  const undo = await act(async () => item.dismiss());
  await waitFor(() =>
    expect(current[0]?.experimental_review?.archived).toBe(true),
  );
  expect(badge).toBeNull();
  expect(current).toHaveLength(2);
  expect(slot.rpcCalls).toContainEqual({
    method: "dismissNeedsYou",
    input: { key: first.key, requestedAt: first.requestedAt },
  });

  await act(async () => undo());
  await waitFor(() =>
    expect(current[0]?.experimental_review?.archived).toBe(false),
  );
  expect(slot.rpcCalls).toContainEqual({
    method: "restoreNeedsYou",
    input: { key: first.key, token: "archive-1" },
  });
  expect(badge).toEqual({ count: 1, tone: "attention" });

  for (const projectId of ["beta", null]) {
    projectScope.projectId = projectId;
    await act(async () => slot.lifecycle.rerender(<Attention />));
    expect(badge).toEqual({ count: 2, tone: "attention" });
    expect(current).toHaveLength(2);
  }

  dismissed = true;
  await slot.behavior.emitRealtime("work:changed", {});
  await waitFor(() =>
    expect(current[0]?.experimental_review?.archived).toBe(true),
  );
  expect(badge).toEqual({ count: 1, tone: "attention" });
});

it("resubscribes to review changes after a failed read without remounting", async () => {
  const failure = vi
    .spyOn(toast, "error")
    .mockReturnValue("failed-review-read");

  let reads = 0;
  let current: readonly ExperimentalNeedsYouItem[] = [];
  let badge: ExperimentalPluginNavPanelBadge | null = null;

  function Attention() {
    current = useItems!();
    badge = useBadge!();

    return null;
  }

  const slot = renderSlot(
    { component: Attention },
    {},
    {
      pluginId: "tasks",
      rpc: {
        listWorkReviewAttention: () => {
          if (++reads === 1) throw new Error("Review data unavailable");

          return { items: [first] };
        },
      },
    },
  );

  await waitFor(() => expect(failure).toHaveBeenCalledOnce());
  expect(reads).toBe(1);
  await slot.behavior.emitRealtime("work:changed", {});
  await waitFor(() => expect(current[0]?.id).toBe(first.key));
  expect(badge).toEqual({ count: 1, tone: "attention" });
});

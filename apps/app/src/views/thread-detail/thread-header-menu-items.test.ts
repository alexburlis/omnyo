import { describe, expect, it, vi } from "vitest";
import type { PluginThreadActionsInlineItem } from "@omnyo/plugin-sdk";
import { groupThreadActionMenuEntries } from "@/components/thread/ThreadActionMenuItems";
import {
  buildThreadHeaderMenuItems,
  THREAD_HEADER_ACTIONS_GROUP,
  THREAD_HEADER_CHANGES_GROUP,
  PANE_MENU_GROUP,
  type ReadyThreadHeaderGit,
} from "./thread-header-menu-items";

const outline = vi.hoisted(() => ({ requestThreadOutline: vi.fn() }));

vi.mock("@/components/thread/toc/thread-outline-request", () => outline);

const WORKSPACE_ITEM: PluginThreadActionsInlineItem = {
  key: "workspace/finder",
  group: THREAD_HEADER_ACTIONS_GROUP,
  action: {
    icon: "FolderOpen",
    label: "Open workspace in Finder",
    run: vi.fn(),
  },
};

function build(
  overrides: Partial<Parameters<typeof buildThreadHeaderMenuItems>[0]> = {},
) {
  return buildThreadHeaderMenuItems({
    threadId: "thr_menu",
    isCompactViewport: true,
    executionHost: { name: "Mac Studio", connected: true },
    lineageSource: {
      parentThreadTitle: "Earlier chat",
      href: "/projects/proj/threads/thr_parent",
      relationship: "handoff",
    },
    lineageDestinations: [
      { href: "/projects/proj/threads/thr_next", title: "Next chat" },
    ],
    navigate: vi.fn(),
    responsiveItems: [WORKSPACE_ITEM],
    paneItems: [],
    ...overrides,
  });
}

function rows(items: readonly PluginThreadActionsInlineItem[]) {
  return items.map(({ group, action }) => ({
    group,
    label: action.label,
    detail: action.detail,
    disabled: action.disabled,
  }));
}

describe("buildThreadHeaderMenuItems", () => {
  it("folds the machine, outline and lineage into the header group at phone width", () => {
    expect(rows(build())).toEqual([
      {
        group: THREAD_HEADER_ACTIONS_GROUP,
        label: "Runs on Mac Studio",
        detail: "Connected",
        disabled: true,
      },
      {
        group: THREAD_HEADER_ACTIONS_GROUP,
        label: "Jump to message…",
        detail: undefined,
        disabled: undefined,
      },
      {
        group: THREAD_HEADER_ACTIONS_GROUP,
        label: "Continued from",
        detail: "Earlier chat",
        disabled: undefined,
      },
      {
        group: THREAD_HEADER_ACTIONS_GROUP,
        label: "Continued in",
        detail: "Next chat",
        disabled: undefined,
      },
      {
        group: THREAD_HEADER_ACTIONS_GROUP,
        label: "Open workspace in Finder",
        detail: undefined,
        disabled: undefined,
      },
    ]);
  });

  it("offers only Jump to message beside the responsive items on wider layouts", () => {
    expect(
      build({ isCompactViewport: false, responsiveItems: [] }).map(
        ({ action }) => action.label,
      ),
    ).toEqual(["Jump to message…"]);
  });

  it("appends the pane rows after every other item, including letter-prefixed plugin groups like lifecycle", () => {
    const paneItem: PluginThreadActionsInlineItem = {
      key: "pane/new-chat-beside",
      group: PANE_MENU_GROUP,
      action: { icon: "Columns2", label: "New chat beside", run: vi.fn() },
    };

    const lifecycleItem: PluginThreadActionsInlineItem = {
      key: "glance/lifecycle",
      group: "lifecycle",
      action: { icon: "Info", label: "Lifecycle status", run: vi.fn() },
    };

    const built = build({
      isCompactViewport: false,
      responsiveItems: [WORKSPACE_ITEM, lifecycleItem],
      paneItems: [paneItem],
    });

    expect(built.map(({ key }) => key)).toEqual([
      "thread/outline",
      "workspace/finder",
      "glance/lifecycle",
      "pane/new-chat-beside",
    ]);

    const grouped = groupThreadActionMenuEntries(
      [],
      built.map(({ key, group, action }) => ({
        key,
        group,
        action: { ...action, run: vi.fn() },
      })),
    );

    expect(grouped.map((group) => group.map(({ key }) => key))).toEqual([
      ["thread/outline", "workspace/finder"],
      ["glance/lifecycle"],
      ["pane/new-chat-beside"],
    ]);
  });

  it("reports a disconnected machine and omits an unknown one", () => {
    expect(
      build({ executionHost: { name: "3090", connected: false } })[0]?.action
        .detail,
    ).toBe("Disconnected");
    expect(
      build({ executionHost: null }).some(
        ({ key }) => key === "thread/execution-host",
      ),
    ).toBe(false);
  });

  it("asks the visible outline of this thread to open", async () => {
    const jump = build().find(({ key }) => key === "thread/outline");
    await jump?.action.run({ requestRename: vi.fn() });

    expect(outline.requestThreadOutline).toHaveBeenCalledExactlyOnceWith(
      "thr_menu",
    );
  });

  it("navigates to the source and to a picked continuation", async () => {
    const navigate = vi.fn();

    const items = build({
      navigate,
      lineageDestinations: [
        { href: "/projects/proj/threads/thr_a", title: "Chat A" },
        { href: "/projects/proj/threads/thr_b", title: "Chat B" },
      ],
    });

    const source = items.find(({ key }) => key === "thread/continued-from");
    const continued = items.find(({ key }) => key === "thread/continued-in");
    await source?.action.run({ requestRename: vi.fn() });

    expect(continued?.action.detail).toBe("2 chats");
    expect(continued?.action.choices?.items.map(({ label }) => label)).toEqual([
      "Chat A",
      "Chat B",
    ]);
    await continued?.action.run({
      value: "/projects/proj/threads/thr_b",
      requestRename: vi.fn(),
    });

    expect(navigate.mock.calls).toEqual([
      ["/projects/proj/threads/thr_parent"],
      ["/projects/proj/threads/thr_b"],
    ]);
  });

  it("leaves a plain parent link out of the lineage items", () => {
    expect(
      build({
        lineageSource: {
          parentThreadTitle: "Parent",
          href: "/projects/proj/threads/thr_parent",
          relationship: "parent",
        },
        lineageDestinations: [],
      }).map(({ key }) => key),
    ).toEqual(["thread/execution-host", "thread/outline", "workspace/finder"]);
  });

  it("folds working tree changes, commit, and PR actions into the mobile menu and omits them on desktop", async () => {
    const openDiffPanel = vi.fn();
    const commit = vi.fn();

    const git: ReadyThreadHeaderGit = {
      status: "ready",
      branch: "feat/ux",
      defaultBranch: "main",
      workingTree: {
        fileCount: 3,
        insertions: 128,
        deletions: 34,
        lineStatsComplete: true,
        files: [],
      },
      comparison: null,
      pullRequest: {
        number: 482,
        title: "Polish UI",
        state: "open",
        url: "https://github.com/acme/repo/pull/482",
        attention: "none",
        experimental_autoMerge: false,
        experimental_inMergeQueue: null,
        experimental_checks: { state: "passing" },
        experimental_review: { state: "none" },
        experimental_mergeability: { state: "mergeable" },
      },
      pullRequestActions: null,
      commit,
      openFile: vi.fn(),
      openDiffPanel,
    };

    const compactItems = build({ isCompactViewport: true, git });

    const changeRows = compactItems
      .filter((item) => item.group === THREAD_HEADER_CHANGES_GROUP)
      .map((item) => ({
        key: item.key,
        label: item.action.label,
        detail: item.action.detail,
      }));

    expect(changeRows).toEqual([
      {
        key: "thread/review-changes",
        label: "Review changes",
        detail: "3 files · +128 \u221234",
      },
      {
        key: "thread/commit-changes",
        label: "Commit changes…",
        detail: "3 modified",
      },
      {
        key: "thread/open-pr",
        label: "Open PR #482",
        detail: "open",
      },
    ]);

    await compactItems[0]?.action.run({ requestRename: vi.fn() });
    await compactItems[1]?.action.run({ requestRename: vi.fn() });
    expect(openDiffPanel).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();

    const desktopItems = build({ isCompactViewport: false, git });
    expect(
      desktopItems.some((item) => item.group === THREAD_HEADER_CHANGES_GROUP),
    ).toBe(false);
  });

  it("includes Share chat at every width when requestShare is supplied", async () => {
    const requestShare = vi.fn();

    for (const isCompactViewport of [true, false]) {
      const items = build({ isCompactViewport, requestShare });
      const shareItem = items.find((item) => item.key === "thread/share");

      expect(shareItem?.action.label).toBe("Share chat…");
      await shareItem?.action.run({ requestRename: vi.fn() });
    }

    expect(requestShare).toHaveBeenCalledTimes(2);
    expect(
      build({ isCompactViewport: false }).some(
        (item) => item.key === "thread/share",
      ),
    ).toBe(false);
  });
});

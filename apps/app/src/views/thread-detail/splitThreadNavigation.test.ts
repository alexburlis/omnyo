import { describe, expect, it } from "vitest";
import {
  cycleTab,
  deserializeSplitLayout,
  findPaneByContent,
  findPaneByThread,
  getActiveContent,
  listPanes,
  MAX_PANES,
  openTab,
  paneContentForPathname,
  paneContentRoute,
  serializeSplitLayout,
  setFocus,
  splitPane,
} from "@/lib/split-layout";
import type { SplitLayout } from "@/lib/split-layout";
import {
  applyThreadOpenToLayout,
  applyThreadPaneActionToLayout,
  createSinglePaneLayout,
  focusedPaneRoute,
  reconcileLayoutForContent,
} from "./splitThreadNavigation";

function twoPaneLayout(): SplitLayout {
  return splitPane(
    createSinglePaneLayout({ projectId: "p1", threadId: "thread-1" }),
    "pane-1",
    "right",
    {
      kind: "thread",
      projectId: "p1",
      threadId: "thread-2",
    },
  );
}

function eightPaneLayout(): SplitLayout {
  let layout = twoPaneLayout();

  for (let index = 3; index <= MAX_PANES; index += 1) {
    layout = applyThreadOpenToLayout(
      layout,
      { projectId: "p1", threadId: `thread-${index}` },
      "right",
    );
  }

  return layout;
}

describe("mixed page navigation", () => {
  it("preserves separate picker tabs across navigation and restore", () => {
    const first = { kind: "chat-picker", pickerId: "first" } as const;
    const second = { kind: "chat-picker", pickerId: "second" } as const;
    const initial = openTab(twoPaneLayout(), "pane-1", first);
    const layout = openTab(initial, "pane-1", second);
    expect(listPanes(layout.root)[0]?.tabs).toHaveLength(3);
    expect(focusedPaneRoute(layout)).toBe("/new-tab/second");
    expect(paneContentForPathname(paneContentRoute(first))).toEqual(first);
    const restored = deserializeSplitLayout(serializeSplitLayout(layout));
    expect(restored).toEqual(layout);
    const focused = reconcileLayoutForContent(restored, first);
    expect(focusedPaneRoute(focused)).toBe("/new-tab/first");
    expect(listPanes(focused.root)[0]?.tabs).toHaveLength(3);
  });

  it("keeps New chat as a singleton and focuses its existing pane", () => {
    const withCompose = splitPane(twoPaneLayout(), "pane-2", "bottom", {
      kind: "new-thread",
    });

    const after = reconcileLayoutForContent(withCompose, {
      kind: "new-thread",
    });

    expect(listPanes(after.root)).toHaveLength(3);
    expect(after.focusedPaneId).toBe(
      findPaneByContent(after.root, { kind: "new-thread" })?.paneId,
    );
    expect(focusedPaneRoute(after)).toBe("/");
  });

  it.each([
    ["/plugins/team-chat/chat/c/release", "?msg=msg_test#reply"],
    ["/projects/p1/threads/thread-1", "?triage=needs-you"],
    ["/threads/thread-2", "#event-21"],
  ])(
    "updates and clears the destination of an existing tab at %s",
    (path, suffix) => {
      const original = paneContentForPathname(path)!;
      const start = reconcileLayoutForContent(null, original);
      const target = paneContentForPathname(path + suffix)!;
      const updated = reconcileLayoutForContent(start, target);
      expect(focusedPaneRoute(updated)).toBe(path + suffix);
      expect(updated.root).toMatchObject({
        type: "pane",
        tabs: [{ content: target }],
      });
      expect(reconcileLayoutForContent(updated, target)).toBe(updated);
      expect(reconcileLayoutForContent(updated, original)).toEqual(start);
    },
  );

  it.each([
    "/plugins/tasks/tasks/work/all%3Flayout%3Dlist%26who%3Dme%26item%3DOMN-1",
    "/plugins/team-chat/chat/c/release?msg=msg_test#reply",
    "/projects/p1/threads/thread-1?triage=needs-you",
  ])("retains %s across tab switches, pane focus and layout reload", (path) => {
    const content = paneContentForPathname(path)!;
    const start = reconcileLayoutForContent(null, content);
    const pane = start.focusedPaneId;
    const tabbed = openTab(start, pane, { kind: "new-thread" });

    const split = splitPane(tabbed, pane, "right", {
      kind: "thread",
      projectId: "p2",
      threadId: "thread-2",
    });

    const restored = deserializeSplitLayout(serializeSplitLayout(split))!;
    const focused = setFocus(restored, pane);
    expect(focusedPaneRoute(focused)).toBe("/");
    const returned = cycleTab(focused, pane, -1);
    expect(focusedPaneRoute(returned)).toBe(path);
    expect(
      reconcileLayoutForContent(returned, paneContentForPathname(path)!),
    ).toBe(returned);
  });

  it("updates a plugin pane's subpath without duplicating the panel", () => {
    const plugin = {
      kind: "plugin-panel",
      pluginId: "notes",
      panelPath: "notes",
      subPath: "inbox.md",
    } as const;

    const before = splitPane(twoPaneLayout(), "pane-1", "bottom", plugin);

    const after = reconcileLayoutForContent(before, {
      ...plugin,
      subPath: "work/today.md",
    });

    expect(listPanes(after.root)).toHaveLength(3);
    const pluginPane = findPaneByContent(after.root, plugin);
    expect(pluginPane ? getActiveContent(pluginPane) : undefined).toEqual({
      ...plugin,
      subPath: "work/today.md",
    });
    expect(focusedPaneRoute(after)).toBe("/plugins/notes/notes/work/today.md");
  });
});

describe("applyThreadOpenToLayout", () => {
  it("splits from the focused pane and focuses the opened thread", () => {
    const before = twoPaneLayout();

    const after = applyThreadOpenToLayout(
      before,
      { projectId: "p2", threadId: "thread-3" },
      "down",
    );

    expect(listPanes(after.root)).toHaveLength(3);
    expect(findPaneByThread(after.root, "p2", "thread-3")?.paneId).toBe(
      after.focusedPaneId,
    );
  });

  it("focuses an already-open thread instead of duplicating it", () => {
    const before = twoPaneLayout();

    const after = applyThreadOpenToLayout(
      before,
      { projectId: "p1", threadId: "thread-1" },
      "right",
    );

    expect(listPanes(after.root)).toHaveLength(2);
    expect(after.focusedPaneId).toBe("pane-1");
  });

  it("creates panes five through eight, then replaces the focused pane for a ninth open", () => {
    const eight = eightPaneLayout();
    const focusedPaneId = eight.focusedPaneId;

    expect(listPanes(eight.root)).toHaveLength(MAX_PANES);
    expect(eight.root).toMatchObject({
      type: "split",
      dir: "row",
      sizes: Array.from({ length: MAX_PANES }, () => 1 / MAX_PANES),
    });

    for (let index = 5; index <= MAX_PANES; index += 1) {
      expect(
        findPaneByThread(eight.root, "p1", `thread-${index}`),
      ).not.toBeNull();
    }

    const after = applyThreadOpenToLayout(
      eight,
      { projectId: "p2", threadId: "thread-9" },
      "left",
    );

    expect(listPanes(after.root)).toHaveLength(MAX_PANES);
    expect(after.focusedPaneId).toBe(focusedPaneId);
    expect(findPaneByThread(after.root, "p2", "thread-9")?.paneId).toBe(
      focusedPaneId,
    );
    expect(findPaneByThread(after.root, "p1", "thread-8")).toBeNull();
  });
});

describe("applyThreadPaneActionToLayout", () => {
  it("focuses and maximizes the targeted open thread without changing the tree", () => {
    const before = twoPaneLayout();

    const result = applyThreadPaneActionToLayout(
      before,
      null,
      { projectId: "p1", threadId: "thread-1" },
      "maximize",
    );

    expect(result.layout.root).toEqual(before.root);
    expect(result.layout.focusedPaneId).toBe("pane-1");
    expect(result.maximizedPaneId).toBe("pane-1");
    expect(result.dimInactiveSplits).toBeNull();
  });

  it("restores only the targeted maximized pane and toggles it back", () => {
    const before = twoPaneLayout();

    const restored = applyThreadPaneActionToLayout(
      before,
      "pane-2",
      { projectId: "p1", threadId: "thread-2" },
      "restore",
    );

    expect(restored).toEqual({
      layout: before,
      maximizedPaneId: null,
      dimInactiveSplits: null,
    });

    const toggled = applyThreadPaneActionToLayout(
      restored.layout,
      restored.maximizedPaneId,
      { projectId: "p1", threadId: "thread-2" },
      "toggle",
    );

    expect(toggled.maximizedPaneId).toBe("pane-2");
  });

  it.each([
    ["spotlight", true],
    ["clear-spotlight", false],
  ] as const)(
    "focuses the target for %s and returns the preference",
    (action, expected) => {
      const before = twoPaneLayout();

      const result = applyThreadPaneActionToLayout(
        before,
        null,
        { projectId: "p1", threadId: "thread-1" },
        action,
      );

      expect(result.layout.root).toEqual(before.root);
      expect(result.layout.focusedPaneId).toBe("pane-1");
      expect(result.maximizedPaneId).toBeNull();
      expect(result.dimInactiveSplits).toBe(expected);
    },
  );

  it("is a no-op when the target is not open", () => {
    const before = twoPaneLayout();
    expect(
      applyThreadPaneActionToLayout(
        before,
        "pane-2",
        { projectId: "p1", threadId: "missing" },
        "maximize",
      ),
    ).toEqual({
      layout: before,
      maximizedPaneId: "pane-2",
      dimInactiveSplits: null,
    });
  });
});

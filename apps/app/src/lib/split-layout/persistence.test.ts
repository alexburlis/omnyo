import { describe, expect, it } from "vitest";
import { createPaneNode } from "./ops";
import {
  deserializeSplitLayout,
  migrateLegacyWindowTabs,
  serializeSplitLayout,
  SPLIT_LAYOUT_SCHEMA_VERSION,
} from "./persistence";
import type { SplitLayout } from "./types";

function layoutWithPaneCount(count: number): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: Array.from({ length: count }, () => 1 / count),
      children: Array.from({ length: count }, (_, index) =>
        createPaneNode(`pane-${index + 1}`, {
          kind: "thread",
          projectId: "project-1",
          threadId: `thread-${index + 1}`,
        }),
      ),
    },
    focusedPaneId: `pane-${count}`,
  };
}

const layout: SplitLayout = {
  version: 2,
  root: {
    type: "split",
    dir: "row",
    sizes: [0.4, 0.6],
    children: [
      createPaneNode("pane-1", {
        kind: "thread",
        projectId: "project-1",
        threadId: "thread-1",
      }),
      createPaneNode("pane-2", {
        kind: "thread",
        projectId: "project-2",
        threadId: "thread-2",
      }),
    ],
  },
  focusedPaneId: "pane-2",
};

describe("split layout persistence", () => {
  it("round-trips a versioned split layout", () => {
    const serialized = serializeSplitLayout(layout);

    expect(JSON.parse(serialized)).toMatchObject({
      version: SPLIT_LAYOUT_SCHEMA_VERSION,
    });
    expect(deserializeSplitLayout(serialized)).toEqual(layout);
  });

  it("round-trips mixed new-thread and plugin panel content", () => {
    const mixed: SplitLayout = {
      version: 2,
      root: {
        type: "split",
        dir: "row",
        sizes: [0.5, 0.5],
        children: [
          createPaneNode("pane-1", { kind: "new-thread" }),
          createPaneNode("pane-2", {
            kind: "plugin-panel",
            pluginId: "notes",
            panelPath: "notes",
            subPath: "work/today.md",
          }),
        ],
      },
      focusedPaneId: "pane-2",
    };

    expect(deserializeSplitLayout(serializeSplitLayout(mixed))).toEqual(mixed);
  });

  it("round-trips and restores all eight panes with focus and sizes intact", () => {
    const eightPanes = layoutWithPaneCount(8);

    expect(deserializeSplitLayout(serializeSplitLayout(eightPanes))).toEqual(
      eightPanes,
    );
  });

  it("rejects malformed JSON, unknown versions, and invalid layout invariants", () => {
    expect(deserializeSplitLayout(null)).toBeNull();
    expect(deserializeSplitLayout("not json")).toBeNull();
    expect(
      deserializeSplitLayout(JSON.stringify({ version: 999, layout })),
    ).toBeNull();
    expect(
      deserializeSplitLayout(
        JSON.stringify({
          version: SPLIT_LAYOUT_SCHEMA_VERSION,
          layout: {
            ...layout,
            root: { ...layout.root, sizes: [0.4, 0.4] },
          },
        }),
      ),
    ).toBeNull();
    expect(
      deserializeSplitLayout(
        JSON.stringify({
          version: SPLIT_LAYOUT_SCHEMA_VERSION,
          layout: { ...layout, focusedPaneId: "missing" },
        }),
      ),
    ).toBeNull();
    expect(
      deserializeSplitLayout(serializeSplitLayout(layoutWithPaneCount(9))),
    ).toBeNull();
  });

  it("migrates v1 split layouts to v2 tabs in place", () => {
    const v1 = {
      version: 1,
      layout: {
        root: {
          type: "split",
          dir: "row",
          sizes: [0.5, 0.5],
          children: [
            {
              type: "pane",
              paneId: "pane-1",
              content: {
                kind: "thread",
                projectId: "project-1",
                threadId: "thread-1",
              },
            },
            {
              type: "pane",
              paneId: "pane-2",
              content: {
                kind: "new-thread",
              },
            },
          ],
        },
        focusedPaneId: "pane-1",
      },
    };

    const migrated = deserializeSplitLayout(JSON.stringify(v1));
    expect(migrated?.version).toBe(SPLIT_LAYOUT_SCHEMA_VERSION);
    expect(migrated?.focusedPaneId).toBe("pane-1");
    expect(migrated?.root).toMatchObject({
      type: "split",
      children: [
        {
          paneId: "pane-1",
          tabs: [
            {
              content: {
                kind: "thread",
                projectId: "project-1",
                threadId: "thread-1",
              },
            },
          ],
        },
        {
          paneId: "pane-2",
          tabs: [{ content: { kind: "new-thread" } }],
        },
      ],
    });
  });

  it("migrates legacy windowTabs into the focused pane while deduplicating and dropping invalid URLs", () => {
    const baseLayout: SplitLayout = {
      version: 2,
      root: createPaneNode("pane-1", {
        kind: "thread",
        projectId: "proj-1",
        threadId: "thr-1",
      }),
      focusedPaneId: "pane-1",
    };

    const rawWindowTabs = JSON.stringify({
      version: 1,
      state: {
        activeTabId: "wt-1",
        tabs: [
          {
            id: "wt-1",
            url: "/projects/proj-1/threads/thr-1",
            title: "Dup",
          },
          {
            id: "wt-2",
            url: "/projects/proj-1/threads/thr-2",
            title: "Two",
          },
          { id: "wt-3", url: "https://external.example/foo", title: "Bad" },
          {
            id: "wt-4",
            url: "/projects/proj-1/threads/thr-2",
            title: "Dup2",
          },
          { id: "wt-5", url: "/plugins/notes/notes", title: "Notes" },
        ],
      },
    });

    const migrated = migrateLegacyWindowTabs(baseLayout, rawWindowTabs);
    expect(migrated.changed).toBe(true);
    expect(migrated.layout?.root.type).toBe("pane");

    if (migrated.layout?.root.type === "pane") {
      expect(migrated.layout.root.tabs.map((tab) => tab.content)).toEqual([
        { kind: "thread", projectId: "proj-1", threadId: "thr-1" },
        { kind: "thread", projectId: "proj-1", threadId: "thr-2" },
        {
          kind: "plugin-panel",
          pluginId: "notes",
          panelPath: "notes",
          subPath: "",
        },
      ]);
      expect(migrated.layout.root.activeTabId).toBe(
        migrated.layout.root.tabs[0]?.tabId,
      );
    }

    const corrupt = migrateLegacyWindowTabs(baseLayout, "not json");
    expect(corrupt).toEqual({ layout: null, changed: true });
  });
});

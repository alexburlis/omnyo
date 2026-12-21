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
    version: 3,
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
  version: 3,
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
      version: 3,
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

  it("reads original single-content split layouts", () => {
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
          content: {
            kind: "thread",
            projectId: "project-1",
            threadId: "thread-1",
          },
        },
        { paneId: "pane-2", content: { kind: "new-thread" } },
      ],
    });
  });

  it("restores each v2 pane at its active destination without a hidden stack", () => {
    const saved = {
      version: 2,
      layout: {
        version: 2,
        focusedPaneId: "two",
        root: {
          type: "split",
          dir: "row",
          sizes: [0.4, 0.6],
          children: [
            {
              type: "pane",
              paneId: "one",
              activeTabId: "b",
              tabs: [
                { tabId: "a", content: { kind: "new-thread" } },
                {
                  tabId: "b",
                  content: {
                    kind: "thread",
                    projectId: "p",
                    threadId: "t",
                    routeSuffix: "?msg=1",
                  },
                },
              ],
            },
            {
              type: "pane",
              paneId: "two",
              activeTabId: "missing",
              tabs: [
                {
                  tabId: "c",
                  content: { kind: "chat-picker", pickerId: "old" },
                },
              ],
            },
          ],
        },
      },
    };

    const result = deserializeSplitLayout(JSON.stringify(saved));
    expect(result).toEqual({
      version: SPLIT_LAYOUT_SCHEMA_VERSION,
      focusedPaneId: "two",
      root: {
        type: "split",
        dir: "row",
        sizes: [0.4, 0.6],
        children: [
          createPaneNode("one", {
            kind: "thread",
            projectId: "p",
            threadId: "t",
            routeSuffix: "?msg=1",
          }),
          createPaneNode("two", { kind: "new-thread" }),
        ],
      },
    });
    expect(deserializeSplitLayout(serializeSplitLayout(result!))).toEqual(
      result,
    );
    saved.layout.root.children[0]!.tabs[1]!.tabId = "a";
    expect(deserializeSplitLayout(JSON.stringify(saved))).toBeNull();
  });

  it("uses only the active legacy window route when no newer layout exists", () => {
    const raw = JSON.stringify({
      version: 1,
      state: {
        activeTabId: "b",
        tabs: [
          { id: "a", url: "/projects/p/threads/old", title: "Old" },
          { id: "b", url: "/projects/p/threads/current", title: "Current" },
        ],
      },
    });

    expect(migrateLegacyWindowTabs(null, raw)).toEqual({
      changed: true,
      layout: {
        version: SPLIT_LAYOUT_SCHEMA_VERSION,
        root: createPaneNode("pane-1", {
          kind: "thread",
          projectId: "p",
          threadId: "current",
        }),
        focusedPaneId: "pane-1",
      },
    });

    for (const stale of [raw, "not json"]) {
      expect(migrateLegacyWindowTabs(layout, stale)).toEqual({
        changed: false,
        layout,
      });
    }
  });
});

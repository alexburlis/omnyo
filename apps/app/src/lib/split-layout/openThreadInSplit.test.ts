import { beforeEach, describe, expect, it, vi } from "vitest";
import { openThreadInSplit } from "./openThreadInSplit";
import {
  openPaneContentInSplit,
  openPaneContentInTab,
  PANE_LIMIT_TOAST_MESSAGE,
} from "./openPaneContentInSplit";
import { createStore } from "jotai";
import { splitLayoutAtom, splitWorkspaceWidthAtom } from "./atoms";
import {
  countPanes,
  createPaneNode,
  findPane,
  getActiveContent,
  listPanes,
  type SplitLayout,
} from "./index";

const toastInfoSpy = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { message: toastInfoSpy },
}));

function layout(threadId = "thread-1"): SplitLayout {
  return {
    version: 2,
    root: createPaneNode("pane-1", {
      kind: "thread",
      projectId: "project-1",
      threadId,
    }),
    focusedPaneId: "pane-1",
  };
}

function eightPaneLayout(): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: Array.from({ length: 8 }, () => 0.125),
      children: Array.from({ length: 8 }, (_, index) =>
        createPaneNode(`pane-${index + 1}`, {
          kind: "thread",
          projectId: "project-1",
          threadId: `thread-${index + 1}`,
        }),
      ),
    },
    focusedPaneId: "pane-1",
  };
}

describe("openThreadInSplit", () => {
  beforeEach(() => {
    toastInfoSpy.mockReset();
  });

  it("preserves search deep-link state when creating a split", () => {
    const store = createStore();
    store.set(splitLayoutAtom, layout());
    const navigate = vi.fn();
    openThreadInSplit({
      store,
      navigate,
      projectId: "project-1",
      threadId: "thread-2",
      isCompact: false,
      state: { searchMessageSeq: 42, searchThreadId: "thread-2" },
    });

    expect(store.get(splitLayoutAtom)?.root.type).toBe("split");
    expect(navigate).toHaveBeenCalledWith(
      "/projects/project-1/threads/thread-2",
      {
        state: { searchMessageSeq: 42, searchThreadId: "thread-2" },
      },
    );
  });

  it("keeps replace semantics and state when the result is already open", () => {
    const store = createStore();
    store.set(splitLayoutAtom, layout("thread-2"));
    const navigate = vi.fn();
    openThreadInSplit({
      store,
      navigate,
      projectId: "project-1",
      threadId: "thread-2",
      isCompact: false,
      state: { searchMessageSeq: 7, searchThreadId: "thread-2" },
    });

    expect(navigate).toHaveBeenCalledWith(
      "/projects/project-1/threads/thread-2",
      {
        replace: true,
        state: { searchMessageSeq: 7, searchThreadId: "thread-2" },
      },
    );
  });

  it("focuses an existing background tab instead of duplicating on beside/tab gestures", () => {
    const store = createStore();

    const initial: SplitLayout = {
      version: 2,
      root: {
        type: "pane",
        paneId: "pane-1",
        tabs: [
          {
            tabId: "tab-1",
            content: {
              kind: "thread",
              projectId: "project-1",
              threadId: "thread-1",
            },
          },
          {
            tabId: "tab-2",
            content: {
              kind: "thread",
              projectId: "project-1",
              threadId: "thread-2",
            },
          },
        ],
        activeTabId: "tab-1",
      },
      focusedPaneId: "pane-1",
    };

    store.set(splitLayoutAtom, initial);
    const navigate = vi.fn();

    openPaneContentInSplit({
      store,
      navigate,
      content: { kind: "thread", projectId: "project-1", threadId: "thread-2" },
      route: "/projects/project-1/threads/thread-2",
      enabled: true,
    });

    const next = store.get(splitLayoutAtom)!;
    expect(countPanes(next.root)).toBe(1);
    expect(findPane(next.root, "pane-1")?.activeTabId).toBe("tab-2");
    expect(findPane(next.root, "pane-1")?.tabs).toHaveLength(2);
    expect(navigate).toHaveBeenCalledWith(
      "/projects/project-1/threads/thread-2",
      { replace: true },
    );
  });

  it("opens as a tab with toast when hitting the 8-pane limit", () => {
    const store = createStore();
    store.set(splitLayoutAtom, eightPaneLayout());
    const navigate = vi.fn();

    openThreadInSplit({
      store,
      navigate,
      projectId: "project-1",
      threadId: "thread-9",
      isCompact: false,
    });

    const next = store.get(splitLayoutAtom)!;
    expect(countPanes(next.root)).toBe(8);
    const focused = findPane(next.root, "pane-1")!;
    expect(
      focused.tabs.map((tab) =>
        getActiveContent({ ...focused, activeTabId: tab.tabId }),
      ),
    ).toEqual([
      { kind: "thread", projectId: "project-1", threadId: "thread-1" },
      { kind: "thread", projectId: "project-1", threadId: "thread-9" },
    ]);
    expect(getActiveContent(focused)).toEqual({
      kind: "thread",
      projectId: "project-1",
      threadId: "thread-9",
    });
    expect(toastInfoSpy).toHaveBeenCalledWith(PANE_LIMIT_TOAST_MESSAGE);
    expect(navigate).toHaveBeenCalledWith(
      "/projects/project-1/threads/thread-9",
      undefined,
    );
  });

  it("opens as a tab with toast when splitting would violate the 300px minimum", () => {
    const store = createStore();
    store.set(splitLayoutAtom, layout("thread-1"));
    store.set(splitWorkspaceWidthAtom, 590);
    const navigate = vi.fn();

    openPaneContentInSplit({
      store,
      navigate,
      content: { kind: "thread", projectId: "project-1", threadId: "thread-2" },
      route: "/projects/project-1/threads/thread-2",
      enabled: true,
    });

    const next = store.get(splitLayoutAtom)!;
    expect(listPanes(next.root)).toHaveLength(1);
    expect(findPane(next.root, "pane-1")?.tabs).toHaveLength(2);
    expect(toastInfoSpy).toHaveBeenCalledWith(PANE_LIMIT_TOAST_MESSAGE);
    expect(navigate).toHaveBeenCalledWith(
      "/projects/project-1/threads/thread-2",
      undefined,
    );
  });

  it("inserts a new tab on openPaneContentInTab and focuses existing on repeat", () => {
    const store = createStore();
    store.set(splitLayoutAtom, layout("thread-1"));
    const navigate = vi.fn();

    expect(
      openPaneContentInTab({
        store,
        navigate,
        content: {
          kind: "thread",
          projectId: "project-1",
          threadId: "thread-2",
        },
        route: "/projects/project-1/threads/thread-2",
        enabled: true,
      }),
    ).toBe(true);

    expect(
      findPane(store.get(splitLayoutAtom)!.root, "pane-1")?.tabs,
    ).toHaveLength(2);
    expect(navigate).toHaveBeenLastCalledWith(
      "/projects/project-1/threads/thread-2",
      undefined,
    );

    openPaneContentInTab({
      store,
      navigate,
      content: { kind: "thread", projectId: "project-1", threadId: "thread-1" },
      route: "/projects/project-1/threads/thread-1",
      enabled: true,
    });
    expect(
      findPane(store.get(splitLayoutAtom)!.root, "pane-1")?.tabs,
    ).toHaveLength(2);
    expect(navigate).toHaveBeenLastCalledWith(
      "/projects/project-1/threads/thread-1",
      { replace: true },
    );
  });
});

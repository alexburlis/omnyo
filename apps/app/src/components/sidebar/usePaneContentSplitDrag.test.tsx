// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import {
  countPanes,
  createPaneNode,
  findPane,
  findPaneByThread,
  findPaneByContent,
  getActiveContent,
  type LayoutNode,
  type PaneContent,
  type SplitLayout,
} from "@/lib/split-layout";
import {
  splitLayoutAtom,
  splitWorkspaceWidthAtom,
} from "@/lib/split-layout/atoms";
import { PANE_LIMIT_TOAST_MESSAGE } from "@/lib/split-layout/openPaneContentInSplit";
import { usePaneContentSplitDrag } from "./usePaneContentSplitDrag";

function fakeRect(
  left: number,
  top: number,
  width: number,
  height: number,
): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function threadContent(threadId: string): PaneContent {
  return { kind: "thread", projectId: "proj_1", threadId };
}

function makePane(paneId: string, threadId: string): LayoutNode {
  return createPaneNode(paneId, threadContent(threadId));
}

function twoPanes(focusedPaneId = "pane-2"): SplitLayout {
  return {
    version: 3,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [makePane("pane-1", "thr_1"), makePane("pane-2", "thr_2")],
    },
    focusedPaneId,
  };
}

function LocationProbe() {
  const location = useLocation();

  return (
    <output data-testid="route">
      {location.pathname + location.search + location.hash}
    </output>
  );
}

describe("usePaneContentSplitDrag — real drag session and fallback drops", () => {
  let mainEl: HTMLElement;
  let originalElementsFromPoint: PropertyDescriptor | undefined;
  let escapeKeydowns = 0;
  let escapeListener: (event: KeyboardEvent) => void;

  beforeEach(() => {
    escapeKeydowns = 0;
    escapeListener = (event: KeyboardEvent) => {
      if (event.key === "Escape") escapeKeydowns += 1;
    };

    document.addEventListener("keydown", escapeListener);

    originalElementsFromPoint = Object.getOwnPropertyDescriptor(
      document,
      "elementsFromPoint",
    );
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [],
    });

    mainEl = document.createElement("main");
    Object.defineProperty(mainEl, "getBoundingClientRect", {
      configurable: true,
      value: () => fakeRect(300, 0, 900, 800),
    });
    document.body.append(mainEl);
  });

  afterEach(() => {
    fireEvent(window, new MouseEvent("pointercancel", { bubbles: true }));
    cleanup();

    for (const el of document.querySelectorAll(
      "[data-split-drag-overlay-visible]",
    )) {
      el.remove();
    }

    vi.restoreAllMocks();
    document.removeEventListener("keydown", escapeListener);
    mainEl.remove();

    if (originalElementsFromPoint) {
      Object.defineProperty(
        document,
        "elementsFromPoint",
        originalElementsFromPoint,
      );
    } else {
      Reflect.deleteProperty(document, "elementsFromPoint");
    }
  });

  function renderDragRow({
    layout,
    workspaceWidth = null,
    threadId = "thr_3",
    fromContent = true,
    onEngage,
    onNavigate,
  }: {
    layout: SplitLayout | null;
    workspaceWidth?: number | null;
    threadId?: string;
    fromContent?: boolean;
    onEngage?: () => void;
    onNavigate?: () => void;
  }) {
    const store = createStore();
    store.set(splitLayoutAtom, layout);
    store.set(splitWorkspaceWidthAtom, workspaceWidth);

    function DragButton() {
      const { onPointerDown } = usePaneContentSplitDrag({
        content: threadContent(threadId),
        enabled: true,
        label: `Thread ${threadId}`,
        fromContent,
        onEngage,
        onNavigate,
      });

      return (
        <button type="button" onPointerDown={onPointerDown}>
          Drag row
        </button>
      );
    }

    render(
      <>
        <DragButton />
        <LocationProbe />
      </>,
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <Provider store={store}>
            <MemoryRouter initialEntries={["/needs-you"]}>
              {children}
            </MemoryRouter>
          </Provider>
        ),
      },
    );

    return {
      store,
      button: screen.getByRole("button", { name: "Drag row" }),
    };
  }

  it.each([false, true])(
    "opens a split destination from Settings with existing layout %s",
    (warm) => {
      const store = createStore();
      store.set(splitLayoutAtom, warm ? twoPanes() : null);
      const onNavigate = vi.fn();

      function SplitButton() {
        const { openInSplit } = usePaneContentSplitDrag({
          content: {
            kind: "plugin-panel",
            pluginId: "team-chat",
            panelPath: "chat",
            subPath: "c/release",
            routeSuffix: "?msg=msg_test#reply",
          },
          label: "Team",
          enabled: true,
          onNavigate,
        });

        return (
          <button type="button" onClick={openInSplit}>
            Team
          </button>
        );
      }

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={["/settings"]}>
            <SplitButton />
            <LocationProbe />
          </MemoryRouter>
        </Provider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Team" }));
      expect(onNavigate).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("route").textContent).toBe(
        "/plugins/team-chat/chat/c/release?msg=msg_test#reply",
      );

      if (warm) expect(countPanes(store.get(splitLayoutAtom)!.root)).toBe(3);
    },
  );

  it("drops via main fallback when splitLayoutAtom is null and zero panes exist in DOM", () => {
    const onEngage = vi.fn();
    const onNavigate = vi.fn();

    const { store, button } = renderDragRow({
      layout: null,
      onEngage,
      onNavigate,
    });

    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(0);
    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 505, clientY: 400 }),
    );
    expect(onEngage).not.toHaveBeenCalled();

    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
    );
    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(escapeKeydowns).toBe(0);
    expect(document.querySelector("[data-split-drag-ghost]")?.textContent).toBe(
      "Thread thr_3",
    );
    expect(
      document.querySelector(
        '[data-split-drag-overlay-visible="true"] [data-split-drag-label]',
      )?.textContent,
    ).toBe("Split right");

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 1150, clientY: 400 }),
      );
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(store.get(splitLayoutAtom)).toBeNull();
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_3",
    );
  });

  it("splits focusedPaneId via main fallback when 2 panes exist in state with zero DOM panes", () => {
    const onEngage = vi.fn();
    const onNavigate = vi.fn();

    const { store, button } = renderDragRow({
      layout: twoPanes("pane-2"),
      onEngage,
      onNavigate,
    });

    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
    );

    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector(
        '[data-split-drag-overlay-visible="true"] [data-split-drag-label]',
      )?.textContent,
    ).toBe("Split right");

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 1150, clientY: 400 }),
      );
    });

    const next = store.get(splitLayoutAtom)!;
    expect(countPanes(next.root)).toBe(3);
    const opened = findPaneByThread(next.root, "proj_1", "thr_3");
    expect(opened).not.toBeNull();
    expect(next.focusedPaneId).toBe(opened?.paneId);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_3",
    );
  });

  it("replaces focusedPaneId on center drop and focuses existing panes without duplicating", () => {
    const { store, button } = renderDragRow({
      layout: twoPanes("pane-2"),
      threadId: "thr_3",
    });

    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 750, clientY: 400 }),
    );
    expect(
      document.querySelector(
        '[data-split-drag-overlay-visible="true"] [data-split-drag-label]',
      )?.textContent,
    ).toBe("Replace this chat");

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 750, clientY: 400 }),
      );
    });

    const replaced = store.get(splitLayoutAtom)!;
    expect(countPanes(replaced.root)).toBe(2);
    expect(getActiveContent(findPane(replaced.root, "pane-2")!)).toEqual(
      threadContent("thr_3"),
    );
    expect(replaced.focusedPaneId).toBe("pane-2");

    cleanup();

    for (const el of document.querySelectorAll(
      "[data-split-drag-overlay-visible]",
    )) {
      el.remove();
    }

    const { store: existingStore, button: existingBtn } = renderDragRow({
      layout: twoPanes("pane-2"),
      threadId: "thr_1",
    });

    fireEvent.pointerDown(existingBtn, {
      button: 0,
      clientX: 500,
      clientY: 400,
    });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
    );
    expect(
      document.querySelector(
        '[data-split-drag-overlay-visible="true"] [data-split-drag-label]',
      )?.textContent,
    ).toBe("Already open — focus pane");

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 1150, clientY: 400 }),
      );
    });

    const focused = existingStore.get(splitLayoutAtom)!;
    expect(countPanes(focused.root)).toBe(2);
    expect(focused.focusedPaneId).toBe("pane-1");
  });

  it("replaces the focused destination with a notice when workspace width rejects another split", () => {
    const toastSpy = vi
      .spyOn(appToast, "message")
      .mockImplementation(() => "toast-id");

    const { store, button } = renderDragRow({
      layout: twoPanes("pane-2"),
      workspaceWidth: 700,
    });

    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
    );

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 1150, clientY: 400 }),
      );
    });

    const layout = store.get(splitLayoutAtom)!;
    expect(countPanes(layout.root)).toBe(2);
    expect(
      findPaneByContent(layout.root, threadContent("thr_3")),
    ).not.toBeNull();
    expect(findPane(layout.root, "pane-2")?.content).toEqual(
      threadContent("thr_3"),
    );
    expect(toastSpy).toHaveBeenCalledWith(PANE_LIMIT_TOAST_MESSAGE);
  });

  it("maps __needs-you-main__ cleanly to focusedPaneId if layout is populated before drop", () => {
    const { store, button } = renderDragRow({
      layout: null,
      threadId: "thr_3",
    });

    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    store.set(splitLayoutAtom, twoPanes("pane-2"));

    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
    );

    act(() => {
      fireEvent(
        window,
        new MouseEvent("pointerup", { clientX: 1150, clientY: 400 }),
      );
    });

    const next = store.get(splitLayoutAtom)!;
    expect(countPanes(next.root)).toBe(3);
    expect(findPaneByThread(next.root, "proj_1", "thr_3")?.paneId).toBe(
      next.focusedPaneId,
    );
  });
});

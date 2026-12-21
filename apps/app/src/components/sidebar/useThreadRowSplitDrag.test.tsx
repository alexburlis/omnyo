// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { appToast } from "@/components/ui/app-toast";
import {
  countPanes,
  createPaneNode,
  findPane,
  findPaneByThread,
  findPaneByContent,
  listPanes,
} from "@/lib/split-layout";
import { PANE_LIMIT_TOAST_MESSAGE } from "@/lib/split-layout/openPaneContentInSplit";
import type { LayoutNode, PaneContent, SplitLayout } from "@/lib/split-layout";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { useThreadRowSplitDrag } from "./useThreadRowSplitDrag";

const { navigateSpy, compactState } = vi.hoisted(() => ({
  navigateSpy: vi.fn(),
  compactState: { value: false },
}));

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigateSpy,
}));

vi.mock("@omnyo/shared-ui/hooks/use-compact-viewport", () => ({
  useIsCompactViewport: () => compactState.value,
}));

function content(threadId: string): PaneContent {
  return { kind: "thread", projectId: "p1", threadId };
}

function pane(paneId: string, threadId: string): LayoutNode {
  return createPaneNode(paneId, content(threadId));
}

function singlePane(): SplitLayout {
  return { version: 3, root: pane("pane-1", "t1"), focusedPaneId: "pane-1" };
}

function twoPanes(): SplitLayout {
  return {
    version: 3,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [pane("pane-1", "t1"), pane("pane-2", "t2")],
    },
    focusedPaneId: "pane-1",
  };
}

function eightPanes(): SplitLayout {
  return {
    version: 3,
    root: {
      type: "split",
      dir: "row",
      sizes: Array.from({ length: 8 }, () => 0.125),
      children: Array.from({ length: 8 }, (_, index) =>
        pane(`pane-${index + 1}`, `t${index + 1}`),
      ),
    },
    focusedPaneId: "pane-1",
  };
}

function renderOpenInSplit(threadId: string, layout: SplitLayout | null) {
  const store = createStore();
  store.set(splitLayoutAtom, layout);

  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <MemoryRouter initialEntries={["/projects/p1/threads/t1"]}>
        <RouteNavigationProvider>{children}</RouteNavigationProvider>
      </MemoryRouter>
    </Provider>
  );

  const { result } = renderHook(
    () =>
      useThreadRowSplitDrag({
        projectId: "p1",
        threadId,
        getTitle: () => "Thread",
      }),
    { wrapper },
  );

  return {
    store,
    getOnPointerDown: () => result.current.onPointerDown,
    openInSplit: () => act(() => result.current.openInSplit()),
  };
}

describe("useThreadRowSplitDrag — openInSplit (cmd-click / context-menu entry)", () => {
  beforeEach(() => {
    navigateSpy.mockClear();
    compactState.value = false;
  });

  it("splits the focused pane to the right by default", () => {
    const { store, openInSplit } = renderOpenInSplit("t9", singlePane());
    openInSplit();
    const layout = store.get(splitLayoutAtom);
    expect(layout).not.toBeNull();
    expect(countPanes(layout!.root)).toBe(2);
    const opened = findPaneByThread(layout!.root, "p1", "t9");
    expect(opened).not.toBeNull();
    expect(listPanes(layout!.root).at(-1)?.paneId).toBe(opened?.paneId);
    expect(layout!.focusedPaneId).toBe(opened?.paneId);
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });

  it("focuses the existing pane instead of duplicating an already-open thread", () => {
    const { store, openInSplit } = renderOpenInSplit("t2", twoPanes());
    openInSplit();
    const layout = store.get(splitLayoutAtom);
    expect(countPanes(layout!.root)).toBe(2);
    expect(layout!.focusedPaneId).toBe("pane-2");
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t2", {
      replace: true,
    });
  });

  it("replaces the focused destination with a notice at the eight-pane cap", () => {
    const toastSpy = vi
      .spyOn(appToast, "message")
      .mockImplementation(() => "toast-id");

    const { store, openInSplit } = renderOpenInSplit("t9", eightPanes());
    openInSplit();
    const layout = store.get(splitLayoutAtom);
    expect(countPanes(layout!.root)).toBe(8);
    expect(findPaneByContent(layout!.root, content("t9"))).not.toBeNull();
    expect(findPaneByContent(layout!.root, content("t1"))).toBeNull();
    expect(findPane(layout!.root, "pane-1")?.content).toEqual(content("t9"));
    expect(toastSpy).toHaveBeenCalledWith(PANE_LIMIT_TOAST_MESSAGE);
    toastSpy.mockRestore();
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });

  it("plain-navigates without touching the layout on compact viewports", () => {
    compactState.value = true;
    const seeded = singlePane();
    const { store, openInSplit } = renderOpenInSplit("t9", seeded);
    openInSplit();
    expect(store.get(splitLayoutAtom)).toBe(seeded);
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });

  it("plain-navigates when there is no layout yet", () => {
    const { store, openInSplit } = renderOpenInSplit("t9", null);
    openInSplit();
    expect(store.get(splitLayoutAtom)).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });
});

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

describe("useThreadRowSplitDrag — real drag session integration", () => {
  let mainEl: HTMLElement;
  let escapeKeydowns = 0;
  let escapeListener: (event: KeyboardEvent) => void;
  let originalElementsFromPoint: PropertyDescriptor | undefined;

  beforeEach(() => {
    navigateSpy.mockClear();
    compactState.value = false;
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

  function renderDragTarget({
    layout,
    fromContent,
    onEngage,
    sidebarRightEdge,
  }: {
    layout: SplitLayout | null;
    fromContent?: boolean;
    onEngage?: () => void;
    sidebarRightEdge?: number;
  }) {
    const store = createStore();
    store.set(splitLayoutAtom, layout);

    function Row() {
      const { onPointerDown } = useThreadRowSplitDrag({
        projectId: "p1",
        threadId: "t9",
        getTitle: () => "Thread",
        fromContent,
        onEngage,
      });

      return (
        <button type="button" onPointerDown={onPointerDown}>
          Drag Thread
        </button>
      );
    }

    const body =
      sidebarRightEdge === undefined ? (
        <Row />
      ) : (
        <aside data-sidebar="sidebar" data-testid="sidebar">
          <Row />
        </aside>
      );

    render(body, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <Provider store={store}>
          <MemoryRouter initialEntries={["/projects/p1/threads/t1"]}>
            <RouteNavigationProvider>{children}</RouteNavigationProvider>
          </MemoryRouter>
        </Provider>
      ),
    });

    if (sidebarRightEdge !== undefined) {
      Object.defineProperty(
        screen.getByTestId("sidebar"),
        "getBoundingClientRect",
        {
          configurable: true,
          value: () => fakeRect(0, 0, sidebarRightEdge, 800),
        },
      );
    }

    return {
      store,
      button: screen.getByRole("button", { name: "Drag Thread" }),
    };
  }

  it("uses sidebar gesture rules without a floating ghost when fromContent is omitted", () => {
    const { store, button } = renderDragTarget({
      layout: singlePane(),
      sidebarRightEdge: 248,
    });

    fireEvent.pointerDown(button, { button: 0, clientX: 40, clientY: 200 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 80, clientY: 200 }),
    );
    expect(escapeKeydowns).toBe(0);
    expect(document.querySelector("[data-split-drag-label]")).toBeNull();

    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
    );
    expect(escapeKeydowns).toBe(1);
    expect(document.querySelector("[data-split-drag-ghost]")).toBeNull();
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
    expect(countPanes(store.get(splitLayoutAtom)!.root)).toBe(2);
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });

  it("renders a ghost, skips synthetic Escape, and calls onEngage when fromContent is true", () => {
    const onEngage = vi.fn();

    const { store, button } = renderDragTarget({
      layout: singlePane(),
      fromContent: true,
      onEngage,
    });

    fireEvent.pointerDown(button, { button: 0, clientX: 400, clientY: 200 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 408, clientY: 200 }),
    );
    expect(onEngage).not.toHaveBeenCalled();

    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 380, clientY: 200 }),
    );
    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(escapeKeydowns).toBe(0);
    expect(document.querySelector("[data-split-drag-ghost]")?.textContent).toBe(
      "Thread",
    );

    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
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
    const layout = store.get(splitLayoutAtom)!;
    expect(countPanes(layout.root)).toBe(2);
    expect(findPaneByThread(layout.root, "p1", "t9")?.paneId).toBe(
      layout.focusedPaneId,
    );
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });

  it("navigates via main fallback when splitLayoutAtom is null and zero panes exist in DOM", () => {
    const onEngage = vi.fn();

    const { store, button } = renderDragTarget({
      layout: null,
      fromContent: true,
      onEngage,
    });

    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(0);
    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 750, clientY: 400 }),
    );

    expect(onEngage).toHaveBeenCalledTimes(1);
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
    expect(store.get(splitLayoutAtom)).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });

  it("splits focusedPaneId via main fallback when 2 panes exist in state with zero DOM panes", () => {
    const { store, button } = renderDragTarget({
      layout: twoPanes(),
      fromContent: true,
    });

    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(0);
    fireEvent.pointerDown(button, { button: 0, clientX: 500, clientY: 400 });
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientX: 1150, clientY: 400 }),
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
    const layout = store.get(splitLayoutAtom)!;
    expect(countPanes(layout.root)).toBe(3);
    expect(findPaneByThread(layout.root, "p1", "t9")?.paneId).toBe(
      layout.focusedPaneId,
    );
    expect(navigateSpy).toHaveBeenCalledWith("/projects/p1/threads/t9");
  });
});

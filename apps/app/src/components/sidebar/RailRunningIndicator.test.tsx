// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createStore } from "jotai";
import { useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SplitDragConfig } from "@/lib/split-drag";
import {
  countPanes,
  createPaneNode,
  findPaneByThread,
  type SplitLayout,
} from "@/lib/split-layout";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { renderWithProviders } from "@/test/renderWithProviders";
import { RailRunningIndicator } from "./RailRunningIndicator";

const mocks = vi.hoisted(() => ({
  begin: vi.fn<(config: SplitDragConfig) => void>(),
}));

vi.mock("@/lib/split-drag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/split-drag")>()),
  beginSplitDrag: mocks.begin,
}));

vi.mock("./project-rail-catalog", () => ({
  useProjectRailCatalog: () => ({
    entries: [{ project: { id: "proj_1", name: "Omnyo", threads: [] } }],
    inbox: { running: 1 },
  }),
}));

vi.mock("@/hooks/queries/use-inbox-snapshot", () => ({
  useInboxSnapshot: () => ({
    status: "ready",
    refresh: vi.fn(),
    snapshot: {
      running: [
        {
          threadId: "thr_1",
          projectId: "proj_1",
          title: "Build the relay",
          sortAt: 1,
          card: null,
        },
      ],
    },
  }),
}));

vi.mock("./sidebarScope", () => ({
  SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE: {},
  useSetSidebarScope: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mocks.begin.mockClear();
});

function LocationProbe() {
  const location = useLocation();

  return <output data-testid="route">{location.pathname}</output>;
}

function twoPaneLayout(): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("pane-1", {
          kind: "thread",
          projectId: "proj_1",
          threadId: "thr_existing_1",
        }),
        createPaneNode("pane-2", {
          kind: "thread",
          projectId: "proj_1",
          threadId: "thr_existing_2",
        }),
      ],
    },
    focusedPaneId: "pane-2",
  };
}

function renderIndicator(layout: SplitLayout | null) {
  const store = createStore();
  store.set(splitLayoutAtom, layout);

  renderWithProviders(
    <>
      <RailRunningIndicator />
      <main />
      <LocationProbe />
    </>,
    { store, router: { initialEntries: ["/needs-you"] } },
  );

  return { store };
}

describe("RailRunningIndicator", () => {
  it("lets a running chat row be dragged into the main view when layout is null", () => {
    const { store } = renderIndicator(null);
    fireEvent.click(screen.getByTestId("rail-running-indicator"));

    fireEvent.pointerDown(
      screen.getByRole("link", { name: /Build the relay/ }),
      {
        button: 0,
        clientX: 400,
        clientY: 100,
      },
    );

    expect(mocks.begin).toHaveBeenCalledTimes(1);
    const config = mocks.begin.mock.calls[0]?.[0];

    if (config === undefined) throw new Error("Expected split drag config");

    expect(config.ghostLabel).toBe("Build the relay");
    expect(config.renderGhost).toBe(true);
    expect(config.cancelSidebarReorderOnEngage).toBe(false);
    expect(config.shouldEngage(405, 100)).toBe(false);
    expect(config.shouldEngage(380, 100)).toBe(true);
    expect(config.fallback).toEqual({
      paneId: "__needs-you-main__",
      container: screen.getByRole("main"),
    });
    expect(config.decide("__needs-you-main__", "right")).toEqual({
      zone: "right",
      label: "Split right",
    });

    act(() => {
      config.onEngage?.();
    });
    expect(screen.queryByTestId("rail-running-popover")).toBeNull();

    act(() => {
      config.onDrop({ paneId: "__needs-you-main__", zone: "right" });
    });
    expect(store.get(splitLayoutAtom)).toBeNull();
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_1",
    );
  });

  it("splits focusedPaneId via main fallback when 2 panes exist with zero DOM panes", () => {
    const { store } = renderIndicator(twoPaneLayout());
    fireEvent.click(screen.getByTestId("rail-running-indicator"));

    fireEvent.pointerDown(
      screen.getByRole("link", { name: /Build the relay/ }),
      {
        button: 0,
        clientX: 400,
        clientY: 100,
      },
    );

    const config = mocks.begin.mock.calls[0]?.[0];

    if (config === undefined) throw new Error("Expected split drag config");

    expect(config.fallback).toEqual({
      paneId: "pane-2",
      container: screen.getByRole("main"),
    });
    expect(config.decide("pane-2", "right")).toEqual({
      zone: "right",
      label: "Split right",
    });

    act(() => {
      config.onDrop({ paneId: "pane-2", zone: "right" });
    });

    const next = store.get(splitLayoutAtom)!;
    expect(countPanes(next.root)).toBe(3);
    expect(findPaneByThread(next.root, "proj_1", "thr_1")?.paneId).toBe(
      next.focusedPaneId,
    );
    expect(screen.getByTestId("route").textContent).toBe(
      "/projects/proj_1/threads/thr_1",
    );
  });

  it("keeps the hover popover open during a row drag until engage or pointer release", () => {
    vi.useFakeTimers();
    renderIndicator(null);

    fireEvent.pointerEnter(screen.getByTestId("rail-running-indicator"));
    const popover = screen.getByTestId("rail-running-popover");
    fireEvent.pointerEnter(popover);

    fireEvent.pointerDown(
      screen.getByRole("link", { name: /Build the relay/ }),
      {
        button: 0,
        clientX: 400,
        clientY: 100,
      },
    );
    fireEvent.pointerLeave(popover);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("rail-running-popover")).toBeTruthy();

    const firstConfig = mocks.begin.mock.calls[0]?.[0];

    if (firstConfig === undefined)
      throw new Error("Expected split drag config");

    act(() => {
      firstConfig.onEngage?.();
    });
    expect(screen.queryByTestId("rail-running-popover")).toBeNull();

    fireEvent.pointerEnter(screen.getByTestId("rail-running-indicator"));
    const reopened = screen.getByTestId("rail-running-popover");
    fireEvent.pointerEnter(reopened);

    fireEvent.pointerDown(
      screen.getByRole("link", { name: /Build the relay/ }),
      {
        button: 0,
        clientX: 400,
        clientY: 100,
      },
    );
    fireEvent.pointerLeave(reopened);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("rail-running-popover")).toBeTruthy();

    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    });
    expect(screen.getByTestId("rail-running-popover")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByTestId("rail-running-popover")).toBeNull();
  });
});

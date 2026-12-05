// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { makeTask } from "../../test-fixtures.js";
import { TasksRefreshProvider } from "../../shell/refresh.js";
import { BoardView } from "./index.js";

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function installPointerEventPolyfill() {
  class Pointer extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }

  vi.stubGlobal("PointerEvent", Pointer);
}

function setupBoard(onBoardMove = vi.fn(async () => ({ ok: true }))) {
  installPointerEventPolyfill();

  const task = makeTask({
    id: "01HZZZZZZZZZZZZZZZZZZZZZT1",
    key: "TSK-1",
    title: "Fix touch scroll",
    status: "todo",
  });

  const view = renderSlot(
    {
      component: ({ projectId }: { projectId: string }) => (
        <TasksRefreshProvider>
          <BoardView projectId={projectId} />
        </TasksRefreshProvider>
      ),
    },
    { projectId: PROJECT_ID },
    {
      rpc: {
        listTasks: () => ({ tasks: [task], nextCursor: null }),
        listLabels: () => ({ labels: [] }),
        listTaskThreads: () => ({ taskThreads: [] }),
        boardMove: onBoardMove,
      },
    },
  );

  return { view, task, onBoardMove };
}

describe("Kanban BoardView touch hold-to-drag & Escape cancel (ENG-05)", () => {
  it("uses touch-pan-x touch-pan-y instead of touch-none on task cards", async () => {
    setupBoard();

    const card = await screen.findByRole("button", {
      name: "Open TSK-1: Fix touch scroll",
    });

    expect(card.className).toContain("touch-pan-x");
    expect(card.className).toContain("touch-pan-y");
    expect(card.className).not.toContain("touch-none");
  });

  it("aborts touch drag if the finger swipes >=8px before the 350ms hold delay", async () => {
    const onBoardMove = vi.fn(async () => ({ ok: true }));
    setupBoard(onBoardMove);

    const card = await screen.findByRole("button", {
      name: "Open TSK-1: Fix touch scroll",
    });

    vi.useFakeTimers();

    fireEvent.pointerDown(card, {
      pointerId: 7,
      pointerType: "touch",
      button: 0,
      clientX: 100,
      clientY: 100,
    });

    fireEvent.pointerMove(window, {
      pointerId: 7,
      pointerType: "touch",
      clientX: 100,
      clientY: 115,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(card.className).not.toContain("opacity-40");

    fireEvent.pointerUp(window, {
      pointerId: 7,
      pointerType: "touch",
      clientX: 100,
      clientY: 115,
    });

    expect(onBoardMove).not.toHaveBeenCalled();
  });

  it("starts touch drag after 350ms hold and commits boardMove on pointerup", async () => {
    const onBoardMove = vi.fn(async () => ({ ok: true }));
    setupBoard(onBoardMove);

    const card = await screen.findByRole("button", {
      name: "Open TSK-1: Fix touch scroll",
    });

    const boardEl = card.closest("[class*='overflow-x-auto']") as HTMLElement;

    const doneColumn = document.querySelector<HTMLElement>(
      '[data-board-column="done"]',
    );

    if (!doneColumn) throw new Error("Missing done column");
    vi.spyOn(boardEl, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1000, 600),
    );
    vi.spyOn(doneColumn, "getBoundingClientRect").mockReturnValue(
      new DOMRect(400, 40, 230, 400),
    );

    vi.useFakeTimers();

    fireEvent.pointerDown(card, {
      pointerId: 9,
      pointerType: "touch",
      button: 0,
      clientX: 100,
      clientY: 100,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    expect(card.className).toContain("opacity-40");

    fireEvent.pointerMove(window, {
      pointerId: 9,
      pointerType: "touch",
      clientX: 450,
      clientY: 120,
    });

    fireEvent.pointerUp(window, {
      pointerId: 9,
      pointerType: "touch",
      clientX: 450,
      clientY: 120,
    });

    expect(onBoardMove).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "01HZZZZZZZZZZZZZZZZZZZZZT1",
        status: "done",
      }),
    );
  });

  it("cancels an active mouse drag on Escape without calling boardMove", async () => {
    const onBoardMove = vi.fn(async () => ({ ok: true }));
    setupBoard(onBoardMove);

    const card = await screen.findByRole("button", {
      name: "Open TSK-1: Fix touch scroll",
    });

    const boardEl = card.closest("[class*='overflow-x-auto']") as HTMLElement;

    const doneColumn = document.querySelector<HTMLElement>(
      '[data-board-column="done"]',
    );

    if (!doneColumn) throw new Error("Missing done column");
    vi.spyOn(boardEl, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1000, 600),
    );
    vi.spyOn(doneColumn, "getBoundingClientRect").mockReturnValue(
      new DOMRect(400, 40, 230, 400),
    );

    fireEvent.pointerDown(card, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 450,
      clientY: 120,
    });

    expect(card.className).toContain("opacity-40");

    fireEvent.keyDown(window, { key: "Escape" });

    expect(card.className).not.toContain("opacity-40");

    fireEvent.pointerUp(window, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 450,
      clientY: 120,
    });

    expect(onBoardMove).not.toHaveBeenCalled();
  });
});

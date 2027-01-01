// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commandRow,
  conversationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { BottomAnchorContext } from "@/components/ui/bottom-anchored-scroll-body";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rowWrapper(container: HTMLElement, rowId: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    `[data-timeline-row-id="${rowId}"]`,
  );

  if (element === null) {
    throw new Error(`row ${rowId} did not render`);
  }

  return element;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

describe("ThreadTimelineRows row containment", () => {
  it("mounts only the six latest real message bodies before paint and reveals older history on demand", () => {
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const viewport = document.createElement("div");
    Object.defineProperties(viewport, {
      clientHeight: { value: 500 },
      scrollHeight: { value: 1200 },
    });
    const client = new QueryClient();

    const rows = Array.from({ length: 40 }, (_, seq) =>
      conversationRow({
        id: `initial-${seq}`,
        role: "user",
        text: `Real message ${seq}`,
        seq: seq + 1,
      }),
    );

    const view = render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <BottomAnchorContext
              value={{
                getScrollElement: () => viewport,
                isAtBottom: true,
                scrollToBottom() {},
                scrollElementIntoView() {},
                scrollElementIntoViewClampedToMaxScroll() {},
                holdContentPosition({ update }) {
                  update();
                },
              }}
            >
              <ThreadTimelineRows
                threadId="thr_main"
                timelineRows={rows}
                workspaceRootPath={undefined}
              />
            </BottomAnchorContext>
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(
      view.container.querySelectorAll("[data-timeline-row-id]"),
    ).toHaveLength(6);

    const list = view.container.querySelector<HTMLElement>(
      '[data-timeline-row-list="top-level"]',
    )!;

    expect(list.classList).toContain("mt-auto");
    const latest = rowWrapper(view.container, "initial-39");
    expect(screen.queryByText("Real message 0")).toBeNull();
    expect(screen.getByText("Real message 39")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Show earlier messages" }),
    );
    expect(
      view.container.querySelectorAll("[data-timeline-row-id]"),
    ).toHaveLength(40);
    expect(list.classList).not.toContain("mt-auto");
    expect(rowWrapper(view.container, "initial-39")).toBe(latest);
    expect(screen.getByText("Real message 0")).toBeTruthy();
    view.unmount();
    client.clear();
  });

  it("keeps ordinary rows mounted and restores measured deep history when it enters the viewport", () => {
    let report = (_row: Element, _visible: boolean) => {};

    const observe = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: object[]) => void) {
          report = (row, visible) =>
            callback([
              {
                target: row,
                isIntersecting: visible,
                boundingClientRect: { height: 112 },
              },
            ]);
        }
        observe = observe;
        disconnect = vi.fn();
        unobserve = vi.fn();
      },
    );

    const rows = Array.from({ length: 100 }, (_, seq) =>
      conversationRow({
        id: `old-${seq}`,
        role: "user",
        text: `message ${seq}`,
        seq: seq + 1,
      }),
    );

    const client = new QueryClient();

    const tree = (paged: boolean, messages = rows) => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <div className="thread-scrollbar">
              <ThreadTimelineRows
                threadId="thr_main"
                timelineRows={messages}
                hasPagedHistory={paged}
                workspaceRootPath={undefined}
              />
            </div>
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );

    const short = rows.slice(0, 23);
    const view = render(tree(false, short));
    const row = rowWrapper(view.container, "old-20");
    expect(observe).not.toHaveBeenCalledWith(row);
    view.rerender(tree(true, rows.slice(0, 24)));
    expect(observe).toHaveBeenCalledWith(row);
    view.rerender(tree(false));
    expect(rowWrapper(view.container, "old-20")).toBe(row);
    act(() => report(row, false));
    expect(
      row.querySelector<HTMLElement>("[data-history-spacer]")?.style.height,
    ).toBe("112px");
    expect(row.textContent).not.toContain("message 20");
    act(() => report(row, true));
    expect(row.textContent).toContain("message 20");

    const viewport =
      view.container.querySelector<HTMLElement>(".thread-scrollbar")!;

    const far = rowWrapper(view.container, "old-80");
    act(() => {
      report(row, false);
      report(far, false);
    });
    const measure = vi.fn(() => new DOMRect(0, 0, 500, 500));
    viewport.getBoundingClientRect = measure;

    for (const [index, item] of rows.entries()) {
      rowWrapper(view.container, item.id).getBoundingClientRect = () =>
        new DOMRect(0, index * 112 - viewport.scrollTop, 500, 112);
    }

    fireEvent.scroll(viewport, { target: { scrollTop: 16 } });
    expect(measure).not.toHaveBeenCalled();
    fireEvent.scroll(viewport, { target: { scrollTop: 2240 } });
    expect(row.textContent).toContain("message 20");
    expect(far.querySelector("[data-history-spacer]")).toBeTruthy();
    fireEvent.scroll(viewport, { target: { scrollTop: 8960 } });
    expect(far.textContent).toContain("message 80");
  });

  it("never applies CSS content-visibility or guessed intrinsic heights to timeline rows", async () => {
    const rows = [
      conversationRow({
        id: "user_1",
        role: "user",
        text: "Please look into the flaky test.",
        seq: 1,
      }),
      turnRow({
        id: "turn_1",
        status: "completed",
        children: [
          commandRow({ id: "cmd_nested", command: "pnpm test", seq: 2 }),
          conversationRow({
            id: "assistant_nested",
            role: "assistant",
            text: "Nested answer.",
            seq: 3,
          }),
        ],
      }),
      conversationRow({
        id: "assistant_1",
        role: "assistant",
        text: "x".repeat(600),
        seq: 4,
      }),
    ];

    const view = render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <ThreadTimelineRows
              threadId="thr_main"
              timelineRows={rows}
              threadRuntimeDisplayStatus="idle"
              workspaceRootPath={undefined}
              initialExpanded={new Set(["turn_1"])}
            />
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await act(nextAnimationFrame);
    await act(nextAnimationFrame);

    for (const rowId of [
      "user_1",
      "turn_1",
      "assistant_1",
      "cmd_nested",
      "assistant_nested",
    ]) {
      const el = rowWrapper(view.container, rowId);
      expect(el.className).not.toContain("content-visibility");
      expect(el.className).not.toContain("contain-intrinsic-block-size");
      expect(el.style.containIntrinsicBlockSize).toBe("");
    }
  });
});

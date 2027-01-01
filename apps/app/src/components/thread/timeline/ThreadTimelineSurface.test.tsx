// @vitest-environment jsdom

import { Provider } from "jotai";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BottomAnchorContext } from "@/components/ui/bottom-anchored-scroll-body.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { TimelineRow } from "@omnyo/server-contract";
import {
  commandRow,
  conversationRow,
  systemRow,
} from "@/test/fixtures/thread-timeline-rows";
import { suppressTrailingTerminalErrorRows } from "@/views/thread-detail/ThreadDetailView";
import { ThreadTimelineSurface } from "./ThreadTimelineSurface";

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({ data: undefined }),
}));

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.interfaceDetail");
  vi.unstubAllGlobals();
});

describe("ThreadTimelineSurface load-older control", () => {
  it("resumes auto-loading after a context boundary replaces a timeline whose older page failed", async () => {
    const scrollElement = document.createElement("div");
    Object.defineProperty(scrollElement, "clientHeight", { value: 500 });
    vi.spyOn(scrollElement, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 100, 500),
    );

    const anchor = {
      holdContentPosition: vi.fn(),
      getScrollElement: () => scrollElement,
      isAtBottom: false,
      scrollElementIntoView: vi.fn(),
      scrollElementIntoViewClampedToMaxScroll: vi.fn(),
      scrollToBottom: vi.fn(),
    };

    const onLoadOlderRows = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Server error"))
      .mockReturnValue(new Promise(() => {}));

    const surface = (contextBoundarySeq: number | null) => (
      <BottomAnchorContext.Provider value={anchor}>
        <ThreadTimelineSurface
          activeThinking={null}
          contextBoundarySeq={contextBoundarySeq}
          hasOlderTimelineRows
          isThreadTimelinePending={false}
          onLoadOlderRows={onLoadOlderRows}
          showOngoingIndicator={false}
          threadId="thread-1"
          threadRuntimeDisplayStatus="idle"
          timelineError={false}
          timelineRows={[]}
          workspaceRootPath={undefined}
        />
      </BottomAnchorContext.Provider>
    );

    const view = render(surface(null));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Load older messages" }),
      ).not.toBeNull();
    });

    view.rerender(surface(10));
    expect(
      document.querySelector("[aria-live=polite][role=status].text-xs"),
    ).not.toBeNull();
    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(2));
  });
});

it("ignores partial replies when the recovery card owns the retry failure", () => {
  const failure = systemRow({
    id: "failure",
    seq: 3,
    turnId: "attempt",
    systemKind: "error",
    status: "error",
    title: "Connection failed",
  });

  const partial = conversationRow({
    id: "partial",
    seq: 4,
    turnId: "retry",
    text: "Partial response",
  });

  if (partial.role !== "assistant")
    throw new Error("Expected an assistant reply");

  const retryFailure = systemRow({
    id: "retry-failure",
    seq: 5,
    turnId: "retry",
    systemKind: "error",
    status: "error",
    title: "Retry failed",
  });

  const rows: TimelineRow[] = [
    systemRow({
      id: "earlier-failure",
      seq: 1,
      turnId: "earlier",
      systemKind: "error",
      status: "error",
      title: "Earlier failure",
    }),
    conversationRow({
      id: "success",
      seq: 2,
      turnId: "success",
      phase: "final_answer",
      text: "Earlier answer",
    }),
    failure,
    { ...partial, status: "completed" },
    retryFailure,
  ];

  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadTimelineSurface
          activeThinking={null}
          contextBoundarySeq={null}
          isThreadTimelinePending={false}
          showOngoingIndicator={false}
          threadId={failure.threadId}
          threadRuntimeDisplayStatus="error"
          timelineError={false}
          {...suppressTrailingTerminalErrorRows(rows, true)}
          workspaceRootPath={undefined}
        />
      </MemoryRouter>
    </QueryClientProvider>,
    { wrapper: TooltipProvider },
  );
  expect(screen.queryByText("Retry failed")).toBeNull();
  expect(screen.getByText("Partial response")).toBeTruthy();
  expect(screen.getAllByText("Recovered")).toHaveLength(1);
  expect(
    screen
      .getByRole("button", { name: /Connection failed/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});

it("switches from running a command to writing as the latest reply streams", () => {
  const client = new QueryClient();

  const onWorkingVisibilityChange = vi.fn();

  const command = commandRow({
    command: "pnpm test",
    id: "active-command",
    sourceSeqStart: 1,
    status: "pending",
  });

  const surface = (timelineRows: TimelineRow[]) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ThreadTimelineSurface
          activeThinking={null}
          contextBoundarySeq={null}
          isThreadTimelinePending={false}
          showOngoingIndicator
          onWorkingVisibilityChange={onWorkingVisibilityChange}
          threadId="thread-1"
          threadRuntimeDisplayStatus="active"
          timelineError={false}
          timelineRows={timelineRows}
          workspaceRootPath={undefined}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );

  const reply = conversationRow({
    id: "reply",
    role: "assistant",
    text: "Here is what passed.",
    sourceSeqStart: 2,
  });

  if (reply.role !== "assistant")
    throw new Error("Expected an assistant reply");

  const view = render(surface([command]), { wrapper: TooltipProvider });
  expect(
    screen.getByText(/^Running pnpm test ·/u).closest(".fade-in-0"),
  ).toBeNull();

  view.rerender(
    surface([
      command,
      {
        ...reply,
        status: "streaming",
      },
    ]),
  );
  expect(
    screen.getByText(/^Writing reply… ·/u).closest(".fade-in-0"),
  ).not.toBeNull();
  expect(screen.queryByText(/^Running pnpm test ·/u)).toBeNull();

  expect(onWorkingVisibilityChange.mock.calls).toEqual([[true]]);
  view.unmount();
  expect(onWorkingVisibilityChange.mock.calls).toEqual([[true], [false]]);
});

it("shows one Minimalist activity while a command runs and folds the checklist between commands", () => {
  localStorage.setItem("omnyo.interfaceDetail", "minimalist");
  const client = new QueryClient();

  const surface = (timelineRows: TimelineRow[]) => (
    <Provider>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TooltipProvider>
            <ThreadTimelineSurface
              activeThinking={null}
              contextBoundarySeq={null}
              isThreadTimelinePending={false}
              showOngoingIndicator
              pendingTodos={{
                sourceSeq: 1,
                updatedAt: 1,
                items: [
                  { id: "one", text: "Check changes", status: "in_progress" },
                  { id: "two", text: "Report results", status: "pending" },
                ],
              }}
              threadId="thread-1"
              threadRuntimeDisplayStatus="active"
              timelineError={false}
              timelineRows={timelineRows}
              workspaceRootPath={undefined}
            />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>
  );

  const request = conversationRow({ role: "user", text: "Test this", seq: 1 });

  const command = commandRow({
    command: "pnpm test",
    status: "pending",
    seq: 2,
  });

  const view = render(surface([request, command]));
  expect(
    screen
      .getByRole("button", { name: /Working/ })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(screen.queryByText(/Check changes/)).toBeNull();

  view.rerender(surface([request]));
  const steps = screen.getByRole("button", { name: /Working/ });
  expect(steps.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Report results")).toBeNull();
  fireEvent.click(steps);
  expect(screen.getByText("Report results")).toBeTruthy();
});

describe("ThreadTimelineSurface load failure", () => {
  it("names the failure and shows the real error text", () => {
    render(
      <ThreadTimelineSurface
        activeThinking={null}
        contextBoundarySeq={null}
        isThreadTimelinePending={false}
        showOngoingIndicator={false}
        threadId="thread-1"
        threadRuntimeDisplayStatus="idle"
        timelineError
        timelineErrorText="Host agent offline (HTTP 502)"
        timelineRows={[]}
        workspaceRootPath={undefined}
      />,
    );

    expect(
      screen.getByText("Couldn't load this thread's messages."),
    ).toBeTruthy();
    expect(screen.getByText("Host agent offline (HTTP 502)")).toBeTruthy();
  });
});

describe("ThreadTimelineSurface catch-up indicator", () => {
  const props = {
    activeThinking: null,
    contextBoundarySeq: null,
    isThreadTimelinePending: false,
    showOngoingIndicator: false,
    threadId: "catch-up",
    threadRuntimeDisplayStatus: "idle" as const,
    timelineError: false,
    timelineRows: [],
    workspaceRootPath: undefined,
  };

  it("never shows loading for a catch-up that finishes within one second", async () => {
    vi.useFakeTimers();

    const view = render(
      <ThreadTimelineSurface {...props} isCatchingUpTimeline />,
    );

    expect(screen.queryByText("Loading latest messages…")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(screen.queryByText("Loading latest messages…")).toBeNull();
    view.rerender(
      <ThreadTimelineSurface {...props} isCatchingUpTimeline={false} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.queryByText("Loading latest messages…")).toBeNull();
  });

  it("delays each thread's indicator and hides immediately when caught up", async () => {
    vi.useFakeTimers();

    const view = render(
      <ThreadTimelineSurface {...props} isCatchingUpTimeline />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(screen.queryByText("Loading latest messages…")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("Loading latest messages…").textContent).toBe(
      "Loading latest messages…",
    );
    view.rerender(
      <ThreadTimelineSurface
        {...props}
        threadId="another-thread"
        isCatchingUpTimeline
      />,
    );
    expect(screen.queryByText("Loading latest messages…")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText("Loading latest messages…").textContent).toBe(
      "Loading latest messages…",
    );
    view.rerender(
      <ThreadTimelineSurface
        {...props}
        threadId="another-thread"
        isCatchingUpTimeline={false}
      />,
    );
    expect(screen.queryByText("Loading latest messages…")).toBeNull();
    view.rerender(
      <ThreadTimelineSurface
        {...props}
        threadId="another-thread"
        isCatchingUpTimeline
      />,
    );
    expect(screen.queryByText("Loading latest messages…")).toBeNull();
  });
});

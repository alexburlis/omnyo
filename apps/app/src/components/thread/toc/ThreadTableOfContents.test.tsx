// @vitest-environment jsdom

import { createDeferredPromise } from "@omnyo/test-helpers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ThreadListEntry, ThreadWithRuntime } from "@omnyo/domain";
import { useSyncExternalStore } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ThreadConversationOutlineItem,
  ThreadConversationOutlineResponse,
  SidebarBootstrapResponse,
  TimelineConversationRow,
  TimelineRow,
} from "@omnyo/server-contract";
import { commandRow } from "@/test/fixtures/thread-timeline-rows";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

vi.mock("@/components/ui/bottom-anchored-scroll-body.js", () => ({
  useBottomAnchoredScroll: vi.fn(),
  useBottomAnchoredScrollActions: vi.fn(),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useThreadConversationOutline: vi.fn(),
}));

import {
  useBottomAnchoredScroll,
  useBottomAnchoredScrollActions,
} from "@/components/ui/bottom-anchored-scroll-body.js";
import { useThreadConversationOutline } from "@/hooks/queries/thread-queries";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
} from "@/hooks/queries/query-keys";
import {
  findActiveItemIds,
  ThreadTableOfContents,
  type TocItem,
} from "./ThreadTableOfContents";
import { REVEAL_LOCAL_TIMELINE_HISTORY } from "../timeline/useInitialTimelineWindow";
import { requestThreadOutline } from "./thread-outline-request";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { makeThreadListEntry as makeThreadListEntryFixture } from "@omnyo/test-helpers/domain-fixtures";
import { makeThreadWithRuntime as makeThreadWithRuntimeFixture } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";

class ResizeObserverMock implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}

  observe: ResizeObserver["observe"] = (target) => {
    const element = target as HTMLElement;

    const paddingX =
      (Number.parseFloat(element.style.paddingLeft) || 0) +
      (Number.parseFloat(element.style.paddingRight) || 0);

    const inlineSize = Math.max(0, element.clientWidth - paddingX);
    const blockSize = element.clientHeight;
    this.callback(
      [
        {
          target,
          contentBoxSize: [{ inlineSize, blockSize }],
          contentRect: {
            width: inlineSize,
            height: blockSize,
          } as DOMRectReadOnly,
        } as unknown as ResizeObserverEntry,
      ],
      this,
    );
  };
  unobserve: ResizeObserver["unobserve"] = vi.fn();
  disconnect: ResizeObserver["disconnect"] = vi.fn();
}

function userConversationRow(
  index = 1,
): Extract<TimelineConversationRow, { role: "user" }> {
  return {
    id: `row_user_${index}`,
    threadId: "thr_toc_test",
    turnId: `turn_${index}`,
    sourceSeqStart: index,
    sourceSeqEnd: index,
    messageSeq: index,
    startedAt: index,
    createdAt: index,
    kind: "conversation",
    role: "user",
    text: `Loaded after client-side navigation ${index}`,
    attachments: null,
    initiator: "user",
    senderThreadId: null,
    systemMessageKind: "unlabeled",
    systemMessageSubject: null,
    turnRequest: {
      clientRequestId: null,
      isGrouped: false,
      kind: "message",
      status: "accepted",
    },
    mentions: [],
  };
}

function TocHost({
  contextBoundarySeq = null,
  hasOlderTimelineRows = false,
  hostPaddingX = 0,
  hostHeight = 640,
  hostWidth = 1_200,
  loadOlderTimelineRows = () => {},
  threadId = "thr_toc_test",
  timelineRows,
}: {
  contextBoundarySeq?: number | null;
  hasOlderTimelineRows?: boolean;
  hostPaddingX?: number;
  hostHeight?: number;
  hostWidth?: number;
  loadOlderTimelineRows?: () => void | Promise<void>;
  threadId?: string;
  timelineRows: readonly TimelineRow[];
}) {
  return (
    <div
      ref={(node) => {
        if (!node) return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          value: hostWidth,
        });
        Object.defineProperty(node, "clientHeight", {
          configurable: true,
          value: hostHeight,
        });
      }}
      data-scroll-overlay=""
      style={{
        paddingLeft: `${hostPaddingX}px`,
        paddingRight: `${hostPaddingX}px`,
      }}
    >
      <TooltipProvider delayDuration={0}>
        <ThreadTableOfContents
          contextBoundarySeq={contextBoundarySeq}
          threadId={threadId}
          timelineRows={timelineRows}
          hasOlderTimelineRows={hasOlderTimelineRows}
          loadOlderTimelineRows={loadOlderTimelineRows}
        />
      </TooltipProvider>
    </div>
  );
}

function rect({ bottom, top }: { bottom: number; top: number }): DOMRect {
  return {
    bottom,
    height: bottom - top,
    left: 0,
    right: 100,
    toJSON: () => ({}),
    top,
    width: 100,
    x: 0,
    y: top,
  };
}

function createScrollElement({
  clientHeight,
  rows,
  scrollHeight,
  scrollTop,
}: {
  clientHeight: number;
  rows: ReadonlyArray<{ id: string; bottom: number; top: number }>;
  scrollHeight: number;
  scrollTop: number;
}): HTMLElement {
  const scrollElement = document.createElement("div");
  Object.defineProperty(scrollElement, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(scrollElement, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
  Object.defineProperty(scrollElement, "scrollTop", {
    configurable: true,
    value: scrollTop,
  });
  scrollElement.getBoundingClientRect = () =>
    rect({ bottom: clientHeight, top: 0 });

  for (const row of rows) {
    const rowElement = document.createElement("div");
    rowElement.dataset.timelineRowId = row.id;
    rowElement.getBoundingClientRect = vi.fn(() =>
      rect({ bottom: row.bottom, top: row.top }),
    );
    scrollElement.append(rowElement);
  }

  return scrollElement;
}

function outlineResponse(
  items: ThreadConversationOutlineItem[],
): ThreadConversationOutlineResponse {
  return { items, maxSeq: items.length };
}

function setOutline(
  items: ThreadConversationOutlineItem[] | undefined,
  maxSeq = items?.length ?? 0,
): void {
  vi.mocked(useThreadConversationOutline).mockImplementation(
    (_threadId, role) =>
      ({
        data:
          items === undefined
            ? undefined
            : {
                ...outlineResponse(items.filter((item) => item.role === role)),
                maxSeq,
              },
      }) as ReturnType<typeof useThreadConversationOutline>,
  );
}

function lastOutlineOptions(role: "user" | "assistant") {
  return vi
    .mocked(useThreadConversationOutline)
    .mock.calls.filter(([, callRole]) => callRole === role)
    .at(-1)?.[2];
}

function timelineRowElement(id: string): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("data-timeline-row-id", id);

  return el;
}

function threadWithRuntime(
  thread: Partial<ThreadWithRuntime> = {},
): ThreadWithRuntime {
  return makeThreadWithRuntimeFixture({
    id: "thr_worker",
    projectId: "proj_toc",
    environmentId: "env_toc",
    title: null,
    titleFallback: null,
    lastReadAt: null,
    latestAttentionAt: 1,
    createdAt: 1,
    updatedAt: 1,
    runtime: {
      displayStatus: "idle",
    },
    ...thread,
  });
}

function threadListEntry(
  thread: Partial<ThreadListEntry> = {},
): ThreadListEntry {
  return makeThreadListEntryFixture({
    ...threadWithRuntime(),
    environmentHostId: "host_toc",
    environmentName: "ToC environment",
    environmentBranchName: "main",
    ...thread,
  });
}

function sidebarNavigation(
  threads: ThreadListEntry[],
): SidebarBootstrapResponse {
  return makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({
        id: "proj_toc",
        name: "ToC project",
        createdAt: 1,
        updatedAt: 1,
        threads,
      }),
    ],
  });
}

const userItems: TocItem[] = [
  { id: "user-1", label: "First prompt", role: "user" },
  { id: "user-2", label: "Second prompt", role: "user" },
];

const agentItems: TocItem[] = [
  { id: "agent-1", label: "First response", role: "assistant" },
  { id: "agent-2", label: "Second response", role: "assistant" },
];

function scrubber() {
  return screen.getByRole("slider", { name: "Chat position" });
}

function prepareRail() {
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    window.setTimeout(() => fn(performance.now()), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) =>
    window.clearTimeout(id),
  );
  const rail = scrubber();
  rail.getBoundingClientRect = () => rect({ top: 10, bottom: 310 });
  rail.setPointerCapture = vi.fn();

  return rail;
}

let scrollElement: HTMLElement;

let scrollElementIntoView: ReturnType<typeof vi.fn>;

function requestOutline(threadId: string): boolean {
  let handled = false;

  act(() => {
    handled = requestThreadOutline(threadId);
  });

  return handled;
}

function openTocPanel(): void {
  fireEvent.click(
    screen.getByRole("button", { name: "Thread table of contents" }),
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      callback(0);

      return 1;
    }),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());

  scrollElement = document.createElement("div");
  scrollElementIntoView = vi.fn();

  const mockAnchor = {
    getScrollElement: () => scrollElement,
    isAtBottom: false,
    scrollToBottom: vi.fn(),
    scrollElementIntoView,
    scrollElementIntoViewClampedToMaxScroll: vi.fn(),
    holdContentPosition: vi.fn(),
  } as unknown as ReturnType<typeof useBottomAnchoredScroll>;

  vi.mocked(useBottomAnchoredScroll).mockReturnValue(mockAnchor);
  vi.mocked(useBottomAnchoredScrollActions).mockReturnValue(mockAnchor);

  setOutline(undefined);
});

afterEach(() => {
  cleanup();
  fireEvent.pointerDown(document);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ThreadTableOfContents", () => {
  it("does not restore an outline cached before the current context boundary", async () => {
    setOutline(
      [1, 2, 3].map((index) => ({
        id: `old-${index}`,
        role: "user" as const,
        preview: `Old message ${index}`,
        attachmentSummary: null,
      })),
      5,
    );

    render(
      <TocHost
        contextBoundarySeq={10}
        timelineRows={[
          userConversationRow(10),
          userConversationRow(11),
          userConversationRow(12),
        ]}
      />,
    );
    openTocPanel();

    expect(await screen.findByText("Your messages")).not.toBeNull();
    expect(screen.queryByText("Old message 1")).toBeNull();
    expect(
      screen.getByText("Loaded after client-side navigation 10"),
    ).not.toBeNull();
  });

  it("defers the full outline request until the latest timeline is available", () => {
    vi.useFakeTimers();
    const view = render(<TocHost timelineRows={[]} />);

    expect(lastOutlineOptions("user")).toEqual({ enabled: false });

    view.rerender(<TocHost timelineRows={[userConversationRow(1)]} />);
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(lastOutlineOptions("user")).toEqual({ enabled: true });
  });

  it("requests agent previews only once the Agent tab is chosen", () => {
    vi.useFakeTimers();
    setOutline([
      ...[1, 2, 3].map((index) => ({
        id: `u${index}`,
        role: "user" as const,
        preview: `Question ${index}`,
        attachmentSummary: null,
      })),
      {
        id: "a1",
        role: "assistant",
        preview: "Agent answer",
        attachmentSummary: null,
      },
    ]);
    render(<TocHost timelineRows={[userConversationRow(1)]} />);
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(lastOutlineOptions("user")).toEqual({ enabled: true });
    expect(lastOutlineOptions("assistant")).toEqual({ enabled: false });

    openTocPanel();
    expect(lastOutlineOptions("assistant")).toEqual({ enabled: false });

    const user = screen.getByRole("radio", { name: "Your messages" });
    const agent = screen.getByRole("radio", { name: "Agent messages" });
    expect(user.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(user, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(agent);
    expect(agent.getAttribute("aria-checked")).toBe("true");
    expect(lastOutlineOptions("assistant")).toEqual({ enabled: true });
    expect(screen.getByText("Agent answer")).not.toBeNull();
  });

  it("keeps the active agent message in view when agent previews arrive", async () => {
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });

    const agentRow: TimelineConversationRow = {
      id: "row_agent_4",
      threadId: "thr_toc_test",
      turnId: "turn_4",
      sourceSeqStart: 4,
      sourceSeqEnd: 4,
      messageSeq: 4,
      startedAt: 4,
      createdAt: 4,
      kind: "conversation",
      role: "assistant",
      text: "Latest agent answer",
      attachments: null,
      turnRequest: null,
      turnGit: null,
    };

    const rows: TimelineConversationRow[] = [
      ...[1, 2, 3].map(userConversationRow),
      agentRow,
    ];

    scrollElement = createScrollElement({
      clientHeight: 400,
      scrollHeight: 400,
      scrollTop: 0,
      rows: [
        { id: "row_user_1", top: 10, bottom: 30 },
        { id: "row_user_2", top: 60, bottom: 80 },
        { id: "row_user_3", top: 110, bottom: 130 },
        { id: "row_agent_4", top: 160, bottom: 180 },
      ],
    });
    let agentPreviewsReady = false;
    const outlineListeners = new Set<() => void>();

    const subscribeToOutline = (listener: () => void) => {
      outlineListeners.add(listener);

      return () => outlineListeners.delete(listener);
    };

    vi.mocked(useThreadConversationOutline).mockImplementation(
      (_threadId, role) => {
        const ready = useSyncExternalStore(
          subscribeToOutline,
          () => agentPreviewsReady,
        );

        return {
          data:
            role === "assistant" && !ready
              ? undefined
              : outlineResponse(
                  role === "assistant"
                    ? [1, 2, 3].map((index) => ({
                        id: `earlier_agent_${index}`,
                        role: "assistant" as const,
                        preview: `Earlier agent answer ${index}`,
                        attachmentSummary: null,
                      }))
                    : [],
                ),
        } as ReturnType<typeof useThreadConversationOutline>;
      },
    );

    try {
      render(<TocHost timelineRows={rows} />);
      openTocPanel();
      fireEvent.click(screen.getByText("Agent messages"));
      await waitFor(() => {
        expect(scrollTo).toHaveBeenCalled();
      });
      const callsBeforePreviews = scrollTo.mock.calls.length;

      act(() => {
        agentPreviewsReady = true;
        outlineListeners.forEach((listener) => listener());
      });

      expect(await screen.findByText("Earlier agent answer 1")).not.toBeNull();
      await waitFor(() => {
        expect(scrollTo.mock.calls.length).toBeGreaterThan(callsBeforePreviews);
      });
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    }
  });

  it("opens a compact outline on request and jumps to the selected message", async () => {
    const target = timelineRowElement("row_user_1");
    scrollElement.append(target);
    render(<TocHost hostWidth={400} timelineRows={[userConversationRow(1)]} />);

    expect(
      screen.queryByRole("button", { name: "Thread table of contents" }),
    ).toBeNull();
    expect(screen.queryByRole("slider", { name: "Chat position" })).toBeNull();
    expect(lastOutlineOptions("user")).toEqual({ enabled: false });
    expect(lastOutlineOptions("assistant")).toEqual({ enabled: false });

    requestOutline("thr_toc_test");

    expect(
      screen.getByRole("dialog", { name: "Thread table of contents" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Thread table of contents" }),
    ).toBeNull();
    expect(lastOutlineOptions("user")).toEqual({ enabled: true });
    expect(lastOutlineOptions("assistant")).toEqual({ enabled: false });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Loaded after client-side navigation 1",
      }),
    );

    expect(scrollElementIntoView).toHaveBeenCalledWith({
      element: target,
      options: { block: "start", inline: "nearest" },
    });
    expect(
      screen.queryByRole("dialog", { name: "Thread table of contents" }),
    ).toBeNull();
    expect(lastOutlineOptions("user")).toEqual({ enabled: false });
  });

  it("opens the compact outline only after two animation frames", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        frames.push(callback);

        return frames.length;
      }),
    );
    render(<TocHost hostWidth={400} timelineRows={[userConversationRow(1)]} />);

    requestOutline("thr_toc_test");
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => frames.shift()?.(0));
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => frames.shift()?.(0));
    expect(
      screen.getByRole("dialog", { name: "Thread table of contents" }),
    ).toBeTruthy();
  });

  it("ignores outline requests for another thread and hidden instances", () => {
    render(<TocHost hostWidth={400} timelineRows={[userConversationRow(1)]} />);

    expect(requestOutline("thr_other")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();

    Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
      configurable: true,
      value: () => false,
    });

    try {
      requestOutline("thr_toc_test");
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "checkVisibility");
    }
  });

  it("opens the rail panel on request and closes it on an outside press", () => {
    render(
      <TocHost
        timelineRows={[
          userConversationRow(1),
          userConversationRow(2),
          userConversationRow(3),
        ]}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: "Thread table of contents",
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    requestOutline("thr_toc_test");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByText("Your messages")).not.toBeNull();

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    requestOutline("thr_toc_test");
    fireEvent.pointerDown(screen.getByText("Your messages"));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.pointerDown(document.body);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the outline drawer on request in a wide pane with too few messages for the rail", () => {
    render(
      <TocHost
        timelineRows={[userConversationRow(1), userConversationRow(2)]}
      />,
    );

    expect(screen.queryByRole("slider", { name: "Chat position" })).toBeNull();

    requestOutline("thr_toc_test");

    expect(
      screen.getByRole("dialog", { name: "Thread table of contents" }),
    ).toBeTruthy();
  });

  it("opens a request made while the layout is still measuring once it settles", () => {
    const observers: ResizeObserverMock[] = [];

    class DeferredResizeObserver extends ResizeObserverMock {
      private readonly measure: ResizeObserver["observe"];

      constructor(callback: ResizeObserverCallback) {
        super(callback);
        this.measure = this.observe;
        this.observe = () => {};

        observers.push(this);
      }

      fire(target: HTMLElement) {
        this.measure(target);
      }
    }

    vi.stubGlobal("ResizeObserver", DeferredResizeObserver);

    const { container } = render(
      <TocHost hostWidth={400} timelineRows={[userConversationRow(1)]} />,
    );

    requestOutline("thr_toc_test");
    expect(screen.queryByRole("dialog")).toBeNull();

    const host = container.querySelector<HTMLElement>("[data-scroll-overlay]");

    if (!host) throw new Error("missing scroll host");
    act(() => {
      (observers.at(-1) as DeferredResizeObserver).fire(host);
    });

    expect(
      screen.getByRole("dialog", { name: "Thread table of contents" }),
    ).toBeTruthy();
  });

  it("does not request the outline when padding hides the TOC", () => {
    render(
      <TocHost
        hostPaddingX={12}
        hostWidth={900}
        timelineRows={[userConversationRow(1)]}
      />,
    );

    expect(lastOutlineOptions("user")).toEqual({ enabled: false });
  });

  it("requests the outline once the padded content box reaches the breakpoint", () => {
    vi.useFakeTimers();
    render(
      <TocHost
        hostPaddingX={12}
        hostWidth={920}
        timelineRows={[userConversationRow(1)]}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(lastOutlineOptions("user")).toEqual({ enabled: true });
  });

  it("shows after timeline rows arrive following an empty initial render", async () => {
    const view = render(<TocHost timelineRows={[]} />);

    expect(screen.queryByText("Your messages")).toBeNull();

    view.rerender(
      <TocHost
        timelineRows={[
          userConversationRow(1),
          userConversationRow(2),
          userConversationRow(3),
        ]}
      />,
    );
    openTocPanel();

    expect(await screen.findByText("Your messages")).not.toBeNull();
    expect(
      screen.getByText("Loaded after client-side navigation 1"),
    ).not.toBeNull();
  });

  it("stays hidden until there are at least three user messages", () => {
    const view = render(
      <TocHost
        timelineRows={[userConversationRow(1), userConversationRow(2)]}
      />,
    );

    expect(screen.queryByText("Your messages")).toBeNull();

    view.rerender(
      <TocHost
        timelineRows={[
          userConversationRow(1),
          userConversationRow(2),
          userConversationRow(3),
        ]}
      />,
    );
    openTocPanel();

    expect(screen.queryByText("Your messages")).not.toBeNull();
  });

  it("excludes generated inputs from your messages and the visibility threshold", () => {
    const generated: TimelineConversationRow = {
      ...userConversationRow(4),
      text: "Nightly script callback",
      systemMessageKind: "external-message",
      systemMessageSubject: {
        kind: "message-source",
        source: { kind: "script", label: "Nightly check" },
      },
    };

    const rows = [userConversationRow(1), userConversationRow(2), generated];
    const view = render(<TocHost timelineRows={rows} />);

    expect(
      screen.queryByRole("button", { name: "Thread table of contents" }),
    ).toBeNull();

    view.rerender(<TocHost timelineRows={[...rows, userConversationRow(3)]} />);
    openTocPanel();

    expect(screen.getByText("Your messages")).not.toBeNull();
    expect(screen.queryByText(generated.text)).toBeNull();
    expect(
      screen.getByText("Loaded after client-side navigation 3"),
    ).not.toBeNull();
  });

  it("measures fresh geometry only after scrolling settles", () => {
    vi.useFakeTimers();

    const rows = [
      userConversationRow(1),
      userConversationRow(2),
      userConversationRow(3),
    ];

    const rowElements = rows.map((row) => {
      const element = timelineRowElement(row.id);
      scrollElement.append(element);

      return element;
    });

    const positions = [
      { top: 0, bottom: 20 },
      { top: 100, bottom: 120 },
      { top: 200, bottom: 220 },
    ];

    rowElements.forEach((element, index) => {
      element.getBoundingClientRect = vi.fn(() => rect(positions[index]!));
    });
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 1_000 },
      scrollTop: { configurable: true, value: 400 },
    });
    scrollElement.getBoundingClientRect = () => rect({ top: 0, bottom: 100 });

    render(<TocHost timelineRows={rows} />);
    act(() => {
      vi.runOnlyPendingTimers();
    });
    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(scrubber().getAttribute("aria-valuenow")).toBe("1");
    act(() => {
      positions[0] = { top: -30, bottom: -10 };
      positions[1] = { top: 0, bottom: 20 };
      fireEvent.scroll(scrollElement);
      vi.advanceTimersByTime(119);
    });
    expect(scrubber().getAttribute("aria-valuenow")).toBe("1");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(scrubber().getAttribute("aria-valuenow")).toBe("2");
  });

  it.each([false, true])(
    "keeps the prompt position while only its response is visible, paged prompt: %s",
    (promptIsPagedOut) => {
      vi.useFakeTimers();

      const response: TimelineConversationRow = {
        id: "row_agent_1",
        threadId: "thr_toc_test",
        turnId: "turn_1",
        sourceSeqStart: 2,
        sourceSeqEnd: 2,
        messageSeq: 2,
        startedAt: 2,
        createdAt: 2,
        kind: "conversation",
        role: "assistant",
        text: "A response longer than the viewport",
        attachments: null,
        turnRequest: null,
        turnGit: null,
      };

      scrollElement = createScrollElement({
        clientHeight: 100,
        scrollHeight: 1_000,
        scrollTop: 400,
        rows: [{ id: response.id, top: -200, bottom: 300 }],
      });

      if (promptIsPagedOut) {
        setOutline(
          [1, 2, 3].map((index) => ({
            id: `row_user_${index}`,
            role: "user" as const,
            preview: `Loaded after client-side navigation ${index}`,
            attachmentSummary: null,
          })),
        );
      }

      render(
        <TocHost
          timelineRows={[
            ...(promptIsPagedOut ? [] : [userConversationRow(1)]),
            response,
            userConversationRow(2),
            userConversationRow(3),
          ]}
        />,
      );
      act(() => {
        vi.runOnlyPendingTimers();
      });

      expect(scrubber().getAttribute("aria-valuenow")).toBe("1");
    },
  );

  it("steps through every prompt, clamps at both ends and dismisses on Escape", async () => {
    render(
      <TocHost
        timelineRows={Array.from({ length: 1001 }, (_, i) =>
          userConversationRow(i + 1),
        )}
      />,
    );
    const rail = prepareRail();
    act(() => rail.focus());
    fireEvent.keyDown(rail, { key: "Home" });
    fireEvent.keyDown(rail, { key: "ArrowUp" });
    expect(rail.getAttribute("aria-valuenow")).toBe("1");
    fireEvent.keyDown(rail, { key: "PageDown" });
    fireEvent.keyDown(rail, { key: "ArrowRight" });
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Prompt 12 of 1001",
    );
    fireEvent.keyDown(rail, { key: "End" });
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    expect(rail.getAttribute("aria-valuetext")).toContain("navigation 1001");
    fireEvent.keyDown(rail, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    expect(document.activeElement).toBe(rail);
    expect(scrollElementIntoView).not.toHaveBeenCalled();
  });

  it("previews by position and releases once after scrubbing beyond the bottom", async () => {
    const rows = [1, 2, 3].map(userConversationRow);
    const targets = rows.map((row) => timelineRowElement(row.id));
    scrollElement.append(...targets);
    render(<TocHost timelineRows={rows} />);
    const rail = prepareRail();
    const mouse = { pointerId: 5, pointerType: "mouse" };
    fireEvent.pointerMove(rail, { ...mouse, clientY: 155 });
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      rows[1]!.text,
    );
    fireEvent.pointerDown(rail, { ...mouse, clientY: 155 });
    expect(rail.setPointerCapture).toHaveBeenCalledWith(5);
    fireEvent.pointerMove(rail, { ...mouse, clientY: 510 });
    expect(rail.getAttribute("aria-valuenow")).toBe("3");
    expect(scrollElementIntoView).not.toHaveBeenCalled();
    fireEvent.pointerUp(rail, { ...mouse, clientY: 510 });
    expect(scrollElementIntoView).toHaveBeenCalledExactlyOnceWith({
      element: targets[2],
      options: { block: "start", inline: "nearest" },
    });
    expect(screen.queryByText("Your messages")).toBeNull();
  });

  it("clicks the fine-tuned wheel preview and leaves zoom gestures alone", () => {
    const target = timelineRowElement("row_user_3");
    scrollElement.append(target);
    render(<TocHost timelineRows={[1, 2, 3].map(userConversationRow)} />);
    const rail = prepareRail();
    const pointer = { pointerId: 5, pointerType: "mouse", clientY: 155 };
    fireEvent.pointerMove(rail, pointer);
    expect(fireEvent.wheel(rail, { deltaY: -1, ctrlKey: true })).toBe(true);
    fireEvent.wheel(rail, { deltaY: 1 });
    expect(rail.getAttribute("aria-valuenow")).toBe("3");
    fireEvent.pointerDown(rail, pointer);
    fireEvent.pointerUp(rail, pointer);
    expect(scrollElementIntoView).toHaveBeenCalledExactlyOnceWith({
      element: target,
      options: { block: "start", inline: "nearest" },
    });
  });

  it("ignores another pointer and never jumps after cancellation", () => {
    render(<TocHost timelineRows={[1, 2, 3].map(userConversationRow)} />);
    const rail = prepareRail();
    fireEvent.pointerDown(rail, {
      pointerId: 1,
      pointerType: "touch",
      clientY: 260,
    });
    fireEvent.pointerMove(rail, {
      pointerId: 2,
      pointerType: "touch",
      clientY: 25,
    });
    expect(rail.getAttribute("aria-valuenow")).toBe("3");
    fireEvent.pointerCancel(rail, { pointerId: 1 });
    fireEvent.pointerUp(rail, { pointerId: 1 });
    expect(rail.getAttribute("aria-busy")).toBe("false");
    expect(scrollElementIntoView).not.toHaveBeenCalled();
  });

  it("keeps the previewed prompt when older history arrives during a drag", () => {
    const rows = [3, 4, 5].map(userConversationRow);
    const target = timelineRowElement("row_user_4");
    scrollElement.append(target);
    const view = render(<TocHost timelineRows={rows} />);
    const rail = prepareRail();
    fireEvent.pointerDown(rail, { pointerId: 4, clientY: 160 });
    view.rerender(
      <TocHost
        timelineRows={[userConversationRow(1), userConversationRow(2), ...rows]}
      />,
    );
    expect(rail.getAttribute("aria-valuenow")).toBe("4");
    fireEvent.pointerUp(rail, { pointerId: 4, clientY: 160 });
    expect(scrollElementIntoView).toHaveBeenCalledExactlyOnceWith({
      element: target,
      options: { block: "start", inline: "nearest" },
    });
  });

  it("never lets delayed history override a later jump", async () => {
    const older = createDeferredPromise<void>();
    const latest = timelineRowElement("row_user_3");
    scrollElement.append(latest);
    setOutline([
      { id: "old", role: "user", preview: "Older", attachmentSummary: null },
    ]);
    render(
      <TocHost
        timelineRows={[1, 2, 3].map(userConversationRow)}
        hasOlderTimelineRows
        loadOlderTimelineRows={() => older.promise}
      />,
    );
    const rail = prepareRail();
    fireEvent.keyDown(rail, { key: "Home" });
    fireEvent.keyDown(rail, { key: "Enter" });
    expect(rail.getAttribute("aria-busy")).toBe("true");
    fireEvent.keyDown(rail, { key: "End" });
    fireEvent.keyDown(rail, { key: " " });
    await act(async () => {
      scrollElement.append(timelineRowElement("old"));
      older.resolve();
      await older.promise;
    });
    expect(scrollElementIntoView).toHaveBeenCalledExactlyOnceWith({
      element: latest,
      options: { block: "start", inline: "nearest" },
    });
  });

  it("drops a pending jump on thread change even if the old row eventually mounts", async () => {
    const page = createDeferredPromise<void>();
    setOutline([
      { id: "old", role: "user", preview: "Older", attachmentSummary: null },
    ]);
    const rows = [1, 2, 3].map(userConversationRow);

    const view = render(
      <TocHost
        timelineRows={rows}
        hasOlderTimelineRows
        loadOlderTimelineRows={() => page.promise}
      />,
    );

    const rail = prepareRail();
    fireEvent.keyDown(rail, { key: "Home" });
    fireEvent.keyDown(rail, { key: "Enter" });
    expect(rail.getAttribute("aria-busy")).toBe("true");
    view.rerender(<TocHost threadId="other" timelineRows={rows} />);
    await act(async () => {
      scrollElement.append(timelineRowElement("old"));
      page.resolve();
      await page.promise;
    });
    expect(scrubber().getAttribute("aria-busy")).toBe("false");
    expect(scrollElementIntoView).not.toHaveBeenCalled();
  });

  it("shows a readable fallback for a prompt containing only attachments", async () => {
    const rows = [1, 2, 3].map(userConversationRow);
    setOutline([
      {
        id: "picture",
        role: "user",
        preview: "",
        attachmentSummary: { imageCount: 1, fileCount: 0 },
      },
    ]);
    render(<TocHost timelineRows={rows} />);
    const rail = prepareRail();
    fireEvent.keyDown(rail, { key: "Home" });
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Image attachment",
    );
    expect(rail.getAttribute("aria-valuetext")).toBe(
      "Prompt 1 of 4. Image attachment",
    );
  });

  it("clears busy state on a failed page and permits another attempt", async () => {
    setOutline([
      { id: "old", role: "user", preview: "Older", attachmentSummary: null },
    ]);

    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => {
        scrollElement.append(timelineRowElement("old"));
      });

    render(
      <TocHost
        timelineRows={[1, 2, 3].map(userConversationRow)}
        hasOlderTimelineRows
        loadOlderTimelineRows={load}
      />,
    );
    const rail = prepareRail();

    for (let i = 0; i < 2; i++) {
      fireEvent.keyDown(rail, { key: "Home" });
      fireEvent.keyDown(rail, { key: "Enter" });
      await waitFor(() => expect(rail.getAttribute("aria-busy")).toBe("false"));
    }

    expect(load).toHaveBeenCalledTimes(2);
    expect(scrollElementIntoView).toHaveBeenCalledTimes(1);
  });

  it("reveals a deferred scrubber target before requesting older pages", async () => {
    const target = timelineRowElement("row_user_1");
    const list = document.createElement("div");
    list.dataset.initialHistoryPending = "";
    scrollElement.append(list);
    scrollElement.addEventListener(REVEAL_LOCAL_TIMELINE_HISTORY, () => {
      list.append(target);
    });
    const loadOlder = vi.fn();

    render(
      <TocHost
        timelineRows={[1, 2, 3].map(userConversationRow)}
        hasOlderTimelineRows
        loadOlderTimelineRows={loadOlder}
      />,
    );
    const rail = prepareRail();
    fireEvent.keyDown(rail, { key: "Home" });
    fireEvent.keyDown(rail, { key: "Enter" });
    await waitFor(() =>
      expect(scrollElementIntoView).toHaveBeenCalledWith({
        element: target,
        options: { block: "start", inline: "nearest" },
      }),
    );
    expect(loadOlder).not.toHaveBeenCalled();
  });

  it("represents every prompt with one slider in a short pane", () => {
    vi.useFakeTimers();
    scrollElement = createScrollElement({
      clientHeight: 200,
      scrollHeight: 3_000,
      scrollTop: 1_000,
      rows: [{ id: "row_user_20", top: 0, bottom: 60 }],
    });
    render(
      <TocHost
        hostHeight={200}
        timelineRows={Array.from({ length: 50 }, (_, index) =>
          userConversationRow(index + 1),
        )}
      />,
    );
    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(scrubber().getAttribute("aria-valuenow")).toBe("20");
    expect(scrubber().getAttribute("aria-valuemax")).toBe("50");
    expect(screen.getAllByRole("slider")).toHaveLength(1);
  });

  it("opens consistently from pointer and keyboard activation and preserves focus", () => {
    render(
      <TocHost
        timelineRows={[
          userConversationRow(1),
          userConversationRow(2),
          userConversationRow(3),
        ]}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: "Thread table of contents",
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Your messages")).toBeNull();

    const toc = document.querySelector<HTMLElement>("[data-thread-toc]");

    if (!toc) throw new Error("Expected the thread table of contents.");
    fireEvent.mouseEnter(toc);
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.mouseLeave(toc);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    act(() => trigger.focus());
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Your messages")).not.toBeNull();

    const firstMessage = screen.getByRole("button", {
      name: "Loaded after client-side navigation 1",
    });

    act(() => firstMessage.focus());
    fireEvent.mouseLeave(toc);

    expect(document.activeElement).toBe(firstMessage);
    expect(screen.getByText("Your messages")).not.toBeNull();
  });

  it("tracks overflow when an initially closed panel opens and reopens", () => {
    render(
      <TocHost
        timelineRows={Array.from({ length: 30 }, (_, index) =>
          userConversationRow(index + 1),
        )}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: "Thread table of contents",
    });

    const toc = document.querySelector<HTMLElement>("[data-thread-toc]");

    if (!toc) throw new Error("Expected the thread table of contents.");
    const animationFrames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        animationFrames.push(callback);

        return animationFrames.length;
      }),
    );

    const flushAnimationFrames = () => {
      act(() => {
        for (const callback of animationFrames.splice(0)) callback(0);
      });
    };

    const openAndOverflow = () => {
      fireEvent.click(trigger);

      const scrollRegion = document.querySelector<HTMLElement>(
        '[id^="thread-toc-panel-"] .max-h-64',
      );

      if (!scrollRegion) throw new Error("Expected the TOC scroll region.");
      Object.defineProperties(scrollRegion, {
        clientHeight: { configurable: true, value: 100 },
        scrollHeight: { configurable: true, value: 500 },
        scrollTop: { configurable: true, writable: true, value: 0 },
      });
      flushAnimationFrames();
      expect(
        document.querySelector('[class*="bg-gradient-to-t"]'),
      ).not.toBeNull();

      scrollRegion.scrollTop = 400;
      fireEvent.scroll(scrollRegion);
      flushAnimationFrames();
      expect(
        document.querySelector('[class*="bg-gradient-to-b"]'),
      ).not.toBeNull();
      expect(document.querySelector('[class*="bg-gradient-to-t"]')).toBeNull();
    };

    openAndOverflow();
    fireEvent.mouseLeave(toc);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    openAndOverflow();
  });

  it("renders saved mentions and attachment-only labels in the unloaded outline", async () => {
    setOutline([
      {
        id: "u1",
        role: "user",
        preview: "First question",
        attachmentSummary: null,
      },
      {
        id: "a1",
        role: "assistant",
        preview: "First answer",
        attachmentSummary: null,
      },
      {
        id: "u2",
        role: "user",
        preview: "Review this-file",
        mentions: [
          {
            start: 7,
            end: 16,
            resource: {
              kind: "attachment",
              path: "/tmp/source.ts",
              label: "source.ts",
            },
          },
        ],
        attachmentSummary: null,
      },
      {
        id: "u3",
        role: "user",
        preview: "",
        attachmentSummary: { imageCount: 1, fileCount: 0 },
      },
    ]);

    render(<TocHost timelineRows={[]} />);
    openTocPanel();

    expect(await screen.findByText("First question")).not.toBeNull();
    expect(screen.getByText("source.ts")).not.toBeNull();
    expect(screen.queryByText(/this-file/)).toBeNull();
    expect(screen.getByText("Image attachment")).not.toBeNull();
    expect(screen.getByText("Agent messages")).not.toBeNull();
  });

  it("merges live timeline messages into the cached full outline", async () => {
    setOutline([
      {
        id: "row_user_1",
        role: "user",
        preview: "First cached question",
        attachmentSummary: null,
      },
      {
        id: "row_user_2",
        role: "user",
        preview: "Second cached question",
        attachmentSummary: null,
      },
      {
        id: "row_user_3",
        role: "user",
        preview: "Stale third question",
        attachmentSummary: null,
      },
    ]);

    render(
      <TocHost
        timelineRows={[userConversationRow(3), userConversationRow(4)]}
      />,
    );
    openTocPanel();

    expect(await screen.findByText("First cached question")).not.toBeNull();
    expect(
      screen.getByText("Loaded after client-side navigation 3"),
    ).not.toBeNull();
    expect(
      screen.getByText("Loaded after client-side navigation 4"),
    ).not.toBeNull();
    expect(screen.queryByText("Stale third question")).toBeNull();
  });

  it("renders an agent-to-agent message source as a thread mention", async () => {
    setOutline([
      {
        id: "u1",
        role: "user",
        preview: "First question",
        attachmentSummary: null,
      },
      {
        id: "u2",
        role: "user",
        preview:
          "[Omnyo message from thread:thr_worker] Release bug report: the calendar is stale.",
        attachmentSummary: null,
      },
      {
        id: "u3",
        role: "user",
        preview: "Third question",
        attachmentSummary: null,
      },
    ]);

    render(<TocHost timelineRows={[]} />);
    openTocPanel();

    expect(await screen.findByText("Agent")).not.toBeNull();
    expect(
      screen.getByText("Release bug report: the calendar is stale."),
    ).not.toBeNull();
    expect(
      screen.queryByText(/\[Omnyo message from thread:thr_worker\]/),
    ).toBeNull();
  });

  it("uses and refreshes a sender title with a nested thread mention", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const nestedThread = threadListEntry({
      id: "thr_nested",
      title: "Calendar specialist",
    });

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      sidebarNavigation([
        threadListEntry({ title: "Ask @thread:thr_nested" }),
        nestedThread,
      ]),
    );
    queryClient.setQueryData(threadListQueryKey({ archived: false }), [
      threadListEntry({ title: "Ask @thread:thr_nested" }),
      nestedThread,
    ]);
    setOutline([
      {
        id: "u1",
        role: "user",
        preview: "First question",
        attachmentSummary: null,
      },
      {
        id: "u2",
        role: "user",
        preview:
          "[Omnyo message from thread:thr_worker] Release bug report: the calendar is stale.",
        attachmentSummary: null,
      },
      {
        id: "u3",
        role: "user",
        preview: "Third question",
        attachmentSummary: null,
      },
    ]);

    render(
      <QueryClientProvider client={queryClient}>
        <ThreadTitleMentionResourcesProvider
          sectionNamesById={new Map()}
          projectNamesById={new Map()}
          threadById={new Map([[nestedThread.id, nestedThread]])}
        >
          <TocHost timelineRows={[]} />
        </ThreadTitleMentionResourcesProvider>
      </QueryClientProvider>,
    );
    openTocPanel();

    expect(await screen.findByText("Ask Calendar specialist")).not.toBeNull();
    expect(screen.queryByText("@thread:thr_nested")).toBeNull();

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      sidebarNavigation([
        threadListEntry({ title: "Updated @thread:thr_nested" }),
        nestedThread,
      ]),
    );

    expect(
      await screen.findByText("Updated Calendar specialist"),
    ).not.toBeNull();
  });

  it("scrolls straight to a message already loaded in the window", async () => {
    const target = timelineRowElement("u2");
    scrollElement.appendChild(target);
    const loadOlder = vi.fn();
    setOutline([
      {
        id: "u1",
        role: "user",
        preview: "First question",
        attachmentSummary: null,
      },
      {
        id: "u2",
        role: "user",
        preview: "Loaded question",
        attachmentSummary: null,
      },
      {
        id: "u3",
        role: "user",
        preview: "Third question",
        attachmentSummary: null,
      },
    ]);

    render(
      <TocHost
        timelineRows={[]}
        hasOlderTimelineRows
        loadOlderTimelineRows={loadOlder}
      />,
    );
    openTocPanel();
    fireEvent.click(await screen.findByText("Loaded question"));

    await waitFor(() => expect(scrollElementIntoView).toHaveBeenCalledTimes(1));
    expect(target.classList.contains("omnyo-search-flash")).toBe(true);
    expect(loadOlder).not.toHaveBeenCalled();
  });

  it("auto-paginates older pages to reach an unloaded message, then scrolls to it", async () => {
    const loadOlder = vi.fn(() => {
      scrollElement.appendChild(timelineRowElement("u_old"));
    });

    setOutline([
      {
        id: "u_old",
        role: "user",
        preview: "Ancient question",
        attachmentSummary: null,
      },
      {
        id: "u2",
        role: "user",
        preview: "Second question",
        attachmentSummary: null,
      },
      {
        id: "u3",
        role: "user",
        preview: "Third question",
        attachmentSummary: null,
      },
    ]);

    render(
      <TocHost
        timelineRows={[]}
        hasOlderTimelineRows
        loadOlderTimelineRows={loadOlder}
      />,
    );
    openTocPanel();
    fireEvent.click(await screen.findByText("Ancient question"));

    await waitFor(() => expect(loadOlder).toHaveBeenCalled());
    await waitFor(() => expect(scrollElementIntoView).toHaveBeenCalled());
  });

  it("does not paginate when there are no older pages to load", async () => {
    const loadOlder = vi.fn();
    setOutline([
      {
        id: "missing",
        role: "user",
        preview: "Unreachable",
        attachmentSummary: null,
      },
      {
        id: "u2",
        role: "user",
        preview: "Second question",
        attachmentSummary: null,
      },
      {
        id: "u3",
        role: "user",
        preview: "Third question",
        attachmentSummary: null,
      },
    ]);

    render(
      <TocHost
        timelineRows={[]}
        hasOlderTimelineRows={false}
        loadOlderTimelineRows={loadOlder}
      />,
    );
    openTocPanel();
    fireEvent.click(await screen.findByText("Unreachable"));

    await waitFor(() => expect(loadOlder).not.toHaveBeenCalled());
    expect(scrollElementIntoView).not.toHaveBeenCalled();
  });

  it("tracks the conversation item nearest the viewport top away from bottom", () => {
    const scrollElement = createScrollElement({
      clientHeight: 100,
      scrollHeight: 1_000,
      scrollTop: 400,
      rows: [
        { id: "user-1", top: 10, bottom: 30 },
        { id: "agent-1", top: 35, bottom: 55 },
        { id: "user-2", top: 80, bottom: 100 },
        { id: "agent-2", top: 105, bottom: 125 },
      ],
    });

    expect(findActiveItemIds({ agentItems, scrollElement, userItems })).toEqual(
      {
        agent: "agent-1",
        user: "user-1",
        position: "user-1",
      },
    );
  });

  it("skips rows covered by the chat title when tracking the active message", () => {
    const scrollElement = createScrollElement({
      clientHeight: 200,
      scrollHeight: 1_000,
      scrollTop: 400,
      rows: [
        { id: "user-1", top: 0, bottom: 20 },
        { id: "agent-1", top: 20, bottom: 48 },
        { id: "user-2", top: 48, bottom: 72 },
        { id: "agent-2", top: 72, bottom: 100 },
      ],
    });

    document.body.append(scrollElement);
    scrollElement.style.paddingTop = "48px";
    const active = findActiveItemIds({ agentItems, scrollElement, userItems });
    scrollElement.remove();

    expect(active).toEqual({
      agent: "agent-2",
      user: "user-2",
      position: "user-2",
    });
  });

  it("ignores conversation items above the viewport", () => {
    const scrollElement = createScrollElement({
      clientHeight: 100,
      scrollHeight: 1_000,
      scrollTop: 400,
      rows: [
        { id: "user-1", top: -30, bottom: -10 },
        { id: "agent-1", top: -8, bottom: -1 },
        { id: "user-2", top: 30, bottom: 50 },
        { id: "agent-2", top: 60, bottom: 80 },
      ],
    });

    expect(findActiveItemIds({ agentItems, scrollElement, userItems })).toEqual(
      {
        agent: "agent-2",
        user: "user-2",
        position: "user-2",
      },
    );
  });

  it("tracks the latest visible conversation item at the bottom", () => {
    const scrollElement = createScrollElement({
      clientHeight: 100,
      scrollHeight: 1_000,
      scrollTop: 900,
      rows: [
        { id: "user-1", top: 10, bottom: 30 },
        { id: "agent-1", top: 35, bottom: 55 },
        { id: "user-2", top: 80, bottom: 100 },
        { id: "agent-2", top: 90, bottom: 110 },
      ],
    });

    expect(findActiveItemIds({ agentItems, scrollElement, userItems })).toEqual(
      {
        agent: "agent-2",
        user: "user-2",
        position: "agent-2",
      },
    );
  });

  it("does not mark a role active at the bottom when that role is offscreen", () => {
    const scrollElement = createScrollElement({
      clientHeight: 100,
      scrollHeight: 1_000,
      scrollTop: 900,
      rows: [
        { id: "user-1", top: -120, bottom: -80 },
        { id: "user-2", top: -60, bottom: -20 },
        { id: "agent-2", top: 20, bottom: 90 },
      ],
    });

    expect(findActiveItemIds({ agentItems, scrollElement, userItems })).toEqual(
      {
        agent: "agent-2",
        user: null,
        position: "agent-2",
      },
    );
  });

  it("finds active items with logarithmic row measurements", () => {
    const allItems = Array.from({ length: 256 }, (_, index): TocItem => ({
      id: `item-${index}`,
      label: `Message ${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
    }));

    const manyUserItems = allItems.filter((item) => item.role === "user");
    const manyAgentItems = allItems.filter((item) => item.role === "assistant");
    const visibleIndex = 200;

    const scrollElement = createScrollElement({
      clientHeight: 100,
      scrollHeight: 3_000,
      scrollTop: 400,
      rows: allItems.map((item, index) => {
        const top = (index - visibleIndex) * 10;

        return { id: item.id, top, bottom: top + 10 };
      }),
    });

    expect(
      findActiveItemIds({
        agentItems: manyAgentItems,
        scrollElement,
        userItems: manyUserItems,
      }),
    ).toEqual({
      agent: "item-201",
      user: "item-200",
      position: "item-200",
    });

    const rowMeasurementCount = Array.from(
      scrollElement.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
    ).reduce(
      (count, row) =>
        count + vi.mocked(row.getBoundingClientRect).mock.calls.length,
      0,
    );

    expect(rowMeasurementCount).toBeLessThanOrEqual(24);
  });
});

function withCountedTextReads(
  row: TimelineConversationRow,
  onRead: () => void,
): TimelineConversationRow {
  const { text } = row;
  const counted = { ...row };
  Object.defineProperty(counted, "text", {
    enumerable: true,
    get: () => {
      onRead();

      return text;
    },
  });

  return counted;
}

function placeRowElements(
  positions: ReadonlyMap<string, { bottom: number; top: number }>,
): void {
  for (const [id, position] of positions) {
    const element =
      scrollElement.querySelector<HTMLElement>(
        `[data-timeline-row-id="${id}"]`,
      ) ?? scrollElement.appendChild(timelineRowElement(id));

    element.getBoundingClientRect = () => rect(position);
  }
}

describe("ThreadTableOfContents timeline item cache", () => {
  it("normalizes a message label again only when its row object changes", () => {
    let textReads = 0;

    const countRead = () => {
      textReads += 1;
    };

    const conversationRows = [1, 2, 3].map((index) =>
      withCountedTextReads(userConversationRow(index), countRead),
    );

    const view = render(<TocHost timelineRows={conversationRows} />);
    const readsAfterMount = textReads;

    expect(readsAfterMount).toBe(3);

    view.rerender(
      <TocHost
        timelineRows={[
          ...conversationRows,
          commandRow({
            command: "pnpm test",
            seq: 4,
            threadId: "thr_toc_test",
          }),
        ]}
      />,
    );

    expect(textReads).toBe(readsAfterMount);

    const streamedRow = withCountedTextReads(
      {
        ...userConversationRow(2),
        sourceSeqEnd: 3,
        text: "Loaded   after\n client-side navigation, then more",
      },
      countRead,
    );

    const attachmentOnlyRow = withCountedTextReads(
      {
        ...userConversationRow(3),
        attachments: {
          imageUrls: [],
          localFilePaths: [],
          localFileDetails: [],
          localFiles: 0,
          localImagePaths: ["/tmp/screenshot.png"],
          localImages: 1,
          webImages: 0,
        },
        sourceSeqEnd: 4,
        text: " \n ",
      },
      countRead,
    );

    view.rerender(
      <TocHost
        timelineRows={[conversationRows[0]!, streamedRow, attachmentOnlyRow]}
      />,
    );
    openTocPanel();

    expect(textReads).toBe(readsAfterMount + 2);
    expect(
      screen.getByText("Loaded after client-side navigation, then more"),
    ).not.toBeNull();
    expect(screen.getByText("Image attachment")).not.toBeNull();
  });

  it("re-measures the active item 120 ms after an update that only changes work rows", () => {
    vi.useFakeTimers();
    scrollElement = createScrollElement({
      clientHeight: 100,
      rows: [
        { id: "row_user_1", top: -200, bottom: -180 },
        { id: "row_user_2", top: 80, bottom: 120 },
        { id: "row_user_3", top: 300, bottom: 320 },
      ],
      scrollHeight: 1_000,
      scrollTop: 400,
    });
    const rows = [1, 2, 3].map((index) => userConversationRow(index));

    const workRow = commandRow({
      command: "pnpm test",
      output: "running",
      seq: 2,
      status: "pending",
      threadId: "thr_toc_test",
    });

    const view = render(
      <TocHost timelineRows={[rows[0]!, workRow, rows[1]!, rows[2]!]} />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(scrubber().getAttribute("aria-valuenow")).toBe("2");

    placeRowElements(
      new Map([
        ["row_user_2", { top: 130, bottom: 170 }],
        ["row_user_3", { top: 350, bottom: 370 }],
      ]),
    );
    view.rerender(
      <TocHost
        timelineRows={[
          rows[0]!,
          { ...workRow, output: "running\nmore output" },
          rows[1]!,
          rows[2]!,
        ]}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(119);
    });

    expect(scrubber().getAttribute("aria-valuenow")).toBe("2");

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(scrubber().getAttribute("aria-valuenow")).toBe("1");
  });
});

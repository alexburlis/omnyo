// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  commandRow,
  fileChangeRow,
  fileReadRow,
  searchRow,
  systemRow,
  webSearchRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { TimelineReasoningExpansionProvider } from "./TimelineReasoningExpansion";
import { TimelineWorkingIndicator } from "./TimelineWorkingIndicator";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow";

const reasoningId = "thread:op:reasoning:turn-1:item-1";

const thought = systemRow({
  id: reasoningId,
  systemKind: "operation",
  operationKind: "reasoning",
  title: "Thought for 12s",
  detail: "Compare both render paths.",
  status: "completed",
  startedAt: 1_000,
  completedAt: 13_000,
});

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Fixture({
  phase,
  id = reasoningId,
  text = "Compare both render paths.",
  nested = false,
}: {
  phase: "live" | "completed";
  id?: string;
  text?: string;
  nested?: boolean;
}) {
  return (
    <TooltipProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TimelineReasoningExpansionProvider>
            {phase === "live" ? (
              <TimelineWorkingIndicator
                key={id}
                reasoningId={id}
                isThinking
                details={text}
              />
            ) : (
              <ThreadTimelineRows
                timelineRows={[
                  nested
                    ? {
                        ...thought,
                        id: "delegation:child:" + reasoningId,
                        systemKind: "operation",
                        operationKind: "reasoning",
                        reasoningId,
                        completedAt: 13_000,
                      }
                    : thought,
                ]}
                threadRuntimeDisplayStatus="idle"
                workspaceRootPath={undefined}
              />
            )}
          </TimelineReasoningExpansionProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </TooltipProvider>
  );
}

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("pauses clipped activity and catches up without remounting its live region", () => {
  vi.useFakeTimers({
    now: 100_000,
    toFake: ["Date", "setInterval", "clearInterval"],
  });
  const disconnect = vi.fn();
  const observe = vi.fn();
  let notify!: (events: { isIntersecting: boolean }[]) => void;

  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof notify) {
        notify = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );

  const view = render(
    <TimelineWorkingIndicator label="Running command" startedAt={97_000} />,
  );

  const region = screen.getByRole("status");
  const row = view.container.firstElementChild!;

  expect(observe).toHaveBeenCalledWith(row);
  expect(row.hasAttribute("data-progress-paused")).toBe(false);
  expect(screen.getByText("Running command · 3s")).toBeTruthy();

  act(() => notify([{ isIntersecting: true }, { isIntersecting: false }]));
  expect(row.hasAttribute("data-progress-paused")).toBe(true);
  act(() => {
    vi.advanceTimersByTime(8_000);
  });
  expect(screen.getByText("Running command · 3s")).toBeTruthy();
  expect(screen.getByRole("status")).toBe(region);

  act(() => notify([{ isIntersecting: true }]));
  expect(row.hasAttribute("data-progress-paused")).toBe(false);
  expect(screen.getByText("Running command · 11s")).toBeTruthy();
  expect(screen.getByRole("status")).toBe(region);
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("updates elapsed activity from the known start time", () => {
  vi.useFakeTimers({
    now: 100_000,
    toFake: ["Date", "setInterval", "clearInterval"],
  });
  render(
    <TimelineWorkingIndicator label="Running command" startedAt={97_000} />,
  );
  expect(screen.getByText("Running command · 3s")).toBeTruthy();
  act(() => vi.advanceTimersByTime(2_000));
  expect(screen.getByText("Running command · 5s")).toBeTruthy();
});

it("keeps a tool open when the reader interacts with its output", () => {
  const row = (autoExpanded: boolean) => (
    <TimelineReasoningExpansionProvider>
      <ExpandableTimelineRow
        expansionKey="selected-tool"
        autoExpanded={autoExpanded}
        title={{
          segments: [
            { text: "Command", em: false, shimmer: false, truncate: true },
          ],
          decorations: [],
          tone: "default",
          action: null,
          plain: "Command",
        }}
        renderBody={() => <pre>Copy this output</pre>}
      />
    </TimelineReasoningExpansionProvider>
  );

  const view = render(row(true));
  fireEvent.pointerDown(screen.getByText("Copy this output"));
  view.rerender(row(false));
  expect(
    screen
      .getByRole("button", { name: "Command" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});

describe("reasoning disclosure lifecycle", () => {
  it.each([
    { isThinking: false, details: undefined, label: "Working..." },
    { isThinking: true, details: undefined, label: "Thinking…" },
    {
      isThinking: true,
      details: "Compare both render paths.",
      label: "Thinking…",
    },
  ])(
    "keeps the $label header height stable",
    ({ isThinking, details, label }) => {
      render(
        <TimelineReasoningExpansionProvider>
          <TimelineWorkingIndicator isThinking={isThinking} details={details} />
        </TimelineReasoningExpansionProvider>,
      );

      expect(screen.getByText(label).closest(".min-h-7")).not.toBeNull();
    },
  );

  it.each([false, true])(
    "keeps expansion and prose styling on completion (nested: %s)",
    (nested) => {
      const { container, rerender } = render(
        <Fixture phase="live" nested={nested} />,
      );

      expect(
        screen
          .getByRole("button", { name: "Thinking…" })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Thinking…" }));
      fireEvent.click(screen.getByRole("button", { name: "Thinking…" }));
      expect(container.querySelector('[data-icon="AiBrain01"]')).toBeNull();
      rerender(<Fixture phase="completed" nested={nested} />);
      expect(
        screen
          .getByRole("button", { name: /Thought.*12s/ })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        container.querySelector('[data-agy-dot="thought"]'),
      ).not.toBeNull();
      expect(
        screen.getByText("Compare both render paths.").closest("pre"),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Thought.*12s/ }));
      expect(
        screen
          .getByRole("button", { name: /Thought.*12s/ })
          .getAttribute("aria-expanded"),
      ).toBe("false");
    },
  );

  it("does not inherit a collapsed disclosure for the next thought and omits the icon before text arrives", () => {
    const { container, rerender } = render(<Fixture phase="live" text="" />);
    expect(container.querySelector('[data-icon="AiBrain01"]')).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<Fixture phase="live" />);
    fireEvent.click(screen.getByRole("button", { name: "Thinking…" }));
    rerender(<Fixture phase="live" id="next-reasoning" />);
    expect(
      screen
        .getByRole("button", { name: "Thinking…" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

it("reveals interleaved reasoning inside an exploration group", () => {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TimelineReasoningExpansionProvider>
          <ThreadTimelineRows
            timelineRows={[
              fileReadRow({ id: "read-a", path: "a.ts", seq: 1 }),
              thought,
              fileReadRow({ id: "read-b", path: "b.ts", seq: 3 }),
            ]}
            threadRuntimeDisplayStatus="idle"
            workspaceRootPath={undefined}
          />
        </TimelineReasoningExpansionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("button", { name: /Thought.*12s/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Explored 2 files/ }));
  fireEvent.click(screen.getByRole("button", { name: /Thought.*12s/ }));
  expect(screen.getByText("Compare both render paths.")).toBeTruthy();
});

it("renders AGY working progress row with indented step checklist when pendingTodos exist", () => {
  vi.useFakeTimers({
    now: 120_000,
    toFake: ["Date", "setInterval", "clearInterval"],
  });

  render(
    <TimelineReasoningExpansionProvider>
      <TimelineWorkingIndicator
        isThinking
        details={"Inspecting Spotlight exclusions and indexers\nMore detail"}
        reasoningId="r-agy"
        startedAt={57_000}
        pendingTodos={{
          sourceSeq: 10,
          updatedAt: 57_000,
          items: [
            { id: "s1", text: "Create Omnyo worktree", status: "completed" },
            {
              id: "s2",
              text: "Implement Spotlight host daemon",
              status: "in_progress",
            },
            { id: "s3", text: "Wire server routes", status: "pending" },
          ],
        }}
      />
    </TimelineReasoningExpansionProvider>,
  );

  expect(
    screen.getByText(
      "1/3 steps · Inspecting Spotlight exclusions and indexers",
    ),
  ).toBeTruthy();
  expect(screen.getByText("1m 3s")).toBeTruthy();

  expect(screen.getByRole("status").textContent).toContain(
    "1 of 3 steps completed",
  );
  const list = screen.getByTestId("timeline-working-steps");
  const rows = [...list.querySelectorAll("li")];

  expect(
    rows.map((row) => row.getAttribute("data-working-step-status")),
  ).toEqual(["completed", "in_progress", "pending"]);
  expect(rows[0]?.textContent).toContain("⎿");
  expect(
    rows.map((row) =>
      row.querySelector("svg[data-tone]")?.getAttribute("data-tone"),
    ),
  ).toEqual(["success", "active", "pending"]);
  expect(rows[0]?.textContent).toContain("Create Omnyo worktree");
  expect(rows[1]?.textContent).toContain("Implement Spotlight host daemon");
  expect(rows[2]?.textContent).toContain("Wire server routes");
  expect(
    screen
      .getByRole("button", { name: /1\/3 steps/ })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

it("collapses > 6 consecutive settled ledger rows behind a clickable middle-fold toggle", () => {
  const mkCommand = (index: number) =>
    commandRow({
      id: `cmd-${index}`,
      seq: index,
      command: `echo step-${index}`,
      startedAt: index * 1000,
    });

  const rows = [
    mkCommand(1),
    fileReadRow({ id: "r-2", path: "a.ts", seq: 2 }),
    fileChangeRow({ id: "c-3", path: "b.ts", seq: 3 }),
    searchRow({ id: "s-4", mode: "content", query: "needle", seq: 4 }),
    webSearchRow({ id: "w-5", queries: ["omnyo"], seq: 5 }),
    mkCommand(6),
    fileReadRow({ id: "r-7", path: "c.ts", seq: 7 }),
    fileChangeRow({ id: "c-8", path: "d.ts", seq: 8 }),
  ];

  render(
    <TooltipProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TimelineReasoningExpansionProvider>
            <ThreadTimelineRows
              timelineRows={rows}
              threadRuntimeDisplayStatus="active"
              workspaceRootPath={undefined}
            />
          </TimelineReasoningExpansionProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </TooltipProvider>,
  );

  const foldButton = screen.getByTestId("timeline-middle-fold");

  expect(foldButton.textContent).toContain("3 more actions");
  expect(foldButton.textContent).toContain("2 searches, 1 command");
  expect(screen.queryByText(/echo step-6/)).toBeNull();

  fireEvent.click(foldButton);
  expect(screen.queryByTestId("timeline-middle-fold")).toBeNull();
  expect(screen.getByText(/echo step-6/)).toBeTruthy();
});

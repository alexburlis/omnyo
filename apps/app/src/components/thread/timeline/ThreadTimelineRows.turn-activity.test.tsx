// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { focusWithKeyboard } from "@/test/keyboard-focus";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TimelineRow } from "@omnyo/server-contract";
import { APP_UPDATE_INTERRUPTION_TITLE } from "@omnyo/thread-view";
import {
  commandRow,
  conversationRow,
  fileChangeRow,
  systemRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadProviderContext } from "../thread-provider-context";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { TimelineReasoningExpansionProvider } from "./TimelineReasoningExpansion";

const ACTIVITY = {
  commands: 1,
  failures: 0,
  files: 2,
  searches: 0,
  tools: 0,
  warnings: 0,
};

afterEach(cleanup);

function timeline(rows: TimelineRow[], expansionThreadId?: string) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ThreadProviderContext.Provider
            value={{ providerId: "echo-agent", pluginId: "echo-provider" }}
          >
            <TimelineReasoningExpansionProvider threadId={expansionThreadId}>
              <ThreadTimelineRows
                threadId="thr_main"
                threadRuntimeDisplayStatus="idle"
                workspaceRootPath={undefined}
                timelineRows={rows}
              />
            </TimelineReasoningExpansionProvider>
          </ThreadProviderContext.Provider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderRows(rows: TimelineRow[]) {
  return render(timeline(rows));
}

function finishedTurn(
  overrides: Partial<Parameters<typeof turnRow>[0]> = {},
  activity: typeof ACTIVITY | null = ACTIVITY,
): TimelineRow {
  return {
    ...turnRow({
      id: "turn-row",
      createdAt: 1_000,
      startedAt: 1_000,
      durationMs: 1_286_000,
      seq: 10,
      sourceSeqStart: 10,
      sourceSeqEnd: 20,
      children:
        activity !== null && activity.failures > 0
          ? Array.from({ length: activity.failures }, (_, index) =>
              commandRow({
                id: `inner-command-${index + 1}`,
                command: index === 0 ? "pnpm build" : "git push",
                status: "error",
                exitCode: 2,
                createdAt: 1_001 + index,
                startedAt: 1_001 + index,
              }),
            )
          : [
              commandRow({
                id: "inner-command",
                command: "echo inner",
                status: "completed",
                createdAt: 1_001,
                startedAt: 1_001,
              }),
            ],
      ...overrides,
    }),
    ...(activity === null ? {} : { activity }),
  };
}

function answer(createdAt: number): TimelineRow {
  return conversationRow({
    id: `assistant-${createdAt}`,
    seq: createdAt,
    role: "assistant",
    text: "ANSWER",
    createdAt,
    startedAt: createdAt,
  });
}

function updatePause(id: string, createdAt: number): TimelineRow {
  return systemRow({
    id,
    seq: createdAt,
    createdAt,
    startedAt: createdAt,
    operationKind: "thread-interrupted",
    status: "interrupted",
    title: APP_UPDATE_INTERRUPTION_TITLE,
    detail: null,
  });
}

function warningRow(id: string, seq: number, title: string): TimelineRow {
  return systemRow({
    id,
    seq,
    sourceSeqStart: seq,
    sourceSeqEnd: seq,
    createdAt: seq,
    startedAt: seq,
    operationKind: "warning",
    status: "completed",
    title,
    detail: "fallback metadata in use",
  });
}

function foldLine(): HTMLElement {
  return screen.getByRole("button", { name: /^Worked/u });
}

function userPrompt(id: string, seq: number, turnId: string): TimelineRow {
  return conversationRow({
    id,
    seq,
    role: "user",
    text: `PROMPT ${id}`,
    createdAt: seq,
    startedAt: seq,
    turnId,
  });
}

function rowWrapper(container: HTMLElement, rowId: string): HTMLElement {
  const wrapper = container.querySelector<HTMLElement>(
    `[data-timeline-row-id="${rowId}"]`,
  );

  if (wrapper === null) {
    throw new Error(`Row ${rowId} did not render`);
  }

  return wrapper;
}

describe("one quiet activity line per turn", () => {
  it("keeps a resumed interruption in Activity without a retry instruction even when opened", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const rows = [
      finishedTurn({ status: "interrupted", turnId: "old" }),
      systemRow({
        systemKind: "error",
        status: "error",
        seq: 21,
        turnId: "old",
        id: "disconnected",
        title: "Host disconnected",
        errorCode: "host_daemon_restarted",
        detail: "Please retry the thread to continue.",
      }),
      commandRow({
        id: "resumed",
        command: "pnpm test",
        status: "pending",
        turnId: "new",
        seq: 24,
      }),
    ];

    render(<Provider>{timeline(rows)}</Provider>);
    expect(screen.queryByText("Host disconnected")).toBeNull();
    expect(screen.queryByText(/stopped/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Activity/ }));

    const failure = document.querySelector<HTMLButtonElement>(
      '[data-timeline-row-id="disconnected"] button[aria-expanded]',
    );

    if (!failure) throw new Error("Missing historical interruption");
    fireEvent.click(failure);
    expect(screen.getByText("Host disconnected")).toBeTruthy();
    expect(screen.getByText("host_daemon_restarted")).toBeTruthy();
    expect(screen.queryByText(/Please retry/)).toBeNull();
  });

  it("keeps a recovered failure accessible in Minimalist mode", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    render(
      <Provider>
        {timeline([
          finishedTurn({ status: "error", turnId: "failed" }),
          answer(2_000),
        ])}
      </Provider>,
    );
    localStorage.removeItem("omnyo.interfaceDetail");
    const line = screen.getByRole("button", { name: /Recovered/u });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps Minimalist results compact with commands one disclosure away", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    render(<Provider>{timeline([finishedTurn(), answer(2_000)])}</Provider>);
    localStorage.removeItem("omnyo.interfaceDetail");
    const summary = screen.getByRole("button", { name: /^Activity/u });
    expect(summary.textContent).not.toContain("21m");
    expect(summary.querySelector("time")).toBeNull();
    fireEvent.click(summary);
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByText(/echo inner/u)).toBeTruthy();
  });

  it("keeps failure and warning counts before deferred details arrive", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    render(
      <Provider>
        {timeline([
          finishedTurn(
            { children: null },
            { ...ACTIVITY, failures: 1, warnings: 2 },
          ),
          answer(2_000),
        ])}
      </Provider>,
    );
    localStorage.removeItem("omnyo.interfaceDetail");
    const line = screen.getByRole("button", { name: /^Activity/u });
    expect(line.textContent).toContain("1 step failed");
    expect(line.textContent).toContain("2 warnings");
    expect(line.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps successful test output in Activity in Minimalist", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    render(
      <Provider>
        {timeline([
          finishedTurn({
            children: [
              commandRow({
                id: "test",
                command: "pnpm test",
                status: "completed",
                exitCode: 0,
                output: " Tests  6 passed (6)",
              }),
            ],
          }),
          answer(2_000),
        ])}
      </Provider>,
    );
    localStorage.removeItem("omnyo.interfaceDetail");
    expect(screen.queryByText("6 passed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Activity/u }));
    expect(screen.getByText("6 passed")).toBeTruthy();
  });

  it("folds a finished turn into one line above its answer", () => {
    renderRows([finishedTurn(), answer(2_000)]);

    expect(foldLine().textContent).toContain("Worked for 21m");
    expect(foldLine().textContent).not.toContain("command");
    expect(screen.getByText("ANSWER")).toBeTruthy();
    expect(foldLine().getAttribute("aria-expanded")).toBe("false");
  });

  it("works without counts from an older server", () => {
    renderRows([finishedTurn({}, null), answer(2_000)]);

    expect(foldLine().textContent).toContain("Worked for 21m");
  });

  it("shows timing and loaded diff totals inline and in the keyboard tooltip", async () => {
    renderRows([
      finishedTurn({
        durationMs: 100_000,
        children: [
          fileChangeRow({ id: "edit-a", diffStats: { added: 12, removed: 3 } }),
          fileChangeRow({ id: "edit-b", diffStats: { added: 2, removed: 0 } }),
        ],
      }),
      answer(2_000),
    ]);

    expect(foldLine().textContent).toContain("Worked for 1m 40s");
    expect(foldLine().textContent).toContain("+14");
    expect(foldLine().textContent).toContain("-3");
    expect(foldLine().querySelector("time")).not.toBeNull();
    expect(foldLine().className).toContain("h-7");
    expect(foldLine().className).toContain("hover:bg-transparent");
    expect(foldLine().querySelector("button")).toBeNull();
    focusWithKeyboard(foldLine());
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("+14");
    expect(tooltip.textContent).toContain("-3");
  });

  it("leaves a running turn expanded and never folds it", () => {
    renderRows([
      commandRow({
        id: "live-command",
        command: "echo live",
        status: "pending",
        createdAt: 1_000,
        startedAt: 1_000,
      }),
    ]);

    expect(screen.queryByRole("button", { name: /^Worked/u })).toBeNull();
    expect(screen.getByText(/echo live/u)).toBeTruthy();
  });

  it("marks a finished turn whose step failed as recovered, in amber", () => {
    renderRows([
      finishedTurn({}, { ...ACTIVITY, warnings: 1, failures: 2 }),
      answer(2_000),
    ]);

    const warning = screen.getByText("1 warning");
    const failure = screen.getByText(/2 steps failed along the way/u);

    expect(foldLine().contains(warning)).toBe(true);
    expect(warning.className).toContain("text-subtle-foreground");
    expect(warning.className).not.toMatch(/(?:^| )(?:border|bg-)/u);
    expect(failure.className).toContain("text-warning-text");
    expect(
      document
        .querySelector("[data-turn-outcome]")
        ?.getAttribute("data-turn-outcome"),
    ).toBe("recovered");
  });

  it("names a turn that ended with an error in red", () => {
    renderRows([finishedTurn({ status: "error" }), answer(2_000)]);

    const note = screen.getByText(/ended with an error/u);

    expect(foldLine().textContent).toContain("Worked for 21m");
    expect(note.className).toContain("text-destructive-text");
  });

  it("does not dim the notes with the past-row treatment", () => {
    renderRows([finishedTurn({}, { ...ACTIVITY, failures: 1 }), answer(2_000)]);

    expect(
      screen.getByText(/1 step failed along the way/u).closest(".opacity-40"),
    ).toBeNull();
  });

  it("folds a thread-level warning before the turn into that turn's line", async () => {
    renderRows([
      warningRow("warn-1", 5, "Model metadata for gpt-6.1-sol not found"),
      finishedTurn(),
      answer(2_000),
    ]);

    expect(screen.queryByText(/Model metadata for gpt-6.1-sol/u)).toBeNull();
    expect(screen.getByText("1 warning")).toBeTruthy();

    fireEvent.click(foldLine());

    await waitFor(() => {
      expect(screen.getByText(/Model metadata for gpt-6.1-sol/u)).toBeTruthy();
    });
  });

  it("folds a warning past a child-chat notice into the turn that follows", () => {
    renderRows([
      warningRow("warn-3", 5, "Model metadata for gpt-6.1-sol not found"),
      systemRow({ id: "child-notice", sourceSeqStart: 6, sourceSeqEnd: 6 }),
      finishedTurn({}, { ...ACTIVITY, warnings: 0 }),
    ]);

    expect(screen.getByText("1 warning")).toBeTruthy();
    expect(
      screen.queryByText("Model metadata for gpt-6.1-sol not found"),
    ).toBeNull();
  });

  it("folds a warning emitted during the turn, shown after its answer", () => {
    renderRows([
      finishedTurn(),
      answer(2_000),
      warningRow("warn-2", 15, "Model metadata for gpt-6.1-sol not found"),
    ]);

    expect(screen.queryByText(/Model metadata for gpt-6.1-sol/u)).toBeNull();
    expect(screen.getByText("1 warning")).toBeTruthy();
  });

  it("keeps a warning from an earlier segment with that turn, not the next one", () => {
    renderRows([
      finishedTurn(
        {
          id: "a-seg-0",
          turnId: "turn-a",
          sourceSeqStart: 10,
          sourceSeqEnd: 20,
        },
        { ...ACTIVITY, commands: 2 },
      ),
      finishedTurn({
        id: "a-seg-1",
        turnId: "turn-a",
        seq: 40,
        sourceSeqStart: 40,
        sourceSeqEnd: 50,
      }),
      answer(2_000),
      warningRow("warn-seg", 30, "Model metadata for gpt-6.1-sol not found"),
      conversationRow({
        id: "user-2",
        seq: 60,
        role: "user",
        text: "NEXT",
        createdAt: 3_000,
        startedAt: 3_000,
      }),
      finishedTurn({
        id: "b",
        turnId: "turn-b",
        seq: 70,
        sourceSeqStart: 70,
        sourceSeqEnd: 80,
      }),
    ]);

    const [segments, nextTurn] = screen.getAllByRole("button", {
      name: /^Worked/u,
    });

    expect(segments?.textContent).toContain("1 warning");
    expect(nextTurn?.textContent).not.toContain("1 warning");
  });

  it("keeps a warning visible when no finished turn can hold it", () => {
    renderRows([
      answer(2_000),
      warningRow("warn-3", 3_000, "Model metadata for gpt-6.1-sol not found"),
    ]);

    expect(screen.getByText(/Model metadata for gpt-6.1-sol/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Worked/u })).toBeNull();
  });

  it("opens and closes the details in place under the line", async () => {
    const { container } = renderRows([finishedTurn(), answer(2_000)]);

    fireEvent.click(foldLine());

    await waitFor(() => {
      expect(screen.getByText(/echo inner/u)).toBeTruthy();
    });

    expect(foldLine().getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector('[data-turn-activity-details=""]'),
    ).not.toBeNull();

    fireEvent.click(foldLine());

    await waitFor(() => {
      expect(foldLine().getAttribute("aria-expanded")).toBe("false");
    });
  });

  it("remembers an open line when the chat is reopened", async () => {
    const rows = [finishedTurn(), answer(2_000)];

    const first = render(timeline(rows, "thr_remember"));

    fireEvent.click(foldLine());

    await waitFor(() => {
      expect(foldLine().getAttribute("aria-expanded")).toBe("true");
    });

    first.unmount();
    render(timeline(rows, "thr_remember"));

    await waitFor(() => {
      expect(foldLine().getAttribute("aria-expanded")).toBe("true");
    });
  });

  it("keeps open state separate for each chat", async () => {
    const rows = [finishedTurn(), answer(2_000)];

    const first = render(timeline(rows, "thr_open"));

    fireEvent.click(foldLine());

    await waitFor(() => {
      expect(foldLine().getAttribute("aria-expanded")).toBe("true");
    });

    first.unmount();
    render(timeline(rows, "thr_other"));

    expect(foldLine().getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a speed change as a system notice with the local event time", () => {
    const changedAt = new Date(2026, 10, 9, 15, 29, 47);

    const { container } = renderRows([
      {
        ...systemRow({
          id: "speed",
          title: "Speed changed to Ultrafast",
          detail: null,
          createdAt: changedAt.getTime(),
        }),
        systemKind: "operation",
        operationKind: "generic",
        completedAt: changedAt.getTime(),
        speedChange: true,
      },
    ]);

    const notice = rowWrapper(container, "speed");
    expect(notice.textContent).toContain("System");
    expect(notice.textContent).toContain("Speed changed to Ultrafast");
    const time = notice.querySelector("time");
    expect(time?.dateTime).toBe(changedAt.toISOString());
    expect(time?.textContent).toBe(
      changedAt.toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  });

  it("renders one hairline divider for an update pause that resumed", () => {
    const startedAt = new Date(2026, 10, 9, 15, 29).getTime();

    renderRows([
      answer(1_000),
      updatePause("pause-1", 2_000),
      conversationRow({
        id: "assistant-later",
        seq: 3_000,
        role: "assistant",
        text: "RESUMED",
        createdAt: startedAt,
        startedAt,
      }),
    ]);

    const divider = screen.getByTestId("thread-update-pause-divider");

    const time = new Date(startedAt).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });

    expect(divider.textContent).toBe(
      `Paused for an Omnyo update · resumed ${time}`,
    );
    expect(screen.queryByText(APP_UPDATE_INTERRUPTION_TITLE)).toBeNull();
  });

  it("follows the locale's clock in the divider time", () => {
    const toLocaleTimeString = vi
      .spyOn(Date.prototype, "toLocaleTimeString")
      .mockImplementation(
        (
          _locales?: Intl.LocalesArgument,
          options?: Intl.DateTimeFormatOptions,
        ) => (options?.hourCycle === "h23" ? "15:29" : "3:29 PM"),
      );

    try {
      renderRows([
        answer(1_000),
        updatePause("pause-1", 2_000),
        conversationRow({
          id: "assistant-later",
          seq: 3_000,
          role: "assistant",
          text: "RESUMED",
          createdAt: 3_000,
          startedAt: 3_000,
        }),
      ]);

      expect(
        screen.getByTestId("thread-update-pause-divider").textContent,
      ).toBe("Paused for an Omnyo update · resumed 3:29 PM");
    } finally {
      toLocaleTimeString.mockRestore();
    }
  });

  it("names the update pause for screen readers", () => {
    renderRows([answer(1_000), updatePause("pause-1", 2_000)]);

    expect(
      screen.getByRole("separator", { name: "Paused for an Omnyo update" }),
    ).toBeTruthy();
  });

  it("drops the resume time while the chat has not resumed", () => {
    renderRows([answer(1_000), updatePause("pause-1", 2_000)]);

    expect(screen.getByTestId("thread-update-pause-divider").textContent).toBe(
      "Paused for an Omnyo update",
    );
  });

  it("collapses consecutive update pauses into one divider", () => {
    renderRows([
      answer(1_000),
      updatePause("pause-1", 2_000),
      updatePause("pause-2", 2_001),
    ]);

    expect(screen.getAllByTestId("thread-update-pause-divider")).toHaveLength(
      1,
    );
  });

  it("keeps other stops as ordinary rows", () => {
    renderRows([
      answer(1_000),
      systemRow({
        id: "stopped",
        seq: 2_000,
        createdAt: 2_000,
        startedAt: 2_000,
        operationKind: "thread-interrupted",
        status: "interrupted",
        title: "Stopped manually",
        detail: null,
      }),
    ]);

    expect(screen.queryByTestId("thread-update-pause-divider")).toBeNull();
    expect(screen.getByText("Stopped manually")).toBeTruthy();
  });

  it("keeps today's flat rows when the collapse setting is off", () => {
    renderRows([
      conversationRow({
        id: "user-1",
        seq: 1,
        role: "user",
        text: "PROMPT",
        createdAt: 1,
        startedAt: 1,
      }),
      commandRow({
        id: "flat-command",
        command: "echo flat",
        status: "completed",
        seq: 2,
        createdAt: 2,
        startedAt: 2,
      }),
      answer(3),
    ]);

    expect(screen.queryByRole("button", { name: /^Worked/u })).toBeNull();
    expect(screen.getByText(/echo flat/u)).toBeTruthy();
  });
});

describe("one receipt per turn", () => {
  it("shows one answer time on the Detailed fold and retains its tooltip", async () => {
    const { container } = renderRows([
      finishedTurn({
        createdAt: Date.now() - 2 * 3_600_000 - 1_286_000,
        startedAt: Date.now() - 2 * 3_600_000 - 1_286_000,
      }),
      answer(2_000),
    ]);

    expect(foldLine().textContent).toContain("Worked for 21m");
    expect(foldLine().querySelector("time")?.textContent).toBe("2h ago");
    focusWithKeyboard(foldLine());
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "2h ago",
    );
    expect(
      rowWrapper(container, "assistant-2000").querySelector(
        "[data-message-time]",
      ),
    ).toBeNull();
  });

  it("keeps the bottom time on an answer without a fold", () => {
    const { container } = renderRows([answer(2_000)]);

    expect(
      rowWrapper(container, "assistant-2000").querySelector(
        "[data-message-time]",
      ),
    ).not.toBeNull();
  });

  it("separates turns with space and keeps a turn's rows close", () => {
    const { container } = renderRows([
      userPrompt("user-a", 1, "turn-a"),
      finishedTurn({ id: "fold-a", turnId: "turn-a", seq: 2 }),
      conversationRow({
        id: "answer-a",
        seq: 3,
        role: "assistant",
        text: "ANSWER A",
        createdAt: 3,
        startedAt: 3,
        turnId: "turn-a",
      }),
      userPrompt("user-b", 4, "turn-b"),
      conversationRow({
        id: "answer-b",
        seq: 5,
        role: "assistant",
        text: "ANSWER B",
        createdAt: 5,
        startedAt: 5,
        turnId: "turn-b",
      }),
      userPrompt("user-c", 6, "turn-c"),
    ]);

    const spacing = (rowId: string): string =>
      rowWrapper(container, rowId).style.marginTop;

    expect(spacing("user-a")).toBe("");
    expect(spacing("fold-a")).toBe("calc(var(--spacing) * 2)");
    expect(spacing("answer-a")).toBe("calc(var(--spacing) * 2)");
    expect(spacing("user-b")).toBe("calc(var(--spacing) * 4)");
    expect(spacing("answer-b")).toBe("calc(var(--spacing) * 2)");
    expect(spacing("user-c")).toBe("calc(var(--spacing) * 6)");
  });

  it("keeps the chevron visible on a folded receipt", () => {
    renderRows([finishedTurn(), answer(2_000)]);

    expect(
      foldLine().querySelector('[class*="group-hover/toggle:opacity-100"]'),
    ).toBeNull();
    expect(foldLine().querySelector("svg.opacity-100")).not.toBeNull();
  });
});

describe("the turn receipt swap", () => {
  const liveRows: TimelineRow[] = [
    userPrompt("user-live", 1, "turn-live"),
    commandRow({
      id: "live-command",
      command: "echo live",
      status: "pending",
      seq: 2,
      createdAt: 2,
      startedAt: 2,
      turnId: "turn-live",
    }),
  ];

  const finishedRows: TimelineRow[] = [
    userPrompt("user-live", 1, "turn-live"),
    finishedTurn({
      id: "fold-live",
      turnId: "turn-live",
      seq: 2,
      sourceSeqStart: 2,
      sourceSeqEnd: 3,
    }),
    conversationRow({
      id: "answer-live",
      seq: 4,
      role: "assistant",
      text: "ANSWER LIVE",
      createdAt: 4,
      startedAt: 4,
      turnId: "turn-live",
    }),
  ];

  it("swaps the live rows for the receipt instantly when a watched turn finishes", () => {
    const view = render(timeline(liveRows));

    view.rerender(timeline(finishedRows));

    expect(
      view.container.querySelector("[data-timeline-row-exiting]"),
    ).toBeNull();
    expect(
      view.container.querySelector('[data-timeline-row-id="live-command"]'),
    ).toBeNull();
    expect(
      view.container.querySelector("[data-turn-receipt-landing]"),
    ).toBeNull();
    expect(
      view.container.querySelector("[data-turn-receipt-digit]"),
    ).toBeNull();
    expect(foldLine().textContent).toContain("Worked for 21m");
  });

  it("renders history without any receipt motion", () => {
    const { container } = renderRows(finishedRows);

    expect(container.querySelector("[data-timeline-row-exiting]")).toBeNull();
    expect(container.querySelector("[data-turn-receipt-landing]")).toBeNull();
  });
});

function wakeup(
  id: string,
  startedAt: number,
  durationMs: number,
  activity: typeof ACTIVITY = ACTIVITY,
  status: "completed" | "error" = "completed",
): TimelineRow {
  return finishedTurn(
    {
      id,
      turnId: `turn-${id}`,
      seq: startedAt,
      createdAt: startedAt,
      startedAt,
      sourceSeqStart: startedAt,
      sourceSeqEnd: startedAt + 5,
      durationMs,
      status,
    },
    activity,
  );
}

function note(id: string, seq: number, turnId: string, text: string) {
  return conversationRow({
    id,
    seq,
    role: "assistant",
    text,
    createdAt: seq,
    startedAt: seq,
    turnId,
  });
}

describe("one line for turns the agent ran on its own", () => {
  it("folds wakeups and their short notes into one line, keeping the answer", () => {
    renderRows([
      userPrompt("ask", 10, "turn-a"),
      wakeup("a", 100, 5_000),
      note("note-a", 110, "turn-a", "Timer set; waiting for the build."),
      wakeup("b", 200, 26_000),
      wakeup("c", 300, 4_320_000, { ...ACTIVITY, failures: 1 }),
      note(
        "note-c",
        310,
        "turn-c",
        "Build failed; retrying with a longer limit.",
      ),
      wakeup("d", 400, 8_000),
      conversationRow({
        id: "final",
        seq: 410,
        role: "assistant",
        text: "SHORT FINAL",
        createdAt: 410,
        startedAt: 410,
        turnId: "turn-d",
      }),
    ]);

    const lines = screen.getAllByRole("button", { name: /^Worked/u });

    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toContain("Worked for 1h 12m");
    expect(lines[0]?.textContent).toContain("1 step failed along the way");
    expect(screen.queryByText("Timer set; waiting for the build.")).toBeNull();
    expect(screen.getByText("SHORT FINAL")).toBeTruthy();
  });

  it("opens to the notable turns and reveals quick ones on request", async () => {
    renderRows([
      wakeup("a", 100, 5_000),
      note("note-a", 110, "turn-a", "Timer set; waiting for the build."),
      wakeup("b", 300, 4_320_000, { ...ACTIVITY, failures: 1 }),
      note("note-b", 310, "turn-b", "Build failed; retrying."),
      wakeup("c", 400, 8_000),
      answer(2_000),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Worked/u }));

    await screen.findByText("Build failed; retrying.");
    expect(screen.queryByText("Timer set; waiting for the build.")).toBeNull();

    const reveal = screen.getByRole("button", { name: "Show 2 quick steps" });
    expect(reveal.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(reveal);

    expect(screen.getByText("Timer set; waiting for the build.")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Hide quick steps" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("shows every turn at once when all of them were quick", async () => {
    renderRows([
      wakeup("a", 100, 5_000),
      note("note-a", 110, "turn-a", "Checked the queue."),
      wakeup("b", 200, 6_000),
      answer(2_000),
    ]);

    const line = screen.getByRole("button", { name: /^Worked/u });
    expect(line.textContent).toContain("Worked for 11s");

    fireEvent.click(line);

    await screen.findByText("Checked the queue.");
    expect(screen.queryByRole("button", { name: /quick step/u })).toBeNull();
  });

  it("ends a group at a substantive answer", () => {
    renderRows([
      wakeup("a", 100, 5_000),
      note(
        "long-a",
        110,
        "turn-a",
        "The release failed because the config query timed out.\n\nI raised the limit.",
      ),
      wakeup("b", 200, 6_000),
    ]);

    expect(screen.getAllByRole("button", { name: /^Worked/u })).toHaveLength(2);
  });

  it("ends a group at the user's next message", () => {
    renderRows([
      wakeup("a", 100, 5_000),
      userPrompt("next", 150, "turn-b"),
      wakeup("b", 200, 6_000),
    ]);

    expect(screen.getAllByRole("button", { name: /^Worked/u })).toHaveLength(2);
  });

  it("calls the group failed when its last turn ended with an error", () => {
    renderRows([
      wakeup("a", 100, 5_000),
      wakeup("b", 200, 6_000, ACTIVITY, "error"),
    ]);

    const line = screen.getByRole("button", { name: /^Worked/u });

    expect(line.textContent).toContain("ended with an error");
    expect(line.textContent).not.toContain("along the way");
  });
});

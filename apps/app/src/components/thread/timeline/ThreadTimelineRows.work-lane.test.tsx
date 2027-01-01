// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { ThreadRuntimeDisplayStatus } from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import {
  buildTimelineRowTitle,
  buildTimelineViewRows,
} from "@omnyo/thread-view";
import {
  commandRow,
  conversationRow,
  fileChangeRow,
  systemRow,
  toolRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { collectSearchedMessageAncestorRowIds } from "./useScrollToSearchedMessage";
import { minimalistActivityRows } from "./minimalist-activity";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

function rowsView(
  rows: TimelineRow[],
  status: ThreadRuntimeDisplayStatus = "idle",
) {
  return (
    <TooltipProvider>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThreadTimelineRows
            timelineRows={rows}
            threadRuntimeDisplayStatus={status}
            workspaceRootPath={undefined}
          />
        </MemoryRouter>
      </QueryClientProvider>
    </TooltipProvider>
  );
}

function renderRows(
  rows: TimelineRow[],
  status: ThreadRuntimeDisplayStatus = "idle",
) {
  return render(rowsView(rows, status));
}

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.interfaceDetail");
  localStorage.removeItem("omnyo.interfaceOptions");
});

function activeRows(rows: TimelineRow[]) {
  return <Provider>{rowsView(rows, "active")}</Provider>;
}

describe("timeline ledger summaries", () => {
  it("reads folded work as one sentence with a plain failure note", () => {
    const rows = [
      commandRow({
        id: "test",
        command: "pnpm test",
        status: "error",
        exitCode: 1,
        sourceSeqStart: 1,
      }),
      fileChangeRow({ id: "file", sourceSeqStart: 2 }),
      commandRow({ id: "ship", command: "git push", sourceSeqStart: 3 }),
      conversationRow({
        id: "answer",
        role: "assistant",
        text: "Done",
        sourceSeqStart: 4,
      }),
    ];

    const summary = buildTimelineViewRows(rows)[0];

    if (summary === undefined) throw new Error("expected a summary");

    const title = buildTimelineRowTitle(summary, {
      summaryStyle: "background",
      workStyle: "default",
    });

    const { container } = renderRows(rows);
    const sentence = title.plain.replace(/ \(.*\)$/u, "");
    const button = screen.getByRole("button", { name: new RegExp(sentence) });

    expect(container.querySelector("[data-timeline-work-lane]")).toBeNull();
    expect(button.textContent).toContain(sentence);

    const note = button.querySelector("[data-timeline-work-summary-note]");

    expect(note?.textContent).toBe("1 failed");
    expect(note?.className).toContain("text-destructive-text");
    expect(note?.className).not.toMatch(/(?:^| )(?:border|bg-)/u);
    expect(
      button
        .querySelector("[data-timeline-row-glyph]")
        ?.getAttribute("data-timeline-row-glyph"),
    ).toBe("failed");
    expect(button.closest(".opacity-40")).toBeNull();
  });

  it.each([true, false])(
    "keeps unresolved Minimalist failures visible (closed step %s)",
    (closed) => {
      localStorage.setItem("omnyo.interfaceDetail", "minimalist");

      const rows = [
        commandRow({
          id: "bad",
          command: "pnpm build",
          status: "error",
          exitCode: 2,
          output: "build failed",
          sourceSeqStart: 1,
        }),
        commandRow({ id: "next", command: "git status", sourceSeqStart: 2 }),
        ...(closed
          ? [
              conversationRow({
                id: "answer",
                role: "assistant",
                text: "Done",
                sourceSeqStart: 3,
              }),
            ]
          : []),
      ];

      const { container } = render(<Provider>{rowsView(rows)}</Provider>);

      const summary = screen.getByRole("button", { name: /Activity/ });
      expect(screen.getByText("exit 2")).toBeTruthy();
      expect(summary.textContent).not.toContain("pnpm build");
      expect(summary.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(summary);

      const command = container.querySelector<HTMLButtonElement>(
        '[data-timeline-row-id="bad"] button[aria-expanded]',
      );

      expect(command?.textContent).toContain("exit 2");
      expect(command?.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(command!);
      expect(command?.getAttribute("aria-expanded")).toBe("false");
    },
  );

  it("puts the summed step duration in the figure column", () => {
    const rows = [
      commandRow({ id: "test-1", command: "pnpm test", sourceSeqStart: 1 }),
      commandRow({ id: "test-2", command: "pnpm lint", sourceSeqStart: 2 }),
    ];

    const { container } = renderRows(rows, "active");

    const figure = container.querySelector(
      '[data-timeline-row-kind$="summary"] [data-timeline-row-figure]',
    );

    expect(figure?.textContent).toBe("4.6s");
  });
});

describe("chat startup", () => {
  it.each([
    ["was full.", "Mac Pro had no free chat slots"],
    ["could not run this chat (high utilization).", "Mac Pro was busy"],
    [
      "could not run this chat (high memory pressure).",
      "Mac Pro was low on memory",
    ],
    [
      "could not run this chat (requires Linux).",
      "Mac Pro couldn’t run this chat (requires Linux)",
    ],
  ])(
    "explains the destination and reason when the original machine %s",
    (reason, explanation) => {
      renderRows([
        systemRow({
          title: "Started on MacBook Air because Mac Pro " + reason,
          detail: null,
        }),
      ]);

      expect(screen.getByText("MacBook Air")).toBeTruthy();
      expect(screen.getByText(explanation)).toBeTruthy();
    },
  );

  it("preserves other machine messages and errors", () => {
    const message = "Setup failed on the other machine. Queued on Mac Pro.";
    const error = "Started on Air because Studio was full.";
    renderRows([
      systemRow({ id: "queued", title: message, detail: null }),
      systemRow({ id: "error", status: "error", title: error, detail: null }),
    ]);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText(error)).toBeTruthy();
  });

  it("folds successful setup and feature notices into the same Minimalist activity as the work", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const notice =
      "Under-development features enabled: step_model_switching. These features may change.";

    const rows = [
      conversationRow({
        id: "request",
        role: "user",
        text: "Check it",
        seq: 1,
      }),
      systemRow({ id: "setup", operationKind: "thread-provisioning", seq: 2 }),
      systemRow({
        id: "features",
        operationKind: "warning",
        title: notice,
        detail: null,
        seq: 3,
      }),
      commandRow({ id: "test", command: "pnpm test", seq: 4 }),
      conversationRow({
        id: "reply",
        role: "assistant",
        phase: "final_answer",
        text: "Checks passed",
        seq: 5,
      }),
    ];

    const { rerender } = render(
      <Provider>{rowsView(rows.slice(0, -1), "active")}</Provider>,
    );

    const working = screen.getByRole("button", { name: /Working/ });
    rerender(<Provider>{rowsView(rows)}</Provider>);
    const summary = screen.getByRole("button", { name: /^Activity/ });
    expect(summary).toBe(working);
    expect(summary.querySelector('[data-icon="CircleCheck"]')).toBeNull();
    expect(screen.getByText("Checks passed")).toBeTruthy();
    expect(screen.queryByText("Provisioned thread")).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.click(summary);

    const setup = await screen.findByRole("button", {
      name: "Chat setup complete",
    });

    const features = screen.getByRole("button", {
      name: "Experimental features enabled",
    });

    expect(screen.getByText("pnpm test")).toBeTruthy();
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.click(features);
    expect(await screen.findByText(notice)).toBeTruthy();
    fireEvent.click(setup);
    expect(await screen.findByText(/Running setup/)).toBeTruthy();
    expect(screen.getByText("Checks passed")).toBeTruthy();
  });

  it("keeps live setup, failures and actionable warnings visible in Minimalist", () => {
    const rows = buildTimelineViewRows([
      systemRow({
        id: "setup",
        operationKind: "thread-provisioning",
        status: "pending",
      }),
      systemRow({
        id: "failed",
        operationKind: "thread-provisioning",
        status: "error",
      }),
      systemRow({
        id: "quota",
        operationKind: "warning",
        title: "Almost out of credits",
      }),
    ]);

    expect(minimalistActivityRows(rows, false, null)).toEqual(rows);
  });
});

describe("timeline ledger rows", () => {
  it("folds progress, handoffs and tools by human request while keeping answers", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const rows: TimelineRow[] = [
      conversationRow({
        id: "human",
        role: "user",
        text: "Compare the files",
        seq: 1,
      }),
      conversationRow({
        id: "start",
        role: "assistant",
        text: "Starting the comparison.",
        seq: 2,
        phase: "commentary",
      }),
      commandRow({ id: "before", command: "echo first", seq: 3 }),
      conversationRow({
        id: "handoff",
        role: "user",
        initiator: "agent",
        text: "The copy finished",
        seq: 4,
      }),
      conversationRow({
        id: "next",
        role: "assistant",
        text: "Checking the copies. More detail.",
        seq: 5,
        phase: "commentary",
      }),
      commandRow({ id: "after", command: "echo second", seq: 6 }),
    ];

    const view = render(activeRows(rows));
    expect(screen.getByText("Checking the copies.")).toBeTruthy();
    expect(screen.queryByText("Starting the comparison.")).toBeNull();
    expect(screen.queryByText("The copy finished")).toBeNull();
    const header = screen.getByRole("button", { name: "Working" });
    expect(header.textContent).toBe("Working");
    fireEvent.click(header);
    expect(await screen.findByText("Starting the comparison.")).toBeTruthy();
    expect(
      view.container.querySelector('[data-timeline-row-id="handoff"]'),
    ).toBeTruthy();
    expect(
      view.container.querySelector('[data-timeline-row-id="after"]'),
    ).toBeTruthy();
    fireEvent.click(header);
    view.rerender(
      <Provider>
        {rowsView([
          ...rows,
          conversationRow({
            role: "assistant",
            text: "Match.",
            id: "answer",
            seq: 7,
            phase: "final_answer",
          }),
        ])}
      </Provider>,
    );
    expect(screen.getByText("Match.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Activity" })).toBeTruthy();
    expect(screen.queryByText("Checking the copies.")).toBeNull();
    expect(screen.queryByText("Working")).toBeNull();
  });

  it("separates unread activity, human requests and explicit questions in completed turns", () => {
    const rows = buildTimelineViewRows([
      commandRow({ id: "first", command: "echo first", startedAt: 1, seq: 1 }),
      commandRow({
        id: "second",
        command: "echo second",
        startedAt: 3,
        seq: 2,
      }),
      conversationRow({
        id: "human",
        role: "user",
        text: "Also compare sizes",
        startedAt: 4,
        seq: 3,
      }),
      turnRow({
        startedAt: 5,
        children: [
          commandRow({
            id: "third",
            command: "echo third",
            startedAt: 6,
            seq: 4,
          }),
          conversationRow({
            id: "ask",
            role: "assistant",
            text: "Keep both?",
            startedAt: 7,
            seq: 5,
            phase: "commentary",
          }),
          commandRow({
            id: "last",
            command: "echo last",
            startedAt: 8,
            seq: 6,
          }),
        ],
      }),
    ]);

    const result = minimalistActivityRows(rows, false, 2);
    expect(
      result.map((row) =>
        row.kind === "turn" ? row.children?.map((child) => child.id) : row.id,
      ),
    ).toEqual([["first"], ["second"], "human", ["third"], "ask", ["last"]]);
  });

  it("honors live expansion separately from grouping and the clock", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    localStorage.setItem(
      "omnyo.interfaceOptions",
      JSON.stringify({ liveSteps: true, workingTime: true }),
    );
    render(
      activeRows([
        commandRow({
          id: "tool",
          startedAt: Date.now() - 4000,
          command: "echo checking",
          status: "pending",
        }),
      ]),
    );
    const header = screen.getByRole("button", { name: /Working/ });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(header.textContent).toMatch(/Working.*\d/u);
    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
  });

  it("reveals hidden progress for search and leaves only the last failed attempt outside", () => {
    const rows = minimalistActivityRows(
      buildTimelineViewRows([
        conversationRow({
          id: "progress",
          seq: 1,
          phase: "commentary",
          text: "Building.",
        }),
        commandRow({
          id: "first",
          command: "pnpm build",
          seq: 2,
          status: "error",
          exitCode: 1,
        }),
        commandRow({
          id: "success",
          command: "pnpm build",
          seq: 3,
          status: "completed",
          exitCode: 0,
        }),
        commandRow({
          id: "failed",
          command: "pnpm build",
          seq: 4,
          status: "error",
          exitCode: 1,
        }),
      ]),
      false,
      null,
    );

    expect(rows.map((row) => row.id)).toEqual(["activity:progress", "failed"]);
    expect(collectSearchedMessageAncestorRowIds(rows, 1, "message")).toEqual(
      new Set(["activity:progress", "progress"]),
    );
    expect(collectSearchedMessageAncestorRowIds(rows, 2, "sequence")).toEqual(
      new Set(["activity:progress", "first"]),
    );
  });

  it("keeps the active turn open for replies in Minimalist", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const active = turnRow({
      status: "pending",
      durationMs: null,
      children: [
        conversationRow({ role: "assistant", text: "Checking the results" }),
        commandRow({
          command: "pnpm test",
          status: "pending",
          output: "Running suite",
        }),
      ],
    });

    render(activeRows([active]));
    expect(await screen.findByText("Checking the results")).toBeTruthy();
    expect(screen.queryByText("Running suite")).toBeNull();
  });

  it("keeps one live disclosure across retries and concurrent work", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const broken = commandRow({
      id: "broken",
      command: "pnpm build",
      seq: 1,
      output: "build failed",
      status: "error",
      exitCode: 2,
    });

    const earlier = commandRow({
      id: "earlier",
      command: "pnpm lint",
      seq: 2,
      status: "pending",
    });

    const latest = commandRow({
      id: "latest",
      command: "pnpm test",
      seq: 4,
      status: "pending",
      output: "Running suite",
    });

    const rows = [
      broken,
      earlier,
      toolRow({ id: "tool", seq: 3, toolName: "check_files" }),
      latest,
      {
        ...broken,
        id: "retry",
        callId: "retry",
        sourceSeqStart: 5,
        sourceSeqEnd: 5,
      },
    ];

    const { container, rerender } = render(activeRows(rows));

    const header = screen.getByRole("button", { name: /Working/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Running suite")).toBeNull();
    expect(screen.queryByText("build failed")).toBeNull();
    expect(screen.getAllByText("exit 2")).toHaveLength(2);
    fireEvent.click(header);
    rerender(
      activeRows(
        rows.map((row) =>
          row === latest
            ? { ...latest, status: "completed", exitCode: 0 }
            : row,
        ),
      ),
    );
    expect(header.isConnected).toBe(true);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector('[data-timeline-row-id="earlier"]'),
    ).toBeTruthy();

    const failed = container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-id="broken"] button[aria-expanded]',
    );

    expect(failed?.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(failed!);
    expect(await screen.findByText("build failed")).toBeTruthy();
  });

  it("keeps active settled milestones calm with a live progress tail and leaves benign rg exit-1 closed", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const rows = [
      commandRow({
        id: "rg-miss",
        command: `rg -n "missing" src/ 2>/dev/null`,
        seq: 1,
        status: "completed",
        exitCode: 1,
        output: "",
      }),
      commandRow({
        id: "broken",
        command: "pnpm build",
        seq: 2,
        status: "error",
        exitCode: 2,
        output: "build failed",
      }),
    ];

    const { container } = render(
      <Provider>
        <TooltipProvider>
          <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter>
              <ThreadTimelineRows
                timelineRows={rows}
                threadRuntimeDisplayStatus="active"
                hasLiveProgressTail
                workspaceRootPath={undefined}
              />
            </MemoryRouter>
          </QueryClientProvider>
        </TooltipProvider>
      </Provider>,
    );

    expect(
      container.querySelector('[data-timeline-row-id="broken"]'),
    ).toBeTruthy();
    expect(
      container.querySelector('[data-timeline-row-id="rg-miss"]'),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /Working/ })).toBeTruthy();

    localStorage.setItem("omnyo.interfaceDetail", "detailed");
    cleanup();

    const detailed = render(
      <Provider>
        {rowsView(
          [
            commandRow({
              id: "rg-detailed",
              command: `rg -n "missing" src/`,
              status: "completed",
              exitCode: 1,
              output: "",
            }),
          ],
          "idle",
        )}
      </Provider>,
    );

    const rgHeader = detailed.container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-id="rg-detailed"] button[aria-expanded]',
    );

    expect(rgHeader?.getAttribute("aria-expanded")).toBe("false");
    expect(rgHeader?.textContent).toContain("no matches");
  });

  it("keeps decisions and progress messages visible alongside a single Minimalist action", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");

    const steps = [
      commandRow({ id: "one", command: "echo one", seq: 1 }),
      fileChangeRow({ id: "two", path: "changed.ts", seq: 2 }),
      {
        ...conversationRow({
          id: "note",
          role: "assistant",
          text: "Checking the build",
          seq: 3,
        }),
        phase: "commentary" as const,
      },
      commandRow({
        id: "tests",
        command: "pnpm test",
        seq: 4,
        output: " Tests  6 passed (6)",
        exitCode: 0,
      }),
      commandRow({
        id: "ask",
        command: "git push",
        seq: 5,
        status: "pending",
        approvalStatus: "waiting_for_approval",
      }),
      commandRow({
        id: "live",
        command: "echo running",
        seq: 6,
        status: "pending",
        output: "output",
      }),
    ];

    render(
      activeRows([
        turnRow({ status: "pending", durationMs: null, children: steps }),
      ]),
    );
    expect(await screen.findByText("Checking the build")).toBeTruthy();
    expect(screen.getByText("needs approval")).toBeTruthy();
    const header = screen.getByRole("button", { name: /Working/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("echo one")).toBeNull();
    fireEvent.click(header);
    expect(await screen.findByText("6 passed")).toBeTruthy();
    expect(screen.getByText("echo one")).toBeTruthy();
  });

  it("switches the same running chat between Detailed and Minimalist", () => {
    const rows = [
      commandRow({
        id: "lint",
        command: "pnpm lint",
        status: "pending",
        seq: 1,
      }),
      commandRow({
        id: "test",
        command: "pnpm test",
        status: "pending",
        seq: 2,
      }),
    ];

    const { container } = render(activeRows(rows));

    const switchMode = (mode: string) => {
      const key = "omnyo.interfaceDetail";
      localStorage.setItem(key, mode);
      fireEvent(
        window,
        new StorageEvent("storage", {
          storageArea: localStorage,
          key,
          newValue: mode,
        }),
      );
    };

    const steps = () =>
      container.querySelectorAll('[data-timeline-row-kind="work"]');

    expect(steps()).toHaveLength(2);
    switchMode("minimalist");
    expect(steps()).toHaveLength(0);
    expect(
      screen
        .getByRole("button", { name: /Working/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    switchMode("detailed");
    expect(steps()).toHaveLength(2);
  });

  it("leaves a lone failed command closed in Minimalist", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    render(
      activeRows([
        commandRow({ command: "pnpm test", status: "error", exitCode: 1 }),
      ]),
    );
    const header = screen.getByRole("button", { name: /pnpm test/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(header.textContent).toContain("exit 1");
  });

  it.each([
    ["detailed", { liveSteps: false, stepGroups: false }],
    ["minimalist", { liveSteps: true }],
    ["minimalist", { stepGroups: true }],
  ] as const)("respects the %s preset with overrides %j", (mode, options) => {
    localStorage.setItem("omnyo.interfaceDetail", mode);
    localStorage.setItem("omnyo.interfaceOptions", JSON.stringify(options));

    const { container } = render(
      activeRows([
        commandRow({ command: "pnpm lint", status: "pending", seq: 1 }),
        toolRow({ status: "pending", seq: 2 }),
      ]),
    );

    expect(
      container.querySelectorAll('[data-timeline-row-kind="work"]'),
    ).toHaveLength(2);
  });

  it.each([
    ["finished", { status: "completed" }, "success"],
    ["stopped", { status: "interrupted" }, "neutral"],
    ["refused", { status: "completed", approvalStatus: "denied" }, "neutral"],
    [
      "waiting for approval",
      { status: "pending", approvalStatus: "waiting_for_approval" },
      "warning",
    ],
  ] as const)("marks a %s step for what it is", (_, outcome, tone) => {
    const { container } = renderRows([
      commandRow({ id: "step", command: "git push", ...outcome }),
    ]);

    expect(
      container
        .querySelector("[data-agy-dot] [data-tone]")
        ?.getAttribute("data-tone"),
    ).toBe(tone);
  });

  it("shows a command's duration, plain test result and no chip or activity border", () => {
    const { container } = renderRows([
      commandRow({
        id: "tests",
        command: "pnpm test",
        output: " Tests  6 passed (6)",
        exitCode: 0,
        durationMs: 450,
      }),
    ]);

    const row = container.querySelector('[data-timeline-row-id="tests"]');
    const result = row?.querySelector("[data-timeline-work-result]");

    expect(result?.textContent).toBe("6 passed");
    expect(result?.className).not.toMatch(/(?:^| )(?:border|bg-)/u);
    expect(row?.querySelector("[data-timeline-row-figure]")?.textContent).toBe(
      "0.5s",
    );
    expect(row?.querySelector(".border-l-2")).toBeNull();
    expect(screen.getByText("pnpm test").className).toContain("font-mono");
  });

  it("keeps a failed command open until the owner collapses it", () => {
    const { container } = renderRows([
      commandRow({
        id: "broken",
        command: "pnpm build",
        output: "boom",
        status: "error",
        exitCode: 2,
      }),
    ]);

    const header = container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-id="broken"] button[aria-expanded]',
    );

    if (header === null) throw new Error("expected the command header");
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(header.textContent).toContain("exit 2");

    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
  });

  it("runs a rail through consecutive work rows and stops at the reply", async () => {
    const { container } = renderRows([
      commandRow({ id: "one", command: "echo one", sourceSeqStart: 1 }),
      fileChangeRow({ id: "two", sourceSeqStart: 2 }),
      commandRow({ id: "three", command: "echo three", sourceSeqStart: 3 }),
      conversationRow({
        id: "reply",
        role: "assistant",
        text: "Done",
        sourceSeqStart: 4,
      }),
    ]);

    const summary = container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-kind$="summary"] button[aria-expanded]',
    );

    if (summary === null) throw new Error("expected the work summary");
    fireEvent.click(summary);

    const rail = (id: string) =>
      container
        .querySelector(`[data-timeline-row-id="${id}"]`)
        ?.getAttribute("data-timeline-rail") ?? null;

    await waitFor(() => expect(rail("one")).toBe("first"));
    expect([rail("two"), rail("three"), rail("reply")]).toEqual([
      "middle",
      "last",
      null,
    ]);
  });
});

describe("live work details", () => {
  it.each([
    commandRow({
      id: "live-work",
      command: "pnpm test",
      status: "pending",
      output: "First streaming result",
      sourceSeqStart: 2,
    }),
    toolRow({
      id: "live-work",
      toolName: "test_runner",
      status: "pending",
      output: "First streaming result",
      sourceSeqStart: 2,
    }),
  ])(
    "shows live $workKind output and folds it before the turn finishes",
    async (liveRow) => {
      const previousWork = commandRow({
        id: "previous-work",
        command: "pnpm lint",
        sourceSeqStart: 1,
      });

      const rows = [previousWork, liveRow];

      const view = renderRows(rows, "active");

      await waitFor(() =>
        expect(screen.getByText("First streaming result")).toBeTruthy(),
      );

      const reply = conversationRow({
        id: "draft-answer",
        role: "assistant",
        text: "Here is the result",
        sourceSeqStart: 3,
      });

      if (reply.role !== "assistant")
        throw new Error("Expected an assistant reply");

      const completedRows: TimelineRow[] = [
        previousWork,
        { ...liveRow, status: "completed", output: "Final tool result" },
      ];

      view.rerender(rowsView(completedRows, "active"));
      expect(
        view.container.querySelector(
          '[data-timeline-row-id="live-work"] button[aria-expanded="true"]',
        ),
      ).toBeNull();

      view.rerender(
        rowsView(
          [
            ...completedRows,
            {
              ...reply,
              status: "streaming",
            },
          ],
          "active",
        ),
      );
      expect(
        view.container.querySelector('[data-timeline-row-id="draft-answer"]')
          ?.textContent,
      ).toContain("Here is the result");

      const summary = view.container.querySelector(
        '[data-timeline-row-kind$="summary"] button[aria-expanded]',
      );

      if (!summary) throw new Error("Expected an expandable work summary");
      expect(summary.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(summary);
      expect(summary.getAttribute("aria-expanded")).toBe("true");

      view.rerender(
        rowsView([
          turnRow({ id: "finished-work", children: rows, status: "completed" }),
          conversationRow({
            id: "final-answer",
            role: "assistant",
            text: "The final answer",
            sourceSeqStart: 5,
          }),
        ]),
      );
      expect(
        screen
          .getByRole("button", { name: /^Worked/u })
          .getAttribute("aria-expanded"),
      ).toBe("false");
      expect(screen.queryByText("Final tool result")).toBeNull();
      expect(screen.getByText("The final answer")).toBeTruthy();
    },
  );
});

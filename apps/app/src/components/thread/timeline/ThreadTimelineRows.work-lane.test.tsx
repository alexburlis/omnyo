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
  toolRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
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
    "keeps Minimalist failures behind counts (closed step %s)",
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

      const summary = screen.getByRole("button", { name: /2 commands/ });
      expect(summary.textContent).toContain("1 failed");
      expect(summary.textContent).not.toContain("pnpm build");
      expect(summary.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(summary);

      const command = container.querySelector<HTMLButtonElement>(
        '[data-timeline-row-id="bad"] button[aria-expanded]',
      );

      expect(command?.getAttribute("aria-expanded")).toBe("false");
      expect(command?.textContent).toContain("exit 2");
      fireEvent.click(command!);
      expect(command?.getAttribute("aria-expanded")).toBe("true");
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

describe("timeline ledger rows", () => {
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

  it("shows only the latest running action across failures and other pending work in Minimalist", async () => {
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

    const header = screen.getByRole("button", { name: /Running pnpm test/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(header.textContent).not.toContain("2 failed");
    expect(header.textContent).toContain("+1 more");
    expect(container.querySelectorAll("[data-timeline-row-id]")).toHaveLength(
      2,
    );
    expect(
      container.querySelector('[data-timeline-row-glyph="failed"]'),
    ).toBeNull();
    expect(screen.queryByText("Running suite")).toBeNull();
    expect(screen.queryByText("build failed")).toBeNull();

    const settledHeader = screen.getByRole("button", {
      name: /Ran 2 commands/i,
    });

    expect(settledHeader.textContent).not.toContain("failed");

    rerender(
      activeRows(
        rows.map((row) =>
          row === latest
            ? { ...latest, status: "completed", exitCode: 0 }
            : row,
        ),
      ),
    );
    expect(
      screen.getByRole("button", { name: /Running pnpm lint/ }),
    ).toBeTruthy();
    expect(settledHeader.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(settledHeader);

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
      container.querySelector('[data-timeline-row-glyph="failed"]'),
    ).toBeNull();
    expect(
      container.querySelector("[data-timeline-work-summary-note]"),
    ).toBeNull();
    expect(
      container
        .querySelector("[data-agy-dot] [data-tone]")
        ?.getAttribute("data-tone"),
    ).toBe("success");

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
      conversationRow({
        id: "note",
        role: "assistant",
        text: "Checking the build",
        seq: 3,
      }),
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
    expect(await screen.findByText("· Checking the build")).toBeTruthy();
    expect(screen.queryByText("Working")).toBeNull();
    expect(screen.getByText("needs approval")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show raw" }));
    expect(await screen.findByText("Checking the build")).toBeTruthy();
    const header = screen.getByRole("button", { name: /Running echo running/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("echo one")).toBeNull();
    expect(screen.queryByText("6 passed")).toBeNull();

    const milestone = screen.getByRole("button", {
      name: /Ran 2 commands, edited 1 file/i,
    });

    expect(milestone.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(milestone);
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
        .getByRole("button", { name: /Running pnpm test/ })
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

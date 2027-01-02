// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { TimelineRow } from "@omnyo/server-contract";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import {
  conversationRow,
  systemRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

function timeline(rows: TimelineRow[], running = false) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ThreadTimelineRows
            timelineRows={rows}
            threadRuntimeDisplayStatus={running ? "active" : "idle"}
            workspaceRootPath={undefined}
          />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderRow(row: TimelineRow) {
  return render(timeline([row]));
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function measureSummary(height: number) {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("line-clamp-2") ? height : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("line-clamp-2") ? 40 : 0;
    },
  );
}

describe("chat recovery", () => {
  const failure = systemRow({
    id: "failure",
    turnId: "attempt",
    seq: 10,
    systemKind: "error",
    status: "error",
    title: "Connection failed",
    detail: "Bad gateway",
    errorCode: "provider_timeout",
  });

  const answer = conversationRow({
    id: "answer",
    seq: 20,
    turnId: "retry",
    text: "Back online",
    phase: "final_answer",
  });

  assert(answer.role === "assistant");

  const reply = { ...answer, status: "completed" as const };

  it("collapses only after the retry answers and keeps the original diagnostics accessible", async () => {
    const view = render(timeline([failure]));
    const header = screen.getByRole("button", { name: /Connection failed/ });
    expect(header.getAttribute("aria-expanded")).toBe("true");

    view.rerender(timeline([failure, { ...reply, status: "streaming" }], true));
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("Recovered")).toBeNull();

    view.rerender(timeline([failure, reply]));
    expect(screen.getByRole("button", { name: /Recovered/ })).toBe(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(header.querySelector(".text-destructive-text")).toBeNull();
    fireEvent.click(header);
    expect(await screen.findByText("Connection failed")).toBeTruthy();
    expect(screen.getByText("provider_timeout")).toBeTruthy();
    expect(screen.getByText("Bad gateway")).toBeTruthy();
  });

  it("distinguishes a recovered title-only error from a new failure on reload", () => {
    render(
      timeline([
        { ...failure, detail: null },
        reply,
        {
          ...failure,
          id: "latest",
          turnId: "new",
          sourceSeqStart: 30,
          sourceSeqEnd: 30,
          title: "New failure",
        },
      ]),
    );
    const old = screen.getByRole("button", { name: /Recovered/ });
    expect(old.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen
        .getByRole("button", { name: /New failure/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    fireEvent.click(old);
    expect(screen.getByText("Connection failed")).toBeTruthy();
  });

  it("does not mistake commentary, other chats or a failed retry for recovery", () => {
    render(
      timeline([
        failure,
        { ...reply, id: "progress", turnId: "progress", phase: "commentary" },
        { ...reply, id: "child", turnId: "other", threadId: "other" },
        reply,
        {
          ...failure,
          id: "retry-failed",
          title: "Retry failed",
          turnId: "retry",
          sourceSeqStart: 21,
          sourceSeqEnd: 21,
        },
      ]),
    );
    expect(screen.queryByText("Recovered")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /Connection failed/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("clears the failed appearance of the matching folded turn", () => {
    render(
      timeline([
        turnRow({
          id: "failed-turn",
          turnId: "attempt",
          seq: 5,
          sourceSeqEnd: 11,
          status: "error",
          children: [],
        }),
        failure,
        reply,
      ]),
    );
    expect(screen.queryByText(/ended with an error/)).toBeNull();
    expect(
      document.querySelector('[data-turn-outcome="recovered"]'),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /^Recovered/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

const summary =
  "This session was recorded with model `gpt-6-astra` but is resuming with `gpt-5.6-luna`. Consider switching back to `gpt-6-astra` as it may affect Codex performance.";

function preview() {
  const title = screen.getByTitle((title) => title.startsWith(summary));
  expect(title.classList.contains("whitespace-pre-wrap")).toBe(true);

  return title.parentElement;
}

describe("system summary overflow", () => {
  it("links a thread title through the target thread's project", () => {
    const targetThread = makeThreadListEntry({
      id: "thr_target",
      projectId: "proj_target",
      title: "Target thread",
      titleFallback: "Target thread",
    });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={new Map()}
            projectNamesById={new Map()}
            threadById={new Map([[targetThread.id, targetThread]])}
          >
            <ThreadTimelineRows
              projectId="proj_current"
              timelineRows={[
                systemRow({
                  threadId: "thr_current",
                  title: "Worker assigned to Target thread",
                  detail: null,
                  operationKind: "parent-change",
                  parentChange: {
                    action: "assign",
                    previousParentThreadId: null,
                    previousParentThreadTitle: null,
                    nextParentThreadId: targetThread.id,
                    nextParentThreadTitle: targetThread.title,
                  },
                }),
              ]}
              threadRuntimeDisplayStatus="idle"
              workspaceRootPath={undefined}
            />
          </ThreadTitleMentionResourcesProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      screen.getByRole("link", { name: "Target thread" }).getAttribute("href"),
    ).toBe("/projects/proj_target/threads/thr_target");
  });

  it.each([20, 40])(
    "shows a fitting %ipx summary without a toggle",
    (height) => {
      measureSummary(height);
      renderRow(
        systemRow({ operationKind: "warning", title: summary, detail: null }),
      );
      expect(preview()?.classList.contains("line-clamp-2")).toBe(true);
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it.each([
    systemRow({ operationKind: "warning", title: summary, detail: null }),
    systemRow({ operationKind: "deprecation", title: summary, detail: "   " }),
    systemRow({
      systemKind: "error",
      title: summary,
      status: "error",
      detail: null,
    }),
    systemRow({ systemKind: "reconnect", title: summary, detail: null }),
    systemRow({ systemKind: "debug", title: summary, detail: null }),
  ])("expands an overflowing $systemKind / $operationKind summary", (row) => {
    measureSummary(60);
    renderRow(row);
    expect(preview()?.classList.contains("line-clamp-2")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(preview()?.classList.contains("line-clamp-2")).toBe(false);
    expect(
      screen
        .getByRole("button", { name: "Show less" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(preview()?.classList.contains("line-clamp-2")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Show more" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("auto-expands terminal error diagnostics while keeping them collapsible", () => {
    vi.useFakeTimers();
    const detail = "Error: connection failed\n    at reconnect (client.ts:42)";
    renderRow(
      systemRow({
        systemKind: "error",
        title: "Provider error",
        status: "error",
        detail,
      }),
    );
    const disclosure = screen.getByRole("button", { name: /Provider error/ });
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/at reconnect/).textContent).toContain(detail);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    fireEvent.click(disclosure);

    expect(disclosure.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      vi.advanceTimersByTime(MOTION_DURATION_MS.base);
    });
    expect(screen.queryByText(/at reconnect/)).toBeNull();

    fireEvent.click(disclosure);

    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/at reconnect/).textContent).toContain(detail);
  });

  it("keeps a current failure when only queued input, the same turn or another chat follows it", () => {
    const failure = systemRow({
      id: "interrupted",
      turnId: "stopped",
      seq: 10,
      systemKind: "error",
      status: "error",
      title: "Host disconnected",
      errorCode: "host_connection_lost",
      detail: "Please retry the thread to continue.",
    });

    render(
      timeline([
        failure,
        conversationRow({
          id: "late",
          turnId: "stopped",
          seq: 11,
          phase: "commentary",
          text: "Late text.",
        }),
        conversationRow({
          id: "elsewhere",
          turnId: "another",
          threadId: "other",
          seq: 12,
          phase: "commentary",
          text: "Elsewhere.",
        }),
        conversationRow({
          id: "queued",
          role: "user",
          turnId: null,
          seq: 13,
          text: "Queued",
          turnRequest: {
            clientRequestId: "request",
            kind: "message",
            status: "pending",
            isGrouped: false,
          },
        }),
      ]),
    );
    expect(screen.getByText(/Please retry/)).toBeTruthy();
    expect(screen.queryByText("Recovered")).toBeNull();
  });

  it("retires the old host instruction on resumed work but keeps a new failure actionable", () => {
    const failure = systemRow({
      id: "disconnect",
      systemKind: "error",
      status: "error",
      errorCode: "host_daemon_restarted",
      title: "Host restarted",
      detail: "Please retry the thread to continue.",
      seq: 1,
      turnId: "before",
    });

    const resume = conversationRow({
      id: "progress",
      phase: "commentary",
      text: "Running tests.",
      turnId: "after",
      seq: 3,
    });

    const view = render(timeline([failure]));
    expect(screen.getByText(/Please retry/)).toBeTruthy();
    view.rerender(timeline([failure], true));
    expect(screen.queryByText(/Please retry/)).toBeNull();
    view.rerender(timeline([failure, resume], true));
    expect(screen.queryByText(/Please retry/)).toBeNull();
    expect(screen.getByText("Recovered")).toBeTruthy();
    view.rerender(
      timeline([
        failure,
        resume,
        {
          ...failure,
          id: "new-failure",
          turnId: "after",
          title: "Second restart",
          sourceSeqStart: 4,
          sourceSeqEnd: 4,
        },
      ]),
    );
    expect(screen.getByText("Recovered")).toBeTruthy();
    expect(screen.getByText(/Please retry/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /Second restart/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("renders errorCode badges on static and expandable system error rows", () => {
    renderRow(
      systemRow({
        id: "err-static",
        systemKind: "error",
        title: "Host daemon restarted",
        status: "error",
        detail: null,
        errorCode: "host_daemon_restarted",
      }),
    );

    expect(screen.getByText("host_daemon_restarted").tagName).toBe("CODE");

    cleanup();

    renderRow(
      systemRow({
        id: "err-detail",
        systemKind: "error",
        title: "Upstream request timed out",
        status: "error",
        detail: "Timeout after 30s",
        errorCode: "provider_timeout",
      }),
    );

    const disclosure = screen.getByRole("button", {
      name: /Upstream request timed out/,
    });

    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("provider_timeout").tagName).toBe("CODE");
    expect(screen.getByText("Timeout after 30s")).toBeTruthy();
  });

  it("wraps long monospace error detail inside its card and tightens it in narrow panes", () => {
    renderRow(
      systemRow({
        id: "err-long",
        systemKind: "error",
        title: "Rate limited",
        status: "error",
        detail:
          "429 https://api.example.com/v1/messages?request_id=req_0123456789abcdefghijklmnopqrstuvwxyz",
        errorCode: "rate_limit_exceeded_for_this_organization_and_model",
      }),
    );

    const detail = screen.getByText(/request_id=req_/);
    expect(detail.tagName).toBe("PRE");
    expect(detail.classList.contains("wrap-anywhere")).toBe(true);
    expect(detail.classList.contains("break-words")).toBe(false);

    for (const token of [
      "@max-[34rem]/page:px-3",
      "@max-[34rem]/page:py-2",
      "@max-[34rem]/page:text-2xs",
      "@max-[34rem]/page:leading-4",
    ]) {
      expect(detail.classList.contains(token)).toBe(true);
    }

    const code = screen.getByText(
      "rate_limit_exceeded_for_this_organization_and_model",
    );

    expect(code.classList.contains("min-w-0")).toBe(true);
    expect(code.classList.contains("wrap-anywhere")).toBe(true);
  });
});

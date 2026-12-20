// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { TimelineRow } from "@omnyo/server-contract";
import {
  commandRow,
  conversationRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

const ENTRANCE_CLASS = "slide-in-from-bottom-1";

const historyRows: TimelineRow[] = [
  conversationRow({
    id: "user_history",
    role: "user",
    text: "Earlier question.",
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    threadId: "thr_main",
  }),
  conversationRow({
    id: "assistant_history",
    role: "assistant",
    text: "Earlier answer.",
    sourceSeqStart: 2,
    sourceSeqEnd: 2,
    threadId: "thr_main",
  }),
];

function sentRow(
  id: string,
  status: "pending" | "accepted",
  submissionId?: string,
): TimelineRow {
  return conversationRow({
    id,
    role: "user",
    text: "New question.",
    sourceSeqStart: 3,
    sourceSeqEnd: 3,
    threadId: "thr_main",
    turnRequest: {
      ...(submissionId ? { submissionId } : {}),
      clientRequestId: submissionId && status === "pending" ? null : "req_sent",
      isGrouped: false,
      kind: "message",
      status,
    },
  });
}

const LIVE_ENTRANCE_CLASS = "fade-in-0";

function timeline(
  queryClient: QueryClient,
  rows: TimelineRow[],
  status: "idle" | "active" = "idle",
) {
  return (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={rows}
            threadRuntimeDisplayStatus={status}
            workspaceRootPath={undefined}
          />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function rowWrapper(container: HTMLElement, id: string): Element | null {
  return container.querySelector(`[data-timeline-row-id="${id}"]`);
}

afterEach(() => {
  cleanup();
});

describe("ThreadTimelineRows sent message arrival", () => {
  it.each([
    { identity: "request ID", submissionId: undefined },
    {
      identity: "outbox submission ID",
      submissionId: "sub_0123456789abcdef0123456789abcdef",
    },
  ])(
    "animates a send only once across confirmation by $identity",
    ({ submissionId }) => {
      const queryClient = new QueryClient();
      const view = render(timeline(queryClient, historyRows));

      expect(
        rowWrapper(view.container, "user_history")?.classList.contains(
          ENTRANCE_CLASS,
        ),
      ).toBe(false);

      view.rerender(
        timeline(queryClient, [
          ...historyRows,
          sentRow("optimistic-user-1", "pending", submissionId),
        ]),
      );

      expect(
        rowWrapper(view.container, "optimistic-user-1")?.classList.contains(
          ENTRANCE_CLASS,
        ),
      ).toBe(true);

      view.rerender(
        timeline(queryClient, [
          ...historyRows,
          sentRow("user_confirmed", "accepted", submissionId),
        ]),
      );

      const confirmed = rowWrapper(view.container, "user_confirmed");
      expect(confirmed).not.toBeNull();
      expect(confirmed?.classList.contains(ENTRANCE_CLASS)).toBe(false);
    },
  );

  it("keeps outgoing text visible during the desktop slide", () => {
    const queryClient = new QueryClient();
    const view = render(timeline(queryClient, historyRows));

    view.rerender(
      timeline(queryClient, [...historyRows, sentRow("pending", "pending")]),
    );

    const classes = rowWrapper(view.container, "pending")?.classList;
    expect(classes?.contains(ENTRANCE_CLASS)).toBe(true);
    expect(classes?.contains("fade-in-0")).toBe(false);
    expect(classes?.contains("max-md:fade-in-0")).toBe(true);
  });

  it("does not animate older user rows prepended by history loading", () => {
    const queryClient = new QueryClient();
    const view = render(timeline(queryClient, historyRows));

    view.rerender(
      timeline(queryClient, [
        conversationRow({
          id: "user_older",
          role: "user",
          text: "Oldest question.",
          sourceSeqStart: 0,
          sourceSeqEnd: 0,
          threadId: "thr_main",
        }),
        ...historyRows,
      ]),
    );

    expect(
      rowWrapper(view.container, "user_older")?.classList.contains(
        ENTRANCE_CLASS,
      ),
    ).toBe(false);
  });

  it("fades work in place and still fades the answer delivered with completion", () => {
    const client = new QueryClient();
    const view = render(timeline(client, historyRows, "active"));

    const work = commandRow({
      id: "work",
      command: "ls",
      sourceSeqStart: 3,
      sourceSeqEnd: 3,
      threadId: "thr_main",
    });

    view.rerender(timeline(client, [...historyRows, work], "active"));
    const classes = rowWrapper(view.container, work.id)?.classList;
    expect(classes?.contains(LIVE_ENTRANCE_CLASS)).toBe(true);
    expect(classes?.contains(ENTRANCE_CLASS)).toBe(false);
    expect(classes?.contains("motion-reduce:animate-none")).toBe(true);

    const answer = conversationRow({
      id: "answer",
      role: "assistant",
      text: "Done.",
      sourceSeqStart: 4,
      sourceSeqEnd: 4,
      threadId: "thr_main",
    });

    view.rerender(timeline(client, [...historyRows, work, answer], "idle"));
    expect(
      rowWrapper(view.container, answer.id)?.classList.contains(
        LIVE_ENTRANCE_CLASS,
      ),
    ).toBe(true);
    expect(
      rowWrapper(view.container, "assistant_history")?.classList.contains(
        LIVE_ENTRANCE_CLASS,
      ),
    ).toBe(false);
  });

  it("keeps prepended work still and skips older events re-keyed after a stream", () => {
    const client = new QueryClient();
    const view = render(timeline(client, historyRows, "active"));

    const older = commandRow({
      id: "older",
      command: "ls",
      seq: 0,
      threadId: "thr_main",
    });

    view.rerender(timeline(client, [older, ...historyRows], "active"));
    expect(
      rowWrapper(view.container, older.id)?.classList.contains(
        LIVE_ENTRANCE_CLASS,
      ),
    ).toBe(false);

    const growing = conversationRow({
      id: "assistant_history",
      role: "assistant",
      text: "More text",
      sourceSeqStart: 2,
      sourceSeqEnd: 5,
      threadId: "thr_main",
    });

    view.rerender(
      timeline(client, [older, historyRows[0]!, growing], "active"),
    );

    const rekeyed = conversationRow({
      id: "same_answer",
      role: "assistant",
      text: "More text",
      seq: 5,
      threadId: "thr_main",
    });

    view.rerender(
      timeline(client, [older, historyRows[0]!, rekeyed], "active"),
    );
    expect(
      rowWrapper(view.container, rekeyed.id)?.classList.contains(
        LIVE_ENTRANCE_CLASS,
      ),
    ).toBe(false);
  });

  it("fades new live rows without replaying a re-keyed row", () => {
    const queryClient = new QueryClient();

    const work = commandRow({
      id: "cmd_first",
      command: "ls",
      sourceSeqStart: 3,
      sourceSeqEnd: 3,
      threadId: "thr_main",
    });

    const reply = (id: string) =>
      conversationRow({
        id,
        role: "assistant",
        text: "Here is what I found.",
        sourceSeqStart: 4,
        sourceSeqEnd: 4,
        threadId: "thr_main",
      });

    const view = render(
      timeline(queryClient, [...historyRows, work], "active"),
    );

    view.rerender(
      timeline(
        queryClient,
        [...historyRows, work, reply("reply_live")],
        "active",
      ),
    );

    expect(
      rowWrapper(view.container, "reply_live")?.classList.contains(
        LIVE_ENTRANCE_CLASS,
      ),
    ).toBe(true);

    view.rerender(
      timeline(
        queryClient,
        [...historyRows, work, reply("reply_final")],
        "active",
      ),
    );

    expect(
      rowWrapper(view.container, "reply_final")?.classList.contains(
        LIVE_ENTRANCE_CLASS,
      ),
    ).toBe(false);
  });
});

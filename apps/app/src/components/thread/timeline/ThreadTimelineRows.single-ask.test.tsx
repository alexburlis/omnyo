// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { PendingInteraction } from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  nonblockingPluginInteraction,
  pendingInteraction,
  commandApprovalInteraction,
} from "@/test/fixtures/pending-interactions";
import {
  commandRow,
  delegationRow,
  fileChangeRow,
  questionRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadPendingInteractionBanners } from "../pending-interactions/ThreadPendingInteractionBanner";
import { ThreadProviderContext } from "../thread-provider-context";
import { TimelineReasoningExpansionProvider } from "./TimelineReasoningExpansion";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { hideBannerPendingTimelineRows } from "./single-ask";

vi.mock("@/hooks/mutations/thread-interaction-mutations", () => ({
  useResolveThreadPendingInteraction: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    error: null,
  }),
  useCancelThreadPendingInteraction: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", async (original) => ({
  ...(await original<
    typeof import("@/hooks/mutations/thread-runtime-mutations")
  >()),
  useStopThread: () => ({
    mutateAsync: vi.fn(),
    mutate: vi.fn(),
    isPending: false,
  }),
}));

afterEach(cleanup);

function timeline(
  rows: TimelineRow[],
  displayed?: readonly PendingInteraction[],
) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ThreadProviderContext.Provider
            value={{ providerId: "echo-agent", pluginId: "echo-provider" }}
          >
            <TimelineReasoningExpansionProvider>
              <ThreadTimelineRows
                threadId="thr_main"
                threadRuntimeDisplayStatus="idle"
                workspaceRootPath={undefined}
                timelineRows={rows}
                displayedPendingInteractions={displayed}
              />
              {displayed ? (
                <ThreadPendingInteractionBanners
                  threadId="thr_main"
                  interactions={displayed}
                />
              ) : null}
            </TimelineReasoningExpansionProvider>
          </ThreadProviderContext.Provider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const ask = questionRow({
  id: "question-row",
  threadId: "thr_main",
  interactionId: "ask-one",
});

const command = commandRow({
  id: "command-row",
  threadId: "thr_main",
  callId: "command-call",
  command: "echo hello",
  status: "pending",
  approvalStatus: "waiting_for_approval",
});

describe("the pinned ask appears once", () => {
  it.each(["pending", "resolving"] as const)(
    "shows a %s question only in its banner, then restores the answered timeline record",
    (status) => {
      const interaction = pendingInteraction({ status });
      const { container, rerender } = render(timeline([ask], [interaction]));
      expect(
        container.querySelector('[data-timeline-row-id="question-row"]'),
      ).toBeNull();

      const prompt = screen
        .getAllByText("Which path should I take?")
        .filter((element) => !element.closest(".hidden,.sr-only"));

      expect(prompt).toHaveLength(1);
      expect(screen.getByTestId("user-question-banner")).toBeTruthy();
      rerender(
        timeline([
          questionRow({
            ...ask,
            lifecycle: "answered",
            status: "completed",
            answers: {
              path: { selected: [], freeText: "Take the simple path" },
            },
          }),
        ]),
      );
      expect(
        container.querySelector('[data-timeline-row-id="question-row"]'),
      ).not.toBeNull();
      expect(screen.queryByTestId("user-question-banner")).toBeNull();
    },
  );

  it("hides only the command matching a displayed approval and keeps waiting diffs", () => {
    const unmatched = commandRow({
      id: "other-command",
      threadId: "thr_main",
      callId: "other-call",
      command: "echo other",
      status: "pending",
      approvalStatus: "waiting_for_approval",
    });

    const file = fileChangeRow({
      id: "file-row",
      threadId: "thr_main",
      path: "src/example.ts",
      approvalStatus: "waiting_for_approval",
      status: "pending",
      diffStats: { added: 3, removed: 1 },
    });

    const { container, rerender } = render(
      timeline([command, unmatched, file], [commandApprovalInteraction()]),
    );

    expect(
      container.querySelector('[data-timeline-row-id="command-row"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-timeline-row-id="other-command"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-timeline-row-id="file-row"]'),
    ).not.toBeNull();
    expect(screen.getByTestId("approval-banner")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    rerender(
      timeline([
        commandRow({
          ...command,
          status: "completed",
          approvalStatus: null,
        }),
        file,
      ]),
    );
    expect(
      container.querySelector('[data-timeline-row-id="command-row"]'),
    ).not.toBeNull();
    expect(screen.queryByTestId("approval-banner")).toBeNull();
  });

  it("preserves pending rows when a surface has no displayed banner", () => {
    const { container } = render(timeline([ask, command]));
    expect(
      container.querySelector('[data-timeline-row-id="question-row"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-timeline-row-id="command-row"]'),
    ).not.toBeNull();
  });

  it("does not hide resolved records or nonblocking requests during query transitions", () => {
    const rows = [ask, command];
    expect(
      hideBannerPendingTimelineRows(rows, [
        pendingInteraction({ status: "resolved" }),
        commandApprovalInteraction(),
      ]),
    ).toEqual([ask]);
    expect(
      hideBannerPendingTimelineRows(rows, [nonblockingPluginInteraction()]),
    ).toBe(rows);

    const completed = questionRow({
      ...ask,
      lifecycle: "answered",
      status: "completed",
    });

    expect(
      hideBannerPendingTimelineRows([completed], [pendingInteraction()]),
    ).toEqual([completed]);
  });

  it("removes an empty waiting turn without hiding another thread's same interaction id", () => {
    const nested = turnRow({
      id: "waiting-turn",
      status: "pending",
      children: [ask],
    });

    const { container } = render(timeline([nested], [pendingInteraction()]));
    expect(
      container.querySelector('[data-timeline-row-id="waiting-turn"]'),
    ).toBeNull();
    const childAsk = questionRow({ ...ask, threadId: "thr_child" });

    const delegation = delegationRow({
      id: "child-work",
      childRows: [ask, childAsk],
    });

    expect(
      hideBannerPendingTimelineRows([delegation], [pendingInteraction()]),
    ).toEqual([{ ...delegation, childRows: [childAsk] }]);
  });
});

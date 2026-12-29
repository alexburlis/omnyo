// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { ActiveThinking, ThreadTimelinePendingTodos } from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import {
  commandRow,
  conversationRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineSurface } from "./ThreadTimelineSurface";

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.interfaceDetail");
  localStorage.removeItem("omnyo.interfaceOptions");
  vi.useRealTimers();
});

function renderSurface({
  timelineRows,
  activeThinking = null,
  pendingTodos = null,
  showOngoingIndicator = true,
  ongoingIndicatorPlacement = "composer",
}: {
  timelineRows: TimelineRow[];
  activeThinking?: ActiveThinking | null;
  pendingTodos?: ThreadTimelinePendingTodos | null;
  showOngoingIndicator?: boolean;
  ongoingIndicatorPlacement?: "timeline" | "composer";
}) {
  return render(
    <Provider>
      <TooltipProvider>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <ThreadTimelineSurface
              activeThinking={activeThinking}
              contextBoundarySeq={null}
              isThreadTimelinePending={false}
              timelineError={false}
              showOngoingIndicator={showOngoingIndicator}
              ongoingIndicatorPlacement={ongoingIndicatorPlacement}
              pendingTodos={pendingTodos}
              timelineRows={timelineRows}
              threadId="thr_live"
              threadRuntimeDisplayStatus={
                showOngoingIndicator ? "active" : "idle"
              }
              workspaceRootPath={undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </TooltipProvider>
    </Provider>,
  );
}

describe("TimelineLiveProgressRow in ThreadTimelineSurface", () => {
  it("defers live thinking with details to the composer strip when placed in the composer", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    vi.useFakeTimers({
      now: 100_000,
      toFake: ["Date", "setInterval", "clearInterval"],
    });

    renderSurface({
      timelineRows: [
        commandRow({
          id: "c1",
          command: "rg -n foo src/",
          status: "completed",
          exitCode: 1,
          seq: 1,
        }),
      ],
      activeThinking: {
        id: "think-1",
        text: "Checking lock scope across daemon paths\nMore detail",
        startedAt: 86_000,
        updatedAt: 100_000,
      },
    });

    expect(screen.queryByTestId("timeline-live-progress")).toBeNull();
  });

  it("hides the inline live row while a tool call or streaming reply is active", () => {
    const reply = conversationRow({
      id: "reply-1",
      role: "assistant",
      text: "Streaming reply",
    });

    if (reply.role !== "assistant") {
      throw new Error("Expected an assistant reply");
    }

    const { rerender } = renderSurface({
      timelineRows: [
        commandRow({ id: "c-live", command: "pnpm test", status: "pending" }),
      ],
      activeThinking: {
        id: "think-1",
        text: "Thinking",
        startedAt: 1_000,
        updatedAt: 2_000,
      },
    });

    expect(screen.queryByTestId("timeline-live-progress")).toBeNull();

    rerender(
      <Provider>
        <TooltipProvider>
          <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter>
              <ThreadTimelineSurface
                activeThinking={null}
                contextBoundarySeq={null}
                isThreadTimelinePending={false}
                timelineError={false}
                showOngoingIndicator
                ongoingIndicatorPlacement="composer"
                timelineRows={[
                  {
                    ...reply,
                    status: "streaming",
                  },
                ]}
                threadId="thr_live"
                threadRuntimeDisplayStatus="active"
                workspaceRootPath={undefined}
              />
            </MemoryRouter>
          </QueryClientProvider>
        </TooltipProvider>
      </Provider>,
    );

    expect(screen.queryByTestId("timeline-live-progress")).toBeNull();
  });

  it("defers pending TODO steps to the composer strip and shows generic working between steps", () => {
    vi.useFakeTimers({
      now: 65_000,
      toFake: ["Date", "setInterval", "clearInterval"],
    });

    const { rerender } = renderSurface({
      timelineRows: [
        commandRow({
          id: "c1",
          command: "git status",
          status: "completed",
          startedAt: 60_000,
        }),
      ],
      pendingTodos: {
        sourceSeq: 3,
        updatedAt: 60_000,
        items: [
          { id: "t1", text: "Create worktree", status: "completed" },
          { id: "t2", text: "Patch timeline", status: "in_progress" },
          { id: "t3", text: "Run tests", status: "pending" },
        ],
      },
    });

    expect(screen.queryByTestId("timeline-live-progress")).toBeNull();

    rerender(
      <Provider>
        <TooltipProvider>
          <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter>
              <ThreadTimelineSurface
                activeThinking={null}
                contextBoundarySeq={null}
                isThreadTimelinePending={false}
                timelineError={false}
                showOngoingIndicator
                ongoingIndicatorPlacement="composer"
                pendingTodos={null}
                timelineRows={[
                  commandRow({
                    id: "c1",
                    command: "git status",
                    status: "completed",
                    startedAt: 62_000,
                  }),
                ]}
                threadId="thr_live"
                threadRuntimeDisplayStatus="active"
                workspaceRootPath={undefined}
              />
            </MemoryRouter>
          </QueryClientProvider>
        </TooltipProvider>
      </Provider>,
    );

    const genericRow = screen.getByTestId("timeline-live-progress");
    expect(genericRow.textContent).toContain("Working…");
    expect(genericRow.textContent).toContain("3s");
  });
});

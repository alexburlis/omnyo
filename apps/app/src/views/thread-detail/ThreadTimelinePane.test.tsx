// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "jotai";
import { ChatWidthSetting } from "@/components/settings/ChatWidthSetting";
import { afterEach, expect, it, vi } from "vitest";
import type { ThreadTimelineSurfaceProps } from "@/components/thread/timeline/ThreadTimelineSurface";

vi.mock("@/components/thread/timeline/ThreadTimelineSurface", () => ({
  ThreadTimelineSurface: (props: ThreadTimelineSurfaceProps) => (
    <div data-testid="timeline">
      <span data-testid="plugin-panel-opener">
        {props.onOpenPluginPanel === undefined ? "missing" : "available"}
      </span>
    </div>
  ),
}));

vi.mock("@/components/thread/toc/ThreadTableOfContents", () => ({
  ThreadTableOfContents: () => <nav aria-label="Conversation outline" />,
}));

const { ThreadTimelinePane } = await import("./ThreadTimelinePane");

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.chat.width");
});

function renderPane() {
  return render(
    <Provider>
      <QueryClientProvider client={new QueryClient()}>
        <ChatWidthSetting />
        <ThreadTimelinePane
          activeThinking={null}
          canSpawnChild={false}
          contextBoundarySeq={null}
          footer={<div>Chat composer</div>}
          hasOlderTimelineRows={false}
          isLoadingOlderTimelineRows={false}
          isStopping={false}
          isThreadTimelinePending={false}
          onLoadOlderRows={() => undefined}
          onOpenPluginPanel={() => true}
          projectId="proj_1"
          resolveMentionLink={() => null}
          showOngoingIndicator={false}
          stoppingAnchorAt={0}
          threadId="thr_1"
          threadRuntimeDisplayStatus="idle"
          timelineError={false}
          timelineRows={[]}
          unreadDividerAutoScroll={false}
          unreadDividerPlacement={null}
          workspaceRootPath={undefined}
        />
      </QueryClientProvider>
    </Provider>,
  );
}

it("forwards pane callbacks to the timeline and conversation outline", () => {
  renderPane();

  expect(screen.getByTestId("plugin-panel-opener").textContent).toBe(
    "available",
  );
  expect(
    screen.getByRole("navigation", { name: "Conversation outline" }),
  ).not.toBeNull();
});

it("applies chat width to the conversation and composer and remembers it on reopen", async () => {
  const view = renderPane();

  const transcript = () =>
    screen.getByTestId("timeline").closest("[data-page-content-column]");

  const composer = () => screen.getByText("Chat composer").parentElement;

  const expectWidth = (widthClass: string) => {
    expect(transcript()?.classList.contains(widthClass)).toBe(true);
    expect(composer()?.classList.contains(widthClass)).toBe(true);
  };

  expectWidth("max-w-[760px]");

  for (const [label, widthClass] of [
    ["Wide", "max-w-[1120px]"],
    ["Full width", "max-w-none"],
  ] as const) {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Chat width" }), {
      button: 0,
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: new RegExp(label) }),
    );
    expectWidth(widthClass);
  }

  view.unmount();
  renderPane();
  expectWidth("max-w-none");
});

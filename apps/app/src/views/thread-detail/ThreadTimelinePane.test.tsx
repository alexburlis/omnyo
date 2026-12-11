// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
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
  document.documentElement.style.removeProperty("--omnyo-chat-max-width");
});

function renderPane() {
  return render(
    <MemoryRouter>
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
      </Provider>
    </MemoryRouter>,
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

it("trims the transcript and composer gutters from the pane width, not the viewport", () => {
  renderPane();

  const transcript = screen
    .getByTestId("timeline")
    .closest("[data-page-content-column]");

  const composer = screen.getByText("Chat composer").parentElement;
  const narrowGutter = "@max-[34rem]/page:px-3";

  expect(transcript?.classList.contains(narrowGutter)).toBe(true);
  expect(composer?.classList.contains(narrowGutter)).toBe(true);
  expect(transcript?.closest(".\\@container\\/page")).not.toBeNull();
  expect(composer?.closest(".\\@container\\/page")).not.toBeNull();
  expect(transcript?.classList.contains("px-4")).toBe(true);
});

it("applies chat width to the conversation and composer and remembers it on reopen", async () => {
  const view = renderPane();

  const transcript = () =>
    screen.getByTestId("timeline").closest("[data-page-content-column]");

  const composer = () => screen.getByText("Chat composer").parentElement;

  const pixelWidthClass = "max-w-[var(--omnyo-chat-max-width,836px)]";

  const expectWidth = (widthClass: string, px?: string) => {
    expect(transcript()?.classList.contains(widthClass)).toBe(true);
    expect(composer()?.classList.contains(widthClass)).toBe(true);

    if (px !== undefined) {
      expect(
        document.documentElement.style.getPropertyValue(
          "--omnyo-chat-max-width",
        ),
      ).toBe(px);
    }
  };

  expectWidth(pixelWidthClass, "836px");

  for (const [label, widthClass, px] of [
    ["Wide", pixelWidthClass, "1120px"],
    ["Full width", "max-w-none", undefined],
  ] as const) {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Chat width" }), {
      button: 0,
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: new RegExp(label) }),
    );
    expectWidth(widthClass, px);
  }

  view.unmount();
  renderPane();
  expectWidth("max-w-none");

  fireEvent.keyDown(
    screen.getByRole("slider", { name: "Chat width in pixels" }),
    { key: "Home" },
  );
  expectWidth(pixelWidthClass, "600px");
  expect(localStorage.getItem("omnyo.chat.width")).toBe("600");
});

it("reads legacy preset names as their current widths", () => {
  localStorage.setItem("omnyo.chat.width", "wide");
  renderPane();

  expect(
    document.documentElement.style.getPropertyValue("--omnyo-chat-max-width"),
  ).toBe("1120px");
});

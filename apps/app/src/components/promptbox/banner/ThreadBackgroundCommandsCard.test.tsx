// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backgroundCommandRow,
  workflowRow,
} from "@/test/fixtures/thread-timeline-rows";
import type { TimelineWorkflowWorkRow } from "@omnyo/server-contract";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import { ThreadBackgroundCommandsCard } from "./ThreadBackgroundCommandsCard";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ThreadBackgroundCommandsCard", () => {
  const child = {
    id: "thr_child",
    title: "Investigate failing checks",
    href: "/threads/thr_child",
    hasPendingInteraction: false,
    displayStatus: "active",
  } as const;

  it("keeps live progress with the child link and shows only a confirmed return", () => {
    const card = (resumes: boolean, progress: string) => (
      <MemoryRouter>
        <ThreadBackgroundCommandsCard
          commands={[]}
          childThreads={[{ ...child, resumes, progress }]}
          isExpanded={false}
          onToggle={() => {}}
        />
      </MemoryRouter>
    );

    const { rerender } = render(card(false, "Building"));
    expect(screen.getByRole("link").textContent).toContain("Building");
    expect(screen.queryByText(/resume automatically/)).toBeNull();
    rerender(card(true, "Checking tests"));
    expect(screen.getByRole("link").textContent).toContain("Checking tests");
    expect(screen.getByText(/resume automatically/)).toBeTruthy();
  });

  it.each([false, true])(
    "shows a child without a parent command and clears it on completion (compact %s)",
    (compact) => {
      const card = (active: boolean) => (
        <MemoryRouter>
          <CompactViewportOverrideProvider isCompactViewport={compact}>
            <ThreadBackgroundCommandsCard
              commands={[]}
              childThreads={active ? [child] : []}
              isExpanded={false}
              onToggle={() => {}}
            />
          </CompactViewportOverrideProvider>
        </MemoryRouter>
      );

      const { rerender } = render(card(true));

      const toggle = screen.getByRole("button", {
        name: /Running 1 child thread/,
      });

      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(screen.getByRole("link").textContent).toContain(child.title);
      expect(screen.getByRole("link").getAttribute("href")).toBe(child.href);
      rerender(card(false));
      expect(screen.queryByRole("region")).toBeNull();
    },
  );

  it.each([false, true])(
    "expands one running summary into child links and all background rows (compact %s)",
    (compact) => {
      function MixedCard() {
        const [expanded, setExpanded] = useState(false);

        return (
          <MemoryRouter>
            <CompactViewportOverrideProvider isCompactViewport={compact}>
              <ThreadBackgroundCommandsCard
                commands={[
                  backgroundCommandRow({
                    id: "cmd",
                    description: "Run tests",
                    status: "pending",
                    taskStatus: "running",
                  }),
                  workflowRow({
                    id: "agent",
                    description: "Review changes",
                    taskType: "local_agent",
                    model: "haiku",
                    status: "pending",
                    taskStatus: "running",
                    workflowName: null,
                  }),
                ]}
                childThreads={[
                  child,
                  {
                    ...child,
                    id: "thr_other",
                    href: "/threads/thr_other",
                    title: "Audit logs",
                  },
                ]}
                isExpanded={expanded}
                onToggle={() => setExpanded((value) => !value)}
              />
            </CompactViewportOverrideProvider>
          </MemoryRouter>
        );
      }

      render(<MixedCard />);
      const toggle = screen.getByRole("button", { expanded: false });
      expect(toggle.textContent).toContain("Running 2 child threads");
      expect(toggle.textContent).toContain("1 command");
      expect(toggle.textContent).toContain("1 agent");
      fireEvent.click(toggle);
      expect(
        screen.getByRole("link", { name: child.title }).getAttribute("href"),
      ).toBe(child.href);
      expect(
        screen.getByRole("link", { name: "Audit logs" }).getAttribute("href"),
      ).toBe("/threads/thr_other");
      expect(screen.getByText("Run tests")).toBeTruthy();
      expect(screen.getByText("Review changes")).toBeTruthy();
      expect(screen.getByTitle("Model: haiku")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Collapse background activity" }),
      );
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("link")).toBeNull();
    },
  );

  it("distinguishes approval and host waits from running work", () => {
    render(
      <MemoryRouter>
        <ThreadBackgroundCommandsCard
          commands={[]}
          childThreads={[
            { ...child, hasPendingInteraction: true },
            {
              ...child,
              id: "thr_wait",
              href: "/threads/thr_wait",
              title: "Build app",
              displayStatus: "waiting-for-host",
            },
          ]}
          isExpanded
          onToggle={() => {}}
        />
      </MemoryRouter>,
    );

    const toggle = screen.getByRole("button", {
      name: /child thread needs input/,
      expanded: true,
    });

    expect(toggle.textContent).toContain("1 child thread needs input");
    expect(toggle.textContent).not.toContain("Running");
    expect(toggle.querySelector(".animate-shine-icon")).toBeNull();
    expect(
      screen.getByRole("link", {
        name: /Investigate failing checks.*Needs input/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Build app.*Waiting for host/ }),
    ).toBeTruthy();
  });

  it("summarizes and expands a single background command in compact mode", () => {
    const description = "Poll all CI runs for batching head until completion";
    const timer = vi.spyOn(globalThis, "setTimeout");
    const ticks = () => timer.mock.calls.filter(([, delay]) => delay === 1000);

    function CompactCard() {
      const [isExpanded, setIsExpanded] = useState(false);

      return (
        <CompactViewportOverrideProvider isCompactViewport>
          <ThreadBackgroundCommandsCard
            commands={[
              backgroundCommandRow({
                description,
                startedAt: 1,
                status: "pending",
                taskStatus: "running",
              }),
            ]}
            isExpanded={isExpanded}
            onToggle={() => setIsExpanded((value) => !value)}
          />
        </CompactViewportOverrideProvider>
      );
    }

    render(<CompactCard />);

    const toggle = screen.getByRole("button", {
      name: "Running 1 background command",
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(ticks()).toHaveLength(0);

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(description).textContent).toBe(description);
    expect(ticks()).toHaveLength(1);
  });

  it("uses the card width when a narrow composer sits in a wide viewport, even when the first command starts after mount", () => {
    const description = "Poll all CI runs for batching head until completion";
    const resizeObserver = installControlledResizeObserver();

    const renderCard = (commands: TimelineWorkflowWorkRow[]) => (
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={commands}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>
    );

    const { rerender } = render(renderCard([]));
    rerender(
      renderCard([
        backgroundCommandRow({
          description,
          startedAt: 1,
          status: "pending",
          taskStatus: "running",
        }),
      ]),
    );

    const card = screen.getByRole("region", { name: "Background commands" });
    expect(screen.queryByRole("button")).toBeNull();

    const size: ResizeObserverSize = { inlineSize: 320, blockSize: 32 };
    act(() =>
      resizeObserver.trigger([
        {
          target: card,
          contentRect: new DOMRect(0, 0, 320, 32),
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [size],
        },
      ]),
    );

    expect(
      screen.getByRole("button", { name: "Running 1 background command" }),
    ).not.toBeNull();
  });

  it("summarizes and expands a single background agent in compact mode", () => {
    const description = "Inspect mobile background banner";

    function CompactCard() {
      const [isExpanded, setIsExpanded] = useState(false);

      return (
        <CompactViewportOverrideProvider isCompactViewport>
          <ThreadBackgroundCommandsCard
            commands={[
              workflowRow({
                description,
                model: "haiku",
                startedAt: 1,
                status: "pending",
                taskStatus: "running",
                taskType: "local_agent",
                workflowName: null,
              }),
            ]}
            isExpanded={isExpanded}
            onToggle={() => setIsExpanded((value) => !value)}
          />
        </CompactViewportOverrideProvider>
      );
    }

    render(<CompactCard />);

    const toggle = screen.getByRole("button", {
      name: "Running 1 background agent",
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(description).textContent).toBe(description);
    expect(screen.getByTitle("Model: haiku").textContent).toBe("haiku");
  });

  it("keeps the detailed single-agent summary on wider screens", () => {
    const description = "Inspect mobile background banner";
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[
            workflowRow({
              description,
              model: "haiku",
              startedAt: Date.now() - 2_000,
              status: "pending",
              taskStatus: "running",
              taskType: "local_agent",
              workflowName: null,
            }),
          ]}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );

    const item = screen.getByLabelText(
      `Background agent: ${description} · Model haiku`,
    );

    expect(item.textContent).toContain("Background agent");
    expect(item.textContent).toContain(description);
    expect(screen.getByTitle("Model: haiku").textContent).toBe("haiku");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

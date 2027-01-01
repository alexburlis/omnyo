// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadGoal, ThreadGoalCard } from "./ThreadGoalCard";

const mocks = vi.hoisted(() => ({
  clearThreadGoal: { isPending: false, mutate: vi.fn() },
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", () => ({
  useClearThreadGoal: () => mocks.clearThreadGoal,
}));

const goal = {
  sourceSeq: 1,
  updatedAt: 100,
  objective: "Finish the activity model",
  status: "active" as const,
  tokenBudget: null,
  tokensUsed: 100,
  timeUsedSeconds: 750,
};

afterEach(() => {
  cleanup();
  mocks.clearThreadGoal.isPending = false;
  mocks.clearThreadGoal.mutate.mockReset();
});

function Harness({
  onChange,
  onClearGoal,
}: {
  onChange: (expanded: boolean) => void;
  onClearGoal?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <ThreadGoalCard
      goal={goal}
      isExpanded={expanded}
      onClearGoal={onClearGoal}
      onExpandedChange={(next) => {
        onChange(next);
        setExpanded(next);
      }}
    />
  );
}

describe("ThreadGoalCard", () => {
  it("keeps skill chips in the summary and expanded goal and offers the appropriate control", () => {
    const onStatusChange = vi.fn();

    const props = {
      placement: "composer" as const,
      threadId: "thr_goal",
      onStatusChange,
      commands: [
        {
          name: "review",
          source: "skill" as const,
          origin: "user" as const,
          description: null,
          argumentHint: null,
        },
      ],
    };

    const active = { ...goal, objective: "Fix /review and keep /tmp/log" };

    const { container, rerender } = render(
      <ThreadGoal {...props} goal={active} />,
    );

    expect(
      container.querySelectorAll(
        "[data-panel-summary] .prompt-mention-pill--skill",
      ),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Codex goal/ }));
    expect(
      screen
        .getByRole("region")
        .querySelectorAll(".prompt-mention-pill--skill"),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Pause goal" }));
    expect(onStatusChange).toHaveBeenCalledWith("pause");
    rerender(<ThreadGoal {...props} goal={{ ...active, status: "paused" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume goal" }));
    expect(onStatusChange).toHaveBeenCalledWith("resume");
  });

  it("shows a compact pill and expands the objective", () => {
    const onChange = vi.fn();

    render(<Harness onChange={onChange} />);

    const pill = screen.getByRole("button", { name: /Codex goal, Active/ });

    expect(screen.queryByText(goal.objective)).toBeNull();
    fireEvent.click(pill);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(goal.objective)).not.toBeNull();
  });

  it("collapses on Escape without clearing the goal or hiding the app", () => {
    const onChange = vi.fn();
    const onClearGoal = vi.fn();

    const { container } = render(
      <Harness onChange={onChange} onClearGoal={onClearGoal} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Codex goal, Active/ }));
    fireEvent.keyDown(screen.getByText(goal.objective), { key: "Escape" });
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(onClearGoal).not.toHaveBeenCalled();
    expect(screen.queryByText(goal.objective)).toBeNull();
    expect(container.closest("[inert], [aria-hidden='true']")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Codex goal, Active/ }),
    ).not.toBeNull();
  });

  it("clears only through the explicit action inside the expanded card", () => {
    const onClearGoal = vi.fn();

    render(<Harness onChange={() => {}} onClearGoal={onClearGoal} />);

    expect(screen.queryByRole("button", { name: "Clear goal" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Codex goal, Active/ }));
    fireEvent.click(screen.getByRole("button", { name: "Clear goal" }));
    expect(onClearGoal).toHaveBeenCalledOnce();
  });

  it("disables repeated clear requests while pending", () => {
    render(
      <ThreadGoalCard
        goal={goal}
        isClearPending
        isExpanded
        onClearGoal={() => {}}
        onExpandedChange={() => {}}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "Clearing goal…" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("wires the composer goal's clear action to the current thread", () => {
    const { container } = render(
      <ThreadGoal
        placement="composer"
        goal={goal}
        threadId="thr_goal"
        activity="Running tests"
      />,
    );

    expect(container.querySelector("[data-panel-summary]")?.textContent).toBe(
      goal.objective,
    );
    expect(container.querySelector("[data-panel-status]")?.textContent).toBe(
      "12m 30s",
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /Codex goal, Active, Finish the activity model, Running tests/,
      }),
    );
    const region = screen.getByRole("region", { name: "Codex goal" });
    expect(region.textContent).toContain(goal.objective);
    expect(region.textContent).toContain("Running tests");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear goal" }));
    expect(mocks.clearThreadGoal.mutate).toHaveBeenCalledWith("thr_goal");
  });

  it.each(["blocked", "usageLimited", "budgetLimited", "paused"] as const)(
    "shows %s without claiming work is ongoing",
    (status) => {
      const { container } = render(
        <ThreadGoal
          placement="composer"
          goal={{ ...goal, status }}
          threadId="thr_goal"
          activity="Running tests"
        />,
      );

      expect(container.querySelector("[data-panel-summary]")?.textContent).toBe(
        goal.objective,
      );
      expect(screen.queryByText("Running tests")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Codex goal/ }));
      expect(screen.queryByRole("button", { name: "Clear goal" })).toBeNull();
      expect(screen.getByText("/goal clear")).toBeTruthy();

      if (status === "paused")
        expect(screen.getByText("/goal resume")).toBeTruthy();
    },
  );

  it("shows Claude's reason without Codex counters or clear action", () => {
    render(
      <ThreadGoal
        placement="composer"
        threadId="thr_goal"
        goal={{
          sourceSeq: 2,
          updatedAt: 200,
          provider: "claude-code",
          status: "active",
          objective: "Check the build",
          iterations: 2,
          lastReason: "One test failed",
        }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Claude Code goal, Active/ }),
    );
    expect(screen.getByText("One test failed")).toBeTruthy();
    expect(screen.getByText("/goal clear")).toBeTruthy();
    expect(screen.queryByText("Tokens used")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear goal" })).toBeNull();
  });

  it("renders nothing for an inactive goal", () => {
    const { container } = render(
      <ThreadGoalCard
        goal={null}
        isExpanded={false}
        onExpandedChange={() => {}}
      />,
    );

    expect(container.childElementCount).toBe(0);
  });
});

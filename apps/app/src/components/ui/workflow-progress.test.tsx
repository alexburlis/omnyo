// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  WorkflowProgress,
  type WorkflowProgressAgent,
} from "@omnyo/shared-ui/workflow-progress";

afterEach(cleanup);

function agent(
  index: number,
  phaseIndex: number,
  state: WorkflowProgressAgent["state"],
): WorkflowProgressAgent {
  return {
    index,
    phaseIndex,
    state,
    label: `Agent ${String(index)}`,
    model: "sonnet",
    attempt: 1,
    cached: false,
    lastProgressAt: 0,
  };
}

it("blames only the phase whose agent failed", () => {
  render(
    <WorkflowProgress
      progress={{
        phases: [
          { index: 0, title: "Review" },
          { index: 1, title: "Verify" },
        ],
        agents: [agent(0, 0, "failed"), agent(1, 1, "done")],
      }}
      settled
      terminalState="failed"
    />,
  );

  const heading = (title: string) =>
    screen.getByText(title).parentElement?.textContent;

  expect(heading("Review")).toContain("Has a failure");
  expect(heading("Verify")).not.toContain("Has a failure");
});

it("does not call a phase complete when every agent in it was skipped", () => {
  render(
    <WorkflowProgress
      progress={{
        phases: [
          { index: 0, title: "Review" },
          { index: 1, title: "Verify" },
        ],
        agents: [agent(0, 0, "done"), agent(1, 1, "skipped")],
      }}
      settled
      terminalState="completed"
    />,
  );

  const heading = (title: string) =>
    screen.getByText(title).parentElement?.textContent;

  expect(heading("Review")).toContain("Complete");
  expect(heading("Verify")).not.toContain("Complete");
});

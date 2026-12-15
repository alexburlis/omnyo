// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkerHistoryPanel } from "./worker-history.js";
import type { WorkerView } from "./ui-contract.js";

afterEach(cleanup);

const call: WorkerView["calls"][number] = {
  position: 0,
  title: "Collect evidence",
  owner: "Reviewer",
  provider: "local",
  model: "model",
  attempt: 1,
  operation: "inspect",
  effect: "Read check",
  dependencies: [],
  threadId: "first",
  source: "cached",
  status: "complete",
  reason: null,
  result: "found the file",
  evidence: ["check"],
  wait: null,
  snoozed: false,
  reminder: null,
  canRepair: false,
  canRemind: false,
};

const run: WorkerView = {
  id: "wfr_1",
  title: "Investigate",
  createdAt: 0,
  revision: 7,
  machineId: "checks",
  projectId: "scope",
  originThreadId: "origin",
  host: "host",
  destination: "Private",
  status: "running",
  resumedFromRunId: null,
  canControl: true,
  calls: [
    call,
    {
      ...call,
      position: 1,
      title: "Validation",
      status: "invalid",
      source: "held",
      operation: "validate",
      threadId: "second",
      dependencies: [call.title],
      canRepair: true,
      reason: "Result is missing.",
      result: null,
    },
  ],
};

it("filters by title, result and source, minimizes a review and sends one versioned repair", async () => {
  const act = vi.fn(async () => true);
  const ui = render(<WorkerHistoryPanel run={run} open={vi.fn()} act={act} />);
  const search = ui.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "found the file" } });
  expect(ui.queryByText("Result is missing.")).toBeNull();
  fireEvent.change(search, { target: { value: "Validation" } });
  fireEvent.change(ui.getByLabelText("Result source"), {
    target: { value: "held" },
  });

  const trigger = ui.getByRole("button", {
    name: "Review repair for Validation",
  });

  fireEvent.click(trigger);
  const heading = ui.getByRole("heading", { name: "Review repair?" });
  expect(document.activeElement).toBe(heading);
  expect(ui.getByText(/Reuse Collect evidence/)).toBeTruthy();
  fireEvent.keyDown(heading, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
  expect(act).not.toHaveBeenCalled();
  fireEvent.click(ui.getByText(/Resume review/));
  fireEvent.click(ui.getByRole("button", { name: "Retry Validation only" }));
  await waitFor(() =>
    expect(ui.getByRole("status").textContent).toBe("Updated worker history."),
  );
  expect(act.mock.calls).toEqual([
    [{ id: run.id, action: "repair", position: 1, revision: 7 }],
  ]);
});

it("opens the sole chat, a multi-worker tree or the run with no children", () => {
  const open = vi.fn(),
    select = vi.fn();

  const runs = [
    run,
    { ...run, id: "wfr_2", title: "One worker", calls: [call] },
    { ...run, id: "wfr_3", title: "Empty", calls: [] },
  ];

  const ui = render(
    <WorkerHistoryPanel
      run={run}
      runs={runs}
      select={select}
      open={open}
      act={vi.fn()}
    />,
  );

  fireEvent.click(ui.getByText("All runs for checks"));
  fireEvent.click(ui.getByRole("button", { name: /One worker/ }));
  expect(open).toHaveBeenCalledWith("first");
  fireEvent.click(ui.getByRole("button", { name: /Investigate/ }));
  fireEvent.click(ui.getByText("All runs for checks"));
  fireEvent.click(ui.getByRole("button", { name: /Empty/ }));
  expect(select.mock.calls).toEqual([["wfr_1"], ["wfr_3"]]);
});

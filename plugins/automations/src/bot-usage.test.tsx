// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  screen,
  cleanup,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { BotUsagePanel } from "./bot-usage.js";
import type { BotRunStatus } from "./rpc-types.js";

afterEach(cleanup);

it("labels both ceilings and waits for host confirmation after one pause", async () => {
  const run: BotRunStatus = {
    requestId: "req",
    assignmentId: "Web",
    projectId: "Acme",
    mode: "unattended",
    lastContact: 10,
    state: { phase: "running" },
    route: {
      hostId: "host",
      environment: "/work",
      providerId: "codex",
      model: "model",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      tools: ["read"],
    },
    usage: {
      workspace: { used: 4, limit: 6 },
      assignment: { used: 2, limit: 2 },
      zone: "Europe/Berlin",
      resetAt: 1000,
      elapsedMs: 5000,
      children: 0,
      turns: 1,
      upkeep: 1,
      reads: 4,
      paused: false,
    },
  };

  const pause = vi.fn(async () => {});
  const view = render(<BotUsagePanel run={run} onPause={pause} />);
  expect(screen.getAllByRole("meter")).toHaveLength(2);
  expect(screen.getByText("Assignment daily limit reached")).toBeTruthy();
  expect(
    screen
      .getByRole("meter", { name: "Assignment background starts" })
      .getAttribute("max"),
  ).toBe("2");
  expect(
    screen
      .getByRole("meter", { name: "Workspace background starts" })
      .getAttribute("value"),
  ).toBe("4");
  expect(screen.getByText(/Europe\/Berlin/)).toBeTruthy();
  view.rerender(
    <BotUsagePanel
      run={{ ...run, state: { phase: "running", answeredAt: 100 } }}
      onPause={pause}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "Worker still running",
  );
  view.rerender(
    <BotUsagePanel
      run={{ ...run, holdReason: "Reconnect account A." }}
      onPause={pause}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "Reconnect account A.",
  );
  const button = screen.getByRole("button", { name: /Pause and request stop/ });
  await act(async () => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(pause).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status").textContent).toContain("Pause requested");
  view.rerender(
    <BotUsagePanel
      run={{ ...run, state: { phase: "stopping" } }}
      onPause={pause}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "Waiting for stop confirmation",
  );
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(
    <BotUsagePanel
      run={{ ...run, state: { phase: "terminal", outcome: "stopped" } }}
      onPause={pause}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("Stop confirmed");
});

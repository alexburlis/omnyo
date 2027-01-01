// @vitest-environment jsdom

import { Provider } from "jotai";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThreadExecutionMachine, machineTag } from "./ThreadExecutionMachine";

const move = vi.hoisted(() => vi.fn());

const idle = vi.hoisted(() => ({
  data: null as null | Record<string, unknown>,
  move: vi.fn(),
  history: [] as { sequence: number; createdAt: number; message: string }[],
  error: null as null | { status: number; message: string },
}));

const listingState = vi.hoisted(() => ({
  isError: false,
  refetch: vi.fn(),
}));

vi.mock("@/hooks/queries/thread-start-machine-queries", () => ({
  useMoveThreadStart: () => ({ mutate: move }),
  useIdleMachines: () => ({ data: idle.data, error: idle.error }),
  useMachineMoves: () => ({ data: idle.history }),
  useIdleMove: () => ({ mutate: idle.move }),
  useThreadStartMachines: () => ({
    isError: listingState.isError,
    refetch: listingState.refetch,
    data: listingState.isError
      ? undefined
      : {
          originHostId: "mac",
          machines: [
            { hostId: "linux", name: "3090 Fedora", eligible: true },
            { hostId: "win", name: "5080", eligible: false, reason: "Offline" },
          ],
        },
  }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  usePrimaryHost: () => ({ id: "viewer" }),
  useHosts: () => ({
    data: [
      {
        id: "mac",
        name: "Mac Studio M4",
        platform: "darwin",
        status: "connected",
      },
      {
        id: "linux",
        name: "3090 Fedora",
        platform: "linux",
        status: "connected",
      },
      { id: "win", name: "5080", platform: "win32", status: "disconnected" },
      { id: "viewer", name: "Viewer machine", status: "connected" },
      { id: "session", name: "Execution machine", status: "disconnected" },
    ],
    isPending: false,
  }),
}));

afterEach(() => {
  localStorage.removeItem("omnyo.interfaceDetail");
  idle.data = null;
  idle.history = [];
  idle.error = null;
  listingState.isError = false;
  listingState.refetch.mockReset();
  cleanup();
});

it("shows completed moves when the current temporary copy cannot move again", () => {
  idle.error = { status: 409, message: "Temporary copies cannot move again." };
  idle.history = [
    {
      sequence: 98,
      createdAt: 1798704451198,
      message: "Started on Mac Studio M4 because Mac Pro was full.",
    },
    { sequence: 3, createdAt: 1798704351198, message: "Idle on Mac Pro." },
  ];
  render(<ThreadExecutionMachine hostId="mac" threadId="chat" />);
  fireEvent.click(screen.getByRole("button", { name: /Execution machine/ }));
  expect(screen.getByText(/Temporary copies cannot move/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  const history = screen.getByRole("region", { name: "Move history" });
  expect(history.querySelector("time")?.dateTime).toBe(
    new Date(1798704451198).toISOString(),
  );
  expect(history.textContent).toContain("because Mac Pro was full");

  const earlier = screen.getByRole("button", {
    name: "1 earlier move",
    expanded: false,
  });

  expect(screen.queryByText("Idle on Mac Pro.")).toBeNull();
  fireEvent.click(earlier);
  expect(earlier.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Idle on Mac Pro.")).toBeTruthy();
  fireEvent.click(earlier);
  expect(screen.queryByText("Idle on Mac Pro.")).toBeNull();
});

it("binds the owner move to the idle placement and preserves an explicit edits choice", () => {
  idle.data = {
    originHostId: "mac",
    environmentId: "env1",
    sequence: 7,
    activeMoveId: null,
    supportsLocalEdits: true,
    notice: "Temporary copy",
    machines: [{ hostId: "linux", name: "3090 Fedora", eligible: true }],
  };
  render(<ThreadExecutionMachine hostId="mac" threadId="chat" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Execution machine: Mac Studio M4" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Include local edits" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Move to 3090 Fedora" }));
  expect(idle.move).toHaveBeenCalledExactlyOnceWith({
    kind: "move",
    moveId: expect.any(String),
    hostId: "linux",
    expectedHostId: "mac",
    expectedEnvironmentId: "env1",
    expectedSequence: 7,
    includeLocalEdits: true,
  });
});

it("names a remote Mac instead of abbreviating it in Minimalist", () => {
  localStorage.setItem("omnyo.interfaceDetail", "minimalist");
  render(
    <Provider>
      <ThreadExecutionMachine hostId="mac" />
    </Provider>,
  );
  expect(screen.getByRole("button").textContent).toContain("Mac Studio M4");
});

it("hides only the connected default machine in the idle composer", () => {
  const view = render(
    <ThreadExecutionMachine hostId="viewer" nonDefaultOnly />,
  );

  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(<ThreadExecutionMachine hostId="session" nonDefaultOnly />);
  expect(screen.getByRole("button").textContent).toContain("Execution machine");
});

it("identifies the bound execution machine and its disconnected state", () => {
  render(<ThreadExecutionMachine hostId="session" />);

  const button = screen.getByRole("button", {
    name: "Execution machine: Execution machine",
  });

  expect(button.textContent).toContain("Execution machine");
  fireEvent.click(button);
  expect(screen.getByText(/Disconnected/).parentElement?.textContent).toContain(
    "Execution machine",
  );
  expect(screen.queryByText("Viewer machine")).toBeNull();
});

it.each([
  ["Mac mini", "mini"],
  ["MacBook Air M3", "Air M3"],
  ["Mac Pro", "Pro"],
  ["Studio M4 Max", "Studio M4"],
])("identifies %s without hover", (name, tag) => {
  expect(machineTag({ name, platform: "darwin", status: "connected" })).toBe(
    tag,
  );
});

it("shows OS marks and submits the bound origin and selected destination in one click", () => {
  render(<ThreadExecutionMachine hostId="mac" threadId="chat" />);

  const button = screen.getByRole("button", {
    name: "Execution machine: Mac Studio M4",
  });

  expect(button.querySelector('[data-platform="darwin"]')).toBeTruthy();
  expect(button.textContent).toContain("Studio M4");
  fireEvent.click(button);
  expect(screen.getByText("Mac Studio M4")).toBeTruthy();
  expect(screen.queryByText("Move history")).toBeNull();
  const unavailable = screen.getByRole("button", { name: "Move to 5080" });
  expect(unavailable.querySelector('[data-platform="win32"]')).toBeTruthy();
  expect(unavailable.hasAttribute("disabled")).toBe(true);

  const destination = screen.getByRole("button", {
    name: "Move to 3090 Fedora",
  });

  expect(destination.querySelector('[data-platform="linux"]')).toBeTruthy();
  fireEvent.click(destination);
  expect(move).toHaveBeenCalledExactlyOnceWith({
    threadId: "chat",
    expectedHostId: "mac",
    hostId: "linux",
  });
});

it("shows Retry and calls listing refetch when checking machines fails", () => {
  listingState.isError = true;
  render(<ThreadExecutionMachine hostId="mac" threadId="chat" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Execution machine: Mac Studio M4" }),
  );
  expect(screen.getByText("Couldn’t check machines.")).toBeTruthy();
  const retry = screen.getByRole("button", { name: "Retry" });
  fireEvent.click(retry);
  expect(listingState.refetch).toHaveBeenCalledTimes(1);
});

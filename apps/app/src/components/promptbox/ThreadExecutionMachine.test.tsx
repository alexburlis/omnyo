// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThreadExecutionMachine } from "./ThreadExecutionMachine";

vi.mock("@/hooks/queries/host-queries", () => ({
  usePrimaryHost: () => ({ id: "viewer" }),
  useHosts: () => ({
    data: [
      { id: "viewer", name: "Viewer machine", status: "connected" },
      { id: "session", name: "Execution machine", status: "disconnected" },
    ],
    isPending: false,
  }),
}));

afterEach(cleanup);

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

// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, test, vi } from "vitest";
import type { ScriptMachineReview } from "./rpc-types.js";

installTestPluginRuntime();

const { ScriptMachinePanel } = await import("./script-machine-panel.js");

afterEach(cleanup);

function mount(state: ScriptMachineReview["state"]) {
  const change = vi.fn(() => null);
  const refresh = vi.fn();

  const review: ScriptMachineReview = {
    hostId: "target",
    state,
    revision: 3,
    at: 1,
    error: null,
    history: [],
    choices: [
      {
        id: "target",
        name: "Build Mac",
        directory: "/project",
        unavailable: null,
        review: "review-token",
      },
      {
        id: "other",
        name: "Office",
        directory: null,
        unavailable: "Offline",
        review: null,
      },
    ],
  };

  renderSlot(
    { component: ScriptMachinePanel },
    { automationId: "job", projectId: "web", review, refresh },
    { rpc: { automation_script_machine: change } },
  );

  return { change, refresh };
}

test("shows the destination and consequences before sending an explicit approval", async () => {
  const { change, refresh } = mount("changed");
  expect(screen.getByText(/Runs skip/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve machine" })).toBeNull();
  expect(screen.getByRole("option", { name: /Office/ })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "target" },
  });
  expect(
    screen.getByText(/saved variables to Build Mac/).textContent,
  ).toContain("/project");
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Approve machine" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(change.mock.calls[0]).toContainEqual({
    automationId: "job",
    projectId: "web",
    revision: 3,
    hostId: "target",
    action: { type: "approve", review: "review-token" },
  });
});

test("revokes the reviewed revision without choosing another machine", async () => {
  const { change, refresh } = mount("approved");
  fireEvent.click(screen.getByRole("button", { name: "Revoke approval" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(change.mock.calls[0]).toContainEqual({
    automationId: "job",
    projectId: "web",
    revision: 3,
    hostId: "target",
    action: { type: "revoke" },
  });
});

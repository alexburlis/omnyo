// @vitest-environment jsdom
import {
  act,
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, vi, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { CapabilityInventory } from "./CapabilityInventory";

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  list: vi.fn(),
  owner: "alex",
}));

vi.mock("@/lib/sdk", () => ({
  sdk: { environments: { list: mocks.list, capabilities: mocks.probe } },
}));

vi.mock("@/lib/team", () => ({
  useTeamMe: () => ({ data: { role: "owner", userId: mocks.owner } }),
}));

vi.mock("@/lib/ws", () => ({ wsManager: { onChanged: () => () => {} } }));

afterEach(cleanup);

it("drops a stale probe and removes eligibility on disconnect or account change", async () => {
  const current = (label: string) => ({
    state: "current",
    observedAt: 1000,
    maximumPermission: "read",
    rows: [
      {
        label,
        source: "Host",
        next: "Check access",
        account: "CLI",
        version: "2.1.1",
        installed: "yes",
        configured: "yes",
        authorized: "yes",
        interactive: "yes",
        unattended: "unknown",
        observed: "unknown",
      },
    ],
  });

  const a = makeHost({ id: "a", name: "One", status: "connected" });
  const b = makeHost({ id: "b", name: "Two", status: "connected" });

  const view = (online: boolean) => (
    <MemoryRouter>
      <CapabilityInventory
        projectId="p"
        hosts={[a, { ...b, status: online ? "connected" : "disconnected" }]}
      />
    </MemoryRouter>
  );

  mocks.list.mockImplementation(async ({ hostId }) => [
    { hostId, projectId: "p", id: hostId + "-env" },
  ]);
  let resolveInitial!: (value: unknown) => void;

  const initial = new Promise((resolve) => {
    resolveInitial = resolve;
  });

  mocks.probe.mockReturnValueOnce(initial).mockResolvedValue(current("Codex"));
  const { rerender } = render(view(true));
  fireEvent.click(screen.getByText("Machine capabilities"));
  await waitFor(() => expect(mocks.probe).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("Machine"), {
    target: { value: "b" },
  });
  await screen.findByText(/Codex · Eligible for interactive/);
  await act(async () => resolveInitial(current("Old")));
  expect(screen.queryByText(/Old/)).toBeNull();
  fireEvent.click(screen.getByText(/Codex ·/));

  for (const label of [
    "Installed",
    "Configured",
    "Authorized",
    "Interactive",
    "Unattended",
    "Observed working",
  ])
    expect(screen.getByText(label)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Mode"), {
    target: { value: "unattended" },
  });
  expect(screen.getByText(/unattended access unknown/)).toBeTruthy();
  rerender(view(false));
  expect(screen.getByText(/Codex · Historical/)).toBeTruthy();
  mocks.owner = "other";
  rerender(view(false));
  expect(screen.queryByText(/Codex/)).toBeNull();
});

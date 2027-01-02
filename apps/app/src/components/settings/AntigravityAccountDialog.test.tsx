// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { renderWithProviders } from "@/test/renderWithProviders";
import { AntigravityAccountDialog } from "./AntigravityAccountDialog";

vi.mock("@/lib/sdk", () => ({ sdk: { hosts: { antigravityLogin: vi.fn() } } }));

const login = vi.mocked(sdk.hosts.antigravityLogin);

const url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture";

const machines = [
  { id: "one", name: "Workstation" },
  { id: "two", name: "Laptop" },
  { id: "three", name: "Backup" },
];

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function open(loadOverflow = vi.fn().mockResolvedValue(["one", "two"])) {
  const onSignedIn = vi.fn();
  const onOpenChange = vi.fn();
  renderWithProviders(
    <AntigravityAccountDialog
      machines={machines}
      trigger={<button>Add account</button>}
      loadOverflow={loadOverflow}
      onSignedIn={onSignedIn}
      onOpenChange={onOpenChange}
    />,
  );
  fireEvent.click(screen.getByText("Add account"));

  return { onSignedIn, onOpenChange };
}

it("lets Account Pooler start all trusted destinations in one click and rechecks each before use", async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce(["one", "two"])
    .mockResolvedValueOnce(["one", "two"])
    .mockResolvedValue(["one", "three"]);

  const { onSignedIn } = open(load);
  login.mockResolvedValue({ status: "ready" });

  const all = await screen.findByRole("button", {
    name: "All overflow machines (2)",
  });

  expect(login).not.toHaveBeenCalled();
  fireEvent.click(all);
  expect(await screen.findByText("1 signed in")).toBeTruthy();
  expect(screen.getByText(/Skipped.*Laptop/)).toBeTruthy();
  expect(onSignedIn).toHaveBeenCalledExactlyOnceWith("one");
  expect(login.mock.calls.map(([args]) => args.hostId)).toEqual(["one"]);
  fireEvent.click(screen.getByText("Done"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("allows a single explicit destination if overflow configuration is unavailable", async () => {
  const { onOpenChange } = open(
    vi.fn().mockRejectedValue(new Error("unavailable")),
  );

  login
    .mockResolvedValueOnce({ status: "challenge", url })
    .mockResolvedValueOnce({ status: "cancelled" });
  await screen.findByText(/Overflow settings unavailable/);
  fireEvent.click(screen.getByRole("button", { name: "Backup" }));
  await screen.findByLabelText("Antigravity sign-in code");
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  expect(
    login.mock.calls.map(([args]) => [args.hostId, args.request.action]),
  ).toEqual([
    ["three", "start"],
    ["three", "cancel"],
  ]);
});

it("cancels the active challenge and never starts another machine after dismissal", async () => {
  open();
  login
    .mockResolvedValueOnce({ status: "challenge", url })
    .mockResolvedValueOnce({ status: "cancelled" });
  fireEvent.click(
    await screen.findByRole("button", { name: "All overflow machines (2)" }),
  );
  await screen.findByLabelText("Antigravity sign-in code");
  fireEvent.click(screen.getByText("Cancel"));
  expect(
    login.mock.calls.map(([args]) => [args.hostId, args.request.action]),
  ).toEqual([
    ["one", "start"],
    ["one", "cancel"],
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

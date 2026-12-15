// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TerminalHandoff } from "./TerminalHandoff";

const sdk = vi.hoisted(() => ({
  threads: { terminalContinuation: vi.fn() },
  terminals: { output: vi.fn(), create: vi.fn() },
}));

vi.mock("@/lib/sdk", () => ({ sdk }));

it("shows only historical output after a disconnect and requires explicit review on return", async () => {
  const terminal = { id: "target" };

  const base = {
    terminal,
    provider: "codex",
    writer: "Terminal",
    account: "CLI",
    cwd: "/work",
    version: "0.0.1",
    bytes: 120,
    queued: 1,
    revision: "check",
  };

  sdk.threads.terminalContinuation
    .mockResolvedValueOnce({ ...base, phase: "uncertain" })
    .mockResolvedValueOnce({ ...base, phase: "live" })
    .mockResolvedValueOnce({ ...base, phase: "review" })
    .mockResolvedValueOnce({
      phase: "unavailable",
      reason: "Chat has control.",
    });
  sdk.terminals.output.mockResolvedValue({
    chunks: [{ dataBase64: btoa("History only") }],
  });
  const open = vi.fn(() => true);
  const { unmount } = render(<TerminalHandoff threadId="thr" onOpen={open} />);
  fireEvent.click(screen.getByText("Continue in Terminal"));
  fireEvent.click(await screen.findByText("View historical output"));
  await screen.findByText("History only");
  expect(screen.queryByText("Reattach to Terminal")).toBeNull();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Refresh"));
  fireEvent.click(await screen.findByText("Reattach to Terminal"));
  expect(open).toHaveBeenCalledWith(terminal);
  fireEvent.click(screen.getByText("Refresh"));
  const back = await screen.findByText("Return to chat");
  expect(back.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(back);
  await waitFor(() =>
    expect(sdk.threads.terminalContinuation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        request: { action: "return", revision: "check", reviewed: true },
      }),
    ),
  );
  expect(sdk.terminals.create).not.toHaveBeenCalled();
  unmount();
});

it("cancels a preview without transferring and drops live actions on disconnect", async () => {
  const terminal = { id: "target" };

  const base = {
    terminal,
    provider: "codex",
    writer: "Chat",
    account: "CLI",
    cwd: "/work",
    version: "0.0.1",
    bytes: 120,
    queued: 0,
    revision: "check",
  };

  sdk.threads.terminalContinuation.mockClear().mockResolvedValue({
    ...base,
    phase: "ready",
    canResume: true,
    canFork: false,
  });
  const open = vi.fn(() => true);

  const { unmount, rerender } = render(
    <TerminalHandoff threadId="thr" onOpen={open} />,
  );

  const summary = screen.getByText("Continue in Terminal");
  fireEvent.click(summary);
  await screen.findByText("Resume in Terminal");
  expect(screen.getByText("Fork in Terminal").hasAttribute("disabled")).toBe(
    true,
  );
  fireEvent.click(screen.getByText("Cancel"));
  expect(document.activeElement).toBe(summary);
  expect(sdk.threads.terminalContinuation).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  rerender(<TerminalHandoff threadId="thr" onOpen={open} online={false} />);
  expect(screen.queryByText("Resume in Terminal")).toBeNull();
  unmount();
});

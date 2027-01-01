// @vitest-environment jsdom

import { StrictMode } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AntigravityLoginResult } from "@omnyo/domain";
import { sdk } from "@/lib/sdk";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { renderWithProviders } from "@/test/renderWithProviders";
import { AntigravitySignIn } from "./AntigravitySignIn";

vi.mock("@/lib/sdk", () => ({
  sdk: { hosts: { antigravityLogin: vi.fn() } },
}));

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: vi.fn(),
}));

const login = vi.mocked(sdk.hosts.antigravityLogin);

const url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture";

const hostId = "worker";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("explains a background logon without offering another sign-in", async () => {
  let resolve!: (result: AntigravityLoginResult) => void;
  login.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  renderWithProviders(<AntigravitySignIn hostId={hostId} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Sign in to Antigravity" }),
  );
  expect(screen.getByRole("status").textContent).toContain(
    "Checking Antigravity",
  );
  await act(async () => {
    resolve({ status: "interactive_session_required" });
  });
  expect(screen.getByRole("status").textContent).toContain(
    "interactive Windows session",
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(openUrlInExternalBrowser).not.toHaveBeenCalled();
  expect(login).toHaveBeenCalledTimes(1);
});

it("starts just once in StrictMode and opens Google only on request", async () => {
  const onCancel = vi.fn();
  login
    .mockResolvedValueOnce({ status: "challenge", url })
    .mockResolvedValueOnce({ status: "cancelled" });

  const { queryClient } = renderWithProviders(
    <StrictMode>
      <AntigravitySignIn hostId={hostId} autoStart onCancel={onCancel} />
    </StrictMode>,
  );

  const field = await screen.findByLabelText("Antigravity sign-in code");
  expect(login).toHaveBeenCalledTimes(1);
  expect(openUrlInExternalBrowser).not.toHaveBeenCalled();
  expect(document.body.innerHTML).not.toContain(url);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(openUrlInExternalBrowser).toHaveBeenCalledExactlyOnceWith(url);
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "invalid code" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(field).toHaveProperty("value", "");
  expect(login).toHaveBeenCalledTimes(1);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(login).toHaveBeenLastCalledWith({
    hostId,
    request: {
      action: "cancel",
      attemptId: login.mock.calls[0]![0].request.attemptId,
    },
  });
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it("rejects links outside Google's authorization endpoint and keeps transport errors private", async () => {
  login
    .mockResolvedValueOnce({
      status: "challenge",
      url: "https://accounts.google.com.example.org/o/oauth2/v2/auth?client_id=fixture",
    })
    .mockResolvedValueOnce({ status: "cancelled" })
    .mockRejectedValueOnce(new Error("private diagnostic"))
    .mockResolvedValueOnce({ status: "cancelled" });
  renderWithProviders(<AntigravitySignIn hostId={hostId} autoStart />);
  expect(await screen.findByText("Couldn’t sign in. Try again.")).toBeTruthy();
  expect(login.mock.calls[1]![0].request.action).toBe("cancel");
  expect(screen.queryByLabelText("Antigravity sign-in code")).toBeNull();
  expect(openUrlInExternalBrowser).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Sign in to Antigravity" }),
  );
  expect(
    await screen.findByText("Antigravity is temporarily unavailable."),
  ).toBeTruthy();
  expect(document.body.textContent).not.toContain("private diagnostic");
  expect(
    screen.getByRole("button", { name: "Retry Antigravity" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Sign in to Antigravity" }),
  ).toBeNull();
});

it("cancels the worker attempt on close and ignores a late completion", async () => {
  const onSuccess = vi.fn();
  let resolve!: (result: AntigravityLoginResult) => void;
  login
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce({ status: "cancelled" });

  const { unmount } = renderWithProviders(
    <AntigravitySignIn hostId={hostId} onSuccess={onSuccess} />,
  );

  fireEvent.click(
    screen.getByRole("button", { name: "Sign in to Antigravity" }),
  );
  unmount();
  expect(login).toHaveBeenLastCalledWith({
    hostId,
    request: {
      action: "cancel",
      attemptId: login.mock.calls[0]![0].request.attemptId,
    },
  });
  await act(async () => {
    resolve({ status: "ready" });
  });
  expect(onSuccess).not.toHaveBeenCalled();
});

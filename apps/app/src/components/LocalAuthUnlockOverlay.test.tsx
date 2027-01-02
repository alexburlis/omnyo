// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkLocalAuthRequired } from "@/lib/local-auth-prompt";
import { LocalAuthUnlockOverlay } from "./LocalAuthUnlockOverlay";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LocalAuthUnlockOverlay", () => {
  it("renders a labeled modal dialog with alert semantics on empty submit", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ version: 1, authorized: false, signedOut: false }),
        ),
    );
    render(<LocalAuthUnlockOverlay />);

    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
      await checkLocalAuthRequired(
        new Response(JSON.stringify({ code: "local_auth_required" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const dialog = await screen.findByRole("dialog", {
      name: /^Open Omnyo/u,
    });

    expect(dialog).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Continue on this Mac" }),
    ).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);

    expect(screen.queryByLabelText("Local access token")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign in with Omnyo Connect" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    const input = screen.getByLabelText("Local access token");
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Enter the local access token.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);

    fireEvent.change(input, { target: { value: "omnyolt_test" } });

    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});

// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { checkLocalAuthRequired } from "@/lib/local-auth-prompt";
import { LocalAuthUnlockOverlay } from "./LocalAuthUnlockOverlay";

afterEach(cleanup);

describe("LocalAuthUnlockOverlay", () => {
  it("renders a labeled modal dialog with alert semantics on empty submit", async () => {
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
      name: "Sign in to local Omnyo",
    });

    expect(dialog).toBeTruthy();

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

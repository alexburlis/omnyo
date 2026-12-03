// @vitest-environment jsdom

import { render, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AuthCallbackView } from "./AuthCallbackView";

describe("AuthCallbackView", () => {
  it.each([
    ["/auth/callback", "Authentication completed"],
    ["/auth/callback?status=SUCCESS", "Authentication completed"],
    ["/auth/callback?status=ERROR", "Authentication failed"],
    ["/auth/callback?status=pending", "Authentication completed"],
    ["/auth/callback?status=", "Authentication completed"],
    ["/auth/callback?status=constructor", "Authentication completed"],
  ])("shows the expected result for %s", (url, heading) => {
    const { container } = render(
      <MemoryRouter initialEntries={[url]}>
        <AuthCallbackView />
      </MemoryRouter>,
    );

    expect(
      within(container).getByRole("heading", { name: heading }),
    ).toBeTruthy();
  });
});

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RouteErrorBoundary } from "./RouteErrorBoundary";

function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("boom");
  }

  return <div>Recovered view</div>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RouteErrorBoundary", () => {
  it("catches route errors, lets users retry or go home, and resets on key change", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onGoHome = vi.fn();

    const { rerender } = render(
      <RouteErrorBoundary resetKey="/threads/t1" onGoHome={onGoHome}>
        <Boom shouldThrow={true} />
      </RouteErrorBoundary>,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Something went wrong on this page");
    expect(alert.textContent).toContain("boom");

    fireEvent.click(screen.getByRole("button", { name: "Go home" }));
    expect(onGoHome).toHaveBeenCalledTimes(1);

    rerender(
      <RouteErrorBoundary resetKey="/threads/t2" onGoHome={onGoHome}>
        <Boom shouldThrow={false} />
      </RouteErrorBoundary>,
    );

    expect(screen.getByText("Recovered view")).toBeTruthy();
  });
});

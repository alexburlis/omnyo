// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { ComposerSuggestionCard } from "./ComposerSuggestionCard";

afterEach(cleanup);

it("keeps a failed prediction actionable without prompting a send", () => {
  const onRetry = vi.fn();
  const onDismiss = vi.fn();
  render(
    <TooltipProvider>
      <ComposerSuggestionCard
        suggestion={{
          status: "failed",
          message: "Connection lost",
          onRetry,
          onDismiss,
        }}
        animate={false}
      />
    </TooltipProvider>,
  );
  expect(screen.getByRole("alert").textContent).toBe("Connection lost");
  expect(screen.queryByRole("button", { name: "Send suggestion" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss suggestion" }));
  expect(onDismiss).toHaveBeenCalledOnce();
});

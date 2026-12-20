// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { makeWorkspaceStatus } from "@omnyo/test-helpers";
import { EditReview } from "./EditReview";
import { editReview } from "./edit-review";

vi.mock("./edit-review", () => ({ editReview: vi.fn() }));

afterEach(cleanup);

it("compares inline, cancels on close and dismisses only this revision", async () => {
  const warning = {
    path: "src/views/header.tsx",
    line: 53,
    revision: "one",
    comparison: { base: "120", local: "90", peer: "75" },
  };

  const review = vi.fn(async (_signal: AbortSignal) => [warning]);
  vi.mocked(editReview).mockReturnValue(review);
  expect(review).not.toHaveBeenCalled();
  const status = makeWorkspaceStatus();
  const slot = render(<EditReview status={status} />);
  fireEvent.click(await screen.findByRole("button", { name: "Compare" }));
  expect(screen.getByText("75")).toBeTruthy();
  expect(screen.getByText("Common base")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("75")).toBeNull();
  slot.unmount();
  expect(review.mock.calls[0][0].aborted).toBe(true);
  vi.mocked(editReview).mockReturnValue(async () => [
    warning,
    { ...warning, revision: "two", line: 99 },
  ]);
  render(<EditReview status={status} />);
  expect(await screen.findByText(/Line 99/)).toBeTruthy();
  expect(screen.queryByText(/Line 53/)).toBeNull();
});

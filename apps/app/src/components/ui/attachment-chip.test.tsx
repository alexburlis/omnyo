// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AttachmentChip } from "@omnyo/shared-ui/attachment-chip";

afterEach(cleanup);

it("shows how far an upload is, and offers to cancel it", () => {
  const onRemove = vi.fn();

  const { rerender } = render(
    <AttachmentChip
      name="trace.log"
      status={{ phase: "uploading", progress: 41.6 }}
      onRemove={onRemove}
    />,
  );

  const progress = screen.getByRole("progressbar", {
    name: "Uploading trace.log",
  });

  expect(progress.getAttribute("aria-valuenow")).toBe("41.6");
  expect(screen.getByText("42%")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Cancel upload of trace.log" }),
  );
  expect(onRemove).toHaveBeenCalledOnce();

  rerender(<AttachmentChip name="trace.log" status={{ phase: "uploading" }} />);
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(
    false,
  );
});

it("says why an upload failed and offers to retry and remove it", () => {
  const onRetry = vi.fn();
  render(
    <AttachmentChip
      name="trace.log"
      status={{ phase: "failed", message: "Over the 25 MB limit", onRetry }}
      onRemove={vi.fn()}
    />,
  );

  expect(screen.getByText("Over the 25 MB limit").title).toBe(
    "Over the 25 MB limit",
  );
  expect(screen.getByRole("status").textContent).toBe(
    "trace.log: Over the 25 MB limit",
  );
  expect(screen.getByRole("button", { name: "Remove trace.log" })).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Retry upload of trace.log" }),
  );
  expect(onRetry).toHaveBeenCalledOnce();
  expect(document.activeElement?.getAttribute("data-slot")).toBe(
    "attachment-chip",
  );
});

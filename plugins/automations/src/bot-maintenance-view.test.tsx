// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  MaintenanceSetting,
  type SchedulePreview,
} from "./bot-maintenance-view.js";

afterEach(cleanup);

const proposed: SchedulePreview = {
  review: {
    revision: "a",
    automationId: "auto",
    action: "cleanup",
    weekday: 1,
    time: "09:00",
    timezone: "UTC",
    hostId: "desktop",
    model: "model",
    account: { route: "pool", accountId: "account", accountRevision: "pin" },
  },
  accountName: "Reviewed account",
  next: [0, 1, 2],
};

it("previews the route and cap, cancels and separates ranking failures from unresolved calls", () => {
  const props = {
    project: "web",
    recipient: "Owner",
    current: null,
    proposed,
    onReview: vi.fn(),
    onStop: vi.fn(),
  };

  const view = render(<MaintenanceSetting {...props} status="unresolved" />);
  expect(screen.getByRole("status").textContent).toContain("unknown");
  const button = screen.getByRole("button", { name: "Review memory cleanup" });
  fireEvent.click(button);
  expect(screen.getByText(/Reviewed account/)).toBeDefined();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText(/one included call/)).toBeDefined();
  fireEvent.keyDown(button, { key: "Escape" });
  expect(props.onReview).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button);
  view.rerender(
    <MaintenanceSetting
      {...props}
      status="invalid"
      proposed={{
        ...proposed,
        review: { ...proposed.review, action: "ranking" },
      }}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "deterministic order",
  );
});

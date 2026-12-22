// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppToastContent } from "@/components/ui/app-toast";
import {
  getNotificationCenterState,
  resetNotificationStore,
} from "./notification-store";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetNotificationStore();
});

it("wraps a long title inline without a disclosure or opening Recent", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);

  render(
    <AppToastContent
      title="The requested operation cannot continue while the workspace is occupied"
      tone="error"
      notificationId="notification-7"
    />,
  );

  const title = screen.getByTestId("app-toast-title");
  expect(title.closest(".line-clamp-4, [hidden]")).toBeNull();
  expect(title.closest(".overflow-y-auto")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  expect(getNotificationCenterState().open).toBe(false);
});

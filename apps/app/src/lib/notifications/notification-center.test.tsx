// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppToasterView } from "@/components/AppToasterView";
import { NotificationHistory } from "@/components/notifications/NotificationCenter";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { ReactElement } from "react";
import { appToast } from "@/components/ui/app-toast";
import {
  getNotificationCenterState,
  getNotifications,
  resetNotificationStore,
} from "./notification-store";
import { createRecordingToast } from "./plugin-toast-recording";

function render(ui: ReactElement) {
  return renderBase(ui, { wrapper: TooltipProvider });
}

afterEach(() => {
  cleanup();
  resetNotificationStore();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("runs a plugin toast's action from Recent without clearing history", () => {
  const openChat = vi.fn();
  const pluginToast = createRecordingToast(vi.fn());
  render(<NotificationHistory />);
  act(() => {
    pluginToast("Chat B finished", {
      id: "notice-b",
      duration: Infinity,
      action: { label: "Open chat", onClick: openChat },
    });
    pluginToast("Plugin reloaded");
  });
  expect(screen.getAllByRole("button", { name: "Open chat" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
  expect(openChat).toHaveBeenCalledTimes(1);
  expect(getNotifications()).toHaveLength(2);
});

it("undoes a user's action from Recent and keeps unrelated rows", () => {
  const undoArchive = vi.fn();
  render(<NotificationHistory />);
  act(() => {
    appToast.success("Thread archived", { undo: undoArchive });
    appToast.success("Shelved", { undo: vi.fn() });
  });
  const [, archivedUndo] = screen.getAllByRole("button", { name: "Undo" });

  if (archivedUndo === undefined) throw new Error("Missing archive Undo");
  fireEvent.click(archivedUndo);
  expect(undoArchive).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Thread archived")).toBeNull();
  expect(screen.getByText("Shelved")).toBeTruthy();
});

it("drops the recorded undo once the toast's Undo runs", async () => {
  vi.useFakeTimers();
  const undoArchive = vi.fn();
  render(<AppToasterView />);
  act(() => {
    appToast.success("Message deleted", { undo: undoArchive });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });

  const toast = screen
    .getByText("Message deleted")
    .closest<HTMLElement>("[data-app-toast-surface]");

  if (toast === null) throw new Error("Missing toast");
  fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
  expect(undoArchive).toHaveBeenCalledTimes(1);
  expect(getNotifications()).toEqual([]);
});

it("keeps voice recovery visible and its actions available until dismissed", async () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const download = vi.fn();
  render(<AppToasterView />);
  act(() => {
    appToast.error("Voice input failed", {
      id: "voice-recording",
      persistent: true,
      action: { label: "Retry", onClick: retry },
      cancel: { label: "Download recording", onClick: download },
    });
    appToast.message("Plugin installed");
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });

  const toast = screen
    .getByText("Voice input failed")
    .closest<HTMLElement>("[data-app-toast-surface]");

  if (!toast) throw new Error("Missing voice recovery notice");
  fireEvent.click(
    within(toast).getByRole("button", { name: "Download recording" }),
  );
  expect(download).toHaveBeenCalledOnce();

  render(<NotificationHistory />);

  const row = screen
    .getAllByTestId("notification-row")
    .find((item) => item.textContent?.includes("Voice input failed"));

  if (!row) throw new Error("Missing voice recovery history row");
  const center = within(row);
  fireEvent.click(center.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(toast.isConnected).toBe(true);
  fireEvent.click(center.getByRole("button", { name: "Dismiss notification" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(getNotifications().map((item) => item.title)).toEqual([
    "Plugin installed",
  ]);
  expect(toast.isConnected).toBe(false);
});

it("dismisses a long toast and restores composer focus without opening Recent", async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
  render(
    <>
      <textarea aria-label="Composer" />
      <AppToasterView />
    </>,
  );
  const composer = screen.getByRole("textbox", { name: "Composer" });
  act(() => {
    composer.focus();
    appToast.error(
      "Cannot submit the thread because the workspace is occupied",
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  const dismiss = screen.getByRole("button", { name: "Dismiss notification" });
  act(() => {
    dismiss.focus();
  });
  fireEvent.click(dismiss);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  expect(document.activeElement).toBe(composer);
  expect(getNotificationCenterState().open).toBe(false);
  expect(getNotifications()[0]?.title).toBe(
    "Cannot submit the thread because the workspace is occupied",
  );
});

it("offers an Undo action after clearing all notifications", () => {
  render(<NotificationHistory />);
  act(() => {
    appToast.message("First notice");
    appToast.message("Second notice");
  });

  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  expect(getNotifications()).toHaveLength(0);
  expect(screen.getByRole("status").textContent).toContain(
    "Notifications cleared.",
  );

  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(getNotifications()).toHaveLength(2);
});

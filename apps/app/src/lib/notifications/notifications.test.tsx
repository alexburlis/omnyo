// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AppToastContent, appToast } from "@/components/ui/app-toast";
import { createRecordingToast } from "./plugin-toast-recording";
import {
  consumeNotificationCenterRequest,
  getNotificationCenterState,
  getNotifications,
  openNotificationCenter,
  resetNotificationStore,
} from "./notification-store";

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetNotificationStore();
});

describe("toast history", () => {
  it("collapses a toast that is replaced by its result into one entry", () => {
    appToast.message("Installing…", { id: "install" });
    appToast.error("Install failed", {
      id: "install",
      description: 'Could not resolve "@radix-ui/react-tabs"',
    });

    expect(getNotifications()).toHaveLength(1);
    expect(getNotifications()[0]?.tone).toBe("error");
    expect(getNotifications()[0]?.description).toBe(
      'Could not resolve "@radix-ui/react-tabs"',
    );
  });

  it("records plugin toasts without breaking the wrapped sonner methods", () => {
    const base = Object.assign(vi.fn(), {
      error: vi.fn((message?: unknown, data?: unknown) => {
        void message;
        void data;

        return "error";
      }),
      dismiss: vi.fn(() => "dismiss"),
    });

    const recording = createRecordingToast(base);

    recording.error("Sandbox boot failed", { description: "exit code 1" });

    expect(getNotifications()[0]?.title).toBe("Sandbox boot failed");
    expect(base.error).toHaveBeenCalledWith("Sandbox boot failed", {
      description: "exit code 1",
    });
    expect(recording.dismiss()).toBe("dismiss");
  });

  it("keeps a plugin toast's action and refreshes it when the toast id repeats", () => {
    const recording = createRecordingToast(vi.fn());

    recording("Chat B finished", {
      id: "notice-b",
      action: { label: "Open chat", onClick: vi.fn() },
    });
    recording("Chat B needs your input", {
      id: "notice-b",
      description: "Waiting for your input",
      action: { label: "Answer", onClick: vi.fn() },
    });
    recording("Plugin reloaded");

    expect(getNotifications()).toEqual([
      expect.objectContaining({ title: "Plugin reloaded", actions: [] }),
      expect.objectContaining({
        title: "Chat B needs your input",
        description: "Waiting for your input",
        actions: [expect.objectContaining({ label: "Answer" })],
      }),
    ]);
  });
});

it("consumes only the latest request for Recent and keeps its history", () => {
  appToast.message("Plugin installed");
  appToast.success("Draft saved");
  const history = getNotifications();
  openNotificationCenter(history[1]?.id);
  const stale = getNotificationCenterState();
  openNotificationCenter(history[0]?.id);
  const current = getNotificationCenterState();

  expect(consumeNotificationCenterRequest(stale)).toBe(false);
  expect(getNotificationCenterState()).toBe(current);
  expect(consumeNotificationCenterRequest(current)).toBe(true);
  expect(consumeNotificationCenterRequest(current)).toBe(false);
  expect(getNotificationCenterState()).toEqual({
    open: false,
    focusedId: null,
  });
  expect(getNotifications().map((item) => item.title)).toEqual([
    "Draft saved",
    "Plugin installed",
  ]);
});

it("shows a long description inline while keeping actions outside the scrolling text", () => {
  const description = "A long esbuild error\n".repeat(12);
  render(
    <AppToastContent
      title="Installing the plugin failed"
      description={description}
      tone="error"
      notificationId="notification-7"
      action={{ label: "Retry", onClick: vi.fn() }}
    />,
  );
  const body = screen.getByTestId("app-toast-description");
  expect(body.textContent).toBe(description);
  expect(body.closest("[hidden], .line-clamp-4")).toBeNull();
  const scroller = body.closest(".overflow-y-auto");
  expect(scroller).not.toBeNull();
  expect(
    scroller?.contains(screen.getByRole("button", { name: "Retry" })),
  ).toBe(false);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});

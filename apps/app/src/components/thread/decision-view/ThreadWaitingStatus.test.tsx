// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadWaitingStatus, formatWaitingAge } from "./ThreadWaitingStatus";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function statusElement(container: HTMLElement): HTMLElement {
  const status = container.querySelector<HTMLElement>(
    "[data-thread-waiting-status]",
  );

  if (!status) throw new Error("waiting status not rendered");

  return status;
}

describe("ThreadWaitingStatus", () => {
  it("uses the provider display name and the ask time, updating its age", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    const since = Date.now() - 120_000;

    const { container } = render(
      <ThreadWaitingStatus providerName="Codex" since={since} />,
    );

    const status = statusElement(container);
    expect(status.textContent).toBe("Codex is waiting·2m");
    expect(status.querySelector("time")?.dateTime).toBe(
      new Date(since).toISOString(),
    );

    act(() => vi.advanceTimersByTime(60_000));
    expect(status.textContent).toContain("3m");
  });

  it("does not invent a timestamp when the ask time is unknown", () => {
    const { container } = render(
      <ThreadWaitingStatus providerName="Claude Code" since={null} />,
    );

    const status = statusElement(container);
    expect(status.textContent).toBe("Claude Code is waiting");
    expect(status.querySelector("time")).toBeNull();
  });

  it("is plain text, not a live region that re-announces every minute", () => {
    const { container } = render(
      <ThreadWaitingStatus providerName="Codex" since={Date.now()} />,
    );

    expect(statusElement(container).getAttribute("role")).toBeNull();
  });

  it("formats the age compactly", () => {
    expect(formatWaitingAge(1_000, 30_000)).toBe("now");
    expect(formatWaitingAge(0, 4 * 60_000)).toBe("4m");
    expect(formatWaitingAge(0, 3 * 3_600_000)).toBe("3h");
    expect(formatWaitingAge(0, 2 * 86_400_000)).toBe("2d");
  });
});

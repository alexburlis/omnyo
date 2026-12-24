// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { makeThread } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ThreadActionsContext,
  type ThreadActionsContextValue,
} from "@/lib/thread-actions/thread-actions-context";
import {
  MOBILE_ARCHIVE_ARM_TIMEOUT_MS,
  MobileTwoTapArchiveButton,
} from "./MobileTwoTapArchiveButton";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("MobileTwoTapArchiveButton", () => {
  it("arms on the first tap and archives only on the second tap", () => {
    const onArchive = vi.fn();
    render(
      <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />,
    );

    const button = screen.getByRole("button", { name: "Archive chat" });
    expect(button.getAttribute("data-mobile-archive-button")).toBe("idle");
    expect(button.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(button);
    expect(onArchive).not.toHaveBeenCalled();
    expect(button.getAttribute("data-mobile-archive-button")).toBe("armed");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Tap again to archive chat");
    expect(button.textContent).toContain("Archive?");

    fireEvent.click(button);
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("data-mobile-archive-button")).toBe("idle");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("auto-disarms after the arm timeout without archiving", () => {
    vi.useFakeTimers();
    const onArchive = vi.fn();
    render(
      <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />,
    );

    const button = screen.getByRole("button", { name: "Archive chat" });
    fireEvent.click(button);
    expect(button.getAttribute("data-mobile-archive-button")).toBe("armed");

    act(() => {
      vi.advanceTimersByTime(MOBILE_ARCHIVE_ARM_TIMEOUT_MS - 1);
    });
    expect(button.getAttribute("data-mobile-archive-button")).toBe("armed");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button.getAttribute("data-mobile-archive-button")).toBe("idle");
    expect(onArchive).not.toHaveBeenCalled();
  });

  it("disarms on Escape and outside pointerdown without archiving", () => {
    const onArchive = vi.fn();

    const { container } = render(
      <div>
        <button type="button">Outside</button>
        <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />
      </div>,
    );

    const button = container.querySelector<HTMLButtonElement>(
      "[data-mobile-archive-button]",
    )!;

    fireEvent.click(button);
    expect(button.getAttribute("data-mobile-archive-button")).toBe("armed");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button.getAttribute("data-mobile-archive-button")).toBe("idle");

    fireEvent.click(button);
    expect(button.getAttribute("data-mobile-archive-button")).toBe("armed");
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(button.getAttribute("data-mobile-archive-button")).toBe("idle");
    expect(onArchive).not.toHaveBeenCalled();
  });

  it("disarms when the threadId changes", () => {
    const onArchive = vi.fn();

    const { rerender } = render(
      <MobileTwoTapArchiveButton threadId="thr_1" onArchive={onArchive} />,
    );

    const button = screen.getByRole("button", { name: "Archive chat" });
    fireEvent.click(button);
    expect(button.getAttribute("data-mobile-archive-button")).toBe("armed");

    rerender(
      <MobileTwoTapArchiveButton threadId="thr_2" onArchive={onArchive} />,
    );
    expect(button.getAttribute("data-mobile-archive-button")).toBe("idle");
    expect(onArchive).not.toHaveBeenCalled();
  });

  it("falls back to ThreadActionsContext.requestArchive and renders null without a handler", () => {
    const thread = makeThread({ id: "thr_ctx" });
    const requestArchive = vi.fn();

    const { container } = render(<MobileTwoTapArchiveButton thread={thread} />);
    expect(container.firstChild).toBeNull();

    const actions = {
      requestArchive,
    } as unknown as ThreadActionsContextValue;

    render(
      <ThreadActionsContext.Provider value={actions}>
        <MobileTwoTapArchiveButton thread={thread} />
      </ThreadActionsContext.Provider>,
    );

    const button = screen.getByRole("button", { name: "Archive chat" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(requestArchive).toHaveBeenCalledWith(thread);
  });
});

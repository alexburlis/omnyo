// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  threadContinueStateSchema,
  type ThreadContinueState,
} from "@omnyo/server-contract";
import { ThreadContinueControl } from "./ThreadContinueControl";

const mocks = vi.hoisted(() => ({
  state: {
    data: undefined as ThreadContinueState | undefined,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  },
  continuation: { isPending: false, mutate: vi.fn() },
}));

vi.mock("@/hooks/queries/thread-continuation-queries", () => ({
  useThreadContinuation: () => mocks.state,
  useContinueThread: () => mocks.continuation,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function recovery(overrides: Partial<ThreadContinueState> = {}) {
  mocks.state = {
    ...mocks.state,
    data: threadContinueStateSchema.parse({
      threadId: "thr-recovery",
      available: true,
      pending: false,
      action: "retry",
      message: "No automatic retry is scheduled. Continue when ready.",
      ...overrides,
    }),
  };
}

describe("Thread recovery banner", () => {
  it("keeps one recovery explanation with collapsible technical details", () => {
    recovery({
      cause: "Line one failed\nStack frame details here",
    });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(screen.getByText("Run failed")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Technical details" }),
    ).not.toBeNull();

    const detailsToggle = screen.getByRole("button", {
      name: "Technical details",
    });

    expect(detailsToggle.getAttribute("aria-expanded")).toBe("false");
    expect(detailsToggle.closest("details")).toBeNull();
    fireEvent.click(detailsToggle);
    expect(detailsToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Stack frame details here/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Continue now" }));
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true },
      expect.any(Object),
    );
  });

  it("offers an immediate attempt while a durable retry waits", () => {
    recovery({
      available: false,
      pending: true,
      canRetryNow: true,
      action: "retry-queued",
      retryAt: Date.now() + 3600000,
      message: "Rate limited. Next attempt scheduled.",
    });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(screen.getByText("Automatic recovery")).toBeDefined();
    expect(screen.getByText(/Retrying in 1h/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Continue now" }));
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true },
      expect.any(Object),
    );
  });

  it("keeps claimed recovery unavailable for another dispatch", () => {
    recovery({
      available: false,
      pending: true,
      canRetryNow: false,
      action: "none",
      message: "Recovery is starting.",
    });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(screen.queryByRole("button", { name: "Continue now" })).toBeNull();
  });

  it("distinguishes a due retry from a recovery waiting for a machine", () => {
    recovery({
      available: false,
      pending: true,
      canRetryNow: true,
      action: "retry-queued",
      retryAt: Date.now() - 1,
    });

    const { rerender } = render(
      <ThreadContinueControl threadId="thr-recovery" errored />,
    );

    expect(screen.getByText("Retrying now")).toBeDefined();

    recovery({
      available: false,
      pending: true,
      action: "retry-queued",
      message: "Automatic recovery is waiting for Test Mac to reconnect.",
    });
    rerender(<ThreadContinueControl threadId="thr-recovery" errored />);

    expect(screen.queryByText("Retrying now")).toBeNull();
    expect(screen.getByText(/waiting for Test Mac to reconnect/)).toBeDefined();
  });

  it("explains unavailable recovery without hiding its cause", () => {
    recovery({
      action: "unavailable",
      cause: "The workspace was removed.",
      message: "Choose a workspace or start a new chat.",
    });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(
      screen.getByText("Choose a workspace or start a new chat."),
    ).toBeDefined();
    expect(screen.getByText("The workspace was removed.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Continue now" })).toBeNull();
  });

  it("switches model and continues in one click from the model popover", () => {
    recovery({ model: "gpt-5" });
    const onSelectModel = vi.fn();

    const modelOptions = [
      { value: "gpt-5", label: "GPT-5" },
      { value: "claude-opus-4-8", label: "Claude Opus 4.8" },
      { value: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
      { value: "gpt-5.4", label: "GPT-5.4" },
      { value: "o3", label: "o3" },
      { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { value: "deepseek-r1", label: "DeepSeek R1" },
    ].map((option) => ({
      ...option,
      reasoningOptions: [],
      defaultReasoningLevel: "medium" as const,
      serviceTierOptions: [],
    }));

    render(
      <ThreadContinueControl
        threadId="thr-recovery"
        errored
        model="gpt-5"
        modelOptions={modelOptions}
        onSelectModel={onSelectModel}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Continue with a different model/i }),
    );
    const filter = screen.getByRole("textbox", { name: "Filter models" });
    fireEvent.change(filter, { target: { value: "opus" } });
    fireEvent.click(screen.getByRole("button", { name: /Claude Opus 4\.8/ }));

    expect(onSelectModel).toHaveBeenCalledWith("claude-opus-4-8");
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true, model: "claude-opus-4-8" },
      expect.any(Object),
    );
  });

  it("continues with the fallback custom modelControl after the explicit action", () => {
    recovery({ model: "original" });
    render(
      <ThreadContinueControl
        threadId="thr-recovery"
        errored
        model="alternate"
        modelControl={<button>Model picker</button>}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Continue with a different model/i }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Continue with selected model" }),
    );
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true, model: "alternate" },
      expect.any(Object),
    );
  });

  it("removes the pause banner after the thread resumes", () => {
    recovery();

    const { rerender } = render(
      <ThreadContinueControl threadId="thr-recovery" errored />,
    );

    expect(screen.getByText("Run failed")).toBeDefined();
    rerender(<ThreadContinueControl threadId="thr-recovery" errored={false} />);
    expect(screen.queryByTestId("thread-continue-control")).toBeNull();
  });
});

// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
  inspect: vi.fn(),
  recover: vi.fn(),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    projects: { sources: { inspectCheckout: mocks.inspect } },
    threads: { experimental_recoverCheckout: mocks.recover },
  },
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
      message: null,
      ...overrides,
    }),
  };
}

describe("Thread recovery banner", () => {
  it("checks a failed checkout without generic retry and resumes the same chat at a confirmed sibling", async () => {
    const checkout = {
      projectId: "project",
      hostId: "builder",
      path: "C:\\repo",
      provisioningId: "startup",
      missingInputs: ["/other/spec.md"],
    };

    recovery({ action: "startup", checkout, available: false });
    mocks.inspect
      .mockResolvedValueOnce({
        hostId: "builder",
        path: checkout.path,
        state: "blocked",
        reason: "incomplete",
        message: "No index",
        suggestedPath: "C:\\repo-2",
      })
      .mockResolvedValueOnce({
        hostId: "builder",
        path: "C:\\repo-2",
        state: "can-clone",
        decisionId: "empty",
      });
    mocks.recover.mockResolvedValueOnce({
      threadId: "thr-recovery",
      outcome: "conflict",
      message: "The checkout changed.",
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThreadContinueControl threadId="thr-recovery" errored />
      </QueryClientProvider>,
    );
    await screen.findByText("No index");
    expect(mocks.inspect).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project",
        hostId: "builder",
        targetPath: checkout.path,
      }),
    );
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Check.*repo-2/ }));

    const clone = await screen.findByRole("button", {
      name: "Clone & continue",
    });

    expect(clone.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: /spec.md/ }), {
      target: { value: "docs/spec.md" },
    });
    expect(mocks.recover).not.toHaveBeenCalled();
    fireEvent.click(clone);
    await waitFor(() =>
      expect(mocks.recover).toHaveBeenCalledWith({
        threadId: "thr-recovery",
        provisioningId: "startup",
        targetPath: "C:\\repo-2",
        decisionId: "empty",
        choice: "clone",
        inputMappings: [{ from: "/other/spec.md", to: "docs/spec.md" }],
      }),
    );
    expect(mocks.continuation.mutate).not.toHaveBeenCalled();
    await screen.findByText("The checkout changed.");
  });

  it("names an uncategorized failure by its error instead of a generic label", () => {
    recovery({ cause: "The agent did not start a turn for this message" });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(
      screen.getByText("The agent did not start a turn for this message"),
    ).toBeDefined();
    expect(screen.queryByText("Run failed")).toBeNull();
    expect(screen.queryByText(/Continue when ready/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true },
      expect.any(Object),
    );
  });

  it("shows a long error in full without a disclosure, with a copy action", () => {
    recovery({ cause: "Line one failed\nStack frame details here" });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(screen.getByText("Run failed")).toBeDefined();
    expect(screen.getByText(/Stack frame details here/)).toBeDefined();
    expect(screen.queryByRole("button", { name: /details/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy error" })).toBeDefined();
  });

  it("keeps a categorized label as the title and the raw error beneath it", () => {
    recovery({
      failureLabel: "Sign-in required",
      cause: "401 Unauthorized: token expired",
      message: "Sign in to your provider to continue.",
    });
    render(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(screen.getByText("Sign-in required")).toBeDefined();
    expect(
      screen.getByText("Sign in to your provider to continue."),
    ).toBeDefined();
    expect(screen.getByText("401 Unauthorized: token expired")).toBeDefined();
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
    expect(screen.getByText("Retrying automatically")).toBeDefined();
    expect(screen.getByText(/Retrying in 1h/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true },
      expect.any(Object),
    );
  });

  it("restacks the rate-limit card for a narrow chat pane", () => {
    recovery({
      available: false,
      pending: true,
      canRetryNow: true,
      action: "retry-queued",
      retryAt: Date.now() + 900_000,
      retryAttempt: 6,
      failureLabel: "Rate limited",
      cause:
        "429 https://api.example.com/v1/messages?request_id=req_0123456789abcdefghijklmnopqrstuvwxyz",
      message: "Next attempt scheduled.",
    });
    render(
      <ThreadContinueControl
        threadId="thr-recovery"
        errored
        modelControl={<span>Model</span>}
      />,
    );

    const card = screen.getByRole("region", { name: "Thread recovery" });
    expect(card.classList.contains("@container/thread-recovery")).toBe(true);

    const notice = screen.getByTestId("thread-continue-control");

    for (const token of [
      "@max-[32rem]/thread-recovery:[&_[data-notice-actions]]:float-none",
      "@max-[32rem]/thread-recovery:[&_[data-notice-actions]]:ml-0",
      "@max-[32rem]/thread-recovery:[&_[data-notice-actions]]:mt-1.5",
    ]) {
      expect(notice.classList.contains(token)).toBe(true);
    }

    expect(
      screen
        .getByText("Next attempt scheduled.")
        .classList.contains("@max-[32rem]/thread-recovery:block"),
    ).toBe(true);

    const countdown = screen.getByText(/Retrying in 15m · attempt 6/);
    expect(
      countdown.classList.contains("@max-[32rem]/thread-recovery:block"),
    ).toBe(false);

    const metaBlockSelector = [...notice.classList]
      .filter((token) => token.endsWith("]:block"))
      .map((token) => /:\[&_(.+)\]:block$/u.exec(token)?.[1])
      .find((selector) => selector !== undefined);

    expect(metaBlockSelector).toBe("[data-notice-meta]");
    const metaWrapper = notice.querySelector(metaBlockSelector ?? "");
    expect(metaWrapper?.contains(countdown)).toBe(true);
    expect(countdown.parentElement).toBe(metaWrapper);
    expect(
      notice.classList.contains(
        "@max-[32rem]/thread-recovery:[&_[data-notice-meta]]:ml-0",
      ),
    ).toBe(true);

    const otherModel = screen.getByRole("button", {
      name: "Retry with another model",
    });

    expect(otherModel.textContent).toContain("Other model");
    expect(
      screen
        .getByText("Other model")
        .classList.contains("@max-[20rem]/thread-recovery:inline"),
    ).toBe(true);

    const errorBlock = screen.getByText(/request_id=req_/);
    expect(errorBlock.classList.contains("wrap-anywhere")).toBe(true);
    expect(errorBlock.classList.contains("break-words")).toBe(false);
    expect(
      errorBlock
        .closest("[data-error-detail]")
        ?.parentElement?.classList.contains(
          "@max-[32rem]/thread-recovery:pl-0",
        ),
    ).toBe(true);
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
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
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
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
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
      screen.getByRole("button", { name: /Retry with another model/i }),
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
      screen.getByRole("button", { name: /Retry with another model/i }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Retry with selected model" }),
    );
    expect(mocks.continuation.mutate).toHaveBeenCalledWith(
      { threadId: "thr-recovery", now: true, model: "alternate" },
      expect.any(Object),
    );
  });

  it("does not offer a retry while recovery is unknown or after resuming", () => {
    mocks.state.data = undefined;

    const view = render(
      <ThreadContinueControl threadId="thr-recovery" errored />,
    );

    expect(screen.getByText("Checking recovery…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();

    recovery({
      available: false,
      pending: true,
      canRetryNow: false,
      action: "retry-queued",
    });
    view.rerender(<ThreadContinueControl threadId="thr-recovery" errored />);
    expect(screen.getByText("Retrying automatically")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();

    recovery();
    view.rerender(
      <ThreadContinueControl threadId="thr-recovery" errored={false} />,
    );
    expect(view.container.textContent).toBe("");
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

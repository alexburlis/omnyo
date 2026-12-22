// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeThreadWithRuntime,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { useMobileArchiveReadinessRow } from "./MobileArchiveReadinessRow";

const mocks = vi.hoisted(() => ({
  archive: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  invalidate: vi.fn(),
  plugins: { data: { plugins: [{ id: "tidy", enabled: true }] } },
}));

vi.mock("@/lib/thread-actions/thread-actions-context", () => ({
  useThreadActions: () => ({ requestArchive: mocks.archive }),
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => mocks.plugins,
}));

vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}));

vi.mock("@/lib/sdk", () => ({ sdk: { plugins: { callRpc: mocks.rpc } } }));

vi.mock("@/lib/mutation-errors", () => ({
  showMutationErrorToast: mocks.toast,
}));

function readyThread() {
  return {
    ...makeThreadWithRuntime({ id: "ready-chat" }),
    work: makeThreadWorkSummary({
      basis: "turn-1",
      primary: {
        label: "ready-to-archive",
        reason: { code: "complete", text: "Done" },
      },
      archive: { eligible: true, recommended: true, reason: "Done" },
    }),
  };
}

function Harness({ thread = readyThread(), enabled = true }) {
  const row = useMobileArchiveReadinessRow(thread, enabled);

  return row ?? <div>Composer restored</div>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.plugins.data = { plugins: [{ id: "tidy", enabled: true }] };
  mocks.archive.mockResolvedValue(undefined);
  mocks.rpc.mockResolvedValue({ threadId: "ready-chat", dismissed: true });
});

afterEach(cleanup);

describe("mobile archive readiness", () => {
  it.each(["working", "failed", "waiting", "open", "external"] as const)(
    "keeps the composer for %s work",
    (label) => {
      const thread = readyThread();
      thread.work.primary.label = label;
      render(<Harness thread={thread} />);
      expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    },
  );

  it("does not render for disabled, archived, or ineligible threads", () => {
    const thread = readyThread();
    const { rerender } = render(<Harness enabled={false} thread={thread} />);
    expect(screen.queryByRole("group")).toBeNull();
    rerender(<Harness thread={{ ...thread, archivedAt: 1 }} />);
    expect(screen.queryByRole("group")).toBeNull();
    thread.work.archive.eligible = false;
    rerender(<Harness thread={thread} />);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("archives the exact current thread through the existing action", async () => {
    const thread = readyThread();
    render(<Harness thread={thread} />);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith(thread));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("dismisses through Tidy and refreshes shared projections before restoring the composer", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Not ready" }));
    await screen.findByText("Composer restored");
    expect(mocks.rpc).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "tidy",
        method: "dismiss",
        input: { threadId: "ready-chat" },
      }),
    );
    expect(mocks.invalidate).toHaveBeenCalledTimes(4);
  });

  it("locally dismisses when Tidy is absent and resets on a new work basis or thread", () => {
    mocks.plugins.data = { plugins: [] };
    const thread = readyThread();
    const { rerender } = render(<Harness thread={thread} />);
    fireEvent.click(screen.getByRole("button", { name: "Not ready" }));
    expect(screen.getByText("Composer restored")).toBeDefined();
    expect(mocks.rpc).not.toHaveBeenCalled();
    rerender(<Harness thread={{ ...thread, id: "other-chat" }} />);
    expect(screen.getByRole("group")).toBeDefined();
    rerender(
      <Harness
        thread={{ ...thread, work: { ...thread.work, basis: "turn-2" } }}
      />,
    );
    expect(screen.getByRole("group")).toBeDefined();
  });

  it.each(["Archive", "Not ready"])(
    "keeps the row and shows feedback when %s fails",
    async (label) => {
      mocks.archive.mockRejectedValue(new Error("Failed"));
      mocks.rpc.mockRejectedValue(new Error("Failed"));
      render(<Harness />);
      fireEvent.click(screen.getByRole("button", { name: label }));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledOnce());
      expect(screen.getByRole("group")).toBeDefined();
      expect(screen.queryByText("Composer restored")).toBeNull();
    },
  );

  it("renders a two-button card with 44px touch targets", () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Ready to archive" });
    const notReady = screen.getByRole("button", { name: "Not ready" });
    const archive = screen.getByRole("button", { name: "Archive" });

    expect(group.classList.contains("flex-col")).toBe(true);
    expect(notReady.classList.contains("h-11")).toBe(true);
    expect(archive.classList.contains("h-11")).toBe(true);
    expect(notReady.parentElement?.classList.contains("grid-cols-2")).toBe(
      true,
    );
    expect(archive.parentElement).toBe(notReady.parentElement);
  });

  it("prevents duplicate actions while the dismissal is pending", async () => {
    let finish:
      | ((value: { threadId: string; dismissed: boolean }) => void)
      | undefined;

    mocks.rpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Not ready" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.archive).not.toHaveBeenCalled();
    await act(async () => {
      finish?.({ threadId: "ready-chat", dismissed: true });
    });
    expect(screen.getByText("Composer restored")).toBeDefined();
  });
});

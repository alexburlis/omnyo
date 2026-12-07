import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { ArchiveButton, NotReadyButton } from "../components/card";
import { useMarkSeen, type CardSource } from "../components/chat-card";
import { cardSchema, type CardView, type GlanceRpcContract } from "../contract";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function makeThread(id: string): PluginSidebarThread {
  return {
    id,
    projectId: "proj-1",
    title: "Test chat",
    titleFallback: null,
    experimental_subtitle: null,
    experimental_shelvedAt: null,
    experimental_shelfSortKey: null,
    displayTitle: "Test chat",
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "open",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/proj-1/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 1,
    updatedAt: 2,
    lastReadAt: null,
    lastMessageAt: null,
    latestAttentionAt: 1,
  };
}

function makeView(threadId: string, revision: number): CardView {
  return {
    threadId,
    revision,
    updatedAt: revision,
    source: "cli",
    staleSince: null,
    card: cardSchema.parse({ status: "done", phase: "done", headline: `Headline ${revision}` }),
    proofs: [],
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Archive and NotReady button state machines", () => {
  it("prevents concurrent Archive clicks and recovers after settlement", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    let calls = 0;

    const run = vi.fn(() => {
      calls += 1;

      return calls === 1 ? first.promise : second.promise;
    });

    const thread = makeThread("thr_1");

    renderSlot(
      { component: () => <ArchiveButton thread={thread} /> },
      {},
      {
        threadActions: () => [
          {
            key: "omnyo--core/archive",
            pluginId: "omnyo--core",
            group: "lifecycle",
            action: { label: "Archive", icon: "Archive", run },
          },
        ],
      },
    );

    const button = screen.getByRole("button", { name: "Archive" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.reject(new Error("Archive failed"));
    });

    fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(2);
    await act(async () => {
      second.resolve();
    });
  });

  it("prevents concurrent NotReady clicks and allows retry after failure", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    let calls = 0;

    const run = vi.fn(() => {
      calls += 1;

      return calls === 1 ? first.promise : second.promise;
    });

    const thread = makeThread("thr_1");

    renderSlot(
      { component: () => <NotReadyButton thread={thread} /> },
      {},
      {
        threadActions: () => [
          {
            key: "glance/not-ready",
            pluginId: "glance",
            group: "lifecycle",
            action: { label: "Not ready to archive", icon: "X", run },
          },
        ],
      },
    );

    const button = screen.getByRole("button", { name: "Not ready to archive" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.reject(new Error("Dismiss failed"));
    });
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(2);
    await act(async () => {
      second.resolve();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("useMarkSeen state machine", () => {
  it("scopes seen progress by threadId and recovers from a failed markSeen", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let failNext = true;

    const markSeen = vi.fn(
      (_input: { threadId: string; revision: number; conversationSeq: number }) => {
        if (failNext) return Promise.reject(new Error("Write failed"));

        return Promise.resolve({ ok: true as const });
      },
    );

    const rpc: PluginRpcTestHandlers<GlanceRpcContract> = {
      "servers.index": () => ({ shelves: [] }),
      "servers.remember": () => ({ active: [], recent: null }),
      "servers.read": () => ({ active: [], recent: null }),
      "servers.restart": () => ({ active: [], recent: null }),
      "card.read": () => ({ view: null }),
      "card.get": () => ({ view: null, conversationSeq: 0 }),
      "card.diff": () => ({
        seenRevision: null,
        revision: null,
        conversationSeq: 0,
        changes: [],
        newReplies: 0,
        moreActivity: false,
      }),
      "card.markSeen": markSeen,
      "cards.index": () => ({ cards: [] }),
      "work.dismissFailure": () => ({ ok: true }),
      "work.retryFailure": () => ({ ok: true }),
    };

    function Probe({
      threadId,
      revision,
      seq,
    }: {
      threadId: string;
      revision: number;
      seq: number;
    }) {
      const source: CardSource = {
        view: makeView(threadId, revision),
        conversationSeq: seq,
        current: true,
        loading: false,
        diff: null,
        error: null,
        refresh: () => Promise.resolve(),
      };

      const seenError = useMarkSeen(threadId, source, true);

      return <output aria-label="Seen error">{String(seenError)}</output>;
    }

    const slot = renderSlot(
      { component: () => <Probe threadId="thr_high" revision={20} seq={50} /> },
      {},
      { rpc },
    );

    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(markSeen).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Seen error").textContent).toBe("true");

    failNext = false;
    slot.rerender(<Probe threadId="thr_high" revision={20} seq={51} />);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(markSeen).toHaveBeenCalledTimes(2);
    await act(async () => {});
    expect(screen.getByLabelText("Seen error").textContent).toBe("false");

    slot.rerender(<Probe threadId="thr_low" revision={1} seq={7} />);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(markSeen).toHaveBeenCalledTimes(3);
    expect(markSeen.mock.calls[2]?.[0]).toEqual({
      threadId: "thr_low",
      revision: 1,
      conversationSeq: 7,
    });
  });
});

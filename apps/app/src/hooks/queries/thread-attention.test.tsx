// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ThreadAttentionSnapshot,
  ThreadCallback,
  ThreadChangeKind,
} from "@omnyo/domain";
import { sdk } from "@/lib/sdk";
import { useThreadAttentionCache } from "./thread-attention";
import { threadAttentionQueryKey } from "../cache-owners/thread-attention-cache-owner";

const listeners = vi.hoisted(() => ({
  changed: [] as Array<(message: unknown) => void>,
  connected: [] as Array<(event: { reconnected: boolean }) => void>,
}));

vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_attention: { snapshot: vi.fn() } },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    onChanged: (callback: (message: unknown) => void) => {
      listeners.changed.push(callback);

      return () => {};
    },
    onConnected: (callback: (event: { reconnected: boolean }) => void) => {
      listeners.connected.push(callback);

      return () => {};
    },
    onResumed: () => () => {},
  },
}));

vi.mock("@/components/thread/ThreadInitialLoad", () => ({
  useThreadInitialLoadPending: () => {},
}));

function AttentionCache() {
  useThreadAttentionCache();

  return null;
}

function send(
  changes: ThreadChangeKind[],
  metadata?: { attentionItems: ThreadAttentionSnapshot },
) {
  for (const callback of listeners.changed)
    callback({
      type: "changed",
      entity: "thread",
      id: "thr_one",
      changes,
      ...(metadata ? { metadata } : {}),
    });
}

function callbackFor(threadId: string, id: string): ThreadCallback {
  return {
    id,
    threadId,
    sourceThreadId: null,
    sourceTitle: "",
    reason: "Waiting for the build",
    createdAt: 1,
    afterSeq: 0,
    matchText: "build done",
    sourceState: "working",
  };
}

function renderAttentionCache(client: QueryClient) {
  render(
    <QueryClientProvider client={client}>
      <AttentionCache />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  listeners.changed.length = 0;
  listeners.connected.length = 0;
  vi.clearAllMocks();
});

it("refreshes link eligibility on interactions and archive changes without fetching for routine events", async () => {
  const snapshot = vi.mocked(sdk.experimental_attention.snapshot);
  snapshot.mockResolvedValue({ questions: [], callbacks: [] });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  renderAttentionCache(client);
  await waitFor(() => expect(snapshot).toHaveBeenCalledTimes(1));
  send(["events-appended"]);
  send(["status-changed"]);
  send(["title-changed", "queue-changed", "read-state-changed"]);
  expect(snapshot).toHaveBeenCalledTimes(1);
  send(["interactions-changed"]);
  await waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2));
  send(["events-appended", "archived-changed"]);
  await waitFor(() => expect(snapshot).toHaveBeenCalledTimes(3));
});

it("applies a thread's attention items from the realtime message", async () => {
  const snapshot = vi.mocked(sdk.experimental_attention.snapshot);
  snapshot.mockResolvedValue({
    questions: [],
    callbacks: [callbackFor("thr_one", "old"), callbackFor("thr_two", "kept")],
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  renderAttentionCache(client);
  await waitFor(() =>
    expect(client.getQueryData(threadAttentionQueryKey)).toBeDefined(),
  );
  snapshot.mockImplementation(() => new Promise(() => {}));

  send(["interactions-changed"], {
    attentionItems: {
      questions: [],
      callbacks: [callbackFor("thr_one", "new")],
    },
  });

  expect(
    client
      .getQueryData<ThreadAttentionSnapshot>(threadAttentionQueryKey)
      ?.callbacks.map((callback) => callback.id),
  ).toEqual(["kept", "new"]);

  send(["thread-deleted"]);

  expect(
    client
      .getQueryData<ThreadAttentionSnapshot>(threadAttentionQueryKey)
      ?.callbacks.map((callback) => callback.id),
  ).toEqual(["kept"]);
  expect(snapshot).toHaveBeenCalledTimes(3);
});

it.each(["sourceThreadId", "threadId"] as const)(
  "preserves links during refresh but immediately removes a revoked %s",
  async (endpoint) => {
    const link = {
      kind: "provider" as const,
      threadId: "destination",
      sourceThreadId: "source",
      projectId: "proj",
      questionId: "ask",
      requestId: "request",
      revision: 1,
      title: "Tools",
      [endpoint]: "thr_one",
    };

    const current = { questions: [], callbacks: [], linkedQuestions: [link] };
    const client = new QueryClient();
    client.setQueryData(threadAttentionQueryKey, current);

    const snapshot = vi
      .mocked(sdk.experimental_attention.snapshot)
      .mockImplementation(() => new Promise(() => {}));

    renderAttentionCache(client);
    send(["interactions-changed"], {
      attentionItems: { questions: [], callbacks: [], linkedQuestions: [] },
    });
    expect(client.getQueryData(threadAttentionQueryKey)).toEqual(current);
    send(["thread-deleted"]);
    expect(client.getQueryData(threadAttentionQueryKey)).toEqual({
      ...current,
      linkedQuestions: [],
    });
    expect(snapshot).toHaveBeenCalledTimes(2);
    snapshot.mockResolvedValue({
      questions: [],
      callbacks: [],
      linkedQuestions: [{ ...link, title: "Updated tools" }],
    });

    for (const connected of listeners.connected)
      connected({ reconnected: true });
    await waitFor(() =>
      expect(
        client.getQueryData<ThreadAttentionSnapshot>(threadAttentionQueryKey)
          ?.linkedQuestions?.[0]?.title,
      ).toBe("Updated tools"),
    );
  },
);

// @vitest-environment jsdom

import { StrictMode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import type { ThreadWithRuntime } from "@omnyo/domain";
import { makeThreadWithRuntime } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  useMarkThreadRead,
  useMarkThreadUnread,
} from "./mutations/thread-state-mutations";
import { threadQueryKey } from "./queries/query-keys";
import { useThreadReadTracking } from "./useThreadReadTracking";

vi.mock("@/lib/sdk", () => ({
  sdk: { threads: { markRead: vi.fn(), markUnread: vi.fn() } },
}));

beforeEach(() => {
  window.dispatchEvent(new KeyboardEvent("keydown"));
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function setup(deferAbort = false) {
  const harness = createQueryClientTestHarness();

  const requests: {
    signal: AbortSignal | undefined;
    threadId: string;
    resolve: () => void;
    reject: () => void;
  }[] = [];

  for (const id of ["A", "B"]) {
    harness.queryClient.setQueryData(
      threadQueryKey(id),
      makeThreadWithRuntime({ id, lastReadAt: 10, latestAttentionAt: 20 }),
    );
  }

  vi.mocked(sdk.threads.markRead).mockImplementation(
    ({ threadId, signal }) =>
      new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        requests.push({
          signal,
          threadId,
          reject: () => reject(new DOMException("Aborted", "AbortError")),
          resolve: () =>
            resolve(
              makeThreadResponse({
                id: threadId,
                lastReadAt: 20,
                latestAttentionAt: 20,
              }),
            ),
        });

        if (!deferAbort)
          signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
      }),
  );

  const mount = () =>
    renderHook(
      ({ id }) => {
        const query = useQuery<ThreadWithRuntime>({
          queryKey: threadQueryKey(id),
          enabled: false,
        });

        useThreadReadTracking({
          thread: query.data,
          markThreadRead: useMarkThreadRead(),
        });

        return useMarkThreadUnread();
      },
      {
        initialProps: { id: "A" },
        wrapper: ({ children }) => (
          <StrictMode>
            <harness.wrapper>{children}</harness.wrapper>
          </StrictMode>
        ),
      },
    );

  return { ...harness, ...mount(), requests, mount };
}

it("does not abort in-flight reads on departure or unmount", async () => {
  const { rerender, unmount, requests, queryClient } = setup();
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(
    queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("A"))
      ?.lastReadAt,
  ).toBeGreaterThan(20);
  rerender({ id: "B" });
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[0]?.signal?.aborted ?? false).toBe(false);
  unmount();
  expect(requests[0]?.signal?.aborted ?? false).toBe(false);
  expect(requests[1]?.signal?.aborted ?? false).toBe(false);
});

it("keeps a completed read and respects manual unread until new attention", async () => {
  const { requests, result, queryClient } = setup();
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => requests[0]?.resolve());
  vi.mocked(sdk.threads.markUnread).mockResolvedValue(
    makeThreadResponse({ id: "A", lastReadAt: null, latestAttentionAt: 20 }),
  );
  await act(async () => {
    await result.current.mutateAsync({ threadId: "A" });
  });
  act(() => window.dispatchEvent(new Event("pageshow")));
  expect(requests).toHaveLength(1);
  expect(
    queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("A"))
      ?.lastReadAt,
  ).toBeNull();
  act(() =>
    queryClient.setQueryData<ThreadWithRuntime>(
      threadQueryKey("A"),
      (thread) => thread && { ...thread, latestAttentionAt: 30 },
    ),
  );
  await waitFor(() => expect(requests).toHaveLength(2));
});

it("does not undo a newer manual unread when an older in-flight read resolves", async () => {
  const { requests, result, rerender, queryClient } = setup();
  await waitFor(() => expect(requests).toHaveLength(1));
  vi.mocked(sdk.threads.markUnread).mockResolvedValue(
    makeThreadResponse({ id: "A", lastReadAt: null, latestAttentionAt: 20 }),
  );
  await act(async () => {
    await result.current.mutateAsync({ threadId: "A" });
  });
  rerender({ id: "B" });
  await act(async () => requests[0]?.resolve());
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(
    queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("A"))
      ?.lastReadAt,
  ).toBeNull();
});

it("keeps newer thread data intact across multiple attention reads", async () => {
  const { requests, queryClient } = setup();
  await waitFor(() => expect(requests).toHaveLength(1));
  act(() =>
    queryClient.setQueryData<ThreadWithRuntime>(
      threadQueryKey("A"),
      (thread) =>
        thread && {
          ...thread,
          title: "New title",
          latestAttentionAt: Date.now() + 1000,
        },
    ),
  );
  await waitFor(() => expect(requests).toHaveLength(2));

  const attention = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey("A"),
  )?.latestAttentionAt;

  await act(async () => requests[0]?.resolve());
  expect(
    queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("A")),
  ).toMatchObject({ title: "New title", latestAttentionAt: attention });
});

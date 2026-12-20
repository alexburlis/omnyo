// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ThreadListEntry, ThreadWithRuntime } from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { makeThreadWithRuntime as makeThreadWithRuntimeFixture } from "@omnyo/test-helpers/domain-fixtures";
import type {
  SidebarBootstrapResponse,
  ThreadResponse,
} from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeThreadListEntry as makeThreadListEntryFixture } from "@omnyo/test-helpers/domain-fixtures";
import { makeThreadResponse as makeThreadResponseFixture } from "@/test/fixtures/thread-responses";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
  threadQueryKey,
} from "../queries/query-keys";
import {
  unarchiveThreadsInOrder,
  useUpdateThread,
} from "./thread-state-mutations";

vi.mock("@/lib/sdk", () => ({
  sdk: { threads: { unarchive: vi.fn(), unpin: vi.fn(), update: vi.fn() } },
}));

function makeThreadWithRuntime(
  thread: Partial<ThreadWithRuntime> = {},
): ThreadWithRuntime {
  return makeThreadWithRuntimeFixture({
    id: "thread-1",
    projectId: "project-1",
    environmentId: "env-1",
    title: null,
    titleFallback: null,
    status: "active",
    lastReadAt: null,
    latestAttentionAt: 50,
    createdAt: 1,
    updatedAt: 1,
    runtime: {
      displayStatus: "waiting-for-host",
    },
    ...thread,
  });
}

function makeThreadResponse(
  thread: Partial<ThreadResponse> = {},
): ThreadResponse {
  return makeThreadResponseFixture({
    ...makeThreadWithRuntime(thread),
    ...thread,
  });
}

function makeThreadListEntry(
  thread: Partial<ThreadListEntry> = {},
): ThreadListEntry {
  return makeThreadListEntryFixture({
    ...makeThreadWithRuntime(),
    environmentHostId: "host-1",
    environmentName: "Environment",
    environmentBranchName: "main",
    ...thread,
  });
}

function makeSidebarNavigation(
  threads: ThreadListEntry[],
): SidebarBootstrapResponse {
  return makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({
        id: "project-1",
        name: "Project",
        createdAt: 1,
        updatedAt: 1,
        threads,
      }),
    ],
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("thread state mutations", () => {
  it.each([
    ["title", "Old title", "New title"],
    ["sectionId", "sec_work", "sec_personal"],
  ] as const)(
    "optimistically updates a thread's %s while the update request is pending",
    async (field, before, after) => {
      const { queryClient, wrapper } = createQueryClientTestHarness();
      const threadId = "thread-1";
      const thread = makeThreadWithRuntime({ id: threadId, [field]: before });
      const listEntry = makeThreadListEntry({ id: threadId, [field]: before });

      const threadListKey = threadListQueryKey({
        archived: false,
        projectId: "project-1",
      });

      let resolveUpdate: (thread: ThreadResponse) => void = () => {};

      queryClient.setQueryData(threadQueryKey(threadId), thread);
      queryClient.setQueryData(threadListKey, [listEntry]);
      queryClient.setQueryData(
        sidebarNavigationQueryKey(),
        makeSidebarNavigation([listEntry]),
      );
      vi.mocked(sdk.threads.update).mockImplementation(
        () =>
          new Promise<ThreadResponse>((resolve) => {
            resolveUpdate = resolve;
          }),
      );

      const { result } = renderHook(() => useUpdateThread(), { wrapper });

      act(() => {
        result.current.mutate({ id: threadId, [field]: after });
      });

      await waitFor(() => {
        expect(
          queryClient.getQueryData<ThreadWithRuntime>(
            threadQueryKey(threadId),
          )?.[field],
        ).toBe(after);
      });
      expect(
        queryClient.getQueryData<ThreadListEntry[]>(threadListKey)?.[0]?.[
          field
        ],
      ).toBe(after);
      expect(
        queryClient.getQueryData<SidebarBootstrapResponse>(
          sidebarNavigationQueryKey(),
        )?.projects[0]?.threads[0]?.[field],
      ).toBe(after);
      expect(sdk.threads.update).toHaveBeenCalledWith({
        threadId,
        [field]: after,
      });

      act(() => {
        resolveUpdate(
          makeThreadResponse({ id: threadId, [field]: after, updatedAt: 2 }),
        );
      });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
    },
  );

  it.each([
    { firstSaved: true, secondSaved: false, expected: "First" },
    { firstSaved: false, secondSaved: false, expected: "Original" },
    { firstSaved: false, secondSaved: true, expected: "Second" },
  ])(
    "keeps the newest pending name and restores only the accepted title ($firstSaved, $secondSaved)",
    async ({ firstSaved, secondSaved, expected }) => {
      const { queryClient, wrapper } = createQueryClientTestHarness();
      const thread = makeThreadWithRuntime({ title: "Original" });
      const entry = makeThreadListEntry(thread);
      const detailKey = threadQueryKey(thread.id);
      const sidebarKey = sidebarNavigationQueryKey();
      const listKey = threadListQueryKey({ archived: false });
      queryClient.setQueryData(detailKey, thread);
      queryClient.setQueryData(sidebarKey, makeSidebarNavigation([entry]));
      queryClient.setQueryData(listKey, [entry]);
      const first = createDeferredPromise<ThreadResponse>();
      const second = createDeferredPromise<ThreadResponse>();
      vi.mocked(sdk.threads.update)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);

      const { result } = renderHook(() => useUpdateThread(), { wrapper });

      const detail = () =>
        queryClient.getQueryData<ThreadWithRuntime>(detailKey);

      act(() => {
        result.current.mutate({ id: thread.id, title: "First" });
        result.current.mutate({ id: thread.id, title: "Second" });
      });
      await waitFor(() => expect(detail()?.title).toBe("Second"));
      expect(sdk.threads.update).toHaveBeenCalledTimes(1);

      if (firstSaved) first.resolve(makeThreadResponse({ title: "First" }));
      else first.reject(new Error("First rename failed"));

      await waitFor(() => expect(sdk.threads.update).toHaveBeenCalledTimes(2));
      expect(detail()?.title).toBe("Second");

      const sibling = makeThreadListEntry({
        id: "sibling",
        title: "Added later",
      });

      const updated = { ...entry, title: "Second", lastReadAt: 99 };
      queryClient.setQueryData(detailKey, {
        ...thread,
        title: "Second",
        lastReadAt: 99,
      });
      queryClient.setQueryData(listKey, [updated, sibling]);
      queryClient.setQueryData(
        sidebarKey,
        makeSidebarNavigation([updated, sibling]),
      );

      if (secondSaved) second.resolve(makeThreadResponse({ title: "Second" }));
      else second.reject(new Error("Second rename failed"));

      await waitFor(() =>
        expect(result.current.status).toBe(secondSaved ? "success" : "error"),
      );
      expect(detail()).toMatchObject({ title: expected, lastReadAt: 99 });
      const rows = [{ ...updated, title: expected }, sibling];
      expect(queryClient.getQueryData(listKey)).toEqual(rows);
      expect(
        queryClient.getQueryData<SidebarBootstrapResponse>(sidebarKey)
          ?.projects[0]?.threads,
      ).toEqual(rows);
    },
  );

  it("keeps Undo visible through stale reads after the archive confirms", async () => {
    const { queryClient } = createQueryClientTestHarness();
    const root = makeThreadListEntry({ id: "root", archivedAt: 5 });

    const child = makeThreadListEntry({
      id: "child",
      parentThreadId: root.id,
      archivedAt: 5,
    });

    const sidebarKey = sidebarNavigationQueryKey();
    queryClient.setQueryData(sidebarKey, makeSidebarNavigation([]));
    queryClient.setQueryData(threadListQueryKey({ archived: true }), [
      root,
      child,
    ]);

    const request = createDeferredPromise<{ ok: true }>();
    vi.mocked(sdk.threads.unarchive)
      .mockReturnValueOnce(request.promise)
      .mockResolvedValueOnce({ ok: true });

    const undo = unarchiveThreadsInOrder({
      queryClient,
      threadIds: [root.id],
      beforeRequest: Promise.resolve([root.id, child.id]),
    });

    await waitFor(() => expect(sdk.threads.unarchive).toHaveBeenCalledTimes(1));
    await queryClient.fetchQuery({
      queryKey: sidebarKey,
      queryFn: async () => makeSidebarNavigation([]),
      staleTime: 0,
    });
    expect(
      queryClient
        .getQueryData<SidebarBootstrapResponse>(sidebarKey)
        ?.projects[0]?.threads.map(({ id }) => id),
    ).toEqual([root.id, child.id]);

    request.resolve({ ok: true });
    await undo;
    expect(vi.mocked(sdk.threads.unarchive).mock.calls).toEqual([
      [{ threadId: root.id }],
      [{ threadId: child.id }],
    ]);
  });

  it("shows every unarchived thread at once and rolls back only the failed and unsent ones", async () => {
    const { queryClient } = createQueryClientTestHarness();
    const archivedAt = 5;

    const [first, second, third] = ["thread-a", "thread-b", "thread-c"].map(
      (id) => makeThreadListEntry({ id, archivedAt }),
    );

    if (!first || !second || !third) throw new Error("Expected threads");
    const archivedKey = threadListQueryKey({ archived: true });
    queryClient.setQueryData(archivedKey, [first, second, third]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarNavigation([]),
    );

    const sidebarIds = () =>
      queryClient
        .getQueryData<SidebarBootstrapResponse>(sidebarNavigationQueryKey())
        ?.projects[0]?.threads.map((thread) => thread.id);

    let rejectSecond: () => void = () => {};

    vi.mocked(sdk.threads.unarchive)
      .mockResolvedValueOnce({ ok: true })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectSecond = () => reject(new Error("offline"));
          }),
      );

    const restoring = unarchiveThreadsInOrder({
      queryClient,
      threadIds: [first.id, second.id, third.id],
    });

    const failure = expect(restoring).rejects.toThrow("offline");

    await waitFor(() => expect(sdk.threads.unarchive).toHaveBeenCalledTimes(2));
    expect(sidebarIds()).toEqual([first.id, second.id, third.id]);

    rejectSecond();
    await failure;

    expect(sidebarIds()).toEqual([first.id]);
    expect(
      queryClient
        .getQueryData<ThreadListEntry[]>(archivedKey)
        ?.map((thread) => thread.id),
    ).toEqual([second.id, third.id]);
    expect(sdk.threads.unarchive).toHaveBeenCalledTimes(2);
  });
});

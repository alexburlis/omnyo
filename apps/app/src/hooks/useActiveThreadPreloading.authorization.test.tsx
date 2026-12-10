import { installDesktopReadPreview } from "@/lib/desktop-read-preview";
// @vitest-environment jsdom
import {
  writeCachedSidebarBootstrap,
  resetSidebarBootstrapCacheForTest,
} from "@/lib/sidebar-bootstrap-cache";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { OmnyoHttpError } from "@/lib/sdk";
import {
  teamMeQueryKey,
  teamMembersQueryKey,
} from "./cache-owners/team-cache-owner";
import {
  threadQueryKey,
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
  sidebarNavigationQueryKey,
} from "./queries/query-keys";
import {
  getThreadOpenReadAuthority,
  setThreadOpenReadAuthority,
} from "./cache-owners/thread-open-read-authority";
import {
  getEnrolledChatSyncStatus,
  startEnrolledChatSynchronization,
} from "./useActiveThreadPreloading";

const state = vi.hoisted(() => ({
  scope: "enrolled" as string | null,
  status: "authorized" as "authorized" | "pending" | "denied",
  clear: vi.fn(),
  allowBackground: false,
  prefetch: vi.fn(async (_client?: QueryClient, _threadId?: string) => {}),
  memberId: "member",
  hasHost: true,
  listeners: new Set<() => void>(),
  fetch: vi.fn(),
  grant: null as unknown,
  nativeClear: vi.fn(async () => {}),
  seedSnapshots: vi.fn(async () => {}),
  pruneDisplays: vi.fn(),
  snapshotSeed: vi.fn(),
  snapshots: new Map(),
  targets: vi.fn(),
  retain: vi.fn(),
}));

vi.mock("@/lib/enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => state.scope,
  getEnrolledChatReadScopeStatus: () => state.status,
  subscribeEnrolledChatReadScope: (fn: () => void) => {
    state.listeners.add(fn);

    return () => state.listeners.delete(fn);
  },
}));

vi.mock("@/lib/native-read-grant", () => ({
  getNativeReadGrant: async () => state.grant,
  clearNativeReadGrant: state.nativeClear,
  refreshNativeReadGrant: async () => null,
}));

vi.mock("@/lib/app-surface", async (original) => ({
  ...(await original<typeof import("@/lib/app-surface")>()),
  fetchWithAppSurface: state.fetch,
}));

vi.mock("@/lib/startup-settled", () => ({
  isStartupSettled: () => state.allowBackground,
  subscribeStartupSettled: () => () => {},
}));

vi.mock("@/lib/enrolled-thumbnail-store", () => ({
  retainEnrolledChatThumbnails: state.retain,
}));

vi.mock("./cache-owners/thread-open-snapshots", () => ({
  loadThreadOpenSnapshots: async () => state.snapshots,
  seedThreadOpenSnapshot: state.snapshotSeed,
  seedThreadOpenSnapshots: state.seedSnapshots,
  clearThreadOpenSnapshots: state.clear,
  createThreadOpenSnapshotWriter: () => ({
    setTargets: state.targets,
    schedule: vi.fn(),
    dispose() {},
  }),
}));

vi.mock("./cache-owners/thread-open-cache-owner", async (original) => {
  const actual =
    await original<typeof import("./cache-owners/thread-open-cache-owner")>();

  return {
    ...actual,
    prunePersistedThreadTimelineDisplays: () => {
      state.pruneDisplays();
      actual.prunePersistedThreadTimelineDisplays();
    },
  };
});

vi.mock("./queries/thread-queries", async (original) => ({
  ...(await original<typeof import("./queries/thread-queries")>()),
  prefetchThreadOpen: state.prefetch,
}));

const threads = Array.from({ length: 30 }, (_, n) =>
  makeThreadListEntry({ id: `t${n}`, projectId: "project" }),
);

const catalog = makeSidebarBootstrapResponse({
  projects: [makeProjectWithThreadsResponse({ id: "project", threads })],
});

let dispose: (() => void) | undefined;

let client: QueryClient;

beforeEach(() => {
  localStorage.clear();
  resetSidebarBootstrapCacheForTest();
  state.scope = "enrolled";
  state.status = "authorized";
  state.clear.mockClear();
  state.grant = null;
  state.snapshots.clear();
  state.snapshotSeed.mockReset();
  state.snapshotSeed.mockReturnValue(true);
  state.nativeClear.mockClear();
  state.seedSnapshots.mockClear();
  state.pruneDisplays.mockClear();
  state.allowBackground = false;
  state.prefetch.mockReset();
  state.prefetch.mockResolvedValue(undefined);
  state.memberId = "member";
  state.hasHost = true;
  state.targets.mockClear();
  state.retain.mockClear();
  state.fetch.mockReset().mockImplementation(async (path: string) =>
    Response.json(
      path.endsWith("team/me")
        ? {
            userId: state.memberId,
            role: "member",
            hasExecutionHost: state.hasHost,
          }
        : path.endsWith("sidebar-bootstrap")
          ? {
              ...catalog,
              readPrincipal: {
                userId: state.memberId,
                role: "member",
                hasExecutionHost: state.hasHost,
              },
            }
          : { runtimeId: "runtime" },
    ),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
  vi.unstubAllGlobals();
  dispose?.();
  dispose = undefined;
  client.clear();
  vi.useRealTimers();
  setThreadOpenReadAuthority(null);
});

it("certifies member/runtime before seeding and retains at most twenty targets", async () => {
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() =>
    expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
  );
  expect(getThreadOpenReadAuthority("t1")?.key).toBe(
    JSON.stringify(["enrolled", "member", "runtime"]),
  );
  expect(state.targets.mock.lastCall?.[0].size).toBe(30);
  expect(state.targets.mock.lastCall?.[1].size).toBe(20);
  client.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse(),
  );
  expect(getThreadOpenReadAuthority("t1")).toBeNull();
  expect(state.targets.mock.lastCall?.[0].size).toBe(0);
});

it("does not authorize unenrolled or hostless members", async () => {
  state.scope = null;
  state.status = "pending";
  dispose = startEnrolledChatSynchronization(client);
  expect(state.fetch).not.toHaveBeenCalled();
  expect(state.clear).not.toHaveBeenCalled();
  dispose();
  state.scope = "enrolled";
  state.hasHost = false;
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(getEnrolledChatSyncStatus().phase).toBe("idle"));
  expect(getThreadOpenReadAuthority()).toBeNull();
});

it("aborts old scope requests and prevents late results from authorizing", async () => {
  const signals: AbortSignal[] = [];
  state.fetch.mockImplementation((_path: string, init: RequestInit) => {
    signals.push(init.signal!);

    return new Promise(() => {});
  });
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() => expect(signals).toHaveLength(2));
  state.scope = null;

  for (const listener of state.listeners) listener();
  expect(state.clear).not.toHaveBeenCalled();
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(getThreadOpenReadAuthority()).toBeNull();
  expect(state.retain).toHaveBeenLastCalledWith(null, expect.any(Set));
});

it("purges snapshots only on confirmed enrollment denial", async () => {
  state.scope = null;
  state.status = "denied";
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() => expect(state.clear).toHaveBeenCalledOnce());
});

it("does not wait for the optional team endpoint when sidebar supplies its principal", async () => {
  const normal = state.fetch.getMockImplementation()!;
  state.fetch.mockImplementation((path: string, init: RequestInit) =>
    path.endsWith("team/me") ? new Promise(() => {}) : normal(path, init),
  );
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() =>
    expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
  );
  expect(
    state.fetch.mock.calls.some(([path]) => path.endsWith("team/me")),
  ).toBe(false);
});

it("identifies the legacy principal lookup when the coordinator lacks readPrincipal", async () => {
  const normal = state.fetch.getMockImplementation()!;
  state.fetch.mockImplementation((path: string, init: RequestInit) =>
    path.endsWith("sidebar-bootstrap")
      ? Promise.resolve(Response.json(catalog))
      : normal(path, init),
  );
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() =>
    expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
  );
  expect(getEnrolledChatSyncStatus()).toMatchObject({
    principalSource: "legacy-team-me",
  });
});

it("preserves verified data while pending but removes it after confirmed denial", async () => {
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() =>
    expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
  );
  state.clear.mockClear();
  state.scope = null;
  state.status = "pending";

  for (const listener of state.listeners) listener();
  expect(state.clear).not.toHaveBeenCalled();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeUndefined();
  state.status = "denied";

  for (const listener of state.listeners) listener();
  expect(state.clear).toHaveBeenCalledOnce();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeUndefined();
});

it("does not persist or restore optimistic catalog expansion before live confirmation", async () => {
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() =>
    expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
  );
  state.fetch.mockImplementation(() => new Promise(() => {}));

  const extra = makeThreadListEntry({
    id: "optimistic-only",
    projectId: "project",
  });

  client.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: "project",
          threads: [...threads, extra],
        }),
      ],
    }),
  );
  expect(getThreadOpenReadAuthority("optimistic-only")).toBeNull();
  expect(getThreadOpenReadAuthority("t1")).not.toBeNull();
});

it("does not re-read unchanged chat contents on the authorization timer", async () => {
  await import("@/lib/enrolled-chat-thumbnails");
  vi.useFakeTimers();
  state.allowBackground = true;
  state.prefetch.mockImplementation(async (_client, threadId) => {
    client.setQueryData(threadDetailBootstrapQueryKey(threadId!), {
      ...makeThreadResponse({ id: threadId!, projectId: "project" }),
      environment: null,
      host: null,
    });
    client.setQueryData(
      threadTimelineQueryKey(threadId!),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );
  });
  dispose = startEnrolledChatSynchronization(client);
  await vi.advanceTimersByTimeAsync(1000);
  expect(state.prefetch).toHaveBeenCalledTimes(30);
  await vi.advanceTimersByTimeAsync(60000);
  expect(state.prefetch).toHaveBeenCalledTimes(30);
});

it("restores a matching grant before blocked live requests complete and revokes it on 403", async () => {
  const origin = window.location.origin;
  state.scope = JSON.stringify([origin, "server"]);
  const issuedAt = Date.now() - 1000;
  state.grant = {
    serverOrigin: origin,
    serverIdentity: "server",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: ["project", catalog.personalProject.id],
    threadIds: ["t1"],
    issuedAt,
    expiresAt: issuedAt + 86400000,
  };
  setThreadOpenReadAuthority({
    enrollment: state.scope,
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["project", catalog.personalProject.id]),
    threadIds: new Set(["t1"]),
  });
  writeCachedSidebarBootstrap(catalog);
  setThreadOpenReadAuthority(null);
  state.snapshots.set("t1", { scope: "matching", savedAt: issuedAt - 1000 });
  vi.stubGlobal("omnyoDesktop", {
    readReplicaGrant: async () => state.grant,
    getReadReplicaScope: async () => ({
      serverOrigin: origin,
      serverIdentity: "server",
    }),
    onReadReplicaScopeChange: () => () => {},
  });
  const previousPath = location.pathname;
  history.replaceState(null, "", "/projects/project/threads/t1");
  installDesktopReadPreview(
    '<main>Saved copy</main><script id="saved-context"></script>',
  );
  await waitFor(() =>
    expect(
      document.querySelector("iframe[data-native-saved-reader]"),
    ).not.toBeNull(),
  );
  const completions: ((value: Response) => void)[] = [];
  state.fetch.mockImplementation(
    () => new Promise((resolve) => completions.push(resolve)),
  );
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() => expect(state.snapshotSeed).toHaveBeenCalledOnce());
  expect(getThreadOpenReadAuthority("t1")).toMatchObject({
    source: "grant",
    lastSyncedAt: issuedAt - 1000,
  });
  expect(getThreadOpenReadAuthority("t2")).toBeNull();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeDefined();
  await waitFor(() => expect(completions).toHaveLength(2));
  completions[0]!(new Response(null, { status: 403 }));
  await waitFor(() => expect(getThreadOpenReadAuthority()).toBeNull());
  expect(state.nativeClear).toHaveBeenCalled();
  expect(document.querySelector("iframe[data-native-saved-reader]")).toBeNull();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeUndefined();
  history.replaceState(null, "", previousPath);
});

it("expires a restored grant without renewing it on local reads", async () => {
  vi.useFakeTimers();
  state.scope = JSON.stringify([window.location.origin, "server"]);
  state.grant = {
    serverOrigin: window.location.origin,
    serverIdentity: "server",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: ["project", catalog.personalProject.id],
    threadIds: ["t1"],
    issuedAt: Date.now() - 1000,
    expiresAt: Date.now() + 1000,
  };
  state.fetch.mockImplementation(() => new Promise(() => {}));
  dispose = startEnrolledChatSynchronization(client);
  await vi.advanceTimersByTimeAsync(1);
  expect(getThreadOpenReadAuthority("t1")?.source).toBe("grant");
  await vi.advanceTimersByTimeAsync(1000);
  expect(getThreadOpenReadAuthority("t1")).toBeNull();
  expect(state.nativeClear).toHaveBeenCalled();
  expect(state.clear).toHaveBeenCalled();
});

it("restores the existing grant after a live connection fails without requiring a reopen", async () => {
  vi.useFakeTimers();
  state.scope = JSON.stringify([window.location.origin, "server"]);
  dispose = startEnrolledChatSynchronization(client);
  await vi.advanceTimersByTimeAsync(1);
  expect(getThreadOpenReadAuthority()?.source).toBe("live");
  state.grant = {
    serverOrigin: window.location.origin,
    serverIdentity: "server",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: ["project", catalog.personalProject.id],
    threadIds: ["t1"],
    issuedAt: Date.now() - 1000,
    expiresAt: Date.now() + 3600000,
  };
  state.fetch.mockRejectedValue(new TypeError("Offline"));
  await vi.advanceTimersByTimeAsync(60000);
  expect(getThreadOpenReadAuthority("t1")?.source).toBe("grant");
  expect(getThreadOpenReadAuthority("t2")).toBeNull();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeDefined();
});

it("immediately evicts already-mounted content when a confirmed catalog removes the thread", async () => {
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() => expect(getThreadOpenReadAuthority("t1")).not.toBeNull());
  client.setQueryData(threadQueryKey("t1"), {
    id: "t1",
    title: "must disappear",
  });
  client.setQueryData(
    threadTimelineQueryKey("t1"),
    makeThreadTimelineResponse({ runtimeId: "runtime" }),
  );
  client.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse(),
  );
  expect(getThreadOpenReadAuthority("t1")).toBeNull();
  expect(client.getQueryData(threadQueryKey("t1"))).toBeUndefined();
  expect(client.getQueryData(threadTimelineQueryKey("t1"))).toBeUndefined();
});

it("revokes the native preview on confirmed catalog shrink but stays quiet on routine refresh", async () => {
  const revoked = vi.fn();
  window.addEventListener("omnyo-saved-read-revoked", revoked);

  try {
    dispose = startEnrolledChatSynchronization(client);
    await waitFor(() =>
      expect(getThreadOpenReadAuthority("t1")).not.toBeNull(),
    );
    expect(revoked).not.toHaveBeenCalled();
    await client.fetchQuery({
      queryKey: sidebarNavigationQueryKey(),
      queryFn: async () => makeSidebarBootstrapResponse(),
      staleTime: 0,
    });
    expect(revoked).toHaveBeenCalledOnce();
    expect(getThreadOpenReadAuthority("t1")).toBeNull();
    expect(
      client
        .getQueryData<ReturnType<typeof makeSidebarBootstrapResponse>>(
          sidebarNavigationQueryKey(),
        )
        ?.projects.flatMap((project) => project.threads)
        .some((thread) => thread.id === "t1"),
    ).toBe(false);
  } finally {
    window.removeEventListener("omnyo-saved-read-revoked", revoked);
  }
});

it("does not clear snapshots, prune displays, or re-seed on steady-state 60s refreshes or unchanged sidebar updates", async () => {
  vi.useFakeTimers();
  dispose = startEnrolledChatSynchronization(client);
  await vi.advanceTimersByTimeAsync(1);
  expect(getEnrolledChatSyncStatus().phase).toBe("authorized");

  state.clear.mockClear();
  state.seedSnapshots.mockClear();
  state.pruneDisplays.mockClear();

  await vi.advanceTimersByTimeAsync(60_000);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.clear).not.toHaveBeenCalled();
  expect(state.seedSnapshots).not.toHaveBeenCalled();
  expect(state.pruneDisplays).not.toHaveBeenCalled();

  client.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: "project",
          threads: [
            { ...threads[0]!, updatedAt: threads[0]!.updatedAt + 1_000 },
            ...threads.slice(1),
          ],
        }),
      ],
    }),
  );

  expect(state.clear).not.toHaveBeenCalled();
  expect(state.seedSnapshots).not.toHaveBeenCalled();
  expect(state.pruneDisplays).not.toHaveBeenCalled();
  expect(getThreadOpenReadAuthority()?.source).toBe("live");
});

it("clears the native read grant on optimistic catalog shrink without firing saved-read-revoked early", async () => {
  const revoked = vi.fn();
  window.addEventListener("omnyo-saved-read-revoked", revoked);

  try {
    dispose = startEnrolledChatSynchronization(client);
    await waitFor(() =>
      expect(getThreadOpenReadAuthority("t0")).not.toBeNull(),
    );
    client.setQueryData(
      threadTimelineQueryKey("t0"),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );
    client.setQueryData(
      threadTimelineQueryKey("t1"),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );
    state.nativeClear.mockClear();
    state.clear.mockClear();

    client.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        projects: [
          makeProjectWithThreadsResponse({
            id: "project",
            threads: threads.slice(1),
          }),
        ],
      }),
    );

    expect(state.nativeClear).toHaveBeenCalledOnce();
    expect(state.clear).toHaveBeenCalledOnce();
    expect(getThreadOpenReadAuthority("t0")).toBeNull();
    expect(client.getQueryData(threadTimelineQueryKey("t0"))).toBeUndefined();
    expect(getThreadOpenReadAuthority("t1")).not.toBeNull();
    expect(client.getQueryData(threadTimelineQueryKey("t1"))).toBeDefined();
    expect(revoked).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("omnyo-saved-read-revoked", revoked);
  }
});

it("does not double-wipe caches across authorized -> pending -> authorized, and still revokes on pending -> denied", async () => {
  const revoked = vi.fn();
  window.addEventListener("omnyo-saved-read-revoked", revoked);

  try {
    dispose = startEnrolledChatSynchronization(client);
    await waitFor(() =>
      expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
    );
    state.clear.mockClear();

    const removeQueriesSpy = vi.spyOn(client, "removeQueries");

    state.scope = null;
    state.status = "pending";

    for (const listener of state.listeners) listener();
    expect(client.getQueryData(sidebarNavigationQueryKey())).toBeUndefined();
    expect(state.clear).not.toHaveBeenCalled();
    expect(revoked).not.toHaveBeenCalled();
    expect(removeQueriesSpy).toHaveBeenCalled();

    removeQueriesSpy.mockClear();
    const normalFetch = state.fetch.getMockImplementation()!;
    state.fetch.mockImplementation(() => new Promise(() => {}));
    state.scope = "enrolled";
    state.status = "authorized";

    for (const listener of state.listeners) listener();
    await Promise.resolve();
    expect(removeQueriesSpy).not.toHaveBeenCalled();

    state.fetch.mockImplementation(normalFetch);
    dispose();
    dispose = startEnrolledChatSynchronization(client);
    await waitFor(() =>
      expect(getEnrolledChatSyncStatus().phase).toBe("authorized"),
    );

    state.scope = null;
    state.status = "pending";

    for (const listener of state.listeners) listener();
    state.clear.mockClear();
    state.nativeClear.mockClear();
    revoked.mockClear();

    state.status = "denied";

    for (const listener of state.listeners) listener();
    expect(revoked).toHaveBeenCalledOnce();
    expect(state.nativeClear).toHaveBeenCalled();
    expect(state.clear).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("omnyo-saved-read-revoked", revoked);
  }
});

it("ignores team members removal and idle 5-minute GC while still revoking on explicit authority removal", async () => {
  vi.useFakeTimers();
  dispose = startEnrolledChatSynchronization(client);
  await vi.advanceTimersByTimeAsync(1);
  expect(getEnrolledChatSyncStatus().phase).toBe("authorized");

  client.setQueryData(teamMembersQueryKey(), { members: [] });
  client.removeQueries({ queryKey: teamMembersQueryKey(), exact: true });
  expect(getThreadOpenReadAuthority()?.source).toBe("live");
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeDefined();

  const visibilityDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState",
  );

  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "hidden",
  });

  try {
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(client.getQueryData(threadOpenRuntimeIdentityQueryKey())).toBe(
      "runtime",
    );
    expect(getThreadOpenReadAuthority()?.source).toBe("live");
  } finally {
    if (visibilityDescriptor) {
      Object.defineProperty(document, "visibilityState", visibilityDescriptor);
    } else {
      Reflect.deleteProperty(document, "visibilityState");
    }
  }

  const normalFetch = state.fetch.getMockImplementation()!;
  client.setQueryData(teamMeQueryKey(), {
    userId: "member",
    role: "member",
    hasExecutionHost: true,
  });
  state.fetch.mockImplementation(() => new Promise(() => {}));
  client.removeQueries({ queryKey: teamMeQueryKey(), exact: true });
  expect(getThreadOpenReadAuthority()).toBeNull();

  state.fetch.mockImplementation(normalFetch);
  dispose();
  dispose = startEnrolledChatSynchronization(client);
  await vi.advanceTimersByTimeAsync(1);
  expect(getThreadOpenReadAuthority()?.source).toBe("live");

  state.fetch.mockImplementation(() => new Promise(() => {}));
  client.removeQueries({
    queryKey: threadOpenRuntimeIdentityQueryKey(),
    exact: true,
  });
  expect(getThreadOpenReadAuthority()).toBeNull();
});

it("narrows only the missing thread on a single-thread 404 while still revoking the whole session on 401/403", async () => {
  dispose = startEnrolledChatSynchronization(client);
  await waitFor(() => expect(getThreadOpenReadAuthority("t1")).not.toBeNull());
  client.setQueryData(
    threadTimelineQueryKey("t1"),
    makeThreadTimelineResponse({ runtimeId: "runtime" }),
  );
  client.setQueryData(
    threadTimelineQueryKey("t2"),
    makeThreadTimelineResponse({ runtimeId: "runtime" }),
  );
  state.nativeClear.mockClear();
  state.clear.mockClear();

  await client
    .fetchQuery({
      queryKey: threadTimelineQueryKey("t1"),
      queryFn: async () => {
        throw new OmnyoHttpError({
          status: 404,
          message: "Not found",
          body: null,
          code: null,
        });
      },
    })
    .catch(() => {});

  expect(getThreadOpenReadAuthority("t1")).toBeNull();
  expect(client.getQueryData(threadTimelineQueryKey("t1"))).toBeUndefined();
  expect(state.nativeClear).toHaveBeenCalledOnce();
  expect(state.clear).toHaveBeenCalledOnce();
  expect(getThreadOpenReadAuthority("t2")).not.toBeNull();
  expect(client.getQueryData(threadTimelineQueryKey("t2"))).toBeDefined();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeDefined();

  state.fetch.mockImplementation(() => new Promise(() => {}));
  await client
    .fetchQuery({
      queryKey: threadTimelineQueryKey("t2"),
      queryFn: async () => {
        throw new OmnyoHttpError({
          status: 403,
          message: "Forbidden",
          body: null,
          code: null,
        });
      },
    })
    .catch(() => {});

  expect(getThreadOpenReadAuthority()).toBeNull();
  expect(client.getQueryData(sidebarNavigationQueryKey())).toBeUndefined();
  expect(client.getQueryData(threadTimelineQueryKey("t2"))).toBeUndefined();
});

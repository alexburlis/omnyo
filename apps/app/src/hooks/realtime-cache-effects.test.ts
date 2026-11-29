import { machineEnvironmentQueryKey } from "./queries/query-keys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryObserver, type QueryKey } from "@tanstack/react-query";
import {
  ENVIRONMENT_CHANGE_KINDS,
  HOST_CHANGE_KINDS,
  PROJECT_CHANGE_KINDS,
  SYSTEM_CHANGE_KINDS,
  THREAD_CHANGE_KINDS,
  type EnvironmentChangeKind,
  type HostChangeKind,
  type ProjectChangeKind,
  type SystemChangeKind,
  type ThreadChangeKind,
  type ThreadChangeMetadata,
} from "@omnyo/domain";
import type { QueryClient } from "@tanstack/react-query";
import type { CommandCatalogResponse } from "@omnyo/server-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import {
  makeEnvironment,
  makeThreadListEntry,
} from "@omnyo/test-helpers/domain-fixtures";
import { createAppQueryClient } from "@/lib/query-client";
import { invalidateProjectSourceQueries } from "./cache-owners/mutation-cache-effects";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { hasThreadTimelineUnseenEvents } from "./cache-owners/thread-timeline-unseen-events";
import {
  INBOX_SNAPSHOT_QUERY_KEY,
  INBOX_SNAPSHOT_QUERY_POLICY,
} from "./cache-owners/inbox-snapshot-cache-owner";
import {
  archivedThreadsListQueryKey,
  environmentDiffFilesQueryKey,
  environmentDiffPatchQueryKey,
  environmentPullRequestQueryKey,
  environmentQueryKey,
  environmentWorkStatusQueryKey,
  hostPathExistenceQueryKey,
  hostsQueryKey,
  projectPathsQueryKey,
  projectCommandCatalogQueryKey,
  projectFilePreviewQueryKey,
  projectPromptHistoryQueryKey,
  projectSourceBranchesQueryKey,
  projectsQueryKey,
  serverMoveStatusQueryKey,
  shelvedThreadsListQueryKey,
  systemAppUpdateQueryKey,
  sidebarNavigationQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProvidersQueryKey,
  systemProviderCatalogQueryKey,
  threadDefaultExecutionOptionsQueryKey,
  threadPluginBootstrapQueryKey,
  threadConversationOutlineQueryKey,
  threadQueuedMessagesQueryKey,
  threadListQueryKey,
  threadPromptHistoryQueryKey,
  threadQueryKey,
  threadTabsQueryKey,
  threadSearchQueryKey,
  terminalsQueryKey,
  threadStorageFilePreviewQueryKey,
  threadStorageFilesQueryKey,
  threadStorageLocationQueryKey,
  threadStoragePathsQueryKey,
  threadTimelineQueryKey,
  threadTimelineQueryKeyPrefix,
  threadTimelineTurnSummaryDetailsQueryKey,
} from "./queries/query-keys";
import { pluginContributionsQueryKey } from "./queries/query-keys";
import { systemEnvironmentProvidersQueryKey } from "./queries/environment-provider-queries";
import {
  createRealtimeCacheEffects,
  resolveThreadInvalidationDebounce,
  type RealtimeCacheEffectsVisibility,
} from "./realtime-cache-effects";
import {
  REALTIME_ENVIRONMENT_CHANGE_REGISTRY,
  REALTIME_HOST_CHANGE_REGISTRY,
  REALTIME_PROJECT_CHANGE_REGISTRY,
  REALTIME_SYSTEM_CHANGE_REGISTRY,
  REALTIME_THREAD_CHANGE_REGISTRY,
} from "./cache-owners/realtime-cache-registry";

const PROJECT_PROMPT_HISTORY_THREAD_CHANGES = [
  "thread-created",
  "thread-deleted",
  "archived-changed",
] as const;

const NON_PROJECT_PROMPT_HISTORY_THREAD_CHANGES = [
  "parent-changed",
  "read-state-changed",
  "title-changed",
] as const;

interface CachedThreadListEntryFixture {
  hasPendingInteraction: boolean;
  id: string;
}

interface CachedSidebarNavigationProjectFixture {
  threads: CachedThreadListEntryFixture[];
}

interface CachedSidebarNavigationFixture {
  personalProject: CachedSidebarNavigationProjectFixture;
  projects: CachedSidebarNavigationProjectFixture[];
}

interface FakeVisibility extends RealtimeCacheEffectsVisibility {
  setVisible: (visible: boolean) => void;
}

const NO_THREAD_ACTIVITY = {
  activeBackgroundAgentCount: 0,
  activeBackgroundCommandCount: 0,
  activeGoalCount: 0,
  activePlanModeCount: 0,
  activeSubagentCount: 0,
  activeWorkflowCount: 0,
} as const;

const EMPTY_TIMELINE = {
  rows: [],
  timelinePage: {
    kind: "latest",
    topLevelLimit: 100,
    returnedOlderTopLevelRowCount: 0,
    hasOlderRows: false,
    olderCursor: null,
  },
} as const;

const EMPTY_SEARCH = {
  active: { results: [], total: 0 },
  archived: { results: [], total: 0 },
} as const;

const STORAGE_PREVIEW_OLD = {
  kind: "text",
  content: "old",
  mimeType: "text/plain",
  path: "notes.md",
  url: "/old",
} as const;

const STORAGE_PREVIEW_NEW = {
  kind: "text",
  content: "new",
  mimeType: "text/plain",
  path: "notes.md",
  url: "/new",
} as const;

function makeTurnSummaryKey(threadId = "thr_1", sourceSeqEnd = 2) {
  return threadTimelineTurnSummaryDetailsQueryKey({
    itemId: null,
    threadId,
    turnId: "turn_1",
    sourceSeqStart: 1,
    sourceSeqEnd,
  });
}

function makeStatusChange(
  status: "idle" | "active" = "active",
  updatedAt = 200,
  overrides: Record<string, unknown> = {},
) {
  return {
    activity: NO_THREAD_ACTIVITY,
    latestAttentionAt: 100,
    lastMessageAt: null,
    runtime: { displayStatus: status },
    status,
    updatedAt,
    ...overrides,
  };
}

function makeStatusRow(
  id = "thr_1",
  status: "idle" | "active" = "idle",
  updatedAt = 100,
  overrides: Record<string, unknown> = {},
) {
  return { id, ...makeStatusChange(status, updatedAt, overrides) };
}

function createFakeVisibility(): FakeVisibility {
  let visible = true;
  const listeners = new Set<() => void>();

  return {
    isDocumentVisible: () => visible,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setVisible: (nextVisible) => {
      visible = nextVisible;

      for (const listener of listeners) {
        listener();
      }
    },
  };
}

const contextCleanups = new Set<() => void>();

function createRealtimeEffectsTestContext(
  visibility?: RealtimeCacheEffectsVisibility,
) {
  const queryClient = createAppQueryClient({
    defaultOptions: {
      queries: {
        gcTime: Infinity,
        retry: false,
      },
    },
    showMutationErrorToasts: false,
  });

  const effects = createRealtimeCacheEffects({ queryClient, visibility });
  const unsubscribers: Array<() => void> = [];
  const firstProjectHistoryKey = projectPromptHistoryQueryKey("project-1");
  const secondProjectHistoryKey = projectPromptHistoryQueryKey("project-2");

  const terminalKey = terminalsQueryKey({
    kind: "thread",
    threadId: "thr_1",
  });

  queryClient.setQueryData(firstProjectHistoryKey, []);
  queryClient.setQueryData(secondProjectHistoryKey, []);
  queryClient.setQueryData(terminalKey, { sessions: [] });

  contextCleanups.add(() => {
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }

    effects.dispose();
    queryClient.clear();
  });

  const invalidated = (key: QueryKey) =>
    queryClient.getQueryState(key)?.isInvalidated;

  const watch = <TData>(
    queryKey: QueryKey,
    queryFn: (context: { signal: AbortSignal }) => Promise<TData>,
    extra: Record<string, unknown> = {},
  ) => {
    const observer = new QueryObserver<TData>(queryClient, {
      queryKey,
      queryFn: queryFn as never,
      staleTime: Infinity,
      ...extra,
    });

    const unsubscribe = observer.subscribe(() => {});
    unsubscribers.push(unsubscribe);

    return { observer, unsubscribe };
  };

  const emitThread = (
    id: string | undefined,
    changes: ThreadChangeKind[],
    metadata?: ThreadChangeMetadata & Record<string, unknown>,
  ) =>
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      ...(id === undefined ? {} : { id }),
      ...(metadata === undefined ? {} : { metadata }),
      changes,
    });

  const emitEnv = (id: string, changes: EnvironmentChangeKind[]) =>
    effects.handleChanged({
      type: "changed",
      entity: "environment",
      id,
      changes,
    });

  const emitProject = (id: string | undefined, changes: ProjectChangeKind[]) =>
    effects.handleChanged({
      type: "changed",
      entity: "project",
      ...(id === undefined ? {} : { id }),
      changes,
    });

  const emitHost = (changes: HostChangeKind[], id?: string) =>
    effects.handleChanged({
      type: "changed",
      entity: "host",
      ...(id === undefined ? {} : { id }),
      changes,
    });

  const emitSystem = (changes: SystemChangeKind[]) =>
    effects.handleChanged({ type: "changed", entity: "system", changes });

  return {
    effects,
    emitEnv,
    emitHost,
    emitProject,
    emitSystem,
    emitThread,
    firstProjectHistoryKey,
    invalidated,
    queryClient,
    secondProjectHistoryKey,
    terminalKey,
    watch,
  };
}

describe("createRealtimeCacheEffects", () => {
  it("catches up command readiness after an initial snapshot is already in flight", async () => {
    vi.useFakeTimers();

    const { emitSystem, watch } = createRealtimeEffectsTestContext();

    const key = projectCommandCatalogQueryKey(
      "project-1",
      "codex",
      "env-1",
      null,
    );

    const preparing: CommandCatalogResponse = {
      state: "preparing",
      commands: [],
    };

    const ready: CommandCatalogResponse = {
      state: "ready",
      commands: [
        {
          name: "project-check",
          source: "command",
          origin: "project",
          description: null,
          argumentHint: null,
        },
      ],
    };

    const firstSnapshot = createDeferredPromise<CommandCatalogResponse>();
    const signals: AbortSignal[] = [];

    const queryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return signals.length === 1
        ? firstSnapshot.promise
        : Promise.resolve(ready);
    });

    const { observer } = watch(key, queryFn);

    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);

    emitSystem(["command-catalog-changed"]);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    firstSnapshot.resolve(preparing);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(observer.getCurrentResult().data).toEqual(ready);
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    "environment-created",
    "environment-deleted",
    "metadata-changed",
    "status-changed",
  ] as const)(
    "drops commands from the previous workspace after %s",
    (change) => {
      vi.useFakeTimers();
      const { emitEnv, queryClient } = createRealtimeEffectsTestContext();

      const changed = projectCommandCatalogQueryKey(
        "project-1",
        "codex",
        "env-1",
        null,
      );

      const other = projectCommandCatalogQueryKey(
        "project-1",
        "codex",
        "env-2",
        null,
      );

      const data = { state: "ready", commands: [{ name: "old-workspace" }] };
      queryClient.setQueryData(changed, data);
      queryClient.setQueryData(other, data);

      emitEnv("env-1", [change]);
      vi.advanceTimersByTime(250);

      expect(queryClient.getQueryData(changed)).toBeUndefined();
      expect(queryClient.getQueryData(other)).toEqual(data);
    },
  );

  it.each(["realtime", "mutation"] as const)(
    "drops only the affected project's command rows after a %s source change",
    (origin) => {
      const { emitProject, queryClient } = createRealtimeEffectsTestContext();

      const changed = projectCommandCatalogQueryKey(
        "project-1",
        "codex",
        null,
        "host-1",
      );

      const other = projectCommandCatalogQueryKey(
        "project-2",
        "codex",
        null,
        "host-1",
      );

      const data = { state: "ready", commands: [{ name: "old-workspace" }] };
      queryClient.setQueryData(changed, data);
      queryClient.setQueryData(other, data);

      if (origin === "mutation") {
        invalidateProjectSourceQueries({ queryClient, projectId: "project-1" });
      } else {
        emitProject("project-1", ["project-sources-changed"]);
      }

      expect(queryClient.getQueryData(changed)).toBeUndefined();
      expect(queryClient.getQueryData(other)).toEqual(data);
    },
  );

  it.each(
    [
      threadStorageFilesQueryKey("thread-1"),
      threadStorageLocationQueryKey("thread-1"),
      threadStoragePathsQueryKey("thread-1"),
      threadStorageFilePreviewQueryKey("thread-1", "notes.md"),
    ].map((queryKey) => ({ queryKey })),
  )(
    "recovers a failed active $queryKey query when the host reconnects",
    async ({ queryKey }) => {
      const { effects, queryClient } = createRealtimeEffectsTestContext();

      const queryFn = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(new Error("Host is paused."))
        .mockResolvedValue("loaded");

      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      });

      const unsubscribe = observer.subscribe(() => {});

      try {
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().isError).toBe(true),
        );

        effects.handleChanged({
          type: "changed",
          entity: "host",
          id: "host-1",
          changes: ["host-disconnected"],
        });
        expect(queryFn).toHaveBeenCalledTimes(1);

        effects.handleChanged({
          type: "changed",
          entity: "host",
          id: "host-1",
          changes: ["host-connected"],
        });

        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toBe("loaded"),
        );
        expect(observer.getCurrentResult().isError).toBe(false);
        expect(queryFn).toHaveBeenCalledTimes(2);
      } finally {
        unsubscribe();
        effects.dispose();
        queryClient.clear();
      }
    },
  );

  it("isolates project workspace caches between selected hosts", () => {
    expect(
      projectPathsQueryKey("project-1", null, "host-a", "src", 8, true, true),
    ).not.toEqual(
      projectPathsQueryKey("project-1", null, "host-b", "src", 8, true, true),
    );
    expect(
      projectCommandCatalogQueryKey("project-1", "codex", null, "host-a"),
    ).not.toEqual(
      projectCommandCatalogQueryKey("project-1", "codex", null, "host-b"),
    );
    expect(
      projectFilePreviewQueryKey("project-1", null, "host-a", "README.md"),
    ).not.toEqual(
      projectFilePreviewQueryKey("project-1", null, "host-b", "README.md"),
    );
  });

  afterEach(() => {
    for (const cleanup of contextCleanups) {
      cleanup();
    }

    contextCleanups.clear();
    vi.useRealTimers();
  });

  it.each<
    [
      string,
      readonly string[],
      Record<string, { dirty: readonly unknown[] } | undefined>,
    ]
  >([
    ["thread", THREAD_CHANGE_KINDS, REALTIME_THREAD_CHANGE_REGISTRY],
    [
      "environment",
      ENVIRONMENT_CHANGE_KINDS,
      REALTIME_ENVIRONMENT_CHANGE_REGISTRY,
    ],
    ["project", PROJECT_CHANGE_KINDS, REALTIME_PROJECT_CHANGE_REGISTRY],
    ["host", HOST_CHANGE_KINDS, REALTIME_HOST_CHANGE_REGISTRY],
    ["system", SYSTEM_CHANGE_KINDS, REALTIME_SYSTEM_CHANGE_REGISTRY],
  ])(
    "handles every realtime %s change or explicitly leaves the current web generation alone",
    (entity, changeKinds, registry) => {
      for (const changeKind of changeKinds) {
        if (entity === "system" && changeKind === "web-generation-changed") {
          expect(registry[changeKind]).toEqual({ dirty: [] });
          continue;
        }

        expect(registry[changeKind]?.dirty.length ?? 0).toBeGreaterThan(0);
      }
    },
  );

  it("refreshes only the server move status when a move changes", () => {
    const { emitSystem, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const statusKey = serverMoveStatusQueryKey();
    const configKey = systemConfigQueryKey();
    queryClient.setQueryData(statusKey, { move: null, lastMove: null });
    queryClient.setQueryData(configKey, {});

    emitSystem(["server-move-changed"]);

    expect(invalidated(statusKey)).toBe(true);
    expect(invalidated(configKey)).toBe(false);
  });

  it("refreshes only the app update status when the launcher reports progress", () => {
    const { emitSystem, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const statusKey = systemAppUpdateQueryKey();
    const configKey = systemConfigQueryKey();
    queryClient.setQueryData(statusKey, {});
    queryClient.setQueryData(configKey, {});

    emitSystem(["app-update-changed"]);

    expect(invalidated(statusKey)).toBe(true);
    expect(invalidated(configKey)).toBe(false);
  });

  it("invalidates the affected thread tabs when another client changes them", () => {
    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const tabsKey = threadTabsQueryKey("thr_1");
    queryClient.setQueryData(tabsKey, { revision: 1, tabs: [] });

    emitThread("thr_1", ["tabs-changed"]);

    expect(invalidated(tabsKey)).toBe(true);
  });

  it("keeps provider pickers cached on unrelated plugins-changed events", () => {
    const { emitSystem, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const contributionsKey = pluginContributionsQueryKey();
    queryClient.setQueryData(contributionsKey, {
      threadActions: [],
      mentionProviders: [],
    });

    const commandsKey = projectCommandCatalogQueryKey(
      "project-1",
      "codex",
      "environment-1",
      null,
    );

    queryClient.setQueryData(commandsKey, { state: "ready", commands: [] });
    const providersKey = systemProvidersQueryKey({ hostId: "host-1" });
    queryClient.setQueryData(providersKey, []);

    const executionOptionsKey = systemExecutionOptionsQueryKey({
      environmentId: "environment-1",
      hostId: "host-1",
      providerId: "codex",
    });

    queryClient.setQueryData(executionOptionsKey, {});
    const environmentProvidersKey = systemEnvironmentProvidersQueryKey();
    queryClient.setQueryData(environmentProvidersKey, []);

    emitSystem(["plugins-changed"]);

    expect(invalidated(contributionsKey)).toBe(true);
    expect(invalidated(commandsKey)).toBe(true);
    expect(invalidated(environmentProvidersKey)).toBe(true);
    expect(invalidated(providersKey)).toBe(false);
    expect(invalidated(executionOptionsKey)).toBe(false);
  });

  it("refreshes cached access configuration when an installed plugin is disabled", async () => {
    const { emitSystem, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const key = systemConfigQueryKey();

    const initial = {
      serverAccess: {
        providers: [{ id: "relay", availability: { status: "available" } }],
      },
    };

    const removed = { serverAccess: { providers: [] } };
    queryClient.setQueryData(key, initial);
    watch(key, async () => removed);

    emitSystem(["plugins-changed"]);
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(key)).toEqual(removed),
    );
  });

  it("invalidates provider pickers on provider registration changes", () => {
    const { emitSystem, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const providersKey = systemProvidersQueryKey({ hostId: "host-1" });
    const providerCatalogKey = systemProviderCatalogQueryKey();
    queryClient.setQueryData(providersKey, []);
    queryClient.setQueryData(providerCatalogKey, []);

    const executionOptionsKey = systemExecutionOptionsQueryKey({
      environmentId: "environment-1",
      hostId: "host-1",
      providerId: "codex",
    });

    queryClient.setQueryData(executionOptionsKey, {});

    emitSystem(["provider-registrations-changed"]);

    expect(invalidated(providersKey)).toBe(true);
    expect(invalidated(providerCatalogKey)).toBe(true);
    expect(invalidated(executionOptionsKey)).toBe(true);
  });

  describe("host-scoped execution options", () => {
    function seedExecutionOptions(
      queryClient: QueryClient,
      primaryHostId: string | null,
    ) {
      queryClient.setQueryData(systemConfigQueryKey(), { primaryHostId });

      for (const [id, hostId] of [
        ["env-a", "host-a"],
        ["env-b", "host-b"],
      ]) {
        queryClient.setQueryData(
          environmentQueryKey(id),
          makeEnvironment({ id, hostId }),
        );
      }

      const keys = Object.entries({
        hostA: { environmentId: null, hostId: "host-a" },
        hostB: { environmentId: null, hostId: "host-b" },
        envHostA: { environmentId: "env-a", hostId: null },
        envHostB: { environmentId: "env-b", hostId: null },
        envUnknown: { environmentId: "env-unknown", hostId: null },
        primary: { environmentId: null, hostId: null },
      }).map(
        ([name, routing]) =>
          [
            name,
            systemExecutionOptionsQueryKey({ ...routing, providerId: "codex" }),
          ] as const,
      );

      for (const [, queryKey] of keys) {
        queryClient.setQueryData(queryKey, {});
      }

      return () =>
        keys
          .filter(
            ([, queryKey]) =>
              queryClient.getQueryState(queryKey)?.isInvalidated,
          )
          .map(([name]) => name)
          .sort();
    }

    it.each([
      {
        id: "host-a",
        primaryHostId: "host-a",
        expected: ["envHostA", "envUnknown", "hostA", "primary"],
      },
      {
        id: "host-a",
        primaryHostId: "host-b",
        expected: ["envHostA", "envUnknown", "hostA"],
      },
      {
        id: "host-a",
        primaryHostId: null,
        expected: ["envHostA", "envUnknown", "hostA", "primary"],
      },
      {
        id: undefined,
        primaryHostId: "host-b",
        expected: [
          "envHostA",
          "envHostB",
          "envUnknown",
          "hostA",
          "hostB",
          "primary",
        ],
      },
    ])(
      "refreshes only matching catalogs on a catalog push from $id while the primary host is $primaryHostId",
      ({ id, primaryHostId, expected }) => {
        const { emitHost, queryClient } = createRealtimeEffectsTestContext();

        const invalidatedKeys = seedExecutionOptions(
          queryClient,
          primaryHostId,
        );

        emitHost(["provider-model-catalog-changed"], id);

        expect(invalidatedKeys()).toEqual(expected);
      },
    );

    it("refreshes hosts and providers but not catalogs when a host disconnects", () => {
      const { emitHost, invalidated, queryClient } =
        createRealtimeEffectsTestContext();

      const invalidatedKeys = seedExecutionOptions(queryClient, "host-a");
      const providersKey = systemProvidersQueryKey({ hostId: "host-a" });
      queryClient.setQueryData(hostsQueryKey(), []);
      queryClient.setQueryData(providersKey, []);

      emitHost(["host-disconnected"], "host-a");

      expect(invalidated(hostsQueryKey())).toBe(true);
      expect(invalidated(providersKey)).toBe(true);
      expect(invalidatedKeys()).toEqual([]);
    });
  });

  it("invalidates timelines when config changes provider event visibility", () => {
    const { emitSystem, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const configKey = systemConfigQueryKey();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const summaryKey = makeTurnSummaryKey();

    queryClient.setQueryData(configKey, {});
    queryClient.setQueryData(timelineKey, {});
    queryClient.setQueryData(summaryKey, {});

    const environmentKeys = [null, "project-a", "project-b"].map((projectId) =>
      machineEnvironmentQueryKey(projectId),
    );

    for (const key of environmentKeys) queryClient.setQueryData(key, {});

    emitSystem(["config-changed"]);

    expect(invalidated(configKey)).toBe(true);
    expect(invalidated(timelineKey)).toBe(true);
    expect(invalidated(summaryKey)).toBe(true);

    for (const key of environmentKeys) expect(invalidated(key)).toBe(true);
  });

  it.each(PROJECT_PROMPT_HISTORY_THREAD_CHANGES)(
    "invalidates all cached project prompt histories for %s thread events",
    (change) => {
      vi.useFakeTimers();

      const {
        emitThread,
        firstProjectHistoryKey,
        invalidated,
        secondProjectHistoryKey,
      } = createRealtimeEffectsTestContext();

      emitThread("thr_1", [change]);

      expect(invalidated(firstProjectHistoryKey)).not.toBe(true);
      expect(invalidated(secondProjectHistoryKey)).not.toBe(true);

      vi.advanceTimersByTime(50);

      expect(invalidated(firstProjectHistoryKey)).toBe(true);
      expect(invalidated(secondProjectHistoryKey)).toBe(true);
    },
  );

  it("uses thread project metadata to invalidate only the affected project prompt history", () => {
    vi.useFakeTimers();

    const {
      emitThread,
      firstProjectHistoryKey,
      invalidated,
      secondProjectHistoryKey,
    } = createRealtimeEffectsTestContext();

    emitThread("thr_1", ["thread-created"], { projectId: "project-1" });
    vi.advanceTimersByTime(50);

    expect(invalidated(firstProjectHistoryKey)).toBe(true);
    expect(invalidated(secondProjectHistoryKey)).not.toBe(true);
  });

  it("invalidates the shelved list when another client shelves or unshelves a thread", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const shelvedListKey = shelvedThreadsListQueryKey();

    const otherProjectListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });

    queryClient.setQueryData(shelvedListKey, { pageParams: [0], pages: [[]] });
    queryClient.setQueryData(otherProjectListKey, []);

    emitThread("thr_1", ["shelf-state-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(50);

    expect(invalidated(shelvedListKey)).toBe(true);
    expect(invalidated(otherProjectListKey)).not.toBe(true);
  });

  it("uses thread project metadata to invalidate affected project and global thread lists", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const firstProjectArchivedThreadListKey = archivedThreadsListQueryKey({
      projectId: "project-1",
    });

    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });

    const globalActiveThreadListKey = threadListQueryKey({ archived: false });

    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(firstProjectArchivedThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);
    queryClient.setQueryData(globalActiveThreadListKey, []);

    emitThread("thr_1", ["title-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(50);

    expect(invalidated(firstProjectThreadListKey)).toBe(true);
    expect(invalidated(firstProjectArchivedThreadListKey)).toBe(true);
    expect(invalidated(globalActiveThreadListKey)).toBe(true);
    expect(invalidated(secondProjectThreadListKey)).not.toBe(true);
  });

  it("invalidates cached thread search results only once a turn completes, not on every appended batch", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });

    queryClient.setQueryData(threadSearchKey, EMPTY_SEARCH);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/completed"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(50);

    expect(invalidated(threadSearchKey)).toBe(false);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/completed", "turn/completed"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(50);

    expect(invalidated(threadSearchKey)).toBe(true);
  });

  it("refreshes an open search once per flush without aborting the request in flight, then once it settles", async () => {
    vi.useFakeTimers();
    const visibility = createFakeVisibility();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext(visibility);

    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });

    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];

    const searchQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });

    watch(threadSearchKey, searchQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    visibility.setVisible(false);

    for (const threadId of ["thr_1", "thr_2"]) {
      emitThread(threadId, ["events-appended"], {
        eventTypes: ["turn/completed"],
        projectId: "project-1",
      });
    }

    visibility.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);

    const searchInvalidations = invalidateSpy.mock.calls.filter(
      ([filters]) =>
        JSON.stringify(filters?.queryKey) ===
        JSON.stringify([threadSearchKey[0]]),
    );

    expect(searchInvalidations).toHaveLength(2);
    expect(searchInvalidations[0]?.[1]).toEqual({ cancelRefetch: false });
    expect(signals[0]?.aborted).toBe(false);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    resolveFetches[0]?.(EMPTY_SEARCH);
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    resolveFetches[1]?.(EMPTY_SEARCH);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);

    invalidateSpy.mockRestore();
  });

  it("refetches an in-flight search once it settles after a status change instead of aborting it", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });

    const idleResponse = {
      active: { results: [{ id: "thr_1", status: "idle" }], total: 1 },
      archived: { results: [], total: 0 },
    };

    const activeResponse = {
      active: { results: [{ id: "thr_1", status: "active" }], total: 1 },
      archived: { results: [], total: 0 },
    };

    queryClient.setQueryData(threadSearchKey, idleResponse);
    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];

    const searchQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });

    const { observer: searchObserver } = watch(threadSearchKey, searchQueryFn);
    void searchObserver.refetch();
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange: makeStatusChange("active", 200),
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(signals[0]?.aborted).toBe(false);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    resolveFetches[0]?.(idleResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(threadSearchKey)).toEqual(idleResponse);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    resolveFetches[1]?.(activeResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(threadSearchKey)).toEqual(activeResponse);
    expect(invalidated(threadSearchKey)).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    { cachedSequence: 1, isBehind: true },
    { cachedSequence: 2, isBehind: false },
    { cachedSequence: 3, isBehind: false },
  ])(
    "compares unviewed timeline sequence $cachedSequence with the notified sequence without invalidating or refetching it mid-turn",
    async ({ cachedSequence, isBehind }) => {
      vi.useFakeTimers();

      const { emitThread, invalidated, queryClient, watch } =
        createRealtimeEffectsTestContext();

      const viewedTimelineKey = threadTimelineQueryKey("thr_viewed");
      const unviewedTimelineKey = threadTimelineQueryKey("thr_unviewed");
      queryClient.setQueryData(unviewedTimelineKey, {
        rows: [],
        maxSeq: cachedSequence,
      });

      const viewedTimelineQueryFn = vi.fn(async () => ({
        rows: [],
        maxSeq: 2,
      }));

      watch(viewedTimelineKey, viewedTimelineQueryFn);
      await vi.advanceTimersByTimeAsync(0);
      viewedTimelineQueryFn.mockClear();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

      for (const threadId of ["thr_viewed", "thr_unviewed"]) {
        emitThread(threadId, ["events-appended"], {
          eventTypes: ["item/completed"],
          projectId: "project-1",
          timelineSequence: 2,
        });
      }

      await vi.advanceTimersByTimeAsync(50);

      expect(invalidated(unviewedTimelineKey)).toBe(false);
      expect(hasThreadTimelineUnseenEvents(queryClient, "thr_unviewed")).toBe(
        isBehind,
      );
      expect(hasThreadTimelineUnseenEvents(queryClient, "thr_viewed")).toBe(
        false,
      );

      const unviewedInvalidations = invalidateSpy.mock.calls.filter(
        ([filters]) =>
          JSON.stringify(filters?.queryKey) ===
          JSON.stringify(threadTimelineQueryKeyPrefix("thr_unviewed")),
      );

      expect(unviewedInvalidations).toHaveLength(0);

      const viewedInvalidations = invalidateSpy.mock.calls.filter(
        ([filters]) =>
          JSON.stringify(filters?.queryKey) ===
          JSON.stringify(threadTimelineQueryKeyPrefix("thr_viewed")),
      );

      expect(viewedInvalidations).toHaveLength(1);
      expect(viewedInvalidations[0]?.[0]?.refetchType).toBeUndefined();
      expect(viewedTimelineQueryFn).toHaveBeenCalledTimes(1);

      invalidateSpy.mockRestore();
    },
  );

  it("refreshes the full conversation outline once at turn completion, not for streaming deltas", async () => {
    vi.useFakeTimers();
    const { emitThread, watch } = createRealtimeEffectsTestContext();
    const threadId = "thr_outline";
    const timelineQueryFn = vi.fn(async () => ({ rows: [] }));
    const outlineQueryFn = vi.fn(async () => ({ items: [], maxSeq: 1 }));

    watch(threadTimelineQueryKey(threadId), timelineQueryFn);
    watch(threadConversationOutlineQueryKey(threadId, "user"), outlineQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    timelineQueryFn.mockClear();
    outlineQueryFn.mockClear();

    emitThread(threadId, ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
      projectId: "project-1",
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(timelineQueryFn).toHaveBeenCalledTimes(1);
    expect(outlineQueryFn).not.toHaveBeenCalled();

    emitThread(threadId, ["events-appended"], {
      eventTypes: ["item/completed", "turn/completed"],
      projectId: "project-1",
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(timelineQueryFn).toHaveBeenCalledTimes(2);
    expect(outlineQueryFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    { changes: ["title-changed"], metadata: {}, fallback: "refetch" },
    { changes: ["queue-changed"], metadata: {}, fallback: "refetch" },
    { changes: ["interactions-changed"], metadata: {}, fallback: "refetch" },
    { changes: ["environment-changed"], metadata: {}, fallback: "refetch" },
    { changes: ["read-state-changed"], metadata: {}, fallback: "stale" },
    {
      changes: ["events-appended"],
      metadata: { backgroundActivityChanged: true },
      fallback: "refetch",
    },
  ] as const)(
    "applies the thread list entry from $changes instead of refetching the sidebar",
    async ({ changes, metadata, fallback }) => {
      vi.useFakeTimers();

      const { emitThread, invalidated, watch } =
        createRealtimeEffectsTestContext();

      const cached = makeThreadListEntry({
        id: "thr_1",
        projectId: "project-1",
        title: "Old title",
      });

      const sidebarQueryFn = vi.fn(async () => ({
        sections: [],
        personalProject: { id: "personal", threads: [] },
        projects: [{ id: "project-1", threads: [cached] }],
      }));

      const { observer } = watch(sidebarNavigationQueryKey(), sidebarQueryFn);
      await vi.advanceTimersByTimeAsync(0);
      sidebarQueryFn.mockClear();

      const listEntry = {
        ...cached,
        title: "New title",
        queuedWork: "waiting" as const,
        hasPendingInteraction: true,
      };

      emitThread("thr_1", [...changes], {
        ...metadata,
        projectId: "project-1",
        listEntry,
      });
      await vi.advanceTimersByTimeAsync(1_500);

      expect(sidebarQueryFn).not.toHaveBeenCalled();
      expect(invalidated(sidebarNavigationQueryKey())).toBe(false);
      expect(observer.getCurrentResult().data?.projects[0]?.threads[0]).toEqual(
        listEntry,
      );

      emitThread("thr_1", [...changes], {
        ...metadata,
        projectId: "project-1",
        listEntry: { ...listEntry, sectionId: "section-1" },
      });
      await vi.advanceTimersByTimeAsync(1_500);

      if (fallback === "refetch") {
        expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
      } else {
        expect(invalidated(sidebarNavigationQueryKey())).toBe(true);
      }
    },
  );

  it("marks archived thread lists stale without refetching them for status changes", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, watch } =
      createRealtimeEffectsTestContext();

    const activeListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const archivedListKey = archivedThreadsListQueryKey({
      projectId: "project-1",
    });

    const globalArchivedListKey = archivedThreadsListQueryKey({});
    const activeListQueryFn = vi.fn(async () => []);
    const archivedListQueryFn = vi.fn(async () => []);
    const globalArchivedListQueryFn = vi.fn(async () => []);

    watch(activeListKey, activeListQueryFn);
    watch(archivedListKey, archivedListQueryFn);
    watch(globalArchivedListKey, globalArchivedListQueryFn);

    await vi.advanceTimersByTimeAsync(0);
    activeListQueryFn.mockClear();
    archivedListQueryFn.mockClear();
    globalArchivedListQueryFn.mockClear();

    for (const change of ["status-changed", "title-changed"] as const) {
      emitThread("thr_1", [change], { projectId: "project-1" });
      await vi.advanceTimersByTimeAsync(50);
    }

    expect(activeListQueryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activeListQueryFn).toHaveBeenCalledTimes(2);
    expect(archivedListQueryFn).not.toHaveBeenCalled();
    expect(globalArchivedListQueryFn).not.toHaveBeenCalled();
    expect(invalidated(archivedListKey)).toBe(true);
    expect(invalidated(globalArchivedListKey)).toBe(true);

    emitThread("thr_1", ["archived-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(50);
    expect(archivedListQueryFn).toHaveBeenCalledTimes(1);
    expect(globalArchivedListQueryFn).toHaveBeenCalledTimes(1);
  });

  it.each(["thread detail", "sidebar navigation"] as const)(
    "refetches the active environment pull request from %s when a turn completes",
    async (cacheSource) => {
      vi.useFakeTimers();

      const { emitThread, queryClient, watch } =
        createRealtimeEffectsTestContext();

      const pullRequestKey = environmentPullRequestQueryKey("env-1");

      const nextPullRequest = {
        outcome: "available",
        pullRequest: { number: 42 },
      };

      const pullRequestQueryFn = vi.fn(async () => nextPullRequest);

      if (cacheSource === "thread detail") {
        queryClient.setQueryData(threadQueryKey("thr_1"), {
          environmentId: "env-1",
          id: "thr_1",
        });
      } else {
        queryClient.setQueryData(sidebarNavigationQueryKey(), {
          personalProject: { threads: [] },
          projects: [
            {
              threads: [{ environmentId: "env-1", id: "thr_1" }],
            },
          ],
        });
      }

      queryClient.setQueryData(pullRequestKey, { outcome: "absent" });
      watch(pullRequestKey, pullRequestQueryFn);

      emitThread("thr_1", ["events-appended"], {
        eventTypes: ["turn/completed"],
      });
      await vi.advanceTimersByTimeAsync(50);

      expect(pullRequestQueryFn).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(pullRequestKey)).toEqual(nextPullRequest);
    },
  );

  it("invalidates cached thread search results when environment metadata changes", () => {
    vi.useFakeTimers();

    const { emitEnv, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "branch-label",
    });

    queryClient.setQueryData(threadSearchKey, EMPTY_SEARCH);
    emitEnv("env_1", ["metadata-changed"]);
    vi.advanceTimersByTime(250);

    expect(invalidated(threadSearchKey)).toBe(true);
  });

  it("falls back to invalidating all cached thread lists when a thread list event has no project metadata", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });

    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);

    emitThread("thr_1", ["title-changed"]);
    vi.advanceTimersByTime(50);

    expect(invalidated(firstProjectThreadListKey)).toBe(true);
    expect(invalidated(secondProjectThreadListKey)).toBe(true);
  });

  it.each(NON_PROJECT_PROMPT_HISTORY_THREAD_CHANGES)(
    "does not invalidate cached project prompt histories for %s thread events",
    (change) => {
      vi.useFakeTimers();

      const {
        emitThread,
        firstProjectHistoryKey,
        invalidated,
        secondProjectHistoryKey,
      } = createRealtimeEffectsTestContext();

      emitThread("thr_1", [change]);
      vi.advanceTimersByTime(50);

      expect(invalidated(firstProjectHistoryKey)).not.toBe(true);
      expect(invalidated(secondProjectHistoryKey)).not.toBe(true);
    },
  );

  it("does not refetch active thread queries for read-state changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");

    const threadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const sidebarNavigationKey = sidebarNavigationQueryKey();
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(threadListKey, []);
    queryClient.setQueryData<CachedSidebarNavigationFixture>(
      sidebarNavigationKey,
      {
        projects: [{ threads: [] }],
        personalProject: { threads: [] },
      },
    );
    const threadQueryFn = vi.fn(async () => null);
    const threadListQueryFn = vi.fn(async () => []);

    const sidebarNavigationQueryFn = vi.fn(async () => ({
      projects: [],
      personalProject: { threads: [] },
    }));

    watch(threadKey, threadQueryFn);
    watch(threadListKey, threadListQueryFn);
    watch(sidebarNavigationKey, sidebarNavigationQueryFn);

    threadQueryFn.mockClear();
    threadListQueryFn.mockClear();
    sidebarNavigationQueryFn.mockClear();

    emitThread("thr_1", ["read-state-changed"]);
    vi.advanceTimersByTime(50);

    expect(threadQueryFn).not.toHaveBeenCalled();
    expect(threadListQueryFn).not.toHaveBeenCalled();
    expect(sidebarNavigationQueryFn).not.toHaveBeenCalled();
    expect(invalidated(threadKey)).toBe(true);
    expect(invalidated(threadListKey)).toBe(true);
    expect(invalidated(sidebarNavigationKey)).toBe(true);
  });

  it("refetches the active diff TOC and work-status queries while retaining rendered patch cache for work-status changes", async () => {
    vi.useFakeTimers();
    const { emitEnv, queryClient, watch } = createRealtimeEffectsTestContext();
    const diffFilesKey = environmentDiffFilesQueryKey("env-1", "all", "main");

    const diffPatchKey = environmentDiffPatchQueryKey(
      "env-1",
      "all",
      "main",
      "file.ts",
    );

    const workStatusKey = environmentWorkStatusQueryKey("env-1", "main");
    queryClient.setQueryData(diffFilesKey, {
      outcome: "available",
      files: [],
      shortstat: "1 file changed",
      mergeBaseRef: "base-ref",
    });
    queryClient.setQueryData(diffPatchKey, {
      path: "file.ts",
      patch: "diff --git a/file.ts b/file.ts\n",
      truncated: false,
    });
    queryClient.setQueryData(workStatusKey, null);

    const diffFilesQueryFn = vi.fn(async () => ({
      outcome: "available" as const,
      files: [],
      shortstat: "",
      mergeBaseRef: "base-ref",
    }));

    const workStatusQueryFn = vi.fn(async () => null);

    watch(diffFilesKey, diffFilesQueryFn);
    watch(workStatusKey, workStatusQueryFn);
    diffFilesQueryFn.mockClear();
    workStatusQueryFn.mockClear();

    emitEnv("env-1", ["work-status-changed"]);
    await vi.advanceTimersByTimeAsync(250);

    expect(diffFilesQueryFn).toHaveBeenCalledTimes(1);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(diffPatchKey)).toEqual({
      path: "file.ts",
      patch: "diff --git a/file.ts b/file.ts\n",
      truncated: false,
    });
  });

  it("does not refetch the environment pull request for work-status changes", async () => {
    vi.useFakeTimers();
    const { emitEnv, invalidated, watch } = createRealtimeEffectsTestContext();
    const pullRequestKey = environmentPullRequestQueryKey("env-1");
    const pullRequestQueryFn = vi.fn(async () => ({ outcome: "absent" }));

    watch(pullRequestKey, pullRequestQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    pullRequestQueryFn.mockClear();

    emitEnv("env-1", ["work-status-changed"]);
    await vi.advanceTimersByTimeAsync(500);

    expect(pullRequestQueryFn).not.toHaveBeenCalled();
    expect(invalidated(pullRequestKey)).toBe(false);
  });

  it("paces work-status refetches to one per second and never aborts the probe in flight", async () => {
    vi.useFakeTimers();
    const { emitEnv, watch } = createRealtimeEffectsTestContext();
    const workStatusKey = environmentWorkStatusQueryKey("env-1", "main");
    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];

    const workStatusQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });

    watch(workStatusKey, workStatusQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(1);
    resolveFetches[0]?.(null);
    await vi.advanceTimersByTimeAsync(0);

    const emitWorkStatusChanged = () =>
      emitEnv("env-1", ["work-status-changed"]);

    emitWorkStatusChanged();
    await vi.advanceTimersByTimeAsync(250);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(50);
    emitWorkStatusChanged();
    await vi.advanceTimersByTimeAsync(300);
    emitWorkStatusChanged();
    await vi.advanceTimersByTimeAsync(300);
    expect(signals[1]?.aborted).toBe(false);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(2);

    resolveFetches[1]?.(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(400);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(3);
    resolveFetches[2]?.(null);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(workStatusQueryFn).toHaveBeenCalledTimes(3);
  });

  it("refetches active thread storage preview queries for thread storage changes", async () => {
    vi.useFakeTimers();
    const { emitEnv, queryClient, watch } = createRealtimeEffectsTestContext();

    const storagePreviewKey = threadStorageFilePreviewQueryKey(
      "thr_1",
      "notes.md",
    );

    queryClient.setQueryData(threadQueryKey("thr_1"), {
      id: "thr_1",
      environmentId: "env-1",
    });
    queryClient.setQueryData(storagePreviewKey, STORAGE_PREVIEW_OLD);
    const storagePreviewQueryFn = vi.fn(async () => STORAGE_PREVIEW_NEW);

    watch(storagePreviewKey, storagePreviewQueryFn);
    storagePreviewQueryFn.mockClear();

    emitEnv("env-1", ["thread-storage-changed"]);
    await vi.advanceTimersByTimeAsync(250);

    expect(storagePreviewQueryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(storagePreviewKey)).toEqual(
      STORAGE_PREVIEW_NEW,
    );
  });

  it("refetches active thread storage preview queries when a thread environment changes", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const storagePreviewKey = threadStorageFilePreviewQueryKey(
      "thr_1",
      "notes.md",
    );

    queryClient.setQueryData(storagePreviewKey, STORAGE_PREVIEW_OLD);
    const storagePreviewQueryFn = vi.fn(async () => STORAGE_PREVIEW_NEW);

    watch(storagePreviewKey, storagePreviewQueryFn);
    storagePreviewQueryFn.mockClear();

    emitThread("thr_1", ["environment-changed"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(storagePreviewQueryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(storagePreviewKey)).toEqual(
      STORAGE_PREVIEW_NEW,
    );
  });

  it("refetches active thread default execution options when a thread environment changes", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const defaultOptionsKey = threadDefaultExecutionOptionsQueryKey("thr_1");

    const nextDefaults = {
      model: "gpt-5.5",
      permissionMode: "accept-edits",
      reasoningLevel: "high",
      serviceTier: "default",
      source: "client/turn/requested",
    };

    queryClient.setQueryData(defaultOptionsKey, {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    });
    const defaultOptionsQueryFn = vi.fn(async () => nextDefaults);

    watch(defaultOptionsKey, defaultOptionsQueryFn);
    defaultOptionsQueryFn.mockClear();

    emitThread("thr_1", ["environment-changed"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(defaultOptionsQueryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(defaultOptionsKey)).toEqual(nextDefaults);
  });

  it("refreshes execution defaults on accepted turns and supersedes an older read", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const key = threadDefaultExecutionOptionsQueryKey("thr_1");
    const signals: AbortSignal[] = [];
    const pending: Array<(value: { serviceTier: string }) => void> = [];

    const queryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise<{ serviceTier: string }>((resolve) =>
        pending.push(resolve),
      );
    });

    watch(key, queryFn, { staleTime: 0 });
    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["client/turn/requested"],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(signals[0]?.aborted).toBe(true);
    expect(queryFn).toHaveBeenCalledTimes(2);
    pending[1]?.({ serviceTier: "default" });
    await vi.advanceTimersByTimeAsync(0);
    pending[0]?.({ serviceTier: "fast" });
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(key)).toEqual({ serviceTier: "default" });
  });

  it("refreshes timeline immediately when status-changed rides the same publish", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(timelineKey, EMPTY_TIMELINE);

    emitThread(
      "thr_1",
      ["events-appended", "queue-changed", "status-changed"],
      {
        projectId: "project-1",
      },
    );

    expect(invalidated(threadKey)).toBe(true);
    expect(invalidated(timelineKey)).toBe(true);

    vi.advanceTimersByTime(50);
    expect(invalidated(timelineKey)).toBe(true);
  });

  it("leaves another thread's buffered invalidations debounced when a status flip flushes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const streamingTimelineKey = threadTimelineQueryKey("thr_streaming");
    const flippedThreadKey = threadQueryKey("thr_flipped");
    queryClient.setQueryData(flippedThreadKey, { id: "thr_flipped" });
    queryClient.setQueryData(streamingTimelineKey, EMPTY_TIMELINE);

    emitThread("thr_streaming", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
    });
    emitThread("thr_flipped", ["status-changed"]);

    expect(invalidated(flippedThreadKey)).toBe(true);
    expect(invalidated(streamingTimelineKey)).not.toBe(true);

    vi.advanceTimersByTime(50);
    expect(invalidated(streamingTimelineKey)).toBe(true);
  });

  it("applies an id-less immediate change with undefined metadata like the global flush path", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const projectAListKey = threadListQueryKey({
      archived: false,
      projectId: "project-a",
    });

    const projectBListKey = threadListQueryKey({
      archived: false,
      projectId: "project-b",
    });

    queryClient.setQueryData(projectAListKey, []);
    queryClient.setQueryData(projectBListKey, []);

    emitThread(undefined, ["status-changed"], { projectId: "project-a" });

    expect(invalidated(projectAListKey)).toBe(true);
    expect(invalidated(projectBListKey)).toBe(true);
  });

  it("invalidates timeline but not thread detail or prompt history for non-turn-request events", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");
    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    const turnDetailsKey = makeTurnSummaryKey("thr_1", 5);

    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(promptHistoryKey, []);
    queryClient.setQueryData(turnDetailsKey, { rows: [] });
    queryClient.setQueryData(timelineKey, EMPTY_TIMELINE);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["system/error"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(50);

    expect(invalidated(timelineKey)).toBe(true);
    expect(invalidated(threadKey)).not.toBe(true);
    expect(invalidated(promptHistoryKey)).not.toBe(true);
    expect(invalidated(turnDetailsKey)).not.toBe(true);
  });

  it("invalidates thread detail when background activity starts or settles", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");
    queryClient.setQueryData(threadKey, {
      activeBackgroundAgentCount: 0,
      id: "thr_1",
    });

    emitThread("thr_1", ["events-appended"], {
      backgroundActivityChanged: true,
      eventTypes: ["item/started"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(50);

    expect(invalidated(threadKey)).toBe(true);

    queryClient.setQueryData(threadKey, {
      activeBackgroundAgentCount: 1,
      id: "thr_1",
    });
    emitThread("thr_1", ["events-appended"], {
      backgroundActivityChanged: true,
      eventTypes: ["item/completed"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(50);

    expect(invalidated(threadKey)).toBe(true);
  });

  it("does not cancel active timeline refetches for repeated event invalidations", async () => {
    vi.useFakeTimers();
    const { emitThread, watch } = createRealtimeEffectsTestContext();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];

    const timelineQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });

    watch(timelineKey, timelineQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(timelineQueryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["system/error"],
      projectId: "project-1",
    });
    await vi.advanceTimersByTimeAsync(50);
    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/completed"],
      projectId: "project-1",
      timelineSequence: 2,
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(signals[0]?.aborted).toBe(false);
    expect(timelineQueryFn).toHaveBeenCalledTimes(1);

    resolveFetches[0]?.(EMPTY_TIMELINE);
    await vi.advanceTimersByTimeAsync(0);
    expect(timelineQueryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);

    expect(timelineQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);
    resolveFetches[1]?.(EMPTY_TIMELINE);
  });

  it("supersedes an in-flight timeline read when a turn completes", async () => {
    vi.useFakeTimers();
    const { emitThread, watch } = createRealtimeEffectsTestContext();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];

    const timelineQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });

    watch(timelineKey, timelineQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(timelineQueryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(signals[0]?.aborted).toBe(false);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["turn/completed"],
    });
    emitThread("thr_1", ["status-changed"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(signals[0]?.aborted).toBe(true);
    expect(timelineQueryFn).toHaveBeenCalledTimes(2);

    resolveFetches[1]?.(EMPTY_TIMELINE);
    await vi.advanceTimersByTimeAsync(1_500);

    expect(timelineQueryFn).toHaveBeenCalledTimes(2);
  });

  it("invalidates thread prompt history when a batched appended event includes a turn request", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    queryClient.setQueryData(promptHistoryKey, []);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["client/turn/requested"],
    });
    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["system/error"],
    });
    vi.advanceTimersByTime(50);

    expect(invalidated(promptHistoryKey)).toBe(true);
  });

  it("invalidates queued messages and prompt history but not thread detail for queue changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");
    const queuedMessagesKey = threadQueuedMessagesQueryKey("thr_1");
    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(queuedMessagesKey, []);
    queryClient.setQueryData(promptHistoryKey, []);

    emitThread("thr_1", ["queue-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(50);

    expect(invalidated(queuedMessagesKey)).toBe(true);
    expect(invalidated(promptHistoryKey)).toBe(true);
    expect(invalidated(threadKey)).not.toBe(true);
  });

  it("uses thread project metadata to mark only affected project thread lists stale for read-state changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });

    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);
    const firstProjectThreadListQueryFn = vi.fn(async () => []);
    const secondProjectThreadListQueryFn = vi.fn(async () => []);

    watch(firstProjectThreadListKey, firstProjectThreadListQueryFn);
    watch(secondProjectThreadListKey, secondProjectThreadListQueryFn);

    firstProjectThreadListQueryFn.mockClear();
    secondProjectThreadListQueryFn.mockClear();

    emitThread("thr_1", ["read-state-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(50);

    expect(firstProjectThreadListQueryFn).not.toHaveBeenCalled();
    expect(secondProjectThreadListQueryFn).not.toHaveBeenCalled();
    expect(invalidated(firstProjectThreadListKey)).toBe(true);
    expect(invalidated(secondProjectThreadListKey)).not.toBe(true);
  });

  it("patches cached thread list pending interaction state from notification metadata", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");

    const threadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const sidebarNavigationKey = sidebarNavigationQueryKey();
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(timelineKey, EMPTY_TIMELINE);
    queryClient.setQueryData<CachedThreadListEntryFixture[]>(threadListKey, [
      { hasPendingInteraction: false, id: "thr_1" },
    ]);
    queryClient.setQueryData<CachedSidebarNavigationFixture>(
      sidebarNavigationKey,
      {
        projects: [
          { threads: [{ hasPendingInteraction: false, id: "thr_1" }] },
        ],
        personalProject: { threads: [] },
      },
    );

    emitThread("thr_1", ["interactions-changed"], {
      hasPendingInteraction: true,
      projectId: "project-1",
    });
    vi.advanceTimersByTime(50);

    expect(
      queryClient
        .getQueryData<CachedThreadListEntryFixture[]>(threadListKey)
        ?.at(0)?.hasPendingInteraction,
    ).toBe(true);
    expect(
      queryClient
        .getQueryData<CachedSidebarNavigationFixture>(sidebarNavigationKey)
        ?.projects.at(0)
        ?.threads.at(0)?.hasPendingInteraction,
    ).toBe(true);
    expect(invalidated(threadKey)).not.toBe(true);
    expect(invalidated(timelineKey)).toBe(true);
  });

  it("patches cached thread list status from notification metadata instead of refetching the sidebar bootstrap", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const threadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const sidebarNavigationKey = sidebarNavigationQueryKey();
    const idleRow = makeStatusRow("thr_1", "idle", 100, { archivedAt: null });

    const otherRow = makeStatusRow("thr_2", "idle", 50, {
      latestAttentionAt: 50,
    });

    const threadListQueryFn = vi.fn(async () => [idleRow, otherRow]);

    const sidebarQueryFn = vi.fn(async () => ({
      projects: [{ threads: [idleRow, otherRow] }],
      personalProject: { threads: [] },
    }));

    watch(threadListKey, threadListQueryFn);
    watch(sidebarNavigationKey, sidebarQueryFn);

    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(threadListQueryFn).toHaveBeenCalledTimes(1);

    const statusChange = makeStatusChange("active", 200, {
      activity: { ...NO_THREAD_ACTIVITY, activePlanModeCount: 1 },
    });

    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange,
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(threadListQueryFn).toHaveBeenCalledTimes(1);
    expect(invalidated(sidebarNavigationKey)).not.toBe(true);

    const sidebarThreads = queryClient.getQueryData<{
      projects: { threads: (typeof idleRow)[] }[];
    }>(sidebarNavigationKey)?.projects[0]?.threads;

    expect(sidebarThreads?.[0]).toEqual({
      ...idleRow,
      ...statusChange,
      work: null,
    });
    expect(sidebarThreads?.[1]).toBe(otherRow);
    expect(
      queryClient.getQueryData<(typeof idleRow)[]>(threadListKey)?.[0],
    ).toEqual({ ...idleRow, ...statusChange, work: null });
  });

  it("throttles the metadata-less status fallback to one active refetch per second", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, watch } =
      createRealtimeEffectsTestContext();

    const sidebarNavigationKey = sidebarNavigationQueryKey();

    const sidebarQueryFn = vi.fn(async () => ({
      projects: [{ threads: [{ id: "thr_1", status: "idle" }] }],
      personalProject: { threads: [] },
    }));

    watch(sidebarNavigationKey, sidebarQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);

    const emitBareStatusChange = () =>
      emitThread("thr_1", ["status-changed"], { projectId: "project-1" });

    emitBareStatusChange();
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(100);
    emitBareStatusChange();
    await vi.advanceTimersByTimeAsync(100);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    expect(invalidated(sidebarNavigationKey)).toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(3);
  });

  it("refetches a project list and its forks list once each for a bare status change", async () => {
    vi.useFakeTimers();
    const { emitThread, watch } = createRealtimeEffectsTestContext();

    const projectListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const forksListKey = threadListQueryKey({
      archived: false,
      originKind: "fork",
      projectId: "project-1",
      sourceThreadId: "thr_1",
    });

    const createListQueryFn = () =>
      vi.fn(
        () =>
          new Promise<unknown[]>((resolve) => {
            setTimeout(() => resolve([]), 20);
          }),
      );

    const projectQueryFn = createListQueryFn();
    const forksQueryFn = createListQueryFn();

    watch(projectListKey, projectQueryFn);
    watch(forksListKey, forksQueryFn);
    await vi.advanceTimersByTimeAsync(20);
    expect(projectQueryFn).toHaveBeenCalledTimes(1);
    expect(forksQueryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_2", ["status-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(1_500);

    expect(projectQueryFn).toHaveBeenCalledTimes(2);
    expect(forksQueryFn).toHaveBeenCalledTimes(2);
  });

  it("refetches over a patched row when a bare status-changed arrives while visible", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const sidebarNavigationKey = sidebarNavigationQueryKey();

    const idleRow = makeStatusRow("thr_1", "idle", 100);
    const stoppedRow = { ...idleRow, updatedAt: 300 };
    let serverRow = idleRow;

    const sidebarQueryFn = vi.fn(async () => ({
      projects: [{ threads: [serverRow] }],
      personalProject: { threads: [] },
    }));

    watch(sidebarNavigationKey, sidebarQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange: makeStatusChange("active", 200),
    });

    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.status,
    ).toBe("active");

    serverRow = stoppedRow;
    emitThread("thr_1", ["status-changed"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0],
    ).toEqual(stoppedRow);
  });

  it("restarts a sidebar fetch already in flight so its stale snapshot cannot overwrite the patched status", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const sidebarNavigationKey = sidebarNavigationQueryKey();

    const idleRow = makeStatusRow("thr_1", "idle", 100);
    const activeRow = makeStatusRow("thr_1", "active", 200);

    let activated = false;
    const responses: { activated: boolean; resolve: () => void }[] = [];

    const sidebarQueryFn = vi.fn(
      () =>
        new Promise<{
          projects: { threads: (typeof idleRow)[] }[];
          personalProject: { threads: never[] };
        }>((resolve) => {
          const snapshot = activated ? activeRow : idleRow;
          responses.push({
            activated,
            resolve: () =>
              resolve({
                projects: [{ threads: [snapshot] }],
                personalProject: { threads: [] },
              }),
          });
        }),
    );

    watch(sidebarNavigationKey, sidebarQueryFn);
    responses.shift()?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["title-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(50);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    const staleResponse = responses.shift();

    activated = true;
    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange: makeStatusChange("active", 200),
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(sidebarQueryFn).toHaveBeenCalledTimes(3);
    staleResponse?.resolve();
    responses.shift()?.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.status,
    ).toBe("active");
  });

  it("invalidates thread list and detail but not timeline for parent changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");

    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });

    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });

    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);
    queryClient.setQueryData(timelineKey, EMPTY_TIMELINE);

    emitThread("thr_1", ["parent-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(50);

    expect(invalidated(threadKey)).toBe(true);
    expect(invalidated(firstProjectThreadListKey)).toBe(true);
    expect(invalidated(secondProjectThreadListKey)).not.toBe(true);
    expect(invalidated(timelineKey)).not.toBe(true);
  });

  it("invalidates cached project prompt history only for the changed project on project threads-changed events", () => {
    const {
      emitProject,
      firstProjectHistoryKey,
      invalidated,
      secondProjectHistoryKey,
    } = createRealtimeEffectsTestContext();

    emitProject("project-1", ["threads-changed"]);

    expect(invalidated(firstProjectHistoryKey)).toBe(true);
    expect(invalidated(secondProjectHistoryKey)).not.toBe(true);
  });

  it("falls back to invalidating all cached project prompt histories when a project threads-changed event has no id", () => {
    const {
      emitProject,
      firstProjectHistoryKey,
      invalidated,
      secondProjectHistoryKey,
    } = createRealtimeEffectsTestContext();

    emitProject(undefined, ["threads-changed"]);

    expect(invalidated(firstProjectHistoryKey)).toBe(true);
    expect(invalidated(secondProjectHistoryKey)).toBe(true);
  });

  it("invalidates project source dependent queries for the changed project", () => {
    const { emitProject, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const projectsKey = projectsQueryKey();

    const localPathKey = hostPathExistenceQueryKey("host-1", [
      "/workspace/project",
    ]);

    const firstProjectPathsKey = projectPathsQueryKey(
      "project-1",
      null,
      "host-1",
      "",
      20,
      true,
      true,
    );

    const secondProjectPathsKey = projectPathsQueryKey(
      "project-2",
      null,
      "host-2",
      "",
      20,
      true,
      true,
    );

    const firstProjectSourceBranchesKey = projectSourceBranchesQueryKey(
      "project-1",
      "host-1",
    );

    const secondProjectSourceBranchesKey = projectSourceBranchesQueryKey(
      "project-2",
      "host-1",
    );

    queryClient.setQueryData(projectsKey, []);
    queryClient.setQueryData(localPathKey, []);
    queryClient.setQueryData(firstProjectPathsKey, []);
    queryClient.setQueryData(secondProjectPathsKey, []);
    queryClient.setQueryData(firstProjectSourceBranchesKey, []);
    queryClient.setQueryData(secondProjectSourceBranchesKey, []);

    emitProject("project-1", ["project-sources-changed"]);

    expect(invalidated(projectsKey)).toBe(true);
    expect(invalidated(localPathKey)).toBe(true);
    expect(invalidated(firstProjectPathsKey)).toBe(true);
    expect(invalidated(firstProjectSourceBranchesKey)).toBe(true);
    expect(invalidated(secondProjectPathsKey)).not.toBe(true);
    expect(invalidated(secondProjectSourceBranchesKey)).not.toBe(true);
  });

  it("marks the timeline stale and purges loaded turn details when an unviewed thread's history is compacted", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const timelineKey = threadTimelineQueryKey("thr_1");
    const outlineKey = threadConversationOutlineQueryKey("thr_1", "user");
    const turnDetailsKey = makeTurnSummaryKey();
    const threadKey = threadQueryKey("thr_1");
    const sidebarNavigationKey = sidebarNavigationQueryKey();

    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });

    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    queryClient.setQueryData(timelineKey, { rows: [] });
    queryClient.setQueryData(outlineKey, { items: [] });
    queryClient.setQueryData(turnDetailsKey, { rows: [] });
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(sidebarNavigationKey, {
      projects: [],
      personalProject: { threads: [] },
    });
    queryClient.setQueryData(threadSearchKey, EMPTY_SEARCH);
    queryClient.setQueryData(promptHistoryKey, []);

    emitThread("thr_1", ["history-compacted"]);
    await vi.advanceTimersByTimeAsync(50);

    expect(invalidated(timelineKey)).toBe(true);
    expect(queryClient.getQueryData(turnDetailsKey)).toBeUndefined();
    expect(queryClient.getQueryState(turnDetailsKey)).toBeUndefined();

    for (const queryKey of [
      outlineKey,
      threadKey,
      sidebarNavigationKey,
      threadSearchKey,
      promptHistoryKey,
    ]) {
      expect(invalidated(queryKey)).toBe(false);
    }
  });

  it("removes cached thread content when a remote deletion is confirmed", async () => {
    vi.useFakeTimers();
    const { emitThread, queryClient } = createRealtimeEffectsTestContext();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const turnDetailsKey = makeTurnSummaryKey();

    queryClient.setQueryData(timelineKey, { rows: [{ id: "stale-row" }] });
    queryClient.setQueryData(turnDetailsKey, {
      pages: [{ rows: [{ id: "stale-detail" }] }],
    });

    emitThread("thr_1", ["thread-deleted"]);
    await vi.advanceTimersByTimeAsync(50);

    expect(queryClient.getQueryData(timelineKey)).toBeUndefined();
    expect(queryClient.getQueryData(turnDetailsKey)).toBeUndefined();
  });

  it("invalidates cached thread terminals for terminal changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, terminalKey } =
      createRealtimeEffectsTestContext();

    emitThread("thr_1", ["terminals-changed"]);
    expect(invalidated(terminalKey)).not.toBe(true);

    vi.advanceTimersByTime(50);
    expect(invalidated(terminalKey)).toBe(true);
  });

  it("keeps the fine-pointer cadence and widens it for coarse pointers", () => {
    expect(resolveThreadInvalidationDebounce(false)).toEqual({
      debounceMs: 50,
      maxWaitMs: 200,
    });
    expect(resolveThreadInvalidationDebounce(true)).toEqual({
      debounceMs: 150,
      maxWaitMs: 400,
    });
  });

  it.each([
    "status",
    "plugins",
    "signal",
    "resume",
    "reconnect",
    "unrelated-signal",
    "legacy-signal",
    "hidden-status",
  ])("refreshes the relevant readiness snapshots for %s", (trigger) => {
    const visibility = createFakeVisibility();

    const { effects, queryClient } =
      createRealtimeEffectsTestContext(visibility);

    const firstKey = threadPluginBootstrapQueryKey("readiness-a");
    const secondKey = threadPluginBootstrapQueryKey("readiness-b");
    const legacyKey = threadPluginBootstrapQueryKey("legacy");

    for (const [queryKey, pluginId, marked] of [
      [firstKey, "gate-a", true],
      [secondKey, "gate-b", true],
      [legacyKey, "legacy-gate", false],
    ] satisfies [
      ReturnType<typeof threadPluginBootstrapQueryKey>,
      string,
      boolean,
    ][]) {
      queryClient.setQueryData(
        queryKey,
        {
          experimental_pluginData: [
            {
              pluginId,
              method: "readiness",
              ...(marked ? { dispatchReadiness: true } : {}),
              outcome: {
                ok: true,
                result: { action: "wait", reason: "No slots" },
              },
            },
          ],
        },
        { updatedAt: Date.now() + 1000 },
      );
    }

    if (trigger === "status" || trigger === "hidden-status") {
      if (trigger === "hidden-status") visibility.setVisible(false);
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "another-thread",
        changes: ["status-changed"],
      });
    } else if (trigger === "plugins")
      effects.handleChanged({
        type: "changed",
        entity: "system",
        changes: ["plugins-changed"],
      });
    else if (trigger === "resume") effects.handleResumed();
    else if (trigger === "reconnect")
      effects.handleConnected({
        reconnected: true,
        disconnectedAt: Date.now(),
      });
    else
      effects.handlePluginSignal({
        type: "plugin-signal",
        pluginId: trigger === "legacy-signal" ? "legacy-gate" : "gate-a",
        channel:
          trigger === "unrelated-signal"
            ? "some-other-change"
            : "dispatch-readiness-changed",
        payload: null,
      });

    const allMarked = [
      "status",
      "plugins",
      "resume",
      "reconnect",
      "hidden-status",
    ].includes(trigger);

    expect(queryClient.getQueryState(firstKey)?.isInvalidated).toBe(
      allMarked || trigger === "signal",
    );
    expect(queryClient.getQueryState(secondKey)?.isInvalidated).toBe(allMarked);
    expect(queryClient.getQueryState(legacyKey)?.isInvalidated).toBe(
      trigger === "plugins",
    );
    effects.dispose();
    queryClient.clear();
  });

  it.each(["active", "prefetch"])(
    "refreshes marked readiness after a signal during the initial bootstrap %s read",
    async (kind) => {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const queryKey = threadPluginBootstrapQueryKey("initial-readiness");

      const snapshot = (action: "proceed" | "wait") => ({
        ...makeThreadResponse({ id: "initial-readiness" }),
        experimental_pluginData: [
          {
            pluginId: "gate-a",
            method: "readiness",
            dispatchReadiness: true,
            outcome: {
              ok: true,
              result:
                action === "proceed"
                  ? { action }
                  : { action, reason: "Slots filled during load" },
            },
          },
        ],
      });

      let resolveInitial: (
        value: ReturnType<typeof snapshot>,
      ) => void = () => {};

      const queryFn = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<ReturnType<typeof snapshot>>((resolve) => {
              resolveInitial = resolve;
            }),
        )
        .mockResolvedValue(snapshot("wait"));

      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn,
        staleTime: Infinity,
      });

      const unsubscribe =
        kind === "active" ? observer.subscribe(() => {}) : () => {};

      const prefetch =
        kind === "prefetch"
          ? queryClient.prefetchQuery({
              queryKey,
              queryFn,
              staleTime: Infinity,
            })
          : Promise.resolve();

      try {
        await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
        effects.handlePluginSignal({
          type: "plugin-signal",
          pluginId: "gate-a",
          channel: "dispatch-readiness-changed",
          payload: null,
        });
        resolveInitial(snapshot("proceed"));

        if (kind === "prefetch") {
          await prefetch;
          expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
          expect(queryFn).toHaveBeenCalledTimes(1);
        } else {
          await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
          await vi.waitFor(() =>
            expect(observer.getCurrentResult().data).toMatchObject({
              experimental_pluginData: [
                {
                  outcome: {
                    result: {
                      action: "wait",
                      reason: "Slots filled during load",
                    },
                  },
                },
              ],
            }),
          );
        }
      } finally {
        resolveInitial(snapshot("proceed"));
        unsubscribe();
        effects.dispose();
        queryClient.clear();
      }
    },
  );

  it.each(["visible", "hidden"])(
    "loads newly enabled readiness metadata after a %s plugin catalogue change",
    async (mode) => {
      const visibility = createFakeVisibility();

      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);

      const queryKey = threadPluginBootstrapQueryKey("new-readiness");
      const thread = makeThreadResponse({ id: "new-readiness" });
      queryClient.setQueryData(queryKey, {
        ...thread,
        experimental_pluginData: [],
      });

      const queryFn = vi.fn(async () => ({
        ...thread,
        experimental_pluginData: [
          {
            pluginId: "new-gate",
            method: "readiness",
            dispatchReadiness: true,
            outcome: {
              ok: true,
              result: { action: "wait", reason: "Newly enabled limit" },
            },
          },
        ],
      }));

      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn,
        staleTime: Infinity,
      });

      const unsubscribe = observer.subscribe(() => {});

      try {
        if (mode === "hidden") visibility.setVisible(false);
        effects.handleChanged({
          type: "changed",
          entity: "system",
          changes: ["plugins-changed"],
        });

        if (mode === "hidden") {
          expect(queryFn).not.toHaveBeenCalled();
          visibility.setVisible(true);
        }

        await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toMatchObject({
            experimental_pluginData: [
              {
                dispatchReadiness: true,
                outcome: { result: { action: "wait" } },
              },
            ],
          }),
        );
      } finally {
        unsubscribe();
        effects.dispose();
        queryClient.clear();
      }
    },
  );

  it.each(
    ["initial connection", "reconnect", "resume"].flatMap((trigger) =>
      ["needs-you", "ready-to-archive"].map((previous) => ({
        trigger,
        previous,
      })),
    ),
  )(
    "refreshes missed Inbox $previous state after $trigger",
    async ({ trigger, previous }) => {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const fetch = vi.fn().mockResolvedValue(previous);

      const observer = new QueryObserver(queryClient, {
        queryKey: INBOX_SNAPSHOT_QUERY_KEY,
        queryFn: fetch,
        ...INBOX_SNAPSHOT_QUERY_POLICY,
      });

      const unsubscribe = observer.subscribe(() => {});

      try {
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toBe(previous),
        );
        fetch.mockResolvedValue("working");

        if (trigger === "initial connection")
          effects.handleConnected({ reconnected: false });
        else if (trigger === "reconnect")
          effects.handleConnected({
            reconnected: true,
            disconnectedAt: Date.now(),
          });
        else effects.handleResumed();

        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toBe("working"),
        );
      } finally {
        unsubscribe();
        effects.dispose();
        queryClient.clear();
      }
    },
  );

  it("applies the reconnect watermark from the connected event", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const disconnectedAt = Date.now();
    const staleKey = threadQueryKey("thr_stale");
    const freshKey = threadQueryKey("thr_fresh");
    queryClient.setQueryData(
      staleKey,
      { id: "thr_stale" },
      { updatedAt: disconnectedAt - 1 },
    );
    queryClient.setQueryData(
      freshKey,
      { id: "thr_fresh" },
      { updatedAt: disconnectedAt + 1 },
    );

    effects.handleConnected({ reconnected: true, disconnectedAt });

    expect(queryClient.getQueryState(staleKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(freshKey)?.isInvalidated).toBe(false);
    effects.dispose();
  });

  it("refetches active chat queries on resume without cancelling in-flight fetches", async () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    let resolveTimeline: (value: string) => void = () => {};

    const timelineFn = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("timeline-1")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveTimeline = resolve;
          }),
      );

    const threadFn = vi.fn<() => Promise<string>>().mockResolvedValue("t");
    const sidebarFn = vi.fn<() => Promise<string>>().mockResolvedValue("s");
    const projectsFn = vi.fn<() => Promise<string>>().mockResolvedValue("p");

    const observers = [
      { queryKey: threadTimelineQueryKey("thr_1"), queryFn: timelineFn },
      { queryKey: threadQueryKey("thr_1"), queryFn: threadFn },
      { queryKey: sidebarNavigationQueryKey(), queryFn: sidebarFn },
      { queryKey: projectsQueryKey(), queryFn: projectsFn },
    ].map(
      ({ queryKey, queryFn }) =>
        new QueryObserver<string>(queryClient, {
          queryKey,
          queryFn,
          staleTime: Infinity,
          refetchOnWindowFocus: false,
        }),
    );

    const unsubscribes = observers.map((observer) =>
      observer.subscribe(() => {}),
    );

    const inactiveTimelineKey = threadTimelineQueryKey("thr_inactive");
    queryClient.setQueryData(inactiveTimelineKey, "cached");

    try {
      await vi.waitFor(() =>
        expect(
          observers.every((observer) => observer.getCurrentResult().isSuccess),
        ).toBe(true),
      );

      effects.handleResumed();
      effects.handleResumed();

      await vi.waitFor(() => expect(sidebarFn).toHaveBeenCalledTimes(2));
      expect(threadFn).toHaveBeenCalledTimes(2);
      expect(timelineFn).toHaveBeenCalledTimes(2);
      expect(projectsFn).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(inactiveTimelineKey)?.fetchStatus).toBe(
        "idle",
      );

      resolveTimeline("timeline-2");
      await vi.waitFor(() =>
        expect(observers[0]?.getCurrentResult().data).toBe("timeline-2"),
      );
    } finally {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }

      effects.dispose();
    }
  });

  it("skips the resume refetch while the document is hidden", () => {
    const visibility = createFakeVisibility();

    const { effects, queryClient, watch } =
      createRealtimeEffectsTestContext(visibility);

    const sidebarFn = vi.fn<() => Promise<string>>().mockResolvedValue("s");
    queryClient.setQueryData(sidebarNavigationQueryKey(), "cached");

    watch(sidebarNavigationQueryKey(), sidebarFn, {
      refetchOnWindowFocus: false,
    });
    visibility.setVisible(false);

    effects.handleResumed();
    expect(sidebarFn).not.toHaveBeenCalled();
  });

  describe("while the document is hidden", () => {
    it("invalidates thread messages and status before the document becomes visible", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitThread, invalidated, queryClient } =
        createRealtimeEffectsTestContext(visibility);

      const threadKey = threadQueryKey("thr_1");
      const timelineKey = threadTimelineQueryKey("thr_1");
      const sidebarNavigationKey = sidebarNavigationQueryKey();
      queryClient.setQueryData(threadKey, { id: "thr_1" });
      queryClient.setQueryData(timelineKey, { rows: [] });
      queryClient.setQueryData<CachedSidebarNavigationFixture>(
        sidebarNavigationKey,
        { projects: [], personalProject: { threads: [] } },
      );

      visibility.setVisible(false);
      emitThread("thr_1", ["status-changed"]);
      emitThread("thr_1", ["events-appended"]);
      vi.advanceTimersByTime(1000);

      expect(invalidated(threadKey)).toBe(true);
      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(sidebarNavigationKey)).toBe(true);

      visibility.setVisible(true);

      expect(invalidated(threadKey)).toBe(true);
      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(sidebarNavigationKey)).toBe(true);
    });

    it("patches carried status while invalidating the hidden thread", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitThread, invalidated, queryClient } =
        createRealtimeEffectsTestContext(visibility);

      const threadKey = threadQueryKey("thr_1");
      const sidebarNavigationKey = sidebarNavigationQueryKey();

      const activeThread = {
        id: "thr_1",
        lastReadAt: 100,
        latestAttentionAt: 100,
        lastMessageAt: null,
        runtime: { displayStatus: "active" },
        status: "active",
        title: "Thread",
        updatedAt: 100,
      };

      queryClient.setQueryData(threadKey, activeThread);
      queryClient.setQueryData(sidebarNavigationKey, {
        projects: [
          { threads: [{ ...activeThread, activity: NO_THREAD_ACTIVITY }] },
        ],
        personalProject: { threads: [] },
      });

      const idleChange = makeStatusChange("idle", 300, {
        latestAttentionAt: 300,
      });

      visibility.setVisible(false);
      emitThread("thr_1", ["status-changed"], {
        projectId: "project-1",
        statusChange: idleChange,
      });

      expect(queryClient.getQueryData(threadKey)).toEqual({
        ...activeThread,
        ...idleChange,
        work: null,
      });
      expect(
        queryClient.getQueryData<{
          projects: { threads: { latestAttentionAt: number }[] }[];
        }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.latestAttentionAt,
      ).toBe(300);
      expect(invalidated(threadKey)).toBe(true);

      emitThread("thr_1", ["status-changed"], {
        projectId: "project-1",
        statusChange: {
          ...idleChange,
          runtime: { displayStatus: "active" },
          status: "active",
          updatedAt: 200,
        },
      });
      expect(queryClient.getQueryData(threadKey)).toMatchObject({
        status: "idle",
        updatedAt: 300,
      });

      visibility.setVisible(true);
      expect(invalidated(threadKey)).toBe(true);
    });

    it("refetches when a bare status-changed follows one that carried the row", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitThread, invalidated, queryClient } =
        createRealtimeEffectsTestContext(visibility);

      const sidebarNavigationKey = sidebarNavigationQueryKey();
      const idleRow = makeStatusRow("thr_1", "idle", 100);

      queryClient.setQueryData(sidebarNavigationKey, {
        projects: [{ threads: [idleRow] }],
        personalProject: { threads: [] },
      });

      visibility.setVisible(false);
      emitThread("thr_1", ["status-changed"], {
        projectId: "project-1",
        statusChange: makeStatusChange("active", 200),
      });
      emitThread("thr_1", ["status-changed"]);
      visibility.setVisible(true);

      expect(
        queryClient.getQueryData<{
          projects: { threads: (typeof idleRow)[] }[];
        }>(sidebarNavigationKey)?.projects[0]?.threads[0],
      ).toMatchObject({ status: "active", updatedAt: 200 });
      expect(invalidated(sidebarNavigationKey)).toBe(true);
    });

    it("still resyncs the sidebar when a hidden flush precedes the reconnect", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { effects, emitThread, invalidated, queryClient } =
        createRealtimeEffectsTestContext(visibility);

      const sidebarNavigationKey = sidebarNavigationQueryKey();
      queryClient.setQueryData(sidebarNavigationKey, {
        projects: [{ threads: [makeStatusRow("thr_1", "idle", 100)] }],
        personalProject: { threads: [] },
      });
      vi.advanceTimersByTime(1000);
      const disconnectedAt = Date.now();

      visibility.setVisible(false);
      vi.advanceTimersByTime(1000);
      emitThread("thr_1", ["status-changed"], {
        projectId: "project-1",
        statusChange: makeStatusChange("active", 200, {
          latestAttentionAt: 200,
        }),
      });
      vi.advanceTimersByTime(60_000);
      visibility.setVisible(true);
      effects.handleConnected({ reconnected: true, disconnectedAt });

      expect(invalidated(sidebarNavigationKey)).toBe(true);
    });

    it("flushes thread changes while hidden and defers non-thread changes until visible", async () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const {
        emitEnv,
        emitHost,
        emitSystem,
        emitThread,
        invalidated,
        queryClient,
      } = createRealtimeEffectsTestContext(visibility);

      const timelineKey = threadTimelineQueryKey("thr_1");
      const workStatusKey = environmentWorkStatusQueryKey("env-1", "main");
      const projectsKey = projectsQueryKey();
      const configKey = systemConfigQueryKey();
      queryClient.setQueryData(timelineKey, { rows: [] });
      queryClient.setQueryData(workStatusKey, null);
      queryClient.setQueryData(projectsKey, []);
      queryClient.setQueryData(configKey, {});

      emitThread("thr_1", ["events-appended"]);
      visibility.setVisible(false);
      vi.advanceTimersByTime(250);
      emitEnv("env-1", ["work-status-changed"]);
      emitHost(["host-connected"]);
      emitSystem(["config-changed"]);
      await vi.advanceTimersByTimeAsync(1000);

      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(workStatusKey)).toBe(false);
      expect(invalidated(projectsKey)).toBe(false);
      expect(invalidated(configKey)).toBe(false);

      visibility.setVisible(true);
      await vi.advanceTimersByTimeAsync(250);

      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(workStatusKey)).toBe(true);
      expect(invalidated(projectsKey)).toBe(true);
      expect(invalidated(configKey)).toBe(true);
    });
  });
});

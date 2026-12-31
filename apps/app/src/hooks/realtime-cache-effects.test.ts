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
import { wsManager } from "@/lib/ws";
import { beginOutboxThreadMessageTransaction } from "./cache-owners/outbox-thread-state-cache-owner";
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
  projectIconQueryKey,
  environmentQueryKey,
  environmentWorkStatusQueryKey,
  hostPathExistenceQueryKey,
  hostsQueryKey,
  projectPathsQueryKey,
  projectCommandCatalogQueryKey,
  projectFilePreviewQueryKey,
  projectPromptHistoryQueryKey,
  projectSourceBranchesQueryKey,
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
  pluginContributionsQueryKey,
} from "./queries/query-keys";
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

interface CachedSidebarNavigationFixture {
  personalProject: { threads: CachedThreadListEntryFixture[] };
  projects: { threads: CachedThreadListEntryFixture[] }[];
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

const sidebarWith = <T>(threads: T[]) => ({
  projects: [{ threads }],
  personalProject: { threads: [] },
});

const K = {
  thread: (id = "thr_1") => threadQueryKey(id),
  timeline: (id = "thr_1") => threadTimelineQueryKey(id),
  list: (projectId = "project-1", archived = false) =>
    threadListQueryKey({ archived, projectId }),
  search: (query = "needle") =>
    threadSearchQueryKey({ limitPerGroup: 20, query }),
  history: (id = "thr_1") => threadPromptHistoryQueryKey(id),
  queue: (id = "thr_1") => threadQueuedMessagesQueryKey(id),
  outline: (id = "thr_1") => threadConversationOutlineQueryKey(id, "user"),
  bootstrap: (id = "thr_1") => threadPluginBootstrapQueryKey(id),
  sidebar: () => sidebarNavigationQueryKey(),
  workStatus: (envId = "env-1") => environmentWorkStatusQueryKey(envId, "main"),
  summary: (threadId = "thr_1", sourceSeqEnd = 2) =>
    threadTimelineTurnSummaryDetailsQueryKey({
      itemId: null,
      threadId,
      turnId: "turn_1",
      sourceSeqStart: 1,
      sourceSeqEnd,
    }),
  execOpts: (environmentId = "environment-1", hostId = "host-1") =>
    systemExecutionOptionsQueryKey({
      environmentId,
      hostId,
      providerId: "codex",
    }),
  cmdCatalog: (
    projectId: string,
    envId: string | null,
    hostId: string | null,
  ) => projectCommandCatalogQueryKey(projectId, "codex", envId, hostId),
};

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
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
    showMutationErrorToasts: false,
  });

  const effects = createRealtimeCacheEffects({ queryClient, visibility });
  const unsubscribers: Array<() => void> = [];
  const firstProjectHistoryKey = projectPromptHistoryQueryKey("project-1");
  const secondProjectHistoryKey = projectPromptHistoryQueryKey("project-2");
  const terminalKey = terminalsQueryKey({ kind: "thread", threadId: "thr_1" });

  queryClient.setQueryData(firstProjectHistoryKey, []);
  queryClient.setQueryData(secondProjectHistoryKey, []);
  queryClient.setQueryData(terminalKey, { sessions: [] });

  contextCleanups.add(() => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    effects.dispose();
    queryClient.clear();
  });

  const seed = (entries: ReadonlyArray<readonly [QueryKey, unknown]>) => {
    for (const [key, value] of entries) queryClient.setQueryData(key, value);
  };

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

  const watchDeferred = (
    queryKey: QueryKey,
    extra: Record<string, unknown> = {},
  ) => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: unknown) => void> = [];

    const queryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });

    const { observer } = watch(queryKey, queryFn, extra);

    return { queryFn, signals, resolvers, observer };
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
    seed,
    terminalKey,
    watch,
    watchDeferred,
  };
}

const readinessPayload = (
  pluginId: string,
  dispatchReadiness: boolean,
  outcome: unknown,
) => ({
  experimental_pluginData: [
    {
      pluginId,
      method: "readiness",
      ...(dispatchReadiness ? { dispatchReadiness: true } : {}),
      outcome,
    },
  ],
});

describe("createRealtimeCacheEffects", () => {
  afterEach(() => {
    for (const cleanup of contextCleanups) cleanup();
    contextCleanups.clear();
    vi.useRealTimers();
  });

  it("catches up command readiness after an initial snapshot is already in flight", async () => {
    vi.useFakeTimers();
    const { emitSystem, watch } = createRealtimeEffectsTestContext();
    const key = K.cmdCatalog("project-1", "env-1", null);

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
      const { emitEnv, queryClient, seed } = createRealtimeEffectsTestContext();
      const changed = K.cmdCatalog("project-1", "env-1", null);
      const other = K.cmdCatalog("project-1", "env-2", null);
      const data = { state: "ready", commands: [{ name: "old-workspace" }] };
      seed([
        [changed, data],
        [other, data],
      ]);

      emitEnv("env-1", [change]);
      vi.advanceTimersByTime(250);
      expect(queryClient.getQueryData(changed)).toBeUndefined();
      expect(queryClient.getQueryData(other)).toEqual(data);
    },
  );

  it.each(["realtime", "mutation"] as const)(
    "drops only the affected project's command rows after a %s source change",
    (origin) => {
      const { emitProject, queryClient, seed } =
        createRealtimeEffectsTestContext();

      const changed = K.cmdCatalog("project-1", null, "host-1");
      const other = K.cmdCatalog("project-2", null, "host-1");
      const data = { state: "ready", commands: [{ name: "old-workspace" }] };
      seed([
        [changed, data],
        [other, data],
      ]);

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
      const { emitHost, watch } = createRealtimeEffectsTestContext();

      const queryFn = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(new Error("Host is paused."))
        .mockResolvedValue("loaded");

      const { observer } = watch(queryKey, queryFn, {
        refetchOnWindowFocus: false,
      });

      await vi.waitFor(() =>
        expect(observer.getCurrentResult().isError).toBe(true),
      );

      emitHost(["host-disconnected"], "host-1");
      expect(queryFn).toHaveBeenCalledTimes(1);

      emitHost(["host-connected"], "host-1");
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data).toBe("loaded"),
      );
      expect(observer.getCurrentResult().isError).toBe(false);
      expect(queryFn).toHaveBeenCalledTimes(2);
    },
  );

  it("invalidates macOS permissions queries on macos-permissions-changed host events", () => {
    const { emitHost, invalidated, seed } = createRealtimeEffectsTestContext();
    const permissionsKey = ["hostMacosPermissions", "host-1"];
    seed([[permissionsKey, { platform: "darwin" }]]);

    emitHost(["macos-permissions-changed"], "host-1");

    expect(invalidated(permissionsKey)).toBe(true);
  });

  it("isolates project workspace caches between selected hosts", () => {
    expect(
      projectPathsQueryKey("project-1", null, "host-a", "src", 8, true, true),
    ).not.toEqual(
      projectPathsQueryKey("project-1", null, "host-b", "src", 8, true, true),
    );
    expect(K.cmdCatalog("project-1", null, "host-a")).not.toEqual(
      K.cmdCatalog("project-1", null, "host-b"),
    );
    expect(
      projectFilePreviewQueryKey("project-1", null, "host-a", "README.md"),
    ).not.toEqual(
      projectFilePreviewQueryKey("project-1", null, "host-b", "README.md"),
    );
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
    const { emitSystem, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const statusKey = serverMoveStatusQueryKey();
    const configKey = systemConfigQueryKey();
    seed([
      [statusKey, { move: null, lastMove: null }],
      [configKey, {}],
    ]);

    emitSystem(["server-move-changed"]);
    expect(invalidated(statusKey)).toBe(true);
    expect(invalidated(configKey)).toBe(false);
  });

  it("refreshes machine permissions without refetching unrelated settings", () => {
    const { emitSystem, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const pending = ["machineAccess", "owner", "pending"];
    const settings = ["machineAccess", "owner", "settings"];
    const config = systemConfigQueryKey();
    seed([
      [pending, {}],
      [settings, {}],
      [config, {}],
    ]);
    emitSystem(["machine-access-changed"]);
    expect(invalidated(pending)).toBe(true);
    expect(invalidated(settings)).toBe(true);
    expect(invalidated(config)).toBe(false);
  });

  it("refreshes only the app update status when the launcher reports progress", () => {
    const { emitSystem, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const statusKey = systemAppUpdateQueryKey();
    const configKey = systemConfigQueryKey();
    seed([
      [statusKey, {}],
      [configKey, {}],
    ]);

    emitSystem(["app-update-changed"]);
    expect(invalidated(statusKey)).toBe(true);
    expect(invalidated(configKey)).toBe(false);
  });

  it("invalidates the affected thread tabs when another client changes them", () => {
    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const tabsKey = threadTabsQueryKey("thr_1");
    seed([[tabsKey, { revision: 1, tabs: [] }]]);

    emitThread("thr_1", ["tabs-changed"]);
    expect(invalidated(tabsKey)).toBe(true);
  });

  it("keeps provider pickers cached on unrelated plugins-changed events", () => {
    const { emitSystem, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const contributionsKey = pluginContributionsQueryKey();
    const commandsKey = K.cmdCatalog("project-1", "environment-1", null);
    const providersKey = systemProvidersQueryKey({ hostId: "host-1" });
    const executionOptionsKey = K.execOpts();
    const environmentProvidersKey = systemEnvironmentProvidersQueryKey();

    seed([
      [contributionsKey, { threadActions: [], mentionProviders: [] }],
      [commandsKey, { state: "ready", commands: [] }],
      [providersKey, []],
      [executionOptionsKey, {}],
      [environmentProvidersKey, []],
    ]);

    emitSystem(["plugins-changed"]);
    expect(invalidated(contributionsKey)).toBe(true);
    expect(invalidated(commandsKey)).toBe(true);
    expect(invalidated(environmentProvidersKey)).toBe(true);
    expect(invalidated(providersKey)).toBe(false);
    expect(invalidated(executionOptionsKey)).toBe(false);
  });

  it("refreshes cached access configuration when an installed plugin is disabled", async () => {
    const { emitSystem, queryClient, seed, watch } =
      createRealtimeEffectsTestContext();

    const key = systemConfigQueryKey();
    const removed = { serverAccess: { providers: [] } };
    seed([
      [
        key,
        {
          serverAccess: {
            providers: [{ id: "relay", availability: { status: "available" } }],
          },
        },
      ],
    ]);
    watch(key, async () => removed);

    emitSystem(["plugins-changed"]);
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(key)).toEqual(removed),
    );
  });

  it("invalidates provider pickers on provider registration changes", () => {
    const { emitSystem, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const providersKey = systemProvidersQueryKey({ hostId: "host-1" });
    const providerCatalogKey = systemProviderCatalogQueryKey();
    const executionOptionsKey = K.execOpts();
    seed([
      [providersKey, []],
      [providerCatalogKey, []],
      [executionOptionsKey, {}],
    ]);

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

      for (const [, queryKey] of keys) queryClient.setQueryData(queryKey, {});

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
      const { emitHost, invalidated, queryClient, seed } =
        createRealtimeEffectsTestContext();

      const invalidatedKeys = seedExecutionOptions(queryClient, "host-a");
      const providersKey = systemProvidersQueryKey({ hostId: "host-a" });
      seed([
        [hostsQueryKey(), []],
        [providersKey, []],
      ]);

      emitHost(["host-disconnected"], "host-a");
      expect(invalidated(hostsQueryKey())).toBe(true);
      expect(invalidated(providersKey)).toBe(true);
      expect(invalidatedKeys()).toEqual([]);
    });
  });

  it("invalidates timelines when config changes provider event visibility", () => {
    const { emitSystem, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const configKey = systemConfigQueryKey();
    const timelineKey = K.timeline();
    const summaryKey = K.summary();

    const environmentKeys = [null, "project-a", "project-b"].map(
      machineEnvironmentQueryKey,
    );

    seed([
      [configKey, {}],
      [timelineKey, {}],
      [summaryKey, {}],
      ...environmentKeys.map((key) => [key, {}] as const),
    ]);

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

      vi.advanceTimersByTime(1_500);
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
    vi.advanceTimersByTime(1_500);
    expect(invalidated(firstProjectHistoryKey)).toBe(true);
    expect(invalidated(secondProjectHistoryKey)).not.toBe(true);
  });

  it("invalidates the shelved list when another client shelves or unshelves a thread", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const shelvedListKey = shelvedThreadsListQueryKey();
    const otherProjectListKey = K.list("project-2");
    seed([
      [shelvedListKey, { pageParams: [0], pages: [[]] }],
      [otherProjectListKey, []],
    ]);

    emitThread("thr_1", ["shelf-state-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(shelvedListKey)).toBe(true);
    expect(invalidated(otherProjectListKey)).not.toBe(true);
  });

  it("uses thread project metadata to invalidate affected project and global thread lists", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const p1List = K.list("project-1");
    const p1Archived = archivedThreadsListQueryKey({ projectId: "project-1" });
    const p2List = K.list("project-2");
    const globalList = threadListQueryKey({ archived: false });
    seed([
      [p1List, []],
      [p1Archived, []],
      [p2List, []],
      [globalList, []],
    ]);

    emitThread("thr_1", ["title-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(p1List)).toBe(true);
    expect(invalidated(p1Archived)).toBe(true);
    expect(invalidated(globalList)).toBe(true);
    expect(invalidated(p2List)).not.toBe(true);
  });

  it("invalidates cached thread search results only once a turn completes, not on every appended batch", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const threadSearchKey = K.search();
    seed([[threadSearchKey, EMPTY_SEARCH]]);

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
    vi.advanceTimersByTime(1_500);
    expect(invalidated(threadSearchKey)).toBe(true);
  });

  it("refreshes an open search once per flush without aborting the request in flight, then once it settles", async () => {
    vi.useFakeTimers();
    const visibility = createFakeVisibility();

    const { emitThread, queryClient, watchDeferred } =
      createRealtimeEffectsTestContext(visibility);

    const threadSearchKey = K.search();

    const {
      queryFn: searchQueryFn,
      resolvers,
      signals,
    } = watchDeferred(threadSearchKey);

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

    expect(searchInvalidations).toHaveLength(1);
    expect(searchInvalidations[0]?.[1]).toEqual({ cancelRefetch: false });
    expect(signals[0]?.aborted).toBe(false);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    resolvers[0]?.(EMPTY_SEARCH);
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    resolvers[1]?.(EMPTY_SEARCH);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
    invalidateSpy.mockRestore();
  });

  it("refetches an in-flight search once it settles after a status change instead of aborting it", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, seed, watchDeferred } =
      createRealtimeEffectsTestContext();

    const threadSearchKey = K.search();

    const idleResponse = {
      active: { results: [{ id: "thr_1", status: "idle" }], total: 1 },
      archived: { results: [], total: 0 },
    };

    const activeResponse = {
      active: { results: [{ id: "thr_1", status: "active" }], total: 1 },
      archived: { results: [], total: 0 },
    };

    seed([[threadSearchKey, idleResponse]]);

    const { observer, queryFn, resolvers, signals } =
      watchDeferred(threadSearchKey);

    void observer.refetch();
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange: makeStatusChange("active", 200),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(signals[0]?.aborted).toBe(false);
    expect(queryFn).toHaveBeenCalledTimes(1);

    resolvers[0]?.(idleResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(threadSearchKey)).toEqual(idleResponse);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    resolvers[1]?.(activeResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(threadSearchKey)).toEqual(activeResponse);
    expect(invalidated(threadSearchKey)).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    { cachedSequence: 1, isBehind: true },
    { cachedSequence: 2, isBehind: false },
    { cachedSequence: 3, isBehind: false },
  ])(
    "compares unviewed timeline sequence $cachedSequence with the notified sequence without invalidating or refetching it mid-turn",
    async ({ cachedSequence, isBehind }) => {
      vi.useFakeTimers();

      const { emitThread, invalidated, queryClient, seed, watch } =
        createRealtimeEffectsTestContext();

      const unviewedTimelineKey = K.timeline("thr_unviewed");
      seed([[unviewedTimelineKey, { rows: [], maxSeq: cachedSequence }]]);

      const viewedTimelineQueryFn = vi.fn(async () => ({
        rows: [],
        maxSeq: 2,
      }));

      watch(K.timeline("thr_viewed"), viewedTimelineQueryFn);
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

      await vi.advanceTimersByTimeAsync(1_500);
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
    const timelineQueryFn = vi.fn(async () => ({ rows: [] }));
    const outlineQueryFn = vi.fn(async () => ({ items: [], maxSeq: 1 }));
    watch(K.timeline("thr_outline"), timelineQueryFn);
    watch(K.outline("thr_outline"), outlineQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    timelineQueryFn.mockClear();
    outlineQueryFn.mockClear();

    emitThread("thr_outline", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
      projectId: "project-1",
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(timelineQueryFn).toHaveBeenCalledTimes(1);
    expect(outlineQueryFn).not.toHaveBeenCalled();

    emitThread("thr_outline", ["events-appended"], {
      eventTypes: ["item/completed", "turn/completed"],
      projectId: "project-1",
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(timelineQueryFn).toHaveBeenCalledTimes(2);
    expect(outlineQueryFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    { changes: ["title-changed"], metadata: {}, fallback: "refetch" },
    { changes: ["execution-changed"], metadata: {}, fallback: "refetch" },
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

      const { observer } = watch(K.sidebar(), sidebarQueryFn);
      await vi.advanceTimersByTimeAsync(0);
      sidebarQueryFn.mockClear();

      const listEntry = {
        ...cached,
        title: "New title",
        serviceTier: "ultrafast",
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
      expect(invalidated(K.sidebar())).toBe(false);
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
        expect(invalidated(K.sidebar())).toBe(true);
      }
    },
  );

  it("marks archived thread lists stale without refetching them for status changes", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, watch } =
      createRealtimeEffectsTestContext();

    const archivedListKey = archivedThreadsListQueryKey({
      projectId: "project-1",
    });

    const globalArchivedListKey = archivedThreadsListQueryKey({});
    const activeListQueryFn = vi.fn(async () => []);
    const archivedListQueryFn = vi.fn(async () => []);
    const globalArchivedListQueryFn = vi.fn(async () => []);

    watch(K.list(), activeListQueryFn);
    watch(archivedListKey, archivedListQueryFn);
    watch(globalArchivedListKey, globalArchivedListQueryFn);
    await vi.advanceTimersByTimeAsync(0);
    activeListQueryFn.mockClear();
    archivedListQueryFn.mockClear();
    globalArchivedListQueryFn.mockClear();

    for (const change of ["status-changed", "title-changed"] as const) {
      emitThread("thr_1", [change], { projectId: "project-1" });
      await vi.advanceTimersByTimeAsync(1_500);
    }

    expect(activeListQueryFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activeListQueryFn).toHaveBeenCalledTimes(2);
    expect(archivedListQueryFn).not.toHaveBeenCalled();
    expect(globalArchivedListQueryFn).not.toHaveBeenCalled();
    expect(invalidated(archivedListKey)).toBe(true);
    expect(invalidated(globalArchivedListKey)).toBe(true);

    emitThread("thr_1", ["archived-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(archivedListQueryFn).toHaveBeenCalledTimes(1);
    expect(globalArchivedListQueryFn).toHaveBeenCalledTimes(1);
  });

  it.each(["thread detail", "sidebar navigation"] as const)(
    "refetches the active environment pull request from %s when a turn completes",
    async (cacheSource) => {
      vi.useFakeTimers();

      const { emitThread, queryClient, seed, watch } =
        createRealtimeEffectsTestContext();

      const pullRequestKey = environmentPullRequestQueryKey("env-1");

      const nextPullRequest = {
        outcome: "available",
        pullRequest: { number: 42 },
      };

      const pullRequestQueryFn = vi.fn(async () => nextPullRequest);

      seed([
        cacheSource === "thread detail"
          ? [K.thread(), { environmentId: "env-1", id: "thr_1" }]
          : [
              K.sidebar(),
              sidebarWith([{ environmentId: "env-1", id: "thr_1" }]),
            ],
        [pullRequestKey, { outcome: "absent" }],
      ]);

      watch(pullRequestKey, pullRequestQueryFn);
      emitThread("thr_1", ["events-appended"], {
        eventTypes: ["turn/completed"],
      });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(pullRequestQueryFn).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(pullRequestKey)).toEqual(nextPullRequest);
    },
  );

  it("invalidates cached thread search results when environment metadata changes", () => {
    vi.useFakeTimers();
    const { emitEnv, invalidated, seed } = createRealtimeEffectsTestContext();
    const threadSearchKey = K.search("branch-label");
    seed([[threadSearchKey, EMPTY_SEARCH]]);
    emitEnv("env_1", ["metadata-changed"]);
    vi.advanceTimersByTime(250);
    expect(invalidated(threadSearchKey)).toBe(true);
  });

  it("falls back to invalidating all cached thread lists when a thread list event has no project metadata", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const p1 = K.list("project-1");
    const p2 = K.list("project-2");
    seed([
      [p1, []],
      [p2, []],
    ]);
    emitThread("thr_1", ["title-changed"]);
    vi.advanceTimersByTime(1_500);
    expect(invalidated(p1)).toBe(true);
    expect(invalidated(p2)).toBe(true);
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

    const { emitThread, invalidated, seed, watch } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    const threadListKey = K.list();
    const sidebarKey = K.sidebar();
    seed([
      [threadKey, { id: "thr_1" }],
      [threadListKey, []],
      [sidebarKey, sidebarWith([])],
    ]);

    const threadFn = vi.fn(async () => null);
    const listFn = vi.fn(async () => []);
    const sidebarFn = vi.fn(async () => sidebarWith([]));
    watch(threadKey, threadFn);
    watch(threadListKey, listFn);
    watch(sidebarKey, sidebarFn);
    threadFn.mockClear();
    listFn.mockClear();
    sidebarFn.mockClear();

    emitThread("thr_1", ["read-state-changed"]);
    vi.advanceTimersByTime(1_500);
    expect(threadFn).not.toHaveBeenCalled();
    expect(listFn).not.toHaveBeenCalled();
    expect(sidebarFn).not.toHaveBeenCalled();
    expect(invalidated(threadKey)).toBe(true);
    expect(invalidated(threadListKey)).toBe(true);
    expect(invalidated(sidebarKey)).toBe(true);
  });

  it("refetches the active diff TOC and work-status queries while retaining rendered patch cache for work-status changes", async () => {
    vi.useFakeTimers();

    const { emitEnv, queryClient, seed, watch } =
      createRealtimeEffectsTestContext();

    const diffFilesKey = environmentDiffFilesQueryKey("env-1", "all", "main");

    const diffPatchKey = environmentDiffPatchQueryKey(
      "env-1",
      "all",
      "main",
      "file.ts",
    );

    const workStatusKey = K.workStatus();

    const patch = {
      path: "file.ts",
      patch: "diff --git a/file.ts b/file.ts\n",
      truncated: false,
    };

    seed([
      [
        diffFilesKey,
        {
          outcome: "available",
          files: [],
          shortstat: "1 file changed",
          mergeBaseRef: "base-ref",
        },
      ],
      [diffPatchKey, patch],
      [workStatusKey, null],
    ]);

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
    expect(queryClient.getQueryData(diffPatchKey)).toEqual(patch);
  });

  it("refreshes only automatic icons from the changed workspace", async () => {
    vi.useFakeTimers();

    const { emitEnv, queryClient, watch } = createRealtimeEffectsTestContext();

    const env = makeEnvironment({
      id: "env-1",
      projectId: "proj-1",
      hostId: "host-1",
      path: "/app",
    });

    queryClient.setQueryData(environmentQueryKey(env.id), env);

    const source = projectIconQueryKey(env.projectId, env.hostId, env.path);

    const keys = [
      [...source, "src", "path"],
      [...source, "src", "image", "icon.png"],
      [
        ...projectIconQueryKey(env.projectId, env.hostId, "/other"),
        "src",
        "path",
      ],
    ];

    const calls = keys.map((key) => {
      queryClient.setQueryData(key, {});
      const load = vi.fn(async () => ({}));
      watch(key, load);
      load.mockClear();

      return load;
    });

    emitEnv("env-1", ["work-status-changed"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(calls.map((load) => load.mock.calls.length)).toEqual([1, 1, 0]);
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
    const { emitEnv, watchDeferred } = createRealtimeEffectsTestContext();
    const { queryFn, resolvers, signals } = watchDeferred(K.workStatus());

    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    resolvers[0]?.(null);
    await vi.advanceTimersByTimeAsync(0);

    emitEnv("env-1", ["work-status-changed"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(queryFn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(50);
    emitEnv("env-1", ["work-status-changed"]);
    await vi.advanceTimersByTimeAsync(300);
    emitEnv("env-1", ["work-status-changed"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(signals[1]?.aborted).toBe(false);
    expect(queryFn).toHaveBeenCalledTimes(2);

    resolvers[1]?.(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(400);
    expect(queryFn).toHaveBeenCalledTimes(3);
    resolvers[2]?.(null);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(queryFn).toHaveBeenCalledTimes(3);
  });

  it("refetches active thread storage preview queries for thread storage changes", async () => {
    vi.useFakeTimers();

    const { emitEnv, queryClient, seed, watch } =
      createRealtimeEffectsTestContext();

    const storagePreviewKey = threadStorageFilePreviewQueryKey(
      "thr_1",
      "notes.md",
    );

    seed([
      [K.thread(), { id: "thr_1", environmentId: "env-1" }],
      [storagePreviewKey, STORAGE_PREVIEW_OLD],
    ]);
    const queryFn = vi.fn(async () => STORAGE_PREVIEW_NEW);
    watch(storagePreviewKey, queryFn);
    queryFn.mockClear();

    emitEnv("env-1", ["thread-storage-changed"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(storagePreviewKey)).toEqual(
      STORAGE_PREVIEW_NEW,
    );
  });

  it("refetches active thread storage preview queries when a thread environment changes", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, seed, watch } =
      createRealtimeEffectsTestContext();

    const storagePreviewKey = threadStorageFilePreviewQueryKey(
      "thr_1",
      "notes.md",
    );

    seed([[storagePreviewKey, STORAGE_PREVIEW_OLD]]);
    const queryFn = vi.fn(async () => STORAGE_PREVIEW_NEW);
    watch(storagePreviewKey, queryFn);
    queryFn.mockClear();

    emitThread("thr_1", ["environment-changed"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(storagePreviewKey)).toEqual(
      STORAGE_PREVIEW_NEW,
    );
  });

  it("refetches active thread default execution options when a thread environment changes", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, seed, watch } =
      createRealtimeEffectsTestContext();

    const defaultOptionsKey = threadDefaultExecutionOptionsQueryKey("thr_1");

    const nextDefaults = {
      model: "gpt-5.5",
      permissionMode: "accept-edits",
      reasoningLevel: "high",
      serviceTier: "default",
      source: "client/turn/requested",
    };

    seed([
      [
        defaultOptionsKey,
        {
          model: "gpt-5",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
      ],
    ]);
    const queryFn = vi.fn(async () => nextDefaults);
    watch(defaultOptionsKey, queryFn);
    queryFn.mockClear();

    emitThread("thr_1", ["environment-changed"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(defaultOptionsKey)).toEqual(nextDefaults);
  });

  it("refreshes execution defaults on accepted turns and supersedes an older read", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watchDeferred } =
      createRealtimeEffectsTestContext();

    const key = threadDefaultExecutionOptionsQueryKey("thr_1");

    const { queryFn, resolvers, signals } = watchDeferred(key, {
      staleTime: 0,
    });

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
    });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["client/turn/requested"],
    });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(signals[0]?.aborted).toBe(true);
    expect(queryFn).toHaveBeenCalledTimes(2);
    resolvers[1]?.({ serviceTier: "default" });
    await vi.advanceTimersByTimeAsync(0);
    resolvers[0]?.({ serviceTier: "fast" });
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(key)).toEqual({ serviceTier: "default" });
  });

  it("refreshes timeline immediately when status-changed rides the same publish", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    const timelineKey = K.timeline();
    seed([
      [threadKey, { id: "thr_1" }],
      [timelineKey, EMPTY_TIMELINE],
    ]);

    emitThread(
      "thr_1",
      ["events-appended", "queue-changed", "status-changed"],
      { projectId: "project-1" },
    );
    expect(invalidated(threadKey)).toBe(true);
    expect(invalidated(timelineKey)).toBe(true);

    vi.advanceTimersByTime(50);
    expect(invalidated(timelineKey)).toBe(true);
  });

  it("leaves another thread's buffered invalidations debounced when a status flip flushes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const streamingTimelineKey = K.timeline("thr_streaming");
    const flippedThreadKey = K.thread("thr_flipped");
    seed([
      [flippedThreadKey, { id: "thr_flipped" }],
      [streamingTimelineKey, EMPTY_TIMELINE],
    ]);

    emitThread("thr_streaming", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
    });
    emitThread("thr_flipped", ["status-changed"]);
    expect(invalidated(flippedThreadKey)).toBe(true);
    expect(invalidated(streamingTimelineKey)).not.toBe(true);

    vi.advanceTimersByTime(1_500);
    expect(invalidated(streamingTimelineKey)).toBe(true);
  });

  it("applies an id-less immediate change with undefined metadata like the global flush path", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const listA = K.list("project-a");
    const listB = K.list("project-b");
    seed([
      [listA, []],
      [listB, []],
    ]);

    emitThread(undefined, ["status-changed"], { projectId: "project-a" });
    expect(invalidated(listA)).toBe(true);
    expect(invalidated(listB)).toBe(true);
  });

  it("invalidates timeline but not thread detail or prompt history for non-turn-request events", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    const timelineKey = K.timeline();
    const promptHistoryKey = K.history();
    const turnDetailsKey = K.summary("thr_1", 5);
    seed([
      [threadKey, { id: "thr_1" }],
      [promptHistoryKey, []],
      [turnDetailsKey, { rows: [] }],
      [timelineKey, EMPTY_TIMELINE],
    ]);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["system/error"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(timelineKey)).toBe(true);
    expect(invalidated(threadKey)).not.toBe(true);
    expect(invalidated(promptHistoryKey)).not.toBe(true);
    expect(invalidated(turnDetailsKey)).not.toBe(true);
  });

  it("invalidates thread detail when background activity starts or settles", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    seed([[threadKey, { activeBackgroundAgentCount: 0, id: "thr_1" }]]);

    emitThread("thr_1", ["events-appended"], {
      backgroundActivityChanged: true,
      eventTypes: ["item/started"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(threadKey)).toBe(true);

    seed([[threadKey, { activeBackgroundAgentCount: 1, id: "thr_1" }]]);
    emitThread("thr_1", ["events-appended"], {
      backgroundActivityChanged: true,
      eventTypes: ["item/completed"],
      projectId: "project-1",
    });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(threadKey)).toBe(true);
  });

  it.each([true, false])(
    "starts a visible reply immediately and coalesces in-flight deltas (caught up: %s)",
    async (caughtUp) => {
      vi.useFakeTimers();

      const { emitThread, watchDeferred, seed } =
        createRealtimeEffectsTestContext();

      seed([[K.timeline(), { rows: [], maxSeq: 1 }]]);
      const { queryFn, resolvers, signals } = watchDeferred(K.timeline());

      const delta = (timelineSequence: number) =>
        emitThread("thr_1", ["events-appended"], {
          eventTypes: ["item/agentMessage/delta"],
          timelineSequence,
        });

      delta(2);
      expect(queryFn).toHaveBeenCalledTimes(1);

      for (let seq = 3; seq <= 20; seq++) delta(seq);
      await vi.advanceTimersByTimeAsync(250);
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(signals[0]?.aborted).toBe(false);

      resolvers[0]?.({ rows: [], maxSeq: caughtUp ? 20 : 10 });
      await vi.advanceTimersByTimeAsync(1);
      expect(queryFn).toHaveBeenCalledTimes(caughtUp ? 1 : 2);
      resolvers[1]?.({ rows: [], maxSeq: 20 });
      await vi.advanceTimersByTimeAsync(1500);
      delta(20);
      await vi.advanceTimersByTimeAsync(500);
      expect(queryFn).toHaveBeenCalledTimes(caughtUp ? 1 : 2);
    },
  );

  it("keeps a non-reply invalidation even if an in-flight read covers the last word", async () => {
    vi.useFakeTimers();

    const { emitThread, watchDeferred, seed } =
      createRealtimeEffectsTestContext();

    seed([[K.timeline(), { rows: [], maxSeq: 1 }]]);
    const { queryFn, resolvers } = watchDeferred(K.timeline());

    for (const timelineSequence of [2, 3]) {
      emitThread("thr_1", ["events-appended"], {
        eventTypes: ["item/agentMessage/delta"],
        timelineSequence,
      });
    }

    await vi.advanceTimersByTimeAsync(50);
    emitThread("thr_1", ["events-appended"], { eventTypes: ["system/error"] });
    await vi.advanceTimersByTimeAsync(50);

    resolvers[0]?.({ rows: [], maxSeq: 3 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(queryFn).toHaveBeenCalledTimes(2);
    resolvers[1]?.(EMPTY_TIMELINE);
  });

  it("keeps background replies off the foreground fast path and drops pending work on disposal", async () => {
    vi.useFakeTimers();
    const visibility = createFakeVisibility();

    const { effects, emitThread, seed, watchDeferred } =
      createRealtimeEffectsTestContext(visibility);

    seed([[K.timeline(), { rows: [], maxSeq: 1 }]]);
    const { queryFn, resolvers } = watchDeferred(K.timeline());
    visibility.setVisible(false);
    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
      timelineSequence: 2,
    });
    expect(queryFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(queryFn).toHaveBeenCalledTimes(1);
    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["item/agentMessage/delta"],
      timelineSequence: 3,
    });
    await vi.advanceTimersByTimeAsync(50);
    effects.dispose();
    resolvers[0]?.({ rows: [], maxSeq: 2 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("does not cancel active timeline refetches for repeated event invalidations", async () => {
    vi.useFakeTimers();
    const { emitThread, watchDeferred } = createRealtimeEffectsTestContext();
    const { queryFn, resolvers, signals } = watchDeferred(K.timeline());

    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);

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
    expect(queryFn).toHaveBeenCalledTimes(1);

    resolvers[0]?.(EMPTY_TIMELINE);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);
    resolvers[1]?.(EMPTY_TIMELINE);
  });

  it("supersedes an in-flight timeline read when a turn completes", async () => {
    vi.useFakeTimers();
    const { emitThread, watchDeferred } = createRealtimeEffectsTestContext();
    const { queryFn, resolvers, signals } = watchDeferred(K.timeline());

    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);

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
    expect(queryFn).toHaveBeenCalledTimes(2);

    resolvers[1]?.(EMPTY_TIMELINE);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it("invalidates thread prompt history when a batched appended event includes a turn request", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const promptHistoryKey = K.history();
    seed([[promptHistoryKey, []]]);

    emitThread("thr_1", ["events-appended"], {
      eventTypes: ["client/turn/requested"],
    });
    emitThread("thr_1", ["events-appended"], { eventTypes: ["system/error"] });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(promptHistoryKey)).toBe(true);
  });

  it("invalidates queued messages and prompt history but not thread detail for queue changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    const queuedMessagesKey = K.queue();
    const promptHistoryKey = K.history();
    seed([
      [threadKey, { id: "thr_1" }],
      [queuedMessagesKey, []],
      [promptHistoryKey, []],
    ]);

    emitThread("thr_1", ["queue-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(queuedMessagesKey)).toBe(true);
    expect(invalidated(promptHistoryKey)).toBe(true);
    expect(invalidated(threadKey)).not.toBe(true);
  });

  it("does not abort an in-flight queued-messages fetch when queue-changed arrives and schedules a trailing catch-up", async () => {
    vi.useFakeTimers();

    const { emitThread, watch } = createRealtimeEffectsTestContext();
    const queuedMessagesKey = K.queue();
    const firstFetch = createDeferredPromise<unknown[]>();
    const signals: AbortSignal[] = [];

    const queryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);

      return signals.length === 1
        ? firstFetch.promise
        : Promise.resolve([{ id: "qmsg_1" }]);
    });

    const { observer } = watch(queuedMessagesKey, queryFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["queue-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(1_500);

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    firstFetch.resolve([]);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);
    expect(observer.getCurrentResult().data).toEqual([{ id: "qmsg_1" }]);
  });

  it("uses thread project metadata to mark only affected project thread lists stale for read-state changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed, watch } =
      createRealtimeEffectsTestContext();

    const p1 = K.list("project-1");
    const p2 = K.list("project-2");
    seed([
      [p1, []],
      [p2, []],
    ]);
    const fn1 = vi.fn(async () => []);
    const fn2 = vi.fn(async () => []);
    watch(p1, fn1);
    watch(p2, fn2);
    fn1.mockClear();
    fn2.mockClear();

    emitThread("thr_1", ["read-state-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(1_500);
    expect(fn1).not.toHaveBeenCalled();
    expect(fn2).not.toHaveBeenCalled();
    expect(invalidated(p1)).toBe(true);
    expect(invalidated(p2)).not.toBe(true);
  });

  it("patches cached thread list pending interaction state from notification metadata", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, seed } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    const timelineKey = K.timeline();
    const threadListKey = K.list();
    const sidebarKey = K.sidebar();
    seed([
      [threadKey, { id: "thr_1" }],
      [timelineKey, EMPTY_TIMELINE],
      [threadListKey, [{ hasPendingInteraction: false, id: "thr_1" }]],
      [
        sidebarKey,
        sidebarWith([{ hasPendingInteraction: false, id: "thr_1" }]),
      ],
    ]);

    emitThread("thr_1", ["interactions-changed"], {
      hasPendingInteraction: true,
      projectId: "project-1",
    });
    vi.advanceTimersByTime(1_500);

    expect(
      queryClient
        .getQueryData<CachedThreadListEntryFixture[]>(threadListKey)
        ?.at(0)?.hasPendingInteraction,
    ).toBe(true);
    expect(
      queryClient
        .getQueryData<CachedSidebarNavigationFixture>(sidebarKey)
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

    const threadListKey = K.list();
    const sidebarKey = K.sidebar();
    const idleRow = makeStatusRow("thr_1", "idle", 100, { archivedAt: null });

    const otherRow = makeStatusRow("thr_2", "idle", 50, {
      latestAttentionAt: 50,
    });

    const listFn = vi.fn(async () => [idleRow, otherRow]);
    const sidebarFn = vi.fn(async () => sidebarWith([idleRow, otherRow]));

    watch(threadListKey, listFn);
    watch(sidebarKey, sidebarFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(1);
    expect(listFn).toHaveBeenCalledTimes(1);

    const statusChange = makeStatusChange("active", 200, {
      activity: { ...NO_THREAD_ACTIVITY, activePlanModeCount: 1 },
    });

    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(sidebarFn).toHaveBeenCalledTimes(1);
    expect(listFn).toHaveBeenCalledTimes(1);
    expect(invalidated(sidebarKey)).not.toBe(true);

    const sidebarThreads = queryClient.getQueryData<{
      projects: { threads: (typeof idleRow)[] }[];
    }>(sidebarKey)?.projects[0]?.threads;

    expect(sidebarThreads?.[0]).toEqual({
      ...idleRow,
      ...statusChange,
      work: null,
    });
    expect(sidebarThreads?.[1]).toBe(otherRow);
    expect(
      queryClient.getQueryData<(typeof idleRow)[]>(threadListKey)?.[0],
    ).toEqual({
      ...idleRow,
      ...statusChange,
      work: null,
    });
  });

  it("throttles the metadata-less status fallback to one active refetch per second", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, watch } =
      createRealtimeEffectsTestContext();

    const sidebarKey = K.sidebar();

    const sidebarFn = vi.fn(async () =>
      sidebarWith([{ id: "thr_1", status: "idle" }]),
    );

    watch(sidebarKey, sidebarFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["status-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(100);
    emitThread("thr_1", ["status-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(100);
    expect(sidebarFn).toHaveBeenCalledTimes(2);
    expect(invalidated(sidebarKey)).toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sidebarFn).toHaveBeenCalledTimes(3);
  });

  it("refetches a project list and its forks list once each for a bare status change", async () => {
    vi.useFakeTimers();
    const { emitThread, watch } = createRealtimeEffectsTestContext();

    const forksListKey = threadListQueryKey({
      archived: false,
      originKind: "fork",
      projectId: "project-1",
      sourceThreadId: "thr_1",
    });

    const delayedListFn = () =>
      vi.fn(
        () =>
          new Promise<unknown[]>((resolve) =>
            setTimeout(() => resolve([]), 20),
          ),
      );

    const projectFn = delayedListFn();
    const forksFn = delayedListFn();
    watch(K.list(), projectFn);
    watch(forksListKey, forksFn);
    await vi.advanceTimersByTimeAsync(20);
    expect(projectFn).toHaveBeenCalledTimes(1);
    expect(forksFn).toHaveBeenCalledTimes(1);

    emitThread("thr_2", ["status-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(projectFn).toHaveBeenCalledTimes(2);
    expect(forksFn).toHaveBeenCalledTimes(2);
  });

  it("refetches over a patched row when a bare status-changed arrives while visible", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const sidebarKey = K.sidebar();
    const idleRow = makeStatusRow("thr_1", "idle", 100);
    const stoppedRow = { ...idleRow, updatedAt: 300 };
    let serverRow = idleRow;
    const sidebarFn = vi.fn(async () => sidebarWith([serverRow]));
    watch(sidebarKey, sidebarFn);
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange: makeStatusChange("active", 200),
    });
    expect(sidebarFn).toHaveBeenCalledTimes(1);
    expect(
      queryClient.getQueryData<{ projects: { threads: (typeof idleRow)[] }[] }>(
        sidebarKey,
      )?.projects[0]?.threads[0]?.status,
    ).toBe("active");

    serverRow = stoppedRow;
    emitThread("thr_1", ["status-changed"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(2);
    expect(
      queryClient.getQueryData<{ projects: { threads: (typeof idleRow)[] }[] }>(
        sidebarKey,
      )?.projects[0]?.threads[0],
    ).toEqual(stoppedRow);
  });

  it("restarts a sidebar fetch already in flight so its stale snapshot cannot overwrite the patched status", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, watch } =
      createRealtimeEffectsTestContext();

    const sidebarKey = K.sidebar();
    const idleRow = makeStatusRow("thr_1", "idle", 100);
    const activeRow = makeStatusRow("thr_1", "active", 200);
    let activated = false;
    const responses: { activated: boolean; resolve: () => void }[] = [];

    const sidebarFn = vi.fn(
      () =>
        new Promise<ReturnType<typeof sidebarWith<typeof idleRow>>>(
          (resolve) => {
            const snapshot = activated ? activeRow : idleRow;
            responses.push({
              activated,
              resolve: () => resolve(sidebarWith([snapshot])),
            });
          },
        ),
    );

    watch(sidebarKey, sidebarFn);
    responses.shift()?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(1);

    emitThread("thr_1", ["title-changed"], { projectId: "project-1" });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(sidebarFn).toHaveBeenCalledTimes(2);
    const staleResponse = responses.shift();

    activated = true;
    emitThread("thr_1", ["status-changed"], {
      projectId: "project-1",
      statusChange: makeStatusChange("active", 200),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarFn).toHaveBeenCalledTimes(3);
    staleResponse?.resolve();
    responses.shift()?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      queryClient.getQueryData<{ projects: { threads: (typeof idleRow)[] }[] }>(
        sidebarKey,
      )?.projects[0]?.threads[0]?.status,
    ).toBe("active");
  });

  it("invalidates thread list and detail but not timeline for parent changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const threadKey = K.thread();
    const timelineKey = K.timeline();
    const p1 = K.list("project-1");
    const p2 = K.list("project-2");
    seed([
      [threadKey, { id: "thr_1" }],
      [p1, []],
      [p2, []],
      [timelineKey, EMPTY_TIMELINE],
    ]);

    emitThread("thr_1", ["parent-changed"], { projectId: "project-1" });
    vi.advanceTimersByTime(1_500);
    expect(invalidated(threadKey)).toBe(true);
    expect(invalidated(p1)).toBe(true);
    expect(invalidated(p2)).not.toBe(true);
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
    const { emitProject, invalidated, seed } =
      createRealtimeEffectsTestContext();

    const sidebarKey = sidebarNavigationQueryKey();

    const localPathKey = hostPathExistenceQueryKey("host-1", [
      "/workspace/project",
    ]);

    const p1Paths = projectPathsQueryKey(
      "project-1",
      null,
      "host-1",
      "",
      20,
      true,
      true,
    );

    const p2Paths = projectPathsQueryKey(
      "project-2",
      null,
      "host-2",
      "",
      20,
      true,
      true,
    );

    const p1Branches = projectSourceBranchesQueryKey("project-1", "host-1");
    const p2Branches = projectSourceBranchesQueryKey("project-2", "host-1");

    seed([
      [sidebarKey, {}],
      [localPathKey, []],
      [p1Paths, []],
      [p2Paths, []],
      [p1Branches, []],
      [p2Branches, []],
    ]);

    emitProject("project-1", ["project-sources-changed"]);
    expect(invalidated(sidebarKey)).toBe(true);
    expect(invalidated(localPathKey)).toBe(true);
    expect(invalidated(p1Paths)).toBe(true);
    expect(invalidated(p1Branches)).toBe(true);
    expect(invalidated(p2Paths)).not.toBe(true);
    expect(invalidated(p2Branches)).not.toBe(true);
  });

  it("marks the timeline stale and purges loaded turn details when an unviewed thread's history is compacted", async () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, queryClient, seed } =
      createRealtimeEffectsTestContext();

    const timelineKey = K.timeline();
    const outlineKey = K.outline();
    const turnDetailsKey = K.summary();
    const threadKey = K.thread();
    const sidebarKey = K.sidebar();
    const threadSearchKey = K.search();
    const promptHistoryKey = K.history();

    seed([
      [timelineKey, { rows: [] }],
      [outlineKey, { items: [] }],
      [turnDetailsKey, { rows: [] }],
      [threadKey, { id: "thr_1" }],
      [sidebarKey, sidebarWith([])],
      [threadSearchKey, EMPTY_SEARCH],
      [promptHistoryKey, []],
    ]);

    emitThread("thr_1", ["history-compacted"]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(invalidated(timelineKey)).toBe(true);
    expect(queryClient.getQueryData(turnDetailsKey)).toBeUndefined();
    expect(queryClient.getQueryState(turnDetailsKey)).toBeUndefined();

    for (const queryKey of [
      outlineKey,
      threadKey,
      sidebarKey,
      threadSearchKey,
      promptHistoryKey,
    ]) {
      expect(invalidated(queryKey)).toBe(false);
    }
  });

  it("removes cached thread content when a remote deletion is confirmed", async () => {
    vi.useFakeTimers();

    const { emitThread, queryClient, seed } =
      createRealtimeEffectsTestContext();

    const timelineKey = K.timeline();
    const turnDetailsKey = K.summary();
    seed([
      [timelineKey, { rows: [{ id: "stale-row" }] }],
      [turnDetailsKey, { pages: [{ rows: [{ id: "stale-detail" }] }] }],
    ]);

    emitThread("thr_1", ["thread-deleted"]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(queryClient.getQueryData(timelineKey)).toBeUndefined();
    expect(queryClient.getQueryData(turnDetailsKey)).toBeUndefined();
  });

  it("invalidates cached thread terminals for terminal changes", () => {
    vi.useFakeTimers();

    const { emitThread, invalidated, terminalKey } =
      createRealtimeEffectsTestContext();

    emitThread("thr_1", ["terminals-changed"]);
    expect(invalidated(terminalKey)).not.toBe(true);
    vi.advanceTimersByTime(1_500);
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

    const { effects, invalidated, queryClient } =
      createRealtimeEffectsTestContext(visibility);

    const firstKey = K.bootstrap("readiness-a");
    const secondKey = K.bootstrap("readiness-b");
    const legacyKey = K.bootstrap("legacy");

    for (const [queryKey, pluginId, marked] of [
      [firstKey, "gate-a", true],
      [secondKey, "gate-b", true],
      [legacyKey, "legacy-gate", false],
    ] as const) {
      queryClient.setQueryData(
        queryKey,
        readinessPayload(pluginId, marked, {
          ok: true,
          result: { action: "wait", reason: "No slots" },
        }),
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
    } else if (trigger === "plugins") {
      effects.handleChanged({
        type: "changed",
        entity: "system",
        changes: ["plugins-changed"],
      });
    } else if (trigger === "resume") {
      effects.handleResumed();
    } else if (trigger === "reconnect") {
      effects.handleConnected({
        reconnected: true,
        disconnectedAt: Date.now(),
      });
    } else {
      effects.handlePluginSignal({
        type: "plugin-signal",
        pluginId: trigger === "legacy-signal" ? "legacy-gate" : "gate-a",
        channel:
          trigger === "unrelated-signal"
            ? "some-other-change"
            : "dispatch-readiness-changed",
        payload: null,
      });
    }

    const allMarked = [
      "status",
      "plugins",
      "resume",
      "reconnect",
      "hidden-status",
    ].includes(trigger);

    expect(invalidated(firstKey)).toBe(allMarked || trigger === "signal");
    expect(invalidated(secondKey)).toBe(allMarked);
    expect(invalidated(legacyKey)).toBe(trigger === "plugins");
  });

  it.each(["active", "prefetch"])(
    "refreshes marked readiness after a signal during the initial bootstrap %s read",
    async (kind) => {
      const { effects, invalidated, queryClient, watch } =
        createRealtimeEffectsTestContext();

      const queryKey = K.bootstrap("initial-readiness");

      const snapshot = (action: "proceed" | "wait") => ({
        ...makeThreadResponse({ id: "initial-readiness" }),
        ...readinessPayload("gate-a", true, {
          ok: true,
          result:
            action === "proceed"
              ? { action }
              : { action, reason: "Slots filled during load" },
        }),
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

      const observer =
        kind === "active"
          ? watch(queryKey, queryFn).observer
          : new QueryObserver(queryClient, {
              queryKey,
              queryFn,
              staleTime: Infinity,
            });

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
          expect(invalidated(queryKey)).toBe(true);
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
      }
    },
  );

  it.each(["visible", "hidden"])(
    "loads newly enabled readiness metadata after a %s plugin catalogue change",
    async (mode) => {
      const visibility = createFakeVisibility();

      const { emitSystem, seed, watch } =
        createRealtimeEffectsTestContext(visibility);

      const queryKey = K.bootstrap("new-readiness");
      const thread = makeThreadResponse({ id: "new-readiness" });
      seed([[queryKey, { ...thread, experimental_pluginData: [] }]]);

      const queryFn = vi.fn(async () => ({
        ...thread,
        ...readinessPayload("new-gate", true, {
          ok: true,
          result: { action: "wait", reason: "Newly enabled limit" },
        }),
      }));

      const { observer } = watch(queryKey, queryFn);

      if (mode === "hidden") visibility.setVisible(false);
      emitSystem(["plugins-changed"]);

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
      const { effects, watch } = createRealtimeEffectsTestContext();
      const fetch = vi.fn().mockResolvedValue(previous);

      const { observer } = watch(
        INBOX_SNAPSHOT_QUERY_KEY,
        fetch,
        INBOX_SNAPSHOT_QUERY_POLICY,
      );

      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data).toBe(previous),
      );
      fetch.mockResolvedValue("working");

      if (trigger === "initial connection") {
        effects.handleConnected({ reconnected: false });
      } else if (trigger === "reconnect") {
        effects.handleConnected({
          reconnected: true,
          disconnectedAt: Date.now(),
        });
      } else {
        effects.handleResumed();
      }

      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data).toBe("working"),
      );
    },
  );

  it("refreshes only the changed chat's wait progress even when the Inbox entry is unchanged", async () => {
    const { emitThread, watch, seed } = createRealtimeEffectsTestContext();
    const current = ["inbox", "chat-waits", "thr_1", "same"];
    const other = ["inbox", "chat-waits", "thr_2", "same"];
    seed([
      [current, 1],
      [other, 1],
    ]);
    const { observer } = watch(current, async () => 2);
    const unrelated = watch(other, async () => 2);

    emitThread("thr_1", ["work-changed"]);
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(2));
    expect(unrelated.observer.getCurrentResult().data).toBe(1);
  });

  it.each(["reconnect", "resume"])(
    "recovers wait progress missed before %s",
    async (trigger) => {
      const { effects, watch, seed } = createRealtimeEffectsTestContext();
      const key = ["inbox", "chat-waits", "thr_1", "same"];
      seed([[key, 1]]);
      const { observer } = watch(key, async () => 2);

      if (trigger === "reconnect")
        effects.handleConnected({
          reconnected: true,
          disconnectedAt: Date.now(),
        });
      else effects.handleResumed();

      await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(2));
    },
  );

  it("applies the reconnect watermark from the connected event", () => {
    const { effects, invalidated, queryClient } =
      createRealtimeEffectsTestContext();

    const disconnectedAt = Date.now();
    const staleKey = K.thread("thr_stale");
    const freshKey = K.thread("thr_fresh");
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
    expect(invalidated(staleKey)).toBe(true);
    expect(invalidated(freshKey)).toBe(false);
  });

  it("refetches active chat queries on resume without cancelling in-flight fetches", async () => {
    const { effects, queryClient, seed, watch } =
      createRealtimeEffectsTestContext();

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
    const hostsFn = vi.fn<() => Promise<string>>().mockResolvedValue("h");

    const observers = [
      watch(K.timeline(), timelineFn, { refetchOnWindowFocus: false }).observer,
      watch(K.thread(), threadFn, { refetchOnWindowFocus: false }).observer,
      watch(K.sidebar(), sidebarFn, { refetchOnWindowFocus: false }).observer,
      watch(hostsQueryKey(), hostsFn, { refetchOnWindowFocus: false }).observer,
    ];

    const inactiveTimelineKey = K.timeline("thr_inactive");
    seed([[inactiveTimelineKey, "cached"]]);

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
    expect(hostsFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(inactiveTimelineKey)?.fetchStatus).toBe(
      "idle",
    );

    resolveTimeline("timeline-2");
    await vi.waitFor(() =>
      expect(observers[0]?.getCurrentResult().data).toBe("timeline-2"),
    );
  });

  it("skips the resume refetch while the document is hidden", () => {
    const visibility = createFakeVisibility();

    const { effects, seed, watch } =
      createRealtimeEffectsTestContext(visibility);

    const sidebarFn = vi.fn<() => Promise<string>>().mockResolvedValue("s");
    seed([[K.sidebar(), "cached"]]);
    watch(K.sidebar(), sidebarFn, { refetchOnWindowFocus: false });
    visibility.setVisible(false);
    effects.handleResumed();
    expect(sidebarFn).not.toHaveBeenCalled();
  });

  describe("while the document is hidden", () => {
    it("invalidates thread messages and status before the document becomes visible", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitThread, invalidated, seed } =
        createRealtimeEffectsTestContext(visibility);

      const threadKey = K.thread();
      const timelineKey = K.timeline();
      const sidebarKey = K.sidebar();
      seed([
        [threadKey, { id: "thr_1" }],
        [timelineKey, { rows: [] }],
        [sidebarKey, sidebarWith([])],
      ]);

      visibility.setVisible(false);
      emitThread("thr_1", ["status-changed"]);
      emitThread("thr_1", ["events-appended"]);
      vi.advanceTimersByTime(1000);
      expect(invalidated(threadKey)).toBe(true);
      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(sidebarKey)).toBe(true);

      visibility.setVisible(true);
      expect(invalidated(threadKey)).toBe(true);
      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(sidebarKey)).toBe(true);
    });

    it("patches carried status while invalidating the hidden thread", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitThread, invalidated, queryClient, seed } =
        createRealtimeEffectsTestContext(visibility);

      const threadKey = K.thread();
      const sidebarKey = K.sidebar();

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

      seed([
        [threadKey, activeThread],
        [
          sidebarKey,
          sidebarWith([{ ...activeThread, activity: NO_THREAD_ACTIVITY }]),
        ],
      ]);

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
        }>(sidebarKey)?.projects[0]?.threads[0]?.latestAttentionAt,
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

      const { emitThread, invalidated, queryClient, seed } =
        createRealtimeEffectsTestContext(visibility);

      const sidebarKey = K.sidebar();
      const idleRow = makeStatusRow("thr_1", "idle", 100);
      seed([[sidebarKey, sidebarWith([idleRow])]]);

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
        }>(sidebarKey)?.projects[0]?.threads[0],
      ).toMatchObject({ status: "active", updatedAt: 200 });
      expect(invalidated(sidebarKey)).toBe(true);
    });

    it("still resyncs the sidebar when a hidden flush precedes the reconnect", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { effects, emitThread, invalidated, seed } =
        createRealtimeEffectsTestContext(visibility);

      const sidebarKey = K.sidebar();
      seed([[sidebarKey, sidebarWith([makeStatusRow("thr_1", "idle", 100)])]]);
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
      expect(invalidated(sidebarKey)).toBe(true);
    });

    it("flushes thread changes while hidden and defers non-thread changes until visible", async () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitEnv, emitHost, emitSystem, emitThread, invalidated, seed } =
        createRealtimeEffectsTestContext(visibility);

      const timelineKey = K.timeline();
      const workStatusKey = K.workStatus();
      const sidebarKey = sidebarNavigationQueryKey();
      const configKey = systemConfigQueryKey();
      seed([
        [timelineKey, { rows: [] }],
        [workStatusKey, null],
        [sidebarKey, {}],
        [configKey, {}],
      ]);

      emitThread("thr_1", ["events-appended"]);
      visibility.setVisible(false);
      vi.advanceTimersByTime(1_500);
      emitEnv("env-1", ["work-status-changed"]);
      emitHost(["host-connected"]);
      emitSystem(["config-changed"]);
      await vi.advanceTimersByTimeAsync(1000);

      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(workStatusKey)).toBe(false);
      expect(invalidated(sidebarKey)).toBe(false);
      expect(invalidated(configKey)).toBe(false);

      visibility.setVisible(true);
      await vi.advanceTimersByTimeAsync(250);
      expect(invalidated(timelineKey)).toBe(true);
      expect(invalidated(workStatusKey)).toBe(true);
      expect(invalidated(sidebarKey)).toBe(true);
      expect(invalidated(configKey)).toBe(true);
    });

    it("throttles non-active background thread invalidations while the window is unfocused", () => {
      vi.useFakeTimers();
      vi.stubGlobal("document", {
        documentElement: { dataset: { windowFocused: "false" } },
      });

      try {
        const visibility = createFakeVisibility();

        const { emitThread, invalidated, seed } =
          createRealtimeEffectsTestContext(visibility);

        const timelineKey = K.timeline();
        seed([[timelineKey, { rows: [] }]]);

        emitThread("thr_1", ["events-appended"]);
        vi.advanceTimersByTime(250);
        expect(invalidated(timelineKey)).toBe(false);

        vi.advanceTimersByTime(1_250);
        expect(invalidated(timelineKey)).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("coalesces simultaneous background thread patches into one sidebar setQueryData call", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();

      const { emitThread, queryClient, seed } =
        createRealtimeEffectsTestContext(visibility);

      const sidebarKey = K.sidebar();

      seed([
        [
          sidebarKey,
          sidebarWith([
            makeStatusRow("thr_a", "active", 100),
            makeStatusRow("thr_b", "active", 100),
            makeStatusRow("thr_c", "active", 100),
          ]),
        ],
      ]);

      const setQueryData = vi.spyOn(queryClient, "setQueryData");

      emitThread("thr_a", ["interactions-changed"], {
        hasPendingInteraction: true,
      });
      emitThread("thr_b", ["interactions-changed"], {
        hasPendingInteraction: true,
      });
      emitThread("thr_c", ["interactions-changed"], {
        hasPendingInteraction: true,
      });

      vi.advanceTimersByTime(400);

      const sidebarWrites = setQueryData.mock.calls.filter(
        ([key]) => Array.isArray(key) && key[0] === sidebarKey[0],
      );

      expect(sidebarWrites).toHaveLength(1);
      expect(
        queryClient.getQueryData<{
          projects: {
            threads: { id: string; hasPendingInteraction: boolean }[];
          }[];
        }>(sidebarKey)?.projects[0]?.threads,
      ).toEqual([
        expect.objectContaining({ id: "thr_a", hasPendingInteraction: true }),
        expect.objectContaining({ id: "thr_b", hasPendingInteraction: true }),
        expect.objectContaining({ id: "thr_c", hasPendingInteraction: true }),
      ]);
    });

    it("refetches only active dispatch-readiness bootstrap queries while marking inactive cached ones stale", async () => {
      const visibility = createFakeVisibility();

      const { effects, invalidated, queryClient, watch } =
        createRealtimeEffectsTestContext(visibility);

      const activeKey = K.bootstrap("readiness-active");
      const inactiveKey = K.bootstrap("readiness-inactive");

      const activeFetch = vi.fn(async () => ({
        ...makeThreadResponse({ id: "readiness-active" }),
        ...readinessPayload("gate-a", true, {
          ok: true,
          result: { action: "proceed" },
        }),
      }));

      const inactiveFetch = vi.fn(async () => ({
        ...makeThreadResponse({ id: "readiness-inactive" }),
        ...readinessPayload("gate-a", true, {
          ok: true,
          result: { action: "proceed" },
        }),
      }));

      watch(activeKey, activeFetch);
      queryClient.setQueryData(
        inactiveKey,
        {
          ...makeThreadResponse({ id: "readiness-inactive" }),
          ...readinessPayload("gate-a", true, {
            ok: true,
            result: { action: "proceed" },
          }),
        },
        { updatedAt: Date.now() + 1_000 },
      );

      await vi.waitFor(() => expect(activeFetch).toHaveBeenCalledTimes(1));

      effects.handlePluginSignal({
        type: "plugin-signal",
        pluginId: "gate-a",
        channel: "dispatch-readiness-changed",
        payload: null,
      });

      await vi.waitFor(() => expect(activeFetch).toHaveBeenCalledTimes(2));
      expect(inactiveFetch).not.toHaveBeenCalled();
      expect(invalidated(inactiveKey)).toBe(true);
    });

    it.each(["events-appended", "status-changed", "queue-changed"] as const)(
      "cancels pending connected outbox reconciliation when WS delivers %s",
      async (changeKind) => {
        vi.useFakeTimers();

        const connectionSpy = vi
          .spyOn(wsManager, "getConnectionState")
          .mockReturnValue("connected");

        try {
          const visibility = createFakeVisibility();

          const { effects, invalidated, queryClient } =
            createRealtimeEffectsTestContext(visibility);

          const threadId = "thr_outbox_reconcile";

          queryClient.setQueryData(
            threadQueryKey(threadId),
            makeThreadResponse({ id: threadId, status: "idle" }),
          );

          const tx = beginOutboxThreadMessageTransaction({
            queryClient,
            threadId,
            submissionId: `sub_${changeKind}`,
            connected: true,
          });

          tx.settle();

          await vi.advanceTimersByTimeAsync(1_000);
          expect(invalidated(threadQueuedMessagesQueryKey(threadId))).not.toBe(
            true,
          );

          const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

          effects.handleChanged({
            type: "changed",
            entity: "thread",
            id: threadId,
            changes: [changeKind],
          });

          effects.dispose();
          const callsAfterWs = invalidateSpy.mock.calls.length;

          await vi.advanceTimersByTimeAsync(1_500);
          expect(invalidateSpy.mock.calls.length).toBe(callsAfterWs);
        } finally {
          connectionSpy.mockRestore();
          vi.useRealTimers();
        }
      },
    );

    it("still fires connected outbox reconciliation at 2000ms when WS is silent", async () => {
      vi.useFakeTimers();

      const connectionSpy = vi
        .spyOn(wsManager, "getConnectionState")
        .mockReturnValue("connected");

      try {
        const visibility = createFakeVisibility();

        const { invalidated, queryClient } =
          createRealtimeEffectsTestContext(visibility);

        const threadId = "thr_outbox_silent";

        queryClient.setQueryData(
          threadQueryKey(threadId),
          makeThreadResponse({ id: threadId, status: "idle" }),
        );

        const tx = beginOutboxThreadMessageTransaction({
          queryClient,
          threadId,
          submissionId: "sub_silent",
          connected: true,
        });

        tx.settle();

        await vi.advanceTimersByTimeAsync(1_999);
        expect(invalidated(threadQueryKey(threadId))).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(invalidated(threadQueryKey(threadId))).toBe(true);
      } finally {
        connectionSpy.mockRestore();
        vi.useRealTimers();
      }
    });
  });
});

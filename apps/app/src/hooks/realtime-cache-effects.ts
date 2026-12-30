import { hashKey, type QueryClient } from "@tanstack/react-query";
import { threadTimelineQueryKey } from "./queries/query-keys";
import type { PluginSignal } from "@omnyo/server-contract";
import { partitionCachedDispatchReadinessQueryKeys } from "./cache-owners/dispatch-readiness-cache-owner";
import { assertNever } from "@omnyo/domain/core-ui";
import {
  createDebouncedCallbackScheduler,
  type ChangedMessage,
  type EnvironmentChangeKind,
  type HostChangeKind,
  type ProjectChangeKind,
  type SystemChangeKind,
  type ThreadEventType,
  type ThreadChangeMetadata,
  type ThreadChangeKind,
} from "@omnyo/domain";
import {
  invalidateRealtimeQueriesAfterServerReconnect,
  invalidateRealtimeQueriesFetchedBeforeInitialConnect,
  refetchActiveRealtimeQueriesOnResume,
  refetchErroredRealtimeQueriesOnInitialConnect,
} from "./cache-owners/system-cache-effects";
import { clearPendingConnectedReconciliation } from "./cache-owners/outbox-thread-state-cache-owner";
import { createBufferedEnvironmentInvalidator } from "./buffered-environment-invalidator";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";
import {
  applyRealtimeThreadPatches,
  applyRealtimeThreadPatchesBatch,
  applyUrgentThreadChanges,
  collectCachedThreadIdsForEnvironment,
  createFlushOncePredicate,
  disposeTrailingActiveRefetches,
  executeRealtimeDirtyHandlers,
  invalidateQueryKeysWithoutCancelingActiveFetches,
  invalidateQueryKeysWithoutRefetch,
  REALTIME_ENVIRONMENT_CHANGE_REGISTRY,
  REALTIME_HOST_CHANGE_REGISTRY,
  REALTIME_PROJECT_CHANGE_REGISTRY,
  REALTIME_SYSTEM_CHANGE_REGISTRY,
  REALTIME_THREAD_CHANGE_REGISTRY,
  isSequencedReplyDelta,
  partitionThreadChangesByFlushPriority,
} from "./cache-owners/realtime-cache-registry";

interface ThreadInvalidationDebounce {
  debounceMs: number;
  maxWaitMs: number;
}

export function resolveThreadInvalidationDebounce(
  isCoarsePointer: boolean,
): ThreadInvalidationDebounce {
  return isCoarsePointer
    ? { debounceMs: 150, maxWaitMs: 400 }
    : { debounceMs: 50, maxWaitMs: 200 };
}

function detectCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

const {
  debounceMs: INVALIDATION_DEBOUNCE_MS,
  maxWaitMs: INVALIDATION_MAX_WAIT_MS,
} = resolveThreadInvalidationDebounce(detectCoarsePointer());

const ENVIRONMENT_INVALIDATION_DEBOUNCE_MS = 250;

const ENVIRONMENT_INVALIDATION_MAX_WAIT_MS = 500;

const BACKGROUND_THREAD_INVALIDATION_DEBOUNCE_MS = 1_500;

const BACKGROUND_THREAD_INVALIDATION_MAX_WAIT_MS = 2_500;

const FOCUSED_THREAD_PATCH_COALESCE_MS = 32;

const FOCUSED_THREAD_PATCH_MAX_WAIT_MS = 80;

const BACKGROUND_THREAD_PATCH_COALESCE_MS = 400;

function hasRealtimeThreadPatch(
  message: Extract<ChangedMessage, { entity: "thread" }>,
): boolean {
  if (message.metadata?.listEntry !== undefined) return true;

  return message.changes.some((changeKind) => {
    const entry = REALTIME_THREAD_CHANGE_REGISTRY[changeKind];

    return "patch" in entry && entry.patch.length > 0;
  });
}

function isWindowUnfocused(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.dataset.windowFocused === "false"
  );
}

type RealtimeConnectedEvent =
  | { reconnected: false }
  | { reconnected: true; disconnectedAt: number };

interface RealtimeCacheEffects {
  dispose: () => void;
  handleChanged: (message: ChangedMessage) => void;
  handleConnected: (event: RealtimeConnectedEvent) => void;
  handleResumed: () => void;
  handlePluginSignal: (signal: PluginSignal) => void;
}

export interface RealtimeCacheEffectsVisibility {
  isDocumentVisible: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

interface RealtimeCacheEffectsOptions {
  queryClient: QueryClient;
  visibility?: RealtimeCacheEffectsVisibility;
  getBootRealtimeSeq?: () => Promise<number | null>;
  waitForInitialRealtimeSeq?: () => Promise<number | null>;
}

interface DeferredNonThreadChanges {
  environmentKindsById: Map<string, Set<EnvironmentChangeKind>>;
  hostKinds: Set<HostChangeKind>;
  projectKindsById: Map<string | undefined, Set<ProjectChangeKind>>;
  systemKinds: Set<SystemChangeKind>;
}

interface ThreadChangeState {
  changedThreadKinds: Map<string, Set<ThreadChangeKind>>;
  globalChangeKinds: Set<ThreadChangeKind>;
  metadataByThreadId: Map<string, ThreadChangeMetadata>;
}

interface MergeThreadChangesArg {
  changes: readonly ThreadChangeKind[];
  state: ThreadChangeState;
  threadId: string;
}

interface EnvironmentArg {
  environmentId: string;
  queryClient: QueryClient;
}

interface RealtimeEnvironmentChangedArg extends EnvironmentArg {
  changeKinds: readonly EnvironmentChangeKind[];
}

function mergeEventTypes(
  current: readonly ThreadEventType[] | undefined,
  next: readonly ThreadEventType[] | undefined,
): readonly ThreadEventType[] | undefined {
  if (!current) {
    return next;
  }

  if (!next) {
    return current;
  }

  return Array.from(new Set([...current, ...next]));
}

interface MergeThreadChangeMetadataArgs {
  current: ThreadChangeMetadata | undefined;
  next: ThreadChangeMetadata;
  statusChanged: boolean;
}

function mergeThreadChangeMetadata({
  current,
  next,
  statusChanged,
}: MergeThreadChangeMetadataArgs): ThreadChangeMetadata {
  const eventTypes = mergeEventTypes(current?.eventTypes, next.eventTypes);

  const backgroundActivityChanged =
    next.backgroundActivityChanged ?? current?.backgroundActivityChanged;

  const hasPendingInteraction =
    next.hasPendingInteraction ?? current?.hasPendingInteraction;

  const projectId = next.projectId ?? current?.projectId;

  const listEntry = next.listEntry ?? current?.listEntry;

  const statusChange = statusChanged
    ? next.statusChange
    : (next.statusChange ?? current?.statusChange);

  const metadata: ThreadChangeMetadata = {};

  const sequences = [current?.timelineSequence, next.timelineSequence].filter(
    (sequence): sequence is number => sequence !== undefined,
  );

  if (sequences.length > 0) {
    metadata.timelineSequence = Math.max(...sequences);
  }

  if (eventTypes) {
    metadata.eventTypes = eventTypes;
  }

  if (backgroundActivityChanged !== undefined) {
    metadata.backgroundActivityChanged = backgroundActivityChanged;
  }

  if (hasPendingInteraction !== undefined) {
    metadata.hasPendingInteraction = hasPendingInteraction;
  }

  if (projectId !== undefined) {
    metadata.projectId = projectId;
  }

  if (listEntry !== undefined) {
    metadata.listEntry = listEntry;
  }

  if (statusChange !== undefined) {
    metadata.statusChange = statusChange;
  }

  return metadata;
}

function createThreadChangeState(): ThreadChangeState {
  return {
    changedThreadKinds: new Map<string, Set<ThreadChangeKind>>(),
    globalChangeKinds: new Set<ThreadChangeKind>(),
    metadataByThreadId: new Map<string, ThreadChangeMetadata>(),
  };
}

function resetThreadChangeState(state: ThreadChangeState): void {
  state.changedThreadKinds.clear();
  state.globalChangeKinds.clear();
  state.metadataByThreadId.clear();
}

function mergeThreadChanges({
  changes,
  state,
  threadId,
}: MergeThreadChangesArg): void {
  let entry = state.changedThreadKinds.get(threadId);

  if (!entry) {
    entry = new Set<ThreadChangeKind>();
    state.changedThreadKinds.set(threadId, entry);
  }

  for (const change of changes) {
    entry.add(change);
  }
}

function flushThreadInvalidations(
  queryClient: QueryClient,
  state: ThreadChangeState,
): void {
  const flushOnce = createFlushOncePredicate();

  for (const changeKind of state.globalChangeKinds) {
    executeRealtimeDirtyHandlers({
      context: {
        backgroundActivityChanged: undefined,
        eventTypes: undefined,
        timelineSequence: undefined,
        flushOnce,
        hasPendingInteraction: undefined,
        listEntry: undefined,
        projectId: undefined,
        queryClient,
        statusChange: undefined,
        threadId: undefined,
      },
      handlers: REALTIME_THREAD_CHANGE_REGISTRY[changeKind].dirty,
    });
  }

  for (const [threadId, changeKinds] of state.changedThreadKinds) {
    const metadata = state.metadataByThreadId.get(threadId);

    for (const changeKind of changeKinds) {
      executeRealtimeDirtyHandlers({
        context: {
          backgroundActivityChanged: metadata?.backgroundActivityChanged,
          eventTypes: metadata?.eventTypes,
          timelineSequence: metadata?.timelineSequence,
          flushOnce,
          hasPendingInteraction: metadata?.hasPendingInteraction,
          listEntry: metadata?.listEntry,
          projectId: metadata?.projectId,
          queryClient,
          statusChange: metadata?.statusChange,
          threadId,
        },
        handlers: REALTIME_THREAD_CHANGE_REGISTRY[changeKind].dirty,
      });
    }
  }

  resetThreadChangeState(state);
}

interface ApplyImmediateThreadChangesArgs {
  changes: readonly ThreadChangeKind[];
  id: string | undefined;
  metadata: ThreadChangeMetadata | undefined;
  queryClient: QueryClient;
}

function applyImmediateThreadChanges({
  changes,
  id,
  metadata,
  queryClient,
}: ApplyImmediateThreadChangesArgs): void {
  const merged = metadata
    ? mergeThreadChangeMetadata({
        current: undefined,
        next: metadata,
        statusChanged: changes.includes("status-changed"),
      })
    : undefined;

  const flushOnce = createFlushOncePredicate();

  for (const changeKind of changes) {
    executeRealtimeDirtyHandlers({
      context: {
        backgroundActivityChanged: merged?.backgroundActivityChanged,
        eventTypes: merged?.eventTypes,
        timelineSequence: merged?.timelineSequence,
        flushOnce,
        hasPendingInteraction: merged?.hasPendingInteraction,
        listEntry: merged?.listEntry,
        projectId: merged?.projectId,
        queryClient,
        statusChange: merged?.statusChange,
        threadId: id,
      },
      handlers: REALTIME_THREAD_CHANGE_REGISTRY[changeKind].dirty,
    });
  }
}

function recordThreadChange(
  state: ThreadChangeState,
  message: ChangedMessage,
): void {
  if (message.entity !== "thread") {
    return;
  }

  if (message.id) {
    mergeThreadChanges({
      changes: message.changes,
      state,
      threadId: message.id,
    });
    const statusChanged = message.changes.includes("status-changed");

    if (message.metadata || statusChanged) {
      state.metadataByThreadId.set(
        message.id,
        mergeThreadChangeMetadata({
          current: state.metadataByThreadId.get(message.id),
          next: message.metadata ?? {},
          statusChanged,
        }),
      );
    }

    return;
  }

  for (const change of message.changes) {
    state.globalChangeKinds.add(change);
  }
}

function invalidateRealtimeEnvironmentChange({
  changeKinds,
  environmentId,
  queryClient,
}: RealtimeEnvironmentChangedArg): void {
  for (const changeKind of changeKinds) {
    executeRealtimeDirtyHandlers({
      context: {
        environmentId,
        getCachedThreadIdsForEnvironment: () =>
          collectCachedThreadIdsForEnvironment({ environmentId, queryClient }),
        queryClient,
      },
      handlers: REALTIME_ENVIRONMENT_CHANGE_REGISTRY[changeKind].dirty,
    });
  }
}

function createDeferredNonThreadChanges(): DeferredNonThreadChanges {
  return {
    environmentKindsById: new Map(),
    hostKinds: new Set(),
    projectKindsById: new Map(),
    systemKinds: new Set(),
  };
}

function addAll<T>(target: Set<T>, values: readonly T[]): void {
  for (const value of values) {
    target.add(value);
  }
}

function mergeInto<K, V>(
  target: Map<K, Set<V>>,
  key: K,
  values: readonly V[],
): void {
  let entry = target.get(key);

  if (!entry) {
    entry = new Set<V>();
    target.set(key, entry);
  }

  addAll(entry, values);
}

function hasDeferredNonThreadChanges(
  deferred: DeferredNonThreadChanges,
): boolean {
  return (
    deferred.environmentKindsById.size > 0 ||
    deferred.hostKinds.size > 0 ||
    deferred.projectKindsById.size > 0 ||
    deferred.systemKinds.size > 0
  );
}

const DEFAULT_VISIBILITY: RealtimeCacheEffectsVisibility = {
  isDocumentVisible,
  subscribe: subscribeToDocumentVisibility,
};

export function createRealtimeCacheEffects({
  queryClient,
  visibility = DEFAULT_VISIBILITY,
  getBootRealtimeSeq,
  waitForInitialRealtimeSeq,
}: RealtimeCacheEffectsOptions): RealtimeCacheEffects {
  let disposed = false;

  const refreshDispatchReadiness = (
    pluginId: string | null,
    includeAll = false,
  ): void => {
    const { active, inactiveFetching, inactiveIdle } =
      partitionCachedDispatchReadinessQueryKeys({
        queryClient,
        pluginId,
        includeAll,
      });

    if (!visibility.isDocumentVisible()) {
      invalidateQueryKeysWithoutRefetch({
        queryClient,
        queryKeys: [...active, ...inactiveFetching, ...inactiveIdle],
      });

      return;
    }

    if (inactiveIdle.length > 0) {
      invalidateQueryKeysWithoutRefetch({
        queryClient,
        queryKeys: inactiveIdle,
      });
    }

    if (inactiveFetching.length > 0) {
      invalidateQueryKeysWithoutCancelingActiveFetches({
        queryClient,
        queryKeys: inactiveFetching,
        includeInactive: true,
      });
    }

    if (active.length > 0) {
      invalidateQueryKeysWithoutCancelingActiveFetches({
        queryClient,
        queryKeys: active,
      });
    }
  };

  // INVARIANT: Only the first visible delta in a burst can bypass the debounce.
  const lastReplyAt = new WeakMap<object, number>();
  const threadChangeState = createThreadChangeState();
  const unfocusedThreadChangeState = createThreadChangeState();
  const deferredNonThreadChanges = createDeferredNonThreadChanges();

  const invalidationScheduler = createDebouncedCallbackScheduler({
    debounceMs: INVALIDATION_DEBOUNCE_MS,
    maxWaitMs: INVALIDATION_MAX_WAIT_MS,
    onFlush: () => {
      flushThreadInvalidations(queryClient, threadChangeState);
    },
  });

  const pendingBackgroundThreadPatches = new Map<
    string,
    {
      changes: Set<ThreadChangeKind>;
      hasPendingInteraction: ThreadChangeMetadata["hasPendingInteraction"];
      listEntry: ThreadChangeMetadata["listEntry"];
      statusChange: ThreadChangeMetadata["statusChange"];
    }
  >();

  const flushBackgroundThreadPatches = (): void => {
    if (pendingBackgroundThreadPatches.size === 0) return;

    const batch = Array.from(pendingBackgroundThreadPatches.entries());
    pendingBackgroundThreadPatches.clear();

    applyRealtimeThreadPatchesBatch(
      queryClient,
      batch.map(([threadId, patch]) => ({
        changes: Array.from(patch.changes),
        hasPendingInteraction: patch.hasPendingInteraction,
        listEntry: patch.listEntry,
        statusChange: patch.statusChange,
        threadId,
      })),
    );
  };

  const focusedPatchScheduler = createDebouncedCallbackScheduler({
    debounceMs: FOCUSED_THREAD_PATCH_COALESCE_MS,
    maxWaitMs: FOCUSED_THREAD_PATCH_MAX_WAIT_MS,
    onFlush: flushBackgroundThreadPatches,
  });

  const backgroundPatchScheduler = createDebouncedCallbackScheduler({
    debounceMs: BACKGROUND_THREAD_PATCH_COALESCE_MS,
    maxWaitMs: BACKGROUND_THREAD_PATCH_COALESCE_MS,
    onFlush: flushBackgroundThreadPatches,
  });

  const scheduleBackgroundThreadPatch = (
    threadId: string,
    message: Extract<ChangedMessage, { entity: "thread" }>,
    focusedAndVisible: boolean,
  ): void => {
    const existing = pendingBackgroundThreadPatches.get(threadId);
    const metadata = message.metadata;

    if (existing) {
      addAll(existing.changes, message.changes);

      if (metadata?.hasPendingInteraction !== undefined) {
        existing.hasPendingInteraction = metadata.hasPendingInteraction;
      }

      if (metadata?.listEntry !== undefined) {
        existing.listEntry = metadata.listEntry;
      }

      if (metadata?.statusChange !== undefined) {
        existing.statusChange =
          existing.statusChange !== undefined &&
          existing.statusChange.updatedAt > metadata.statusChange.updatedAt
            ? existing.statusChange
            : metadata.statusChange;
      }
    } else {
      pendingBackgroundThreadPatches.set(threadId, {
        changes: new Set(message.changes),
        hasPendingInteraction: metadata?.hasPendingInteraction,
        listEntry: metadata?.listEntry,
        statusChange: metadata?.statusChange,
      });
    }

    if (focusedAndVisible) {
      focusedPatchScheduler.schedule();
    } else {
      backgroundPatchScheduler.schedule();
    }
  };

  const unfocusedInvalidationScheduler = createDebouncedCallbackScheduler({
    debounceMs: BACKGROUND_THREAD_INVALIDATION_DEBOUNCE_MS,
    maxWaitMs: BACKGROUND_THREAD_INVALIDATION_MAX_WAIT_MS,
    onFlush: () => {
      flushThreadInvalidations(queryClient, unfocusedThreadChangeState);
    },
  });

  const environmentInvalidator = createBufferedEnvironmentInvalidator({
    debounceMs: ENVIRONMENT_INVALIDATION_DEBOUNCE_MS,
    flushChangedEnvironmentIds: (changedEnvironments) => {
      if (!visibility.isDocumentVisible()) {
        for (const { changeKinds, environmentId } of changedEnvironments) {
          mergeInto(
            deferredNonThreadChanges.environmentKindsById,
            environmentId,
            changeKinds,
          );
        }

        return;
      }

      for (const { changeKinds, environmentId } of changedEnvironments) {
        invalidateRealtimeEnvironmentChange({
          changeKinds,
          environmentId,
          queryClient,
        });
      }
    },
    maxWaitMs: ENVIRONMENT_INVALIDATION_MAX_WAIT_MS,
  });

  const applyHostChanges = (
    hostId: string | undefined,
    changeKinds: Iterable<HostChangeKind>,
  ): void => {
    for (const changeKind of changeKinds) {
      executeRealtimeDirtyHandlers({
        context: { hostId, queryClient },
        handlers: REALTIME_HOST_CHANGE_REGISTRY[changeKind].dirty,
      });
    }
  };

  const applyProjectChanges = (
    projectId: string | undefined,
    changeKinds: Iterable<ProjectChangeKind>,
  ): void => {
    for (const changeKind of changeKinds) {
      executeRealtimeDirtyHandlers({
        context: { projectId, queryClient },
        handlers: REALTIME_PROJECT_CHANGE_REGISTRY[changeKind].dirty,
      });
    }
  };

  const applySystemChanges = (
    changeKinds: Iterable<SystemChangeKind>,
  ): void => {
    for (const changeKind of changeKinds) {
      const rule = REALTIME_SYSTEM_CHANGE_REGISTRY[changeKind];

      if (!rule) {
        continue;
      }

      executeRealtimeDirtyHandlers({
        context: { queryClient },
        handlers: rule.dirty,
      });
    }
  };

  const flushDeferredChanges = (): void => {
    if (hasDeferredNonThreadChanges(deferredNonThreadChanges)) {
      const { environmentKindsById, hostKinds, projectKindsById, systemKinds } =
        deferredNonThreadChanges;

      for (const [environmentId, changeKinds] of environmentKindsById) {
        environmentInvalidator.markChanged(
          environmentId,
          Array.from(changeKinds),
        );
      }

      applyHostChanges(undefined, hostKinds);

      for (const [projectId, changeKinds] of projectKindsById) {
        applyProjectChanges(projectId, changeKinds);
      }

      if (systemKinds.has("plugins-changed"))
        refreshDispatchReadiness(null, true);
      applySystemChanges(systemKinds);
      environmentKindsById.clear();
      hostKinds.clear();
      projectKindsById.clear();
      systemKinds.clear();
    }
  };

  const flushUnfocusedThreadChanges = (): void => {
    focusedPatchScheduler.flush();
    backgroundPatchScheduler.flush();
    unfocusedInvalidationScheduler.flush();
  };

  const unsubscribeVisibility = visibility.subscribe(() => {
    if (visibility.isDocumentVisible()) {
      flushUnfocusedThreadChanges();
      flushDeferredChanges();
    }
  });

  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    window.addEventListener("focus", flushUnfocusedThreadChanges);
  }

  return {
    dispose: () => {
      disposed = true;
      unsubscribeVisibility();

      if (
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("focus", flushUnfocusedThreadChanges);
      }

      invalidationScheduler.dispose();
      focusedPatchScheduler.dispose();
      backgroundPatchScheduler.dispose();
      unfocusedInvalidationScheduler.dispose();
      environmentInvalidator.dispose();
      disposeTrailingActiveRefetches(queryClient);
      pendingBackgroundThreadPatches.clear();
      resetThreadChangeState(threadChangeState);
      resetThreadChangeState(unfocusedThreadChangeState);
    },
    handleChanged: (message) => {
      const documentVisible = visibility.isDocumentVisible();

      if (
        (message.entity === "thread" &&
          message.changes.some(
            (kind) =>
              kind === "status-changed" ||
              kind === "thread-created" ||
              kind === "thread-deleted" ||
              kind === "archived-changed" ||
              kind === "environment-changed",
          )) ||
        (message.entity === "system" &&
          message.changes.includes("plugins-changed"))
      )
        refreshDispatchReadiness(null, message.entity === "system");

      switch (message.entity) {
        case "thread": {
          applyUrgentThreadChanges(message.changes, { queryClient });

          const windowUnfocused = isWindowUnfocused();

          const activeTimelineQuery =
            message.id !== undefined
              ? queryClient
                  .getQueryCache()
                  .get(hashKey(threadTimelineQueryKey(message.id)))
              : undefined;

          const isActiveThread = activeTimelineQuery?.isActive() === true;

          const { debounced, immediate } =
            partitionThreadChangesByFlushPriority(message.changes);

          if (message.id) {
            if (
              message.changes.some(
                (kind) =>
                  kind === "events-appended" ||
                  kind === "status-changed" ||
                  kind === "queue-changed",
              )
            ) {
              clearPendingConnectedReconciliation(queryClient, message.id);
            }

            if (isActiveThread || immediate !== null) {
              const priorPatch = pendingBackgroundThreadPatches.get(message.id);

              if (priorPatch !== undefined) {
                pendingBackgroundThreadPatches.delete(message.id);
                const mergedChanges = new Set(priorPatch.changes);
                addAll(mergedChanges, message.changes);

                const statusChange =
                  message.metadata?.statusChange !== undefined
                    ? priorPatch.statusChange !== undefined &&
                      priorPatch.statusChange.updatedAt >
                        message.metadata.statusChange.updatedAt
                      ? priorPatch.statusChange
                      : message.metadata.statusChange
                    : priorPatch.statusChange;

                applyRealtimeThreadPatches(Array.from(mergedChanges), {
                  hasPendingInteraction:
                    message.metadata?.hasPendingInteraction ??
                    priorPatch.hasPendingInteraction,
                  listEntry:
                    message.metadata?.listEntry ?? priorPatch.listEntry,
                  queryClient,
                  statusChange,
                  threadId: message.id,
                });
              } else {
                applyRealtimeThreadPatches(message.changes, {
                  hasPendingInteraction:
                    message.metadata?.hasPendingInteraction,
                  listEntry: message.metadata?.listEntry,
                  queryClient,
                  statusChange: message.metadata?.statusChange,
                  threadId: message.id,
                });
              }
            } else if (hasRealtimeThreadPatch(message)) {
              scheduleBackgroundThreadPatch(
                message.id,
                message,
                documentVisible && !windowUnfocused,
              );
            }
          }

          const shouldUseUnfocusedScheduler =
            windowUnfocused || !documentVisible;

          if (
            message.metadata?.eventTypes?.some(
              (eventType) =>
                eventType === "turn/completed" ||
                eventType === "turn/started" ||
                eventType === "client/turn/requested",
            )
          ) {
            if (isActiveThread) {
              unfocusedInvalidationScheduler.flush();
              recordThreadChange(threadChangeState, message);
              invalidationScheduler.flush();
            } else if (shouldUseUnfocusedScheduler) {
              recordThreadChange(unfocusedThreadChangeState, message);
              unfocusedInvalidationScheduler.schedule();
            } else {
              recordThreadChange(threadChangeState, message);
              invalidationScheduler.schedule();
            }

            break;
          }

          if (
            documentVisible &&
            !windowUnfocused &&
            message.id &&
            message.changes.length === 1 &&
            message.changes[0] === "events-appended" &&
            isSequencedReplyDelta(
              message.metadata?.eventTypes,
              message.metadata?.timelineSequence,
            )
          ) {
            if (isActiveThread && activeTimelineQuery !== undefined) {
              const now = Date.now();

              const gap =
                now - (lastReplyAt.get(activeTimelineQuery) ?? -Infinity);

              lastReplyAt.set(activeTimelineQuery, now);

              if (gap >= INVALIDATION_MAX_WAIT_MS) {
                applyImmediateThreadChanges({
                  changes: message.changes,
                  id: message.id,
                  metadata: message.metadata,
                  queryClient,
                });
                break;
              }
            }
          }

          if (debounced) {
            if (
              !isActiveThread &&
              shouldUseUnfocusedScheduler &&
              !debounced.includes("thread-deleted")
            ) {
              recordThreadChange(unfocusedThreadChangeState, {
                ...message,
                changes: debounced,
              });
              unfocusedInvalidationScheduler.schedule();
            } else {
              recordThreadChange(threadChangeState, {
                ...message,
                changes: debounced,
              });
              invalidationScheduler.schedule();
            }
          }

          if (immediate) {
            applyImmediateThreadChanges({
              changes: immediate,
              id: message.id,
              metadata: message.id ? message.metadata : undefined,
              queryClient,
            });
          }

          break;
        }

        case "environment":
          if (!message.id) {
            break;
          }

          if (!documentVisible) {
            mergeInto(
              deferredNonThreadChanges.environmentKindsById,
              message.id,
              message.changes,
            );
            break;
          }

          environmentInvalidator.markChanged(message.id, message.changes);
          break;
        case "host":
          if (!documentVisible) {
            addAll(deferredNonThreadChanges.hostKinds, message.changes);
            break;
          }

          applyHostChanges(message.id, message.changes);
          break;
        case "project":
          if (!documentVisible) {
            mergeInto(
              deferredNonThreadChanges.projectKindsById,
              message.id,
              message.changes,
            );
            break;
          }

          applyProjectChanges(message.id, message.changes);
          break;
        case "system":
          if (!documentVisible) {
            addAll(deferredNonThreadChanges.systemKinds, message.changes);
            break;
          }

          applySystemChanges(message.changes);
          break;
        default:
          assertNever(message);
      }
    },
    handleConnected: (event) => {
      if (event.reconnected) {
        refreshDispatchReadiness(null);
        applySystemChanges(["plugins-changed"]);
        invalidateRealtimeQueriesAfterServerReconnect({
          disconnectedAt: event.disconnectedAt,
          queryClient,
        });

        return;
      }

      if (getBootRealtimeSeq && waitForInitialRealtimeSeq) {
        void Promise.all([
          getBootRealtimeSeq(),
          waitForInitialRealtimeSeq(),
        ]).then(([bootSeq, wsSeq]) => {
          if (disposed) return;

          if (bootSeq !== null && wsSeq !== null && bootSeq === wsSeq) {
            refetchErroredRealtimeQueriesOnInitialConnect({ queryClient });

            return;
          }

          refreshDispatchReadiness(null);
          applySystemChanges(["plugins-changed"]);
          refetchErroredRealtimeQueriesOnInitialConnect({ queryClient });
          invalidateRealtimeQueriesFetchedBeforeInitialConnect({
            connectedAt: Date.now(),
            queryClient,
          });
        });

        return;
      }

      refreshDispatchReadiness(null);
      applySystemChanges(["plugins-changed"]);
      refetchErroredRealtimeQueriesOnInitialConnect({ queryClient });
      invalidateRealtimeQueriesFetchedBeforeInitialConnect({
        connectedAt: Date.now(),
        queryClient,
      });
    },
    handleResumed: () => {
      if (!visibility.isDocumentVisible()) {
        return;
      }

      refreshDispatchReadiness(null);
      refetchActiveRealtimeQueriesOnResume({ queryClient });
    },
    handlePluginSignal: (signal) => {
      if (signal.channel !== "dispatch-readiness-changed") return;

      refreshDispatchReadiness(signal.pluginId);
    },
  };
}

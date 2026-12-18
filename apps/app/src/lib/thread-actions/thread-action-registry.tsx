import {
  Component,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  experimental_AppNavigate,
  PluginBoundThreadAction,
  experimental_PluginBrowserSdk,
  PluginThreadAction,
  PluginThreadActionEntry,
  PluginThreadActionRegistration,
  PluginThreadActionTarget,
  PluginThreadActionsOptions,
} from "@omnyo/plugin-sdk";
import { PluginContext } from "@/components/plugin/plugin-context";
import { appToast } from "@/components/ui/app-toast";
import { formatErrorForDisplay } from "@/lib/http-error";
import { getActiveThreadPanelOpener } from "@/components/plugin/plugin-thread-panel-navigation";
import { experimental_useAppNavigate, useSdk } from "@/lib/plugin-sdk-hooks";
import { usePluginSlots } from "@/lib/plugin-slots";
import { isPendingChatId } from "@/lib/pending-chat-creations";

export const CORE_THREAD_ACTION_OWNER = "omnyo--core";

export interface ThreadActionRegistrationRecord {
  key: string;
  instanceKey: string;
  pluginId: string;
  registration: PluginThreadActionRegistration<unknown>;
}

interface CollectedThreadAction {
  data: unknown;
  sdk: experimental_PluginBrowserSdk;
  navigate: experimental_AppNavigate;
}

interface ThreadActionRegistrySnapshot {
  records: readonly ThreadActionRegistrationRecord[];
  collected: ReadonlyMap<string, CollectedThreadAction>;
  requestRename: (threadId: string) => void;
}

function requestRenameUnavailable(threadId: string): void {
  console.warn(`thread actions: no rename editor for ${threadId}`);
}

let snapshot: ThreadActionRegistrySnapshot = {
  records: [],
  collected: new Map(),
  requestRename: requestRenameUnavailable,
};

const listeners = new Set<() => void>();

function setSnapshot(next: ThreadActionRegistrySnapshot): void {
  snapshot = next;

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThreadActionRegistrySnapshot {
  return snapshot;
}

function publishCollected(key: string, value: CollectedThreadAction): void {
  const current = snapshot.collected.get(key);

  if (
    current !== undefined &&
    Object.is(current.data, value.data) &&
    current.sdk === value.sdk &&
    current.navigate === value.navigate
  ) {
    return;
  }

  const collected = new Map(snapshot.collected);
  collected.set(key, value);
  setSnapshot({ ...snapshot, collected });
}

function dropCollected(key: string): void {
  if (!snapshot.collected.has(key)) return;
  const collected = new Map(snapshot.collected);
  collected.delete(key);
  setSnapshot({ ...snapshot, collected });
}

function publishRecords(
  records: readonly ThreadActionRegistrationRecord[],
): void {
  if (
    records.length === snapshot.records.length &&
    records.every(
      (record, index) =>
        record.registration === snapshot.records[index]?.registration,
    )
  ) {
    return;
  }

  setSnapshot({ ...snapshot, records });
}

const subscribedThreadCounts = new Map<string, number>();

let subscribedThreadIds: readonly string[] = [];

const threadIdListeners = new Set<() => void>();

function subscribeThreadIds(listener: () => void): () => void {
  threadIdListeners.add(listener);

  return () => {
    threadIdListeners.delete(listener);
  };
}

function getSubscribedThreadIds(): readonly string[] {
  return subscribedThreadIds;
}

const THREAD_IDS_QUIET_MS = 32;

const THREAD_IDS_MAX_WAIT_MS = 100;

let threadIdsFlushTimer: ReturnType<typeof setTimeout> | null = null;

let threadIdsPendingSince: number | null = null;

function cancelThreadIdsFlush(): void {
  if (threadIdsFlushTimer !== null) clearTimeout(threadIdsFlushTimer);
  threadIdsFlushTimer = null;
  threadIdsPendingSince = null;
}

function flushSubscribedThreadIds(): void {
  cancelThreadIdsFlush();
  const next = [...subscribedThreadCounts.keys()].sort();

  if (
    next.length === subscribedThreadIds.length &&
    next.every((id, index) => id === subscribedThreadIds[index])
  ) {
    return;
  }

  subscribedThreadIds = next;

  for (const listener of threadIdListeners) listener();
}

function scheduleSubscribedThreadIdsFlush(): void {
  const now = performance.now();
  threadIdsPendingSince ??= now;

  if (threadIdsFlushTimer !== null) clearTimeout(threadIdsFlushTimer);
  const remaining = THREAD_IDS_MAX_WAIT_MS - (now - threadIdsPendingSince);
  threadIdsFlushTimer = setTimeout(
    flushSubscribedThreadIds,
    Math.max(0, Math.min(THREAD_IDS_QUIET_MS, remaining)),
  );
}

function incrementRetainedThreadCount(threadId: string): void {
  subscribedThreadCounts.set(
    threadId,
    (subscribedThreadCounts.get(threadId) ?? 0) + 1,
  );
}

function decrementRetainedThreadCount(threadId: string): void {
  const count = subscribedThreadCounts.get(threadId) ?? 0;

  if (count <= 1) subscribedThreadCounts.delete(threadId);
  else subscribedThreadCounts.set(threadId, count - 1);
}

function retainThreadIdWithoutFlush(threadId: string): () => void {
  incrementRetainedThreadCount(threadId);

  return () => {
    decrementRetainedThreadCount(threadId);
  };
}

function retainThreadId(threadId: string): () => void {
  incrementRetainedThreadCount(threadId);
  scheduleSubscribedThreadIdsFlush();

  return () => {
    decrementRetainedThreadCount(threadId);
    scheduleSubscribedThreadIdsFlush();
  };
}

interface ThreadActionSurface {
  retain: (threadId: string) => () => void;
}

interface GatedThreadActionSurface extends ThreadActionSurface {
  setVisible: (visible: boolean) => void;
}

function createGatedThreadActionSurface(
  initiallyVisible: boolean,
): GatedThreadActionSurface {
  let visible = initiallyVisible;
  const counts = new Map<string, number>();
  const releases = new Map<string, () => void>();

  return {
    retain: (threadId) => {
      const count = counts.get(threadId) ?? 0;
      counts.set(threadId, count + 1);

      if (count === 0 && visible)
        releases.set(threadId, retainThreadId(threadId));

      return () => {
        const remaining = (counts.get(threadId) ?? 0) - 1;

        if (remaining > 0) {
          counts.set(threadId, remaining);

          return;
        }

        counts.delete(threadId);
        releases.get(threadId)?.();
        releases.delete(threadId);
      };
    },
    setVisible: (next) => {
      if (next === visible) return;
      visible = next;

      if (next) {
        if (counts.size === 0) return;

        for (const threadId of counts.keys())
          releases.set(threadId, retainThreadIdWithoutFlush(threadId));

        scheduleSubscribedThreadIdsFlush();

        return;
      }

      if (releases.size === 0) return;

      for (const release of releases.values()) release();
      releases.clear();
      scheduleSubscribedThreadIdsFlush();
    },
  };
}

const ThreadActionSurfaceContext = createContext<ThreadActionSurface>({
  retain: retainThreadId,
});

export function ThreadActionSurfaceVisibility({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  const [surface] = useState(() => createGatedThreadActionSurface(visible));
  useEffect(() => surface.setVisible(visible), [surface, visible]);

  return (
    <ThreadActionSurfaceContext.Provider value={surface}>
      {children}
    </ThreadActionSurfaceContext.Provider>
  );
}

export function resetThreadActionRegistryForTest(): void {
  reportedFailures.clear();
  subscribedThreadCounts.clear();
  subscribedThreadIds = [];
  cancelThreadIdsFlush();
  setSnapshot({
    records: [],
    collected: new Map(),
    requestRename: requestRenameUnavailable,
  });
}

const reportedFailures = new Set<string>();

function reportFailure(key: string, phase: string, error: unknown): void {
  const id = `${key}:${phase}`;

  if (reportedFailures.has(id)) return;
  reportedFailures.add(id);
  console.error(`thread action "${key}" failed in ${phase}`, error);
}

function useLatestNavigate(
  navigate: experimental_AppNavigate,
  pluginId: string,
): experimental_AppNavigate {
  const latest = useRef(navigate);
  useLayoutEffect(() => {
    latest.current = navigate;
  });

  const [stable] = useState<experimental_AppNavigate>(() => ({
    experimental_prefetchThreadOpen: (...args) =>
      latest.current.experimental_prefetchThreadOpen(...args),
    toThread: (...args) => latest.current.toThread(...args),
    toProject: (...args) => latest.current.toProject(...args),
    toPluginPanel: (...args) => latest.current.toPluginPanel(...args),
    experimental_navigateToPath: (...args) =>
      latest.current.experimental_navigateToPath?.(...args),
    toCompose: (...args) => latest.current.toCompose(...args),
    openThreadPanel: (options) =>
      getActiveThreadPanelOpener()?.({ ...options, pluginId }) ?? false,
    openUrl: (...args) => latest.current.openUrl(...args),
    experimental_openFilePreview: (...args) =>
      latest.current.experimental_openFilePreview(...args),
    experimental_openFileExternally: (...args) =>
      latest.current.experimental_openFileExternally(...args),
    experimental_openTerminal: (...args) =>
      latest.current.experimental_openTerminal(...args),
  }));

  return stable;
}

function ThreadActionCollector({
  record,
}: {
  record: ThreadActionRegistrationRecord;
}) {
  const threadIds = useSyncExternalStore(
    subscribeThreadIds,
    getSubscribedThreadIds,
  );

  const data = record.registration.useData?.({ threadIds });
  const sdk = useSdk();

  const navigate = useLatestNavigate(
    experimental_useAppNavigate(),
    record.pluginId,
  );

  useLayoutEffect(() => {
    publishCollected(record.key, { data, sdk, navigate });
  }, [data, navigate, record.key, sdk]);
  useLayoutEffect(() => () => dropCollected(record.key), [record.key]);

  return null;
}

class ThreadActionCollectorBoundary extends Component<
  { registrationKey: string; children: ReactNode },
  { crashed: boolean }
> {
  override state = { crashed: false };

  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }

  override componentDidCatch(error: Error): void {
    reportFailure(this.props.registrationKey, "useData", error);
    dropCollected(this.props.registrationKey);
  }

  override render(): ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}

function useThreadActionRecords(
  coreRegistrations: readonly PluginThreadActionRegistration<unknown>[],
): readonly ThreadActionRegistrationRecord[] {
  const slots = usePluginSlots().threadActions;

  const records = [
    ...coreRegistrations.map((registration) => ({
      key: `${CORE_THREAD_ACTION_OWNER}/${registration.id}`,
      instanceKey: `${CORE_THREAD_ACTION_OWNER}/${registration.id}`,
      pluginId: CORE_THREAD_ACTION_OWNER,
      registration,
    })),
    ...slots.map((slot) => ({
      key: `${slot.pluginId}/${slot.id}`,
      instanceKey: `${slot.pluginId}/${slot.id}/${slot.generation}`,
      pluginId: slot.pluginId,
      registration: slot,
    })),
  ];

  return records
    .map((record, index) => ({ record, index }))
    .sort((left, right) =>
      compareThreadActionPlacement(
        left.record.registration,
        left.index,
        right.record.registration,
        right.index,
      ),
    )
    .map(({ record }) => record);
}

export function ThreadActionCollectors({
  coreRegistrations,
  requestRename,
}: {
  coreRegistrations: readonly PluginThreadActionRegistration<unknown>[];
  requestRename: (threadId: string) => void;
}) {
  const records = useThreadActionRecords(coreRegistrations);
  const latestRename = useRef(requestRename);
  useLayoutEffect(() => {
    latestRename.current = requestRename;
  });
  useLayoutEffect(() => {
    publishRecords(records);
  });
  useLayoutEffect(() => {
    setSnapshot({
      ...snapshot,
      requestRename: (threadId) => latestRename.current(threadId),
    });

    return () => {
      setSnapshot({ ...snapshot, requestRename: requestRenameUnavailable });
    };
  }, []);

  return records.map((record) => (
    <PluginContext.Provider key={record.instanceKey} value={record.pluginId}>
      <ThreadActionCollectorBoundary registrationKey={record.key}>
        <ThreadActionCollector record={record} />
      </ThreadActionCollectorBoundary>
    </PluginContext.Provider>
  ));
}

/** A plugin operation outlives its menu and may have several triggers. */
const pluginRuns = new Map<string, Promise<void>>();

function containRun(
  key: string,
  label: string,
  target: string | undefined,
  run: () => void | Promise<void>,
): Promise<void> {
  const active = target === undefined ? undefined : pluginRuns.get(target);

  if (active) return active;

  const failed = (error: unknown) => {
    console.error(`thread action "${key}" failed`, error);
    appToast.error("Chat action failed", {
      description: formatErrorForDisplay(error),
    });
  };

  try {
    const result = run();

    if (result === undefined) return Promise.resolve();
    const operation = Promise.resolve(result).catch(failed);

    if (target === undefined) return operation;

    const toast = appToast.loading(`${label}…`);

    const pending = operation.finally(() => {
      pluginRuns.delete(target);
      appToast.dismiss(toast);
    });

    pluginRuns.set(target, pending);

    return pending;
  } catch (error) {
    failed(error);

    return Promise.resolve();
  }
}

export function bindThreadAction(
  key: string,
  action: PluginThreadAction,
  requestRename: (threadId: string) => void,
  pluginTarget?: string,
): PluginBoundThreadAction {
  return {
    ...action,
    run: (value) =>
      containRun(key, action.label, pluginTarget, () =>
        action.run({
          ...(value !== undefined ? { value } : {}),
          requestRename,
        }),
      ),
  };
}

export function compareThreadActionPlacement(
  left: { group: string; order?: number },
  leftIndex: number,
  right: { group: string; order?: number },
  rightIndex: number,
): number {
  if (left.group !== right.group) return left.group < right.group ? -1 : 1;
  const leftOrder = left.order ?? Number.POSITIVE_INFINITY;
  const rightOrder = right.order ?? Number.POSITIVE_INFINITY;

  if (leftOrder !== rightOrder) return leftOrder < rightOrder ? -1 : 1;

  return leftIndex - rightIndex;
}

function evaluateRecord(
  record: ThreadActionRegistrationRecord,
  thread: PluginThreadActionTarget,
  registry: ThreadActionRegistrySnapshot,
  requestRename: (threadId: string) => void,
): PluginThreadActionEntry | null {
  const input = registry.collected.get(record.key);

  if (input === undefined) return null;

  try {
    const action = record.registration.item({
      thread,
      data: input.data,
      sdk: input.sdk,
      navigate: input.navigate,
    });

    if (action === null) return null;

    return {
      key: record.key,
      pluginId: record.pluginId,
      group: record.registration.group,
      action: bindThreadAction(
        record.key,
        action,
        requestRename,
        record.pluginId === CORE_THREAD_ACTION_OWNER
          ? undefined
          : JSON.stringify([record.instanceKey, thread.id]),
      ),
    };
  } catch (error) {
    reportFailure(record.key, "item", error);

    return null;
  }
}

function evaluateThreadActions(
  registry: ThreadActionRegistrySnapshot,
  thread: PluginThreadActionTarget,
  options: PluginThreadActionsOptions | undefined,
): PluginThreadActionEntry[] {
  if (isPendingChatId(thread.id)) return [];
  const requestRename = options?.requestRename ?? registry.requestRename;

  const records =
    options?.keys === undefined
      ? registry.records
      : options.keys.flatMap((key) => {
          const record = registry.records.find(
            (candidate) => candidate.key === key,
          );

          return record === undefined ? [] : [record];
        });

  return records.flatMap((record) => {
    const entry = evaluateRecord(record, thread, registry, requestRename);

    return entry === null ? [] : [entry];
  });
}

export function useThreadActionEntries(
  thread: PluginThreadActionTarget,
  options?: PluginThreadActionsOptions,
): readonly PluginThreadActionEntry[] {
  const registry = useSyncExternalStore(subscribe, getSnapshot);
  const surface = useContext(ThreadActionSurfaceContext);
  useEffect(() => surface.retain(thread.id), [surface, thread.id]);

  return evaluateThreadActions(registry, thread, options);
}

export function useDefaultRequestRename(): (threadId: string) => void {
  return useSyncExternalStore(subscribe, getSnapshot).requestRename;
}

export interface ThreadActionRegistrationInfo {
  key: string;
  pluginId: string;
  title: string;
  icon: PluginThreadActionRegistration["icon"];
}

export function useThreadActionRegistrationInfos(): readonly ThreadActionRegistrationInfo[] {
  const { records } = useSyncExternalStore(subscribe, getSnapshot);

  return records.map((record) => ({
    key: record.key,
    pluginId: record.pluginId,
    title: record.registration.title,
    icon: record.registration.icon,
  }));
}

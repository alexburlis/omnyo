import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import {
  indexUsage,
  sampleUsage,
  usageSchema,
  type UsageReading,
  type UsageSnapshot,
  type UsageSample,
} from "./task-usage.ts";

export type TaskUsage =
  | { kind: "off" }
  | { kind: "loading" }
  | { kind: "failed" }
  | {
      kind: "ready";
      readings: ReadonlyMap<string, UsageReading>;
      snapshot: UsageSnapshot;
      history: ReadonlyMap<string, readonly UsageSample[]>;
      titles: ReadonlyMap<string, string>;
    };

export interface TaskUsageSdk {
  plugins: {
    callRpc: (options: {
      pluginId: string;
      method: string;
      input: Record<string, never>;
      outputSchema: typeof usageSchema;
    }) => Promise<UsageSnapshot>;
  };
  threads: {
    list: (options: {
      threadIds: string[];
      includeHidden: boolean;
      limit: number;
    }) => Promise<readonly { id: string; title?: string | null }[]>;
  };
}

interface UsageConsumer {
  sdk: TaskUsageSdk;
  intervalMs: number;
}

export type UsageRunner =
  | { kind: "stopped"; generation: number }
  | { kind: "polling"; generation: number; consumers: Map<symbol, UsageConsumer> }
  | {
      kind: "waiting";
      generation: number;
      consumers: Map<symbol, UsageConsumer>;
      timer: ReturnType<typeof setTimeout>;
      intervalMs: number;
      scheduledAt: number;
    }
  | { kind: "paused-hidden"; generation: number; consumers: Map<symbol, UsageConsumer> };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

const OFF = { kind: "off" } as const;

const SIDEBAR_POLL_INTERVAL_MS = 15_000;

const POPOVER_POLL_INTERVAL_MS = 5_000;

function activePollIntervalMs(
  consumers: ReadonlyMap<symbol, UsageConsumer>,
  fallbackMs: number,
): number {
  let min = Number.POSITIVE_INFINITY;

  for (const consumer of consumers.values()) {
    if (consumer.intervalMs < min) min = consumer.intervalMs;
  }

  return Number.isFinite(min) ? min : fallbackMs;
}

export function createTaskUsageStore(pollIntervalMs = SIDEBAR_POLL_INTERVAL_MS) {
  const listeners = new Set<() => void>();
  const titles = new Map<string, string>();
  let sidebarTitles = new Map<string, string>();
  const requestedTitles = new Set<string>();
  let state: TaskUsage = OFF;
  let runner: UsageRunner = { kind: "stopped", generation: 0 };
  let history = new Map<string, readonly UsageSample[]>();

  const allTitles = () => new Map([...titles, ...sidebarTitles]);

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const resolveTitles = async (sdk: TaskUsageSdk, snapshot: UsageSnapshot, generation: number) => {
    const threadIds = [
      ...new Set(snapshot.hosts.flatMap((host) => host.threads.map((thread) => thread.threadId))),
    ].filter((id) => !titles.has(id) && !sidebarTitles.has(id) && !requestedTitles.has(id));

    if (threadIds.length === 0) return;

    for (const id of threadIds) requestedTitles.add(id);

    try {
      const batches: string[][] = [];

      for (let offset = 0; offset < threadIds.length; offset += 200)
        batches.push(threadIds.slice(offset, offset + 200));

      const results = await Promise.all(
        batches.map((ids) =>
          sdk.threads.list({ threadIds: ids, includeHidden: true, limit: ids.length }),
        ),
      );

      const threads = results.flat();

      if (runner.kind === "stopped" || runner.generation !== generation) return;

      for (const thread of threads) if (thread.title) titles.set(thread.id, thread.title);

      if (state.kind === "ready") {
        state = { ...state, titles: allTitles() };
        notify();
      }
    } catch {
      if (runner.kind === "stopped" || runner.generation !== generation) return;

      for (const id of threadIds) requestedTitles.delete(id);
    }
  };

  const isDocumentHidden = () => typeof document !== "undefined" && document.hidden;

  const firstSdk = (consumers: ReadonlyMap<symbol, UsageConsumer>): TaskUsageSdk | undefined =>
    consumers.values().next().value?.sdk;

  const scheduleWaiting = (
    generation: number,
    consumers: Map<symbol, UsageConsumer>,
    intervalMs: number,
    delayMs = intervalMs,
  ) => {
    const timer = setTimeout(() => {
      if (runner.kind !== "waiting" || runner.generation !== generation) return;
      const nextSdk = firstSdk(runner.consumers);

      if (nextSdk === undefined) return;

      if (isDocumentHidden()) {
        runner = { kind: "paused-hidden", generation, consumers: runner.consumers };

        return;
      }

      runner = { kind: "polling", generation, consumers: runner.consumers };
      void poll(generation, nextSdk);
    }, delayMs);

    runner = {
      kind: "waiting",
      generation,
      consumers,
      timer,
      intervalMs,
      scheduledAt: Date.now(),
    };
  };

  const scheduleNext = (generation: number) => {
    if (runner.kind !== "polling" || runner.generation !== generation) return;
    const consumers = runner.consumers;

    if (isDocumentHidden()) {
      runner = { kind: "paused-hidden", generation, consumers };

      return;
    }

    scheduleWaiting(generation, consumers, activePollIntervalMs(consumers, pollIntervalMs));
  };

  const handleVisibilityChange = () => {
    if (isDocumentHidden()) {
      if (runner.kind === "waiting") {
        clearTimeout(runner.timer);
        runner = {
          kind: "paused-hidden",
          generation: runner.generation,
          consumers: runner.consumers,
        };
      }

      return;
    }

    if (runner.kind === "paused-hidden") {
      const nextSdk = firstSdk(runner.consumers);

      if (nextSdk === undefined) return;
      const nextGeneration = runner.generation + 1;
      runner = { kind: "polling", generation: nextGeneration, consumers: runner.consumers };
      void poll(nextGeneration, nextSdk);
    }
  };

  const poll = async (generation: number, sdk: TaskUsageSdk) => {
    try {
      const snapshot = await sdk.plugins.callRpc({
        pluginId: "leftover-processes",
        method: "usage",
        input: {},
        outputSchema: usageSchema,
      });

      if (runner.kind !== "polling" || runner.generation !== generation) return;
      const at = Date.now();

      const currentIds = new Set(
        snapshot.hosts.flatMap((host) => host.threads.map((thread) => thread.threadId)),
      );

      for (const id of titles.keys()) if (!currentIds.has(id)) titles.delete(id);

      for (const id of requestedTitles) if (!currentIds.has(id)) requestedTitles.delete(id);
      history = new Map(
        snapshot.hosts.map((host) => [
          host.hostId,
          [...(history.get(host.hostId) ?? []), sampleUsage(host, at)].slice(-24),
        ]),
      );
      state = {
        kind: "ready",
        readings: indexUsage(snapshot),
        snapshot,
        history,
        titles: allTitles(),
      };
      notify();
      void resolveTitles(sdk, snapshot, generation);
      scheduleNext(generation);
    } catch {
      if (runner.kind !== "polling" || runner.generation !== generation) return;
      history = new Map(
        [...history].map(([id, samples]) => [
          id,
          [...samples, { at: Date.now(), cpu: null, gpu: null, memory: null }].slice(-24),
        ]),
      );
      state = { kind: "failed" };
      notify();
      scheduleNext(generation);
    }
  };

  const acquire = (sdk: TaskUsageSdk, intervalMs = pollIntervalMs) => {
    const token = Symbol();

    switch (runner.kind) {
      case "stopped": {
        const generation = runner.generation + 1;
        const consumers = new Map([[token, { sdk, intervalMs }]]);

        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", handleVisibilityChange);
        }

        if (isDocumentHidden()) {
          runner = { kind: "paused-hidden", generation, consumers };
          state = { kind: "loading" };
          notify();
        } else {
          runner = { kind: "polling", generation, consumers };
          state = { kind: "loading" };
          notify();
          void poll(generation, sdk);
        }

        break;
      }

      case "polling":
      case "paused-hidden":
        runner.consumers.set(token, { sdk, intervalMs });
        break;
      case "waiting": {
        runner.consumers.set(token, { sdk, intervalMs });

        if (intervalMs < runner.intervalMs) {
          clearTimeout(runner.timer);
          const remaining = intervalMs - (Date.now() - runner.scheduledAt);

          if (remaining <= 0) {
            const nextGeneration = runner.generation + 1;
            const nextSdk = firstSdk(runner.consumers) ?? sdk;
            runner = { kind: "polling", generation: nextGeneration, consumers: runner.consumers };
            void poll(nextGeneration, nextSdk);
          } else {
            scheduleWaiting(runner.generation, runner.consumers, intervalMs, remaining);
          }
        }

        break;
      }

      default:
        return assertNever(runner);
    }

    return () => {
      if (runner.kind === "stopped" || !runner.consumers.delete(token)) return;

      if (runner.consumers.size > 0) {
        if (runner.kind === "waiting") {
          const nextIntervalMs = activePollIntervalMs(runner.consumers, pollIntervalMs);

          if (nextIntervalMs > runner.intervalMs) {
            clearTimeout(runner.timer);
            const remaining = nextIntervalMs - (Date.now() - runner.scheduledAt);

            scheduleWaiting(
              runner.generation,
              runner.consumers,
              nextIntervalMs,
              Math.max(1, remaining),
            );
          }
        }

        return;
      }

      if (runner.kind === "waiting") clearTimeout(runner.timer);

      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }

      runner = { kind: "stopped", generation: runner.generation + 1 };
      state = OFF;
      history = new Map();
      titles.clear();
      requestedTitles.clear();
      notify();
    };
  };

  const setSidebarThreads = (threads: readonly { id: string; title?: string | null }[]) => {
    const next = new Map(
      threads.flatMap((thread) => (thread.title ? [[thread.id, thread.title] as const] : [])),
    );

    const changed =
      next.size !== sidebarTitles.size ||
      [...next].some(([id, title]) => sidebarTitles.get(id) !== title);

    sidebarTitles = next;

    if (changed && state.kind === "ready") {
      state = { ...state, titles: allTitles() };
      notify();
    }
  };

  const snapshot = () => state;

  const inspect = () => ({ kind: runner.kind, generation: runner.generation });

  return { acquire, subscribe, snapshot, setSidebarThreads, inspect };
}

const defaultStore = createTaskUsageStore();

export function useTaskUsage(
  enabled: boolean,
  threads?: readonly PluginSidebarThread[],
): TaskUsage {
  const sdk = useSdk();

  const subscribeUsage = useCallback(
    (listener: () => void) => (enabled ? defaultStore.subscribe(listener) : () => {}),
    [enabled],
  );

  const usage = useSyncExternalStore(
    subscribeUsage,
    () => (enabled ? defaultStore.snapshot() : OFF),
    () => OFF,
  );

  useEffect(() => {
    if (threads !== undefined) defaultStore.setSidebarThreads(threads);
  }, [threads]);

  const intervalMs = threads === undefined ? POPOVER_POLL_INTERVAL_MS : SIDEBAR_POLL_INTERVAL_MS;

  useEffect(
    () => (enabled ? defaultStore.acquire(sdk, intervalMs) : undefined),
    [enabled, sdk, intervalMs],
  );

  return enabled ? usage : OFF;
}

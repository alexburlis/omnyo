import { useEffect, useSyncExternalStore } from "react";
import { z } from "zod";
import { useSdk } from "@omnyo/plugin-sdk/app";
import { coalesce } from "./coalesce.ts";
import type { GlanceCard } from "./feed.ts";
import {
  cardSchema,
  mergeIndex,
  missingGlanceSchema,
  onCardChange,
  type CardPatch,
} from "./glance-changes.ts";

const indexSchema = z.object({ cards: z.array(cardSchema) });

export interface GlanceState {
  status: "loading" | "ready" | "unavailable";
  cards: ReadonlyMap<string, GlanceCard>;
}

export interface GlanceThreadChangedEvent {
  changes: readonly string[];
  metadata?: {
    backgroundActivityChanged?: boolean;
    hasPendingInteraction?: boolean;
    eventTypes?: readonly string[];
  };
}

const RELEVANT_EVENT_TYPES = new Set<string>(["turn/completed"]);

export function isRelevantGlanceThreadChange(event: GlanceThreadChangedEvent): boolean {
  if (event.changes.length === 0) return true;

  if (
    event.changes.some((change) => change !== "events-appended" && change !== "history-compacted")
  ) {
    return true;
  }

  const metadata = event.metadata;

  if (metadata === undefined) return false;

  return (
    metadata.backgroundActivityChanged === true ||
    metadata.hasPendingInteraction !== undefined ||
    metadata.eventTypes?.some((type) => RELEVANT_EVENT_TYPES.has(type)) === true
  );
}

export interface GlanceClient {
  plugins: {
    callRpc: (options: {
      pluginId: string;
      method: string;
      input: null;
      outputSchema: typeof indexSchema;
    }) => Promise<{ cards: GlanceCard[] }>;
  };
  subscribe: (
    options:
      | { event: "thread:changed"; callback: (event: GlanceThreadChangedEvent) => void }
      | { event: "realtime:connection"; callback: (event: { state: string }) => void },
  ) => () => void;
}

type GlanceFetch = "idle" | "inflight" | "queued";

export type GlanceLoop =
  | { kind: "stopped"; generation: number }
  | {
      kind: "active";
      generation: number;
      consumers: Map<symbol, GlanceClient>;
      interval: ReturnType<typeof setInterval>;
      stopListeners: () => void;
      fetch: GlanceFetch;
      absent: boolean;
      deferredWhileHidden: boolean;
    };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

const REFRESH_DELAY = 3000;

const REFRESH_INTERVAL = 60_000;

export function createGlanceStore(getCardTarget?: () => EventTarget | null) {
  let state: GlanceState = { status: "loading", cards: new Map() };
  let loop: GlanceLoop = { kind: "stopped", generation: 0 };
  const listeners = new Set<() => void>();
  const patches = new Map<string, CardPatch>();

  const emit = (next: GlanceState) => {
    state = next;

    for (const listener of listeners) listener();
  };

  const refresh = () => {
    switch (loop.kind) {
      case "stopped":
        return;
      case "active": {
        if (loop.absent) return;

        if (typeof document !== "undefined" && document.hidden) {
          loop.deferredWhileHidden = true;

          return;
        }

        const activeLoop = loop;
        const sdk = activeLoop.consumers.values().next().value;

        if (sdk === undefined) return;

        switch (activeLoop.fetch) {
          case "inflight":
            activeLoop.fetch = "queued";

            return;
          case "queued":
            return;
          case "idle":
            break;
          default:
            return assertNever(activeLoop.fetch);
        }

        activeLoop.fetch = "inflight";
        const generation = activeLoop.generation;
        const requestedAt = Date.now();

        void sdk.plugins
          .callRpc({
            pluginId: "glance",
            method: "cards.index",
            input: null,
            outputSchema: indexSchema,
          })
          .then(
            (result) => {
              if (loop.kind !== "active" || loop.generation !== generation) return;

              for (const [threadId, patch] of patches)
                if (patch.at < requestedAt) patches.delete(threadId);

              emit({
                status: "ready",
                cards: mergeIndex(
                  new Map(result.cards.map((card) => [card.threadId, card])),
                  patches,
                  requestedAt,
                ),
              });
            },
            (error) => {
              if (loop.kind !== "active" || loop.generation !== generation) return;
              loop.absent = missingGlanceSchema.safeParse(error).success;
              emit({ status: "unavailable", cards: state.cards });
            },
          )
          .finally(() => {
            if (loop.kind !== "active" || loop.generation !== generation) return;
            const again = loop.fetch === "queued";
            loop.fetch = "idle";

            if (again) pending.schedule();
          });

        return;
      }

      default:
        return assertNever(loop);
    }
  };

  const pending = coalesce(refresh, REFRESH_DELAY);

  const attachListeners = (sdk: GlanceClient) => {
    const target = getCardTarget ? getCardTarget() : (globalThis.window ?? null);

    const stopCards =
      target === null
        ? () => {}
        : onCardChange(target, (change) => {
            if (loop.kind !== "active") return;
            loop.absent = false;

            if (change === null) {
              pending.schedule(0);

              return;
            }

            patches.set(change.threadId, { card: change.card, at: Date.now() });
            emit({ ...state, cards: mergeIndex(state.cards, patches, 0) });
          });

    const stopThreads = sdk.subscribe({
      event: "thread:changed",
      callback: (event) => {
        if (loop.kind === "active" && isRelevantGlanceThreadChange(event)) pending.schedule();
      },
    });

    const stopConnection = sdk.subscribe({
      event: "realtime:connection",
      callback: (event) => {
        if (loop.kind !== "active" || event.state !== "connected") return;
        loop.absent = false;
        pending.schedule(0);
      },
    });

    const onVisibilityChange = () => {
      if (
        loop.kind !== "active" ||
        typeof document === "undefined" ||
        document.hidden ||
        !loop.deferredWhileHidden
      ) {
        return;
      }

      loop.deferredWhileHidden = false;
      pending.schedule(0);
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }

      stopCards();
      stopThreads();
      stopConnection();
    };
  };

  const acquire = (sdk: GlanceClient) => {
    const token = Symbol();

    switch (loop.kind) {
      case "stopped": {
        const generation = loop.generation + 1;
        const consumers = new Map([[token, sdk]]);
        const stopListeners = attachListeners(sdk);
        const interval = setInterval(refresh, REFRESH_INTERVAL);

        loop = {
          kind: "active",
          generation,
          consumers,
          interval,
          stopListeners,
          fetch: "idle",
          absent: false,
          deferredWhileHidden: false,
        };
        refresh();
        break;
      }

      case "active":
        loop.consumers.set(token, sdk);
        break;
      default:
        return assertNever(loop);
    }

    return () => {
      if (loop.kind !== "active" || !loop.consumers.delete(token)) return;

      if (loop.consumers.size > 0) return;
      clearInterval(loop.interval);
      pending.cancel();
      loop.stopListeners();
      loop = { kind: "stopped", generation: loop.generation + 1 };
    };
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const snapshot = () => state;

  const inspect = () => ({ kind: loop.kind, generation: loop.generation });

  return { acquire, subscribe, snapshot, inspect };
}

const defaultStore = createGlanceStore();

export function useGlanceCards(): GlanceState {
  const sdk = useSdk();

  useEffect(() => defaultStore.acquire(sdk), [sdk]);

  return useSyncExternalStore(defaultStore.subscribe, defaultStore.snapshot);
}

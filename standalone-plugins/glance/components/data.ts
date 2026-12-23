import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  experimental_usePluginId,
  experimental_useThreadBootstrapData,
  type ExperimentalThreadBootstrapData,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import {
  rpcContract,
  realtimeChannel,
  realtimePayloadSchema,
  type Card,
  type CardDiff,
  type CardIndexEntry,
  type CardView,
  type GlanceRpcContract,
} from "../contract";

import { captureRefreshFailure } from "./refresh-diagnostics";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

interface CardState {
  view: CardView | null;
  conversationSeq: number | null;
  current: boolean;
  loading: boolean;
  diff: CardDiff | null;
  error: string | null;
}

type CardPhase =
  | { kind: "bootstrap-pending"; view: CardView | null; loaded: boolean }
  | {
      kind: "loading";
      view: CardView | null;
      loaded: boolean;
      current: boolean;
      generation: number;
    }
  | { kind: "ready"; view: CardView | null; current: boolean }
  | { kind: "failed"; view: CardView | null; loaded: boolean; error: string };

type DiffState =
  | { kind: "idle"; diff: CardDiff | null }
  | { kind: "loading"; generation: number; diff: CardDiff | null }
  | { kind: "loaded"; diff: CardDiff | null; conversationSeq: number }
  | { kind: "failed"; diff: CardDiff | null; error: string };

interface CardResource {
  phase: CardPhase;
  diffState: DiffState;
  state: CardState;
  listeners: Map<symbol, () => void>;
  generation: number;
  bootstrapKey: string | null;
  bootstrapUpdatedAt: number | null;
}

type CardEvent =
  | { type: "BOOTSTRAP_PENDING" }
  | { type: "BOOTSTRAP_FAILED"; error: string }
  | { type: "BOOTSTRAP_KEEP_LOADING"; view: CardView | null }
  | { type: "BOOTSTRAP_READY_SEEDED"; view: CardView | null; generation: number }
  | { type: "BOOTSTRAP_REVALIDATE"; view: CardView | null; generation: number }
  | { type: "LOAD_STARTED"; generation: number }
  | { type: "READ_SUCCEEDED"; generation: number; view: CardView | null }
  | { type: "READ_FAILED"; generation: number; error: string }
  | { type: "DIFF_SUCCEEDED"; generation: number; diff: CardDiff; view: CardView | null }
  | { type: "DIFF_FAILED"; generation: number; error: string }
  | { type: "DIFF_DISMISSED"; generation: number }
  | { type: "LAST_LISTENER_UNMOUNT" };

const retainedCards = new Map<string, CardResource>();

const indexedCards = new Map<string, CardIndexEntry>();

function indexedView(entry: CardIndexEntry): CardView {
  const card: Card = {
    status: entry.status,
    phase: entry.phase,
    headline: entry.headline,
    facts: entry.facts,
    deliverables: [],
    proof: [],
  };

  if (entry.goal !== null) card.goal = entry.goal;

  if (entry.sidebarSummary !== null) card.sidebarSummary = entry.sidebarSummary;

  if (entry.blocker !== null) card.blocker = entry.blocker;

  if (entry.next !== null) card.next = entry.next;

  return {
    threadId: entry.threadId,
    card,
    revision: entry.revision,
    updatedAt: entry.updatedAt,
    source: "tool",
    staleSince: entry.stale ? entry.updatedAt : null,
    proofs: [],
  };
}

function deriveCardState(phase: CardPhase, diffState: DiffState): CardState {
  switch (phase.kind) {
    case "bootstrap-pending":
      return {
        view: phase.view,
        conversationSeq: null,
        current: false,
        loading: true,
        diff: diffState.diff,
        error: null,
      };
    case "loading":
      return {
        view: phase.view,
        conversationSeq: null,
        current: phase.current,
        loading: true,
        diff: diffState.diff,
        error: null,
      };
    case "ready":
      return {
        view: phase.view,
        conversationSeq:
          phase.current && diffState.kind === "loaded" ? diffState.conversationSeq : null,
        current: phase.current,
        loading: false,
        diff: diffState.diff,
        error: diffState.kind === "failed" ? diffState.error : null,
      };
    case "failed":
      return {
        view: phase.view,
        conversationSeq: null,
        current: false,
        loading: false,
        diff: diffState.diff,
        error: phase.error,
      };
    default:
      return assertNever(phase);
  }
}

function isCardPending(resource: CardResource): boolean {
  return resource.phase.kind === "loading" || resource.diffState.kind === "loading";
}

function isPhaseLoaded(phase: CardPhase): boolean {
  return phase.kind === "ready" ? true : phase.loaded;
}

function retainedDiff(diff: CardDiff | null, view: CardView | null): CardDiff | null {
  return diff?.revision === view?.revision ? diff : null;
}

function resourceFor(key: string): CardResource {
  const existing = retainedCards.get(key);

  if (existing) return existing;

  const indexed = indexedCards.get(key);
  const initialView = indexed === undefined ? null : indexedView(indexed);
  const phase: CardPhase = { kind: "bootstrap-pending", view: initialView, loaded: false };
  const diffState: DiffState = { kind: "idle", diff: null };

  const resource: CardResource = {
    phase,
    diffState,
    state: deriveCardState(phase, diffState),
    listeners: new Map(),
    generation: 0,
    bootstrapKey: null,
    bootstrapUpdatedAt: null,
  };

  retainedCards.set(key, resource);

  for (const [candidate, value] of retainedCards) {
    if (retainedCards.size <= 32) break;

    if (candidate !== key && value.listeners.size === 0 && !isCardPending(value))
      retainedCards.delete(candidate);
  }

  return resource;
}

function transitionCard(resource: CardResource, event: CardEvent): void {
  switch (event.type) {
    case "BOOTSTRAP_PENDING":
      resource.phase = {
        kind: "bootstrap-pending",
        view: resource.phase.view,
        loaded: isPhaseLoaded(resource.phase),
      };
      resource.diffState = { kind: "idle", diff: resource.diffState.diff };
      break;
    case "BOOTSTRAP_FAILED":
      resource.phase = {
        kind: "failed",
        view: resource.phase.view,
        loaded: isPhaseLoaded(resource.phase),
        error: event.error,
      };
      resource.diffState = { kind: "idle", diff: resource.diffState.diff };
      break;
    case "BOOTSTRAP_KEEP_LOADING": {
      if (resource.phase.kind !== "loading") return;

      const nextView = !resource.phase.loaded ? event.view : resource.phase.view;
      const nextDiff = retainedDiff(resource.diffState.diff, nextView);
      const shouldEmit = !resource.phase.current;

      resource.phase = {
        ...resource.phase,
        view: nextView,
        loaded: true,
      };

      resource.diffState =
        resource.diffState.kind === "loading"
          ? { ...resource.diffState, diff: nextDiff }
          : { kind: "idle", diff: nextDiff };

      if (!shouldEmit) return;
      break;
    }

    case "BOOTSTRAP_READY_SEEDED":
      resource.phase = {
        kind: "ready",
        view: event.view,
        current: resource.listeners.size > 0,
      };
      resource.diffState =
        event.view === null
          ? { kind: "idle", diff: null }
          : {
              kind: "loading",
              generation: event.generation,
              diff: retainedDiff(resource.diffState.diff, event.view),
            };
      break;
    case "BOOTSTRAP_REVALIDATE":
      resource.phase = {
        kind: "loading",
        view: event.view,
        loaded: true,
        current: false,
        generation: event.generation,
      };
      resource.diffState = {
        kind: "loading",
        generation: event.generation,
        diff: retainedDiff(resource.diffState.diff, event.view),
      };
      break;
    case "LOAD_STARTED": {
      const keepCurrent =
        (resource.phase.kind === "ready" || resource.phase.kind === "loading") &&
        resource.phase.current &&
        resource.phase.view !== null;

      resource.phase = {
        kind: "loading",
        view: resource.phase.view,
        loaded: isPhaseLoaded(resource.phase),
        current: keepCurrent,
        generation: event.generation,
      };
      resource.diffState = {
        kind: "loading",
        generation: event.generation,
        diff: resource.diffState.diff,
      };
      break;
    }

    case "READ_SUCCEEDED":
      if (event.generation !== resource.generation) return;
      resource.phase = {
        kind: "ready",
        view: event.view,
        current: resource.listeners.size > 0,
      };
      resource.diffState =
        resource.diffState.kind === "loading"
          ? {
              ...resource.diffState,
              diff: retainedDiff(resource.diffState.diff, event.view),
            }
          : { kind: "idle", diff: retainedDiff(resource.diffState.diff, event.view) };
      break;
    case "READ_FAILED":
      if (event.generation !== resource.generation) return;
      resource.phase = {
        kind: "failed",
        view: resource.phase.view,
        loaded: isPhaseLoaded(resource.phase),
        error: event.error,
      };
      resource.diffState = { kind: "idle", diff: resource.diffState.diff };
      break;
    case "DIFF_SUCCEEDED": {
      if (event.generation !== resource.generation) return;
      const change = event.diff;
      const previous = resource.diffState.diff;

      if (change.revision === event.view?.revision) {
        const nextDiff =
          change.changes.length > 0 ||
          change.newReplies > 0 ||
          change.moreActivity ||
          previous === null ||
          previous.revision !== event.view?.revision
            ? change
            : previous;

        resource.diffState = {
          kind: "loaded",
          diff: nextDiff,
          conversationSeq: change.conversationSeq,
        };
      } else {
        resource.diffState = {
          kind: "idle",
          diff: retainedDiff(previous, event.view),
        };
      }

      break;
    }

    case "DIFF_FAILED":
      if (event.generation !== resource.generation) return;
      resource.diffState = {
        kind: "failed",
        diff: resource.diffState.diff,
        error: event.error,
      };
      break;
    case "DIFF_DISMISSED":
      if (event.generation !== resource.generation) return;
      resource.diffState = { kind: "idle", diff: null };
      break;
    case "LAST_LISTENER_UNMOUNT":
      resource.bootstrapKey = null;

      if (resource.phase.kind === "loading") {
        resource.phase = { ...resource.phase, current: false };
      } else {
        resource.generation += 1;

        if (resource.phase.kind === "ready")
          resource.phase = { kind: "ready", view: resource.phase.view, current: false };

        if (resource.diffState.kind === "loading")
          resource.diffState = { kind: "idle", diff: resource.diffState.diff };
      }

      break;
    default:
      assertNever(event);
  }

  resource.state = deriveCardState(resource.phase, resource.diffState);

  for (const listener of resource.listeners.values()) listener();
}

function useReconnect(refresh: () => void) {
  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);

  useEffect(() => {
    if (connection === "connected" && previous.current !== "connected") refresh();
    previous.current = connection;
  }, [connection, refresh]);
}

function bootstrapKeyOf(bootstrap: ExperimentalThreadBootstrapData): string {
  if (bootstrap.status === "ready") {
    const bootstrapCurrent = "current" in bootstrap && bootstrap.current === true;

    return `ready:${bootstrap.updatedAt}:${bootstrapCurrent}`;
  }

  if (bootstrap.status === "error") return `error:${bootstrap.updatedAt}`;

  return bootstrap.status;
}

export function useCard(threadId: string) {
  const rpc = useRpc<GlanceRpcContract>();
  const pluginId = experimental_usePluginId();
  const bootstrap = experimental_useThreadBootstrapData(threadId, "card.read");
  const bootstrapRef = useRef(bootstrap);
  bootstrapRef.current = bootstrap;
  const resource = useMemo(() => resourceFor(`${pluginId}:${threadId}`), [pluginId, threadId]);
  const token = useRef(Symbol());

  const subscribe = useCallback(
    (listener: () => void) => {
      resource.listeners.set(token.current, listener);

      return () => {
        resource.listeners.delete(token.current);

        if (resource.listeners.size === 0)
          transitionCard(resource, { type: "LAST_LISTENER_UNMOUNT" });
      };
    },
    [resource],
  );

  const snapshot = useCallback(() => resource.state, [resource]);
  const state = useSyncExternalStore(subscribe, snapshot);

  const settleDiff = useCallback(
    (generation: number, card: Promise<{ view: CardView | null }>, changes: Promise<CardDiff>) => {
      return Promise.allSettled([card, changes]).then(([cardResult, changeResult]) => {
        if (generation !== resource.generation) return;

        if (cardResult.status === "rejected") return;

        if (changeResult.status === "rejected") {
          if (cardResult.value.view === null) {
            transitionCard(resource, { type: "DIFF_DISMISSED", generation });

            return;
          }

          transitionCard(resource, {
            type: "DIFF_FAILED",
            generation,
            error: "Glance loaded the card, but could not refresh its history. Try again.",
          });

          return;
        }

        transitionCard(resource, {
          type: "DIFF_SUCCEEDED",
          generation,
          diff: changeResult.value,
          view: cardResult.value.view,
        });
      });
    },
    [resource],
  );

  const load = useCallback(() => {
    const generation = ++resource.generation;
    transitionCard(resource, { type: "LOAD_STARTED", generation });

    const card = rpc.call("card.read", { threadId });
    const changes = rpc.call("card.diff", { threadId });

    void card.then(
      (result) => {
        transitionCard(resource, {
          type: "READ_SUCCEEDED",
          generation,
          view: result.view,
        });
      },
      () => {
        transitionCard(resource, {
          type: "READ_FAILED",
          generation,
          error: "Glance could not load the latest card. Retry to check for updates.",
        });
      },
    );

    return settleDiff(generation, card, changes);
  }, [resource, rpc, settleDiff, threadId]);

  const refresh = useCallback(() => {
    if (bootstrapRef.current.status === "pending") return Promise.resolve();

    return load();
  }, [load]);

  useEffect(() => {
    if (resource.listeners.keys().next().value !== token.current) return;

    const key = bootstrapKeyOf(bootstrap);

    if (resource.bootstrapKey === key) return;
    resource.bootstrapKey = key;

    if (bootstrap.status === "unavailable") {
      if (!isCardPending(resource)) void load();

      return;
    }

    if (bootstrap.status === "pending") {
      resource.generation += 1;
      transitionCard(resource, { type: "BOOTSTRAP_PENDING" });

      return;
    }

    if (bootstrap.status === "error") {
      resource.generation += 1;
      resource.bootstrapUpdatedAt = bootstrap.updatedAt;
      transitionCard(resource, {
        type: "BOOTSTRAP_FAILED",
        error: `Glance could not load with the conversation. ${bootstrap.message}`,
      });

      return;
    }

    const parsed = rpcContract["card.read"].output.safeParse(bootstrap.result);

    if (!parsed.success || (parsed.data.view !== null && parsed.data.view.threadId !== threadId)) {
      resource.generation += 1;
      transitionCard(resource, {
        type: "BOOTSTRAP_FAILED",
        error: "Glance returned an invalid card with the conversation. Retry to load it again.",
      });

      return;
    }

    const bootstrapCurrent = "current" in bootstrap && bootstrap.current === true;

    const current =
      bootstrapCurrent &&
      (resource.bootstrapUpdatedAt === null || bootstrap.updatedAt >= resource.bootstrapUpdatedAt);

    if (!current && resource.phase.kind === "loading") {
      resource.bootstrapUpdatedAt = bootstrap.updatedAt;
      transitionCard(resource, { type: "BOOTSTRAP_KEEP_LOADING", view: parsed.data.view });

      return;
    }

    resource.bootstrapUpdatedAt = bootstrap.updatedAt;
    const generation = ++resource.generation;

    if (current) {
      transitionCard(resource, {
        type: "BOOTSTRAP_READY_SEEDED",
        view: parsed.data.view,
        generation,
      });

      if (parsed.data.view !== null) {
        const changes = rpc.call("card.diff", { threadId });
        void settleDiff(generation, Promise.resolve(parsed.data), changes);
      }

      return;
    }

    const view = !isPhaseLoaded(resource.phase) ? parsed.data.view : resource.phase.view;
    transitionCard(resource, { type: "BOOTSTRAP_REVALIDATE", view, generation });

    const card = rpc.call("card.read", { threadId });
    const changes = rpc.call("card.diff", { threadId });

    void card.then(
      (result) => {
        transitionCard(resource, {
          type: "READ_SUCCEEDED",
          generation,
          view: result.view,
        });
      },
      () => {
        transitionCard(resource, {
          type: "READ_FAILED",
          generation,
          error: "Glance could not load the latest card. Retry to check for updates.",
        });
      },
    );

    void settleDiff(generation, card, changes);
  }, [bootstrap, load, resource, rpc, settleDiff, threadId]);

  const reconcile = useCallback(() => {
    if (resource.listeners.keys().next().value === token.current) void refresh();
  }, [refresh, resource]);

  useRealtime(realtimeChannel, (payload) => {
    const event = realtimePayloadSchema.safeParse(payload);

    if (event.success && event.data.threadId === threadId) reconcile();
  });
  useReconnect(reconcile);

  return { ...state, refresh };
}

type IndexViewState =
  | { kind: "loading" }
  | { kind: "loaded"; cards: CardIndexEntry[] }
  | { kind: "failed"; error: string };

export function useIndex() {
  const rpc = useRpc<GlanceRpcContract>();
  const pluginId = experimental_usePluginId();
  const request = useRef(0);
  const [view, setView] = useState<IndexViewState>({ kind: "loading" });
  const failure = useRef<ReturnType<typeof captureRefreshFailure> | null>(null);

  const refresh = useCallback(() => {
    const current = ++request.current;
    const diagnostic = failure.current?.diagnostic ?? null;
    const startedAt = performance.now();

    rpc.call("cards.index", diagnostic === null ? null : { diagnostic }).then(
      (result) => {
        if (failure.current?.diagnostic.id === diagnostic?.id) failure.current = null;

        if (current !== request.current) return;

        for (const key of indexedCards.keys())
          if (key.startsWith(`${pluginId}:`)) indexedCards.delete(key);

        for (const card of result.cards) indexedCards.set(`${pluginId}:${card.threadId}`, card);
        setView({ kind: "loaded", cards: result.cards });
      },
      (cause) => {
        failure.current ??= captureRefreshFailure(cause, startedAt);

        if (current !== request.current) return;
        setView({ kind: "failed", error: "Glance could not refresh. Try again." });
      },
    );
  }, [pluginId, rpc]);

  useEffect(() => {
    refresh();
    window.addEventListener("online", refresh);

    return () => {
      window.removeEventListener("online", refresh);
      request.current += 1;
    };
  }, [refresh]);
  useRealtime(realtimeChannel, refresh);
  useReconnect(refresh);

  return {
    cards: view.kind === "loaded" ? view.cards : null,
    error: view.kind === "failed" ? view.error : null,
    refresh,
  };
}

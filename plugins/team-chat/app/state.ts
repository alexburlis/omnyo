import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  usePluginResource,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type {
  MessageSummary,
  ReactionSummary,
  TeamChatBootstrap,
  teamChatRpcContract,
} from "../contract";

export type TeamChatRpcClient = ReturnType<
  typeof useRpc<typeof teamChatRpcContract>
>;

export interface TeamMeSummary {
  userId: string;
  role: "owner" | "member";
  displayName: string;
  handle: string;
  hasExecutionHost: boolean;
}

const chatListeners = new Set<(event: ChatRealtimeEvent) => void>();

const onlineListeners = new Set<(ids: readonly string[]) => void>();

let currentOnlineUserIds: readonly string[] = [];

let openChatNavigator: (() => void) | null = null;

export interface ChatRealtimeEvent {
  type?: string;
  channelId?: string;
  parentMessageId?: string | null;
  messageId?: string;
  onlineUserIds?: string[];
  jobId?: string;
  status?: string;
  phase?: string;
  processedChannels?: number;
  totalChannels?: number;
  processedMessages?: number;
  totalMessages?: number;
  downloadedFiles?: number;
  downloadedBytes?: number;
  skippedFiles?: number;
  currentChannelName?: string | null;
}

export function setOnlineUserIds(ids: readonly string[]) {
  currentOnlineUserIds = ids;

  for (const listener of onlineListeners) {
    listener(currentOnlineUserIds);
  }
}

export function useOnlineUserIds(
  fallback: readonly string[] = [],
): readonly string[] {
  const [ids, setIds] = useState<readonly string[]>(() =>
    currentOnlineUserIds.length > 0 ? currentOnlineUserIds : fallback,
  );

  useEffect(() => {
    onlineListeners.add(setIds);

    return () => {
      onlineListeners.delete(setIds);
    };
  }, []);

  return ids.length > 0 ? ids : fallback;
}

export function subscribeChatRealtimeEvent(
  listener: (event: ChatRealtimeEvent) => void,
): () => void {
  chatListeners.add(listener);

  return () => {
    chatListeners.delete(listener);
  };
}

export function triggerOpenTeamChat(): void {
  openChatNavigator?.();
}

async function loadTeamMe(): Promise<TeamMeSummary | null> {
  try {
    const res = await fetch("/api/v1/team/me");

    if (!res.ok) return null;

    return (await res.json()) as TeamMeSummary;
  } catch {
    return null;
  }
}

export function useTeamMeResource() {
  return usePluginResource<TeamMeSummary | null>({
    key: ["team-chat", "team-me"],
    load: loadTeamMe,
    staleTime: 60_000,
  });
}

type BootstrapPatch = (current: TeamChatBootstrap) => TeamChatBootstrap;

interface BootstrapTxEntry {
  id: number;
  patch: BootstrapPatch;
  settled: boolean;
}

interface BootstrapOptimisticStore {
  txs: BootstrapTxEntry[];
  listeners: Set<() => void>;
  nextId: number;
  version: number;
}

const bootstrapOptimisticStores = new WeakMap<
  object,
  BootstrapOptimisticStore
>();

function getBootstrapStore(rpc: object): BootstrapOptimisticStore {
  let store = bootstrapOptimisticStores.get(rpc);

  if (store === undefined) {
    store = { txs: [], listeners: new Set(), nextId: 1, version: 0 };
    bootstrapOptimisticStores.set(rpc, store);
  }

  return store;
}

function notifyBootstrapStore(store: BootstrapOptimisticStore): void {
  store.version += 1;

  for (const listener of store.listeners) {
    listener();
  }
}

export function recomputeBootstrapUnreadTotals(
  bootstrap: TeamChatBootstrap,
): TeamChatBootstrap {
  let totalUnreadCount = 0;
  let mentionOrDmUnreadCount = 0;

  for (const channel of bootstrap.channels) {
    if (channel.muted) continue;
    totalUnreadCount += channel.unreadCount;

    if (channel.kind === "dm") {
      mentionOrDmUnreadCount += channel.unreadCount;
    } else {
      mentionOrDmUnreadCount += channel.mentionUnreadCount;
    }
  }

  return {
    ...bootstrap,
    totalUnreadCount,
    mentionOrDmUnreadCount,
  };
}

export function beginBootstrapOptimistic(
  rpc: object,
  patch: BootstrapPatch,
): {
  commit: (invalidate?: () => void) => void;
  rollback: () => void;
} {
  const store = getBootstrapStore(rpc);
  const id = store.nextId++;
  store.txs = [...store.txs, { id, patch, settled: false }];
  notifyBootstrapStore(store);

  return {
    commit: (invalidate) => {
      store.txs = store.txs.map((entry) =>
        entry.id === id ? { ...entry, settled: true } : entry,
      );
      invalidate?.();
    },
    rollback: () => {
      const next = store.txs.filter((entry) => entry.id !== id);

      if (next.length !== store.txs.length) {
        store.txs = next;
        notifyBootstrapStore(store);
      }
    },
  };
}

export function toggleReactionOptimistic(
  reactions: readonly ReactionSummary[],
  emoji: string,
  currentUserId: string,
): ReactionSummary[] {
  const existing = reactions.find((entry) => entry.emoji === emoji);

  if (existing === undefined) {
    return [
      ...reactions,
      {
        emoji,
        count: 1,
        userIds: [currentUserId],
        reactedByMe: true,
      },
    ];
  }

  if (existing.reactedByMe) {
    const nextCount = existing.count - 1;

    if (nextCount <= 0) {
      return reactions.filter((entry) => entry.emoji !== emoji);
    }

    return reactions.map((entry) =>
      entry.emoji === emoji
        ? {
            ...entry,
            count: nextCount,
            userIds: entry.userIds.filter((uid) => uid !== currentUserId),
            reactedByMe: false,
          }
        : entry,
    );
  }

  return reactions.map((entry) =>
    entry.emoji === emoji
      ? {
          ...entry,
          count: entry.count + 1,
          userIds: entry.userIds.includes(currentUserId)
            ? entry.userIds
            : [...entry.userIds, currentUserId],
          reactedByMe: true,
        }
      : entry,
  );
}

export function applyMessageReactionOptimistic(
  message: MessageSummary,
  emoji: string,
  currentUserId: string,
): MessageSummary {
  return {
    ...message,
    reactions: toggleReactionOptimistic(
      message.reactions,
      emoji,
      currentUserId,
    ),
  };
}

export function applyMessageEditOptimistic(
  message: MessageSummary,
  body: string,
  editedAt: number,
): MessageSummary {
  return {
    ...message,
    body,
    editedAt,
  };
}

export function applyMessageDeleteOptimistic(
  message: MessageSummary,
  deletedAt: number,
): MessageSummary {
  return {
    ...message,
    deletedAt,
  };
}

export function useTeamChatBootstrap() {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getBootstrapStore(rpc);
  const [, setVersion] = useState(store.version);

  const bootstrapState = usePluginResource<TeamChatBootstrap>({
    key: ["team-chat", "bootstrap"],
    load: () => rpc.call("bootstrap", {}),
    staleTime: 30_000,
  });

  useEffect(() => {
    const listener = () => setVersion(store.version);
    store.listeners.add(listener);

    return () => {
      store.listeners.delete(listener);
    };
  }, [store]);

  const lastServerDataRef = useRef(bootstrapState.data);
  const wasRefreshingRef = useRef(bootstrapState.isRefreshing);

  useEffect(() => {
    const dataChanged = bootstrapState.data !== lastServerDataRef.current;

    const refreshFinished =
      wasRefreshingRef.current && !bootstrapState.isRefreshing;

    lastServerDataRef.current = bootstrapState.data;
    wasRefreshingRef.current = bootstrapState.isRefreshing;

    if (
      (dataChanged || refreshFinished) &&
      store.txs.some((entry) => entry.settled)
    ) {
      store.txs = store.txs.filter((entry) => !entry.settled);
      notifyBootstrapStore(store);
    }
  }, [bootstrapState.data, bootstrapState.isRefreshing, store]);

  useEffect(() => {
    if (bootstrapState.data?.onlineUserIds) {
      setOnlineUserIds(bootstrapState.data.onlineUserIds);
    }
  }, [bootstrapState.data?.onlineUserIds]);

  const mergedData = useMemo(() => {
    if (bootstrapState.data === undefined) return undefined;

    return store.txs.reduce(
      (acc, entry) => entry.patch(acc),
      bootstrapState.data,
    );
    // oxlint-disable-next-line react/exhaustive-deps
  }, [bootstrapState.data, store.version]);

  return {
    ...bootstrapState,
    data: mergedData,
  };
}

let pendingBootstrapTimer: ReturnType<typeof setTimeout> | null = null;

let pendingBootstrapWindowStartedAt = 0;

let pendingBootstrapInvalidate: (() => void) | null = null;

export function clearScheduledBootstrapInvalidate(): void {
  if (pendingBootstrapTimer !== null) {
    clearTimeout(pendingBootstrapTimer);
    pendingBootstrapTimer = null;
  }

  pendingBootstrapWindowStartedAt = 0;
  pendingBootstrapInvalidate = null;
}

export function scheduleBootstrapInvalidate(invalidate: () => void): void {
  const now = Date.now();

  if (pendingBootstrapTimer === null) {
    pendingBootstrapWindowStartedAt = now;
  } else {
    clearTimeout(pendingBootstrapTimer);
  }

  pendingBootstrapInvalidate = invalidate;
  const elapsed = now - pendingBootstrapWindowStartedAt;
  const delayMs = Math.max(0, Math.min(120, 350 - elapsed));

  pendingBootstrapTimer = setTimeout(() => {
    const flush = pendingBootstrapInvalidate;
    clearScheduledBootstrapInvalidate();
    flush?.();
  }, delayMs);
}

export function TeamChatRealtimeOverlay() {
  const navigate = experimental_useAppNavigate();
  const teamMeState = useTeamMeResource();
  const bootstrapState = useTeamChatBootstrap();
  const connectionState = useRealtimeConnectionState();
  const previousConnectionRef = useRef(connectionState);
  const hasConnectedRef = useRef(connectionState === "connected");
  const invalidateTeamMeRef = useRef(teamMeState.invalidate);
  invalidateTeamMeRef.current = teamMeState.invalidate;
  const invalidateBootstrapRef = useRef(bootstrapState.invalidate);
  invalidateBootstrapRef.current = bootstrapState.invalidate;
  const hadErrorRef = useRef(false);
  hadErrorRef.current =
    teamMeState.error !== null || bootstrapState.error !== null;

  const scheduleOverlayBootstrapInvalidate = useCallback(() => {
    scheduleBootstrapInvalidate(() => invalidateBootstrapRef.current());
  }, []);

  useEffect(() => () => clearScheduledBootstrapInvalidate(), []);

  useEffect(() => {
    openChatNavigator = () => navigate.toPluginPanel("chat");

    return () => {
      if (openChatNavigator !== null) {
        openChatNavigator = null;
      }
    };
  }, [navigate]);

  useRealtime("chat", (raw) => {
    const event =
      typeof raw === "object" && raw !== null ? (raw as ChatRealtimeEvent) : {};

    if (event.type === "presence" && Array.isArray(event.onlineUserIds)) {
      setOnlineUserIds(event.onlineUserIds);

      return;
    }

    scheduleOverlayBootstrapInvalidate();

    for (const listener of chatListeners) {
      listener(event);
    }
  });

  useEffect(() => {
    if (
      previousConnectionRef.current !== "connected" &&
      connectionState === "connected"
    ) {
      if (hasConnectedRef.current || hadErrorRef.current) {
        invalidateTeamMeRef.current();
        invalidateBootstrapRef.current();

        for (const listener of chatListeners) {
          listener({ type: "reconcile" });
        }
      }

      hasConnectedRef.current = true;
    }

    previousConnectionRef.current = connectionState;
  }, [connectionState]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleRefresh = () => {
      invalidateTeamMeRef.current();
      invalidateBootstrapRef.current();
    };

    window.addEventListener("omnyo:team-changed", handleRefresh);

    return () => {
      window.removeEventListener("omnyo:team-changed", handleRefresh);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof WebSocket === "undefined") {
      return;
    }

    type PresenceSocketState =
      | { kind: "idle" }
      | { kind: "active"; ws: WebSocket }
      | { kind: "retry"; timer: ReturnType<typeof setTimeout> }
      | { kind: "disposed" };

    let state: PresenceSocketState = { kind: "idle" };

    const connect = () => {
      if (state.kind === "disposed") return;

      try {
        const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const url = `${protocol}//${window.location.host}/api/v1/plugins/team-chat/http/presence`;
        const ws = new WebSocket(url);
        state = { kind: "active", ws };
        ws.addEventListener("close", () => {
          if (state.kind !== "active" || state.ws !== ws) return;

          state = {
            kind: "retry",
            timer: setTimeout(connect, 5_000),
          };
        });
        ws.addEventListener("error", () => {
          ws.close();
        });
      } catch {
        state = { kind: "idle" };
      }
    };

    connect();

    return () => {
      const previous = state;
      state = { kind: "disposed" };

      if (previous.kind === "retry") {
        clearTimeout(previous.timer);
      } else if (previous.kind === "active") {
        previous.ws.close();
      }
    };
  }, [teamMeState.data?.userId]);

  const totalBadge =
    (bootstrapState.data?.totalUnreadCount ?? 0) +
    (bootstrapState.data?.totalThreadUnreadCount ?? 0);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const baseTitle = document.title.replace(/^\(\d+\)\s+/u, "");

    if (totalBadge > 0) {
      document.title = `(${totalBadge}) ${baseTitle}`;
    } else if (document.title !== baseTitle) {
      document.title = baseTitle;
    }
  }, [totalBadge]);

  return null;
}

export function useTeamChatBadge() {
  const bootstrapState = useTeamChatBootstrap();
  const data = bootstrapState.data;

  if (!data) return null;

  const urgentCount = data.mentionOrDmUnreadCount + data.totalThreadUnreadCount;

  if (urgentCount > 0) {
    return { count: urgentCount };
  }

  if (data.totalUnreadCount > 0) {
    return { dot: true };
  }

  return null;
}

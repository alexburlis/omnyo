import type { TeamChatRole } from "../contract-shared";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  experimental_useAppNavigate,
  experimental_useScope,
  usePluginResource,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { teamChatRpcContract } from "../contract";
import type { TeamChatBootstrap } from "../contract-shared";
import {
  applyMessageDeleteOptimistic,
  applyMessageEditOptimistic,
  applyMessageReactionOptimistic,
  buildDerivedIndexes,
  getChatStore,
  getLastVisitedChannelId,
  recomputeBootstrapUnreadTotals,
  setLastVisitedChannelId,
  toggleReactionOptimistic,
  useChannelMessages,
  useChannelPins,
  useMyThreads,
  useThreadData,
  type ChatRealtimeEvent,
  type DerivedBootstrapIndexes,
  type TeamChatRpcClient,
} from "./store";

export type { ChatRealtimeEvent, DerivedBootstrapIndexes, TeamChatRpcClient };

export {
  applyMessageDeleteOptimistic,
  applyMessageEditOptimistic,
  applyMessageReactionOptimistic,
  getChatStore,
  getLastVisitedChannelId,
  recomputeBootstrapUnreadTotals,
  setLastVisitedChannelId,
  toggleReactionOptimistic,
  useChannelMessages,
  useChannelPins,
  useMyThreads,
  useThreadData,
};

export interface TeamMeSummary {
  userId: string;
  role: TeamChatRole;
  displayName: string;
  handle: string;
  hasExecutionHost: boolean;
}

const chatListeners = new Set<(event: ChatRealtimeEvent) => void>();

const onlineListeners = new Set<(ids: readonly string[]) => void>();

let currentOnlineUserIds: readonly string[] = [];

let openChatNavigator: (() => void) | null = null;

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
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const read = async () => {
    const res = await fetch("/api/v1/team/me", { signal: controller.signal });

    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as {
        error?: { message?: string };
        message?: string;
      } | null;

      throw new Error(
        payload?.error?.message ??
          payload?.message ??
          `Team identity failed (${res.status})`,
      );
    }

    return (await res.json()) as TeamMeSummary;
  };

  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error("Loading Team identity took longer than 5 seconds."),
          );
          controller.abort();
        }, 5_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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

export function beginBootstrapOptimistic(
  rpc: object,
  patch: BootstrapPatch,
): {
  commit: (invalidate?: () => void) => void;
  rollback: () => void;
} {
  return getChatStore(rpc).beginOptimistic(patch);
}

export function useTeamChatBootstrap() {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
  const invalidateRef = useRef<() => void>(() => {});

  const bootstrapState = usePluginResource<TeamChatBootstrap>({
    key: ["team-chat", "bootstrap"],
    load: async () => {
      const initialChannelId = getLastVisitedChannelId();

      const data = await rpc.call(
        "bootstrap",
        { initialChannelId },
        { pageLoad: true },
      );

      store.syncFromResource(data, false, null, () => invalidateRef.current());

      if (data.onlineUserIds) {
        setOnlineUserIds(data.onlineUserIds);
      }

      return data;
    },
    staleTime: 60_000,
  });

  invalidateRef.current = bootstrapState.invalidate;

  useLayoutEffect(() => {
    store.syncFromResource(
      bootstrapState.data,
      bootstrapState.isRefreshing,
      bootstrapState.error,
      bootstrapState.invalidate,
    );
  }, [
    store,
    bootstrapState.data,
    bootstrapState.isRefreshing,
    bootstrapState.error,
    bootstrapState.invalidate,
  ]);

  useEffect(() => {
    if (bootstrapState.data?.onlineUserIds) {
      setOnlineUserIds(bootstrapState.data.onlineUserIds);
    }
  }, [bootstrapState.data?.onlineUserIds]);

  const storeSnapshot = useSyncExternalStore(
    store.subscribeBootstrap,
    store.getBootstrapSnapshot,
    store.getBootstrapSnapshot,
  );

  const mergedData = storeSnapshot ?? bootstrapState.data;

  const derived = useMemo(() => {
    if (storeSnapshot !== undefined) {
      return store.getDerivedIndexes();
    }

    if (bootstrapState.data !== undefined) {
      return buildDerivedIndexes(bootstrapState.data);
    }

    return store.getDerivedIndexes();
  }, [store, storeSnapshot, bootstrapState.data]);

  return {
    ...bootstrapState,
    data: mergedData,
    derived,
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
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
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

    const delta = store.applyRealtimeEvent(event, rpc);

    if (delta.needsBootstrapRefresh) {
      scheduleOverlayBootstrapInvalidate();
    }

    const annotated: ChatRealtimeEvent =
      !delta.needsActiveChannelRefresh && !delta.needsActiveThreadRefresh
        ? { ...event, __handledByStore: true }
        : event;

    for (const listener of chatListeners) {
      listener(annotated);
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

export function teamChatBadge(
  data: Pick<
    TeamChatBootstrap,
    "mentionOrDmUnreadCount" | "totalThreadUnreadCount" | "totalUnreadCount"
  >,
): ExperimentalPluginNavPanelBadge {
  return {
    count:
      data.mentionOrDmUnreadCount > 0
        ? data.mentionOrDmUnreadCount
        : data.totalUnreadCount,
    tone: data.mentionOrDmUnreadCount > 0 ? "attention" : "info",
    label: `${data.mentionOrDmUnreadCount} mentions and direct messages · ${data.totalThreadUnreadCount} unread thread replies · ${data.totalUnreadCount} unread messages`,
  };
}

export function useTeamChatBadge() {
  const bootstrapState = useTeamChatBootstrap();
  const { projectId } = experimental_useScope();
  const data = bootstrapState.data;

  if (!data) return null;

  return projectId === null
    ? teamChatBadge(data)
    : scopedTeamChatBadge(data, projectId);
}

export function scopedTeamChatBadge(
  data: Pick<TeamChatBootstrap, "channels">,
  projectId: string,
): ExperimentalPluginNavPanelBadge {
  let mentions = 0;
  let unread = 0;

  for (const channel of data.channels) {
    if (
      channel.muted ||
      (channel.kind !== "dm" && channel.projectId !== projectId)
    )
      continue;
    unread += channel.unreadCount;
    mentions +=
      channel.kind === "dm" ? channel.unreadCount : channel.mentionUnreadCount;
  }

  return {
    count: mentions > 0 ? mentions : unread,
    tone: mentions > 0 ? "attention" : "info",
    label: `${mentions} mentions and direct messages · ${unread} unread messages`,
  };
}

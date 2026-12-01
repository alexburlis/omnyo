import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  usePluginResource,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { TeamChatBootstrap, teamChatRpcContract } from "../contract";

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

export function useTeamChatBootstrap() {
  const rpc = useRpc<typeof teamChatRpcContract>();

  const bootstrapState = usePluginResource<TeamChatBootstrap>({
    key: ["team-chat", "bootstrap"],
    load: () => rpc.call("bootstrap", {}),
    staleTime: 30_000,
  });

  useEffect(() => {
    if (bootstrapState.data?.onlineUserIds) {
      setOnlineUserIds(bootstrapState.data.onlineUserIds);
    }
  }, [bootstrapState.data?.onlineUserIds]);

  return bootstrapState;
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

    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;

      try {
        const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const url = `${protocol}//${window.location.host}/api/v1/plugins/team-chat/http/presence`;
        ws = new WebSocket(url);
        ws.addEventListener("close", () => {
          ws = null;

          if (!closed) {
            retryTimer = setTimeout(connect, 5_000);
          }
        });
        ws.addEventListener("error", () => {
          ws?.close();
        });
      } catch {}
    };

    connect();

    return () => {
      closed = true;

      if (retryTimer !== null) clearTimeout(retryTimer);
      ws?.close();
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

import ReconnectingWebSocket from "partysocket/ws";
import {
  ENVIRONMENT_CHANGE_KINDS,
  HOST_CHANGE_KINDS,
  PROJECT_CHANGE_KINDS,
  RealtimeTargetRetention,
  SYSTEM_CHANGE_KINDS,
  THREAD_CHANGE_KINDS,
  threadEventTypeValues,
  type ThreadEventType,
} from "@omnyo/domain";
import { assertNever } from "@omnyo/domain/core-ui";
import {
  changedMessageLenientSchema,
  pluginSignalLenientSchema,
  pongMessageLenientSchema,
  threadOpenSignalLenientSchema,
  threadPaneActionSignalLenientSchema,
} from "@omnyo/server-contract";
import type {
  ClientMessage,
  ChangedMessage,
  PluginSignal,
  RealtimeSubscriptionTarget,
  ThreadOpenFile,
  ThreadOpenSignal,
  ThreadPaneActionSignal,
} from "@omnyo/server-contract";
import { buildBrowserWebSocketUrl } from "./dev-websocket-url";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "./document-visibility";
import {
  isForegroundThreadOpenBusy,
  isForegroundThreadOpenTarget,
  whenForegroundThreadIdle,
} from "./foreground-thread-priority";

const MAX_DEFERRED_FOREGROUND_MESSAGES = 200;

type ChangeCallback = (message: ChangedMessage) => void;

type ThreadOpenCallback = (signal: ThreadOpenSignal) => void;

type ThreadPaneActionCallback = (signal: ThreadPaneActionSignal) => void;

type PluginSignalCallback = (signal: PluginSignal) => void;

export type WebSocketConnectedEvent =
  | { reconnected: false }
  | {
      reconnected: true;
      disconnectedAt: number;
    };

type ConnectedCallback = (event: WebSocketConnectedEvent) => void;

type ConnectionStateCallback = () => void;

type ResumedCallback = () => void;

export type WebSocketConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting";

export interface WebSocketConnectionStatus {
  state: WebSocketConnectionState;
  host: string | null;
  since: number | null;
  failedAttempts: number;
}

export const REALTIME_PING_INTERVAL_MS = 25_000;

export const REALTIME_PONG_TIMEOUT_MS = 5_000;

export const REALTIME_RESUME_PONG_TIMEOUT_MS = 1_500;

export const REALTIME_RESUME_RETRY_PONG_TIMEOUT_MS = 2_500;

export const REALTIME_RESUME_HIDDEN_THRESHOLD_MS = 5_000;

export const REALTIME_MIN_RECONNECTION_DELAY_MS = 250;

export const REALTIME_RECONNECTION_DELAY_JITTER_MS = 250;

export interface WebSocketManagerBrowserEvents {
  subscribeToVisibility: (listener: () => void) => () => void;
  isDocumentVisible: () => boolean;
  subscribeToOnline: (listener: () => void) => () => void;
}

function createDefaultBrowserEvents(): WebSocketManagerBrowserEvents {
  return {
    subscribeToVisibility: subscribeToDocumentVisibility,
    isDocumentVisible,
    subscribeToOnline: (listener) => {
      if (typeof window === "undefined") {
        return () => {};
      }

      window.addEventListener("online", listener);

      return () => {
        window.removeEventListener("online", listener);
      };
    },
  };
}

type OpenProbeState =
  | { kind: "idle" }
  | {
      kind: "periodic";
      timer: ReturnType<typeof setTimeout>;
      deadline: number;
    }
  | {
      kind: "resume-first";
      timer: ReturnType<typeof setTimeout>;
      deadline: number;
    }
  | {
      kind: "resume-retry";
      timer: ReturnType<typeof setTimeout>;
      deadline: number;
    };

type RealtimeConnectionLifecycle =
  | { kind: "idle" }
  | {
      kind: "connecting";
      socket: ReconnectingWebSocket;
      host: string;
      since: number;
      failedAttempts: number;
    }
  | {
      kind: "reconnecting";
      socket: ReconnectingWebSocket;
      host: string;
      since: number;
      disconnectedAt: number;
      failedAttempts: number;
    }
  | {
      kind: "open";
      socket: ReconnectingWebSocket;
      host: string;
      pingTimer: ReturnType<typeof setInterval> | null;
      probe: OpenProbeState;
    };

const KNOWN_THREAD_CHANGE_KINDS: ReadonlySet<string> = new Set(
  THREAD_CHANGE_KINDS,
);

const KNOWN_PROJECT_CHANGE_KINDS: ReadonlySet<string> = new Set(
  PROJECT_CHANGE_KINDS,
);

const KNOWN_ENVIRONMENT_CHANGE_KINDS: ReadonlySet<string> = new Set(
  ENVIRONMENT_CHANGE_KINDS,
);

const KNOWN_HOST_CHANGE_KINDS: ReadonlySet<string> = new Set(HOST_CHANGE_KINDS);

const KNOWN_SYSTEM_CHANGE_KINDS: ReadonlySet<string> = new Set(
  SYSTEM_CHANGE_KINDS,
);

const KNOWN_THREAD_EVENT_TYPES: ReadonlySet<string> = new Set(
  threadEventTypeValues,
);

function filterKnownKinds<TKind extends string>(
  raw: ArrayLike<string>,
  known: ReadonlySet<string>,
): TKind[] | null {
  if (!Array.isArray(raw)) return null;
  const filtered: TKind[] = [];

  for (let index = 0; index < raw.length; index += 1) {
    const value = raw[index];

    if (typeof value !== "string") return null;

    if (known.has(value)) filtered.push(value as TKind);
  }

  return filtered;
}

function tryFastParseChangedMessage(
  record: Record<string, unknown>,
): { success: true; data: ChangedMessage } | null {
  const entity = record.entity;
  const rawChanges = record.changes;

  if (!Array.isArray(rawChanges)) return null;

  if (entity === "thread") {
    if (record.id !== undefined && typeof record.id !== "string") return null;
    const rawMeta = record.metadata;

    if (rawMeta !== undefined) {
      if (typeof rawMeta !== "object" || rawMeta === null) return null;
      const meta = rawMeta as Record<string, unknown>;

      if (
        meta.statusChange !== undefined ||
        meta.listEntry !== undefined ||
        meta.attentionItems !== undefined ||
        meta.eventSequenceRange !== undefined
      ) {
        return null;
      }

      const timelineSequence = meta.timelineSequence;

      if (
        timelineSequence !== undefined &&
        (typeof timelineSequence !== "number" ||
          !Number.isInteger(timelineSequence) ||
          timelineSequence < 0)
      ) {
        return null;
      }

      if (
        meta.backgroundActivityChanged !== undefined &&
        typeof meta.backgroundActivityChanged !== "boolean"
      ) {
        return null;
      }

      if (
        meta.hasPendingInteraction !== undefined &&
        typeof meta.hasPendingInteraction !== "boolean"
      ) {
        return null;
      }

      if (meta.projectId !== undefined && typeof meta.projectId !== "string") {
        return null;
      }

      let eventTypes: ThreadEventType[] | undefined;

      if (meta.eventTypes !== undefined) {
        const filteredEvents = filterKnownKinds<ThreadEventType>(
          meta.eventTypes as string[],
          KNOWN_THREAD_EVENT_TYPES,
        );

        if (filteredEvents === null) return null;
        eventTypes = filteredEvents;
      }

      const changes = filterKnownKinds<ChangedMessage["changes"][number]>(
        rawChanges,
        KNOWN_THREAD_CHANGE_KINDS,
      );

      if (changes === null) return null;

      return {
        success: true,
        data: {
          type: "changed",
          entity: "thread",
          ...(record.id !== undefined ? { id: record.id } : {}),
          metadata: {
            ...(timelineSequence !== undefined ? { timelineSequence } : {}),
            ...(meta.backgroundActivityChanged !== undefined
              ? { backgroundActivityChanged: meta.backgroundActivityChanged }
              : {}),
            ...(eventTypes !== undefined ? { eventTypes } : {}),
            ...(meta.hasPendingInteraction !== undefined
              ? { hasPendingInteraction: meta.hasPendingInteraction }
              : {}),
            ...(meta.projectId !== undefined
              ? { projectId: meta.projectId }
              : {}),
          },
          changes: changes as Extract<
            ChangedMessage,
            { entity: "thread" }
          >["changes"],
        },
      };
    }

    const changes = filterKnownKinds<
      Extract<ChangedMessage, { entity: "thread" }>["changes"][number]
    >(rawChanges, KNOWN_THREAD_CHANGE_KINDS);

    if (changes === null) return null;

    return {
      success: true,
      data: {
        type: "changed",
        entity: "thread",
        ...(record.id !== undefined ? { id: record.id } : {}),
        changes,
      },
    };
  }

  if (entity === "system") {
    const changes = filterKnownKinds<
      Extract<ChangedMessage, { entity: "system" }>["changes"][number]
    >(rawChanges, KNOWN_SYSTEM_CHANGE_KINDS);

    if (changes === null) return null;

    return { success: true, data: { type: "changed", entity, changes } };
  }

  if (entity === "project" || entity === "environment" || entity === "host") {
    if (record.id !== undefined && typeof record.id !== "string") return null;

    const known =
      entity === "project"
        ? KNOWN_PROJECT_CHANGE_KINDS
        : entity === "environment"
          ? KNOWN_ENVIRONMENT_CHANGE_KINDS
          : KNOWN_HOST_CHANGE_KINDS;

    const changes = filterKnownKinds<string>(rawChanges, known);

    if (changes === null) return null;

    return {
      success: true,
      data: {
        type: "changed",
        entity,
        ...(record.id !== undefined ? { id: record.id } : {}),
        changes,
      } as ChangedMessage,
    };
  }

  return null;
}

function parseRealtimeMessage(parsed: unknown) {
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) {
    return null;
  }

  switch (parsed.type) {
    case "pong":
      return pongMessageLenientSchema.safeParse(parsed);
    case "thread-open":
      return threadOpenSignalLenientSchema.safeParse(parsed);
    case "thread-pane-action":
      return threadPaneActionSignalLenientSchema.safeParse(parsed);
    case "plugin-signal":
      return pluginSignalLenientSchema.safeParse(parsed);
    case "changed":
      return (
        tryFastParseChangedMessage(parsed as Record<string, unknown>) ??
        changedMessageLenientSchema.safeParse(parsed)
      );
    default:
      return null;
  }
}

export class WebSocketManager {
  private lifecycle: RealtimeConnectionLifecycle = { kind: "idle" };
  private subscriptions = new RealtimeTargetRetention();
  private callbacks = new Set<ChangeCallback>();
  private threadOpenCallbacks = new Set<ThreadOpenCallback>();
  private threadPaneActionCallbacks = new Set<ThreadPaneActionCallback>();
  private pluginSignalCallbacks = new Set<PluginSignalCallback>();
  private pendingOpenFileByThreadId = new Map<string, ThreadOpenFile>();
  private connectedCallbacks = new Set<ConnectedCallback>();
  private connectionStateCallbacks = new Set<ConnectionStateCallback>();
  private resumedCallbacks = new Set<ResumedCallback>();
  private hasConnected = false;
  private connectionStatus: WebSocketConnectionStatus = {
    state: "connecting",
    host: null,
    since: null,
    failedAttempts: 0,
  };
  private initialConnectStartedAt: number | null = null;
  private disconnectedAt: number | null = null;
  private readonly browserEvents: WebSocketManagerBrowserEvents;
  private unsubscribeBrowserEvents: (() => void) | null = null;
  private lastServerActivityAt = 0;
  private hiddenAt: number | null = null;
  private serverRealtimeSeq: number | null = null;
  private initialRealtimeSeqWaiters = new Set<(seq: number | null) => void>();
  private deferredForegroundMessages: Array<PluginSignal | ChangedMessage> = [];
  private deferredFlushScheduled = false;
  private readonly minReconnectionDelay =
    REALTIME_MIN_RECONNECTION_DELAY_MS +
    Math.random() * REALTIME_RECONNECTION_DELAY_JITTER_MS;

  constructor(browserEvents?: WebSocketManagerBrowserEvents) {
    this.browserEvents = browserEvents ?? createDefaultBrowserEvents();
  }

  private currentSocket(): ReconnectingWebSocket | null {
    return this.lifecycle.kind === "idle" ? null : this.lifecycle.socket;
  }

  connect(): void {
    if (this.lifecycle.kind !== "idle") return;

    const url = buildBrowserWebSocketUrl("/ws");
    const host = new URL(url).host;
    const now = Date.now();

    if (!this.hasConnected) {
      this.initialConnectStartedAt ??= now;
    }

    const socket = new ReconnectingWebSocket(url, undefined, {
      minReconnectionDelay: this.minReconnectionDelay,
      maxReconnectionDelay: 30000,
      reconnectionDelayGrowFactor: 2,
      connectionTimeout: 10000,
      maxRetries: Infinity,
    });

    this.lifecycle = this.hasConnected
      ? {
          kind: "reconnecting",
          socket,
          host,
          since: now,
          disconnectedAt: this.disconnectedAt ?? now,
          failedAttempts: 0,
        }
      : {
          kind: "connecting",
          socket,
          host,
          since: this.initialConnectStartedAt ?? now,
          failedAttempts: 0,
        };

    socket.onopen = () => {
      if (this.lifecycle.kind === "idle" || this.lifecycle.socket !== socket) {
        return;
      }

      const disconnectedAt =
        this.lifecycle.kind === "reconnecting"
          ? this.lifecycle.disconnectedAt
          : this.disconnectedAt;

      this.disconnectedAt = null;
      this.initialConnectStartedAt = null;
      this.lastServerActivityAt = Date.now();
      const reconnected = this.hasConnected;
      this.hasConnected = true;

      if (reconnected) {
        this.serverRealtimeSeq = null;
        this.resolveInitialRealtimeSeqWaiters(null);
      }

      this.lifecycle = {
        kind: "open",
        socket,
        host: this.lifecycle.host,
        pingTimer: null,
        probe: { kind: "idle" },
      };
      this.publishConnectionStatus();
      this.startPingLoop();

      for (const target of this.subscriptions.values()) {
        this.sendMessage({ type: "subscribe", target });
      }

      const event: WebSocketConnectedEvent = reconnected
        ? { reconnected, disconnectedAt: disconnectedAt ?? Date.now() }
        : { reconnected };

      for (const callback of this.connectedCallbacks) {
        callback(event);
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (
        this.lifecycle.kind === "idle" ||
        this.lifecycle.socket !== socket ||
        typeof event.data !== "string"
      ) {
        return;
      }

      this.noteServerActivity();
      this.handleIncomingMessage(event.data);
    };

    socket.onclose = () => {
      if (this.lifecycle.kind === "idle" || this.lifecycle.socket !== socket) {
        return;
      }

      this.resolveInitialRealtimeSeqWaiters(null);

      if (
        this.lifecycle.kind === "open" &&
        this.lifecycle.probe.kind !== "idle"
      ) {
        this.replaceSocket(this.lastServerActivityAt);

        return;
      }

      if (
        this.lifecycle.kind === "connecting" ||
        this.lifecycle.kind === "reconnecting"
      ) {
        this.lifecycle.failedAttempts += 1;
      }

      this.markSocketLost(Date.now());
    };

    this.installBrowserEvents();
    this.publishConnectionStatus();
  }

  reconnectNow(): void {
    const socket = this.currentSocket();

    if (!socket) {
      return;
    }

    this.replaceSocket(
      socket.readyState === WebSocket.OPEN
        ? this.lastServerActivityAt
        : Date.now(),
    );
  }

  private exitOpenState(
    state: Extract<RealtimeConnectionLifecycle, { kind: "open" }>,
  ): void {
    if (state.pingTimer !== null) {
      clearInterval(state.pingTimer);
      state.pingTimer = null;
    }

    if (state.probe.kind !== "idle") {
      clearTimeout(state.probe.timer);
      state.probe = { kind: "idle" };
    }
  }

  private replaceSocket(disconnectedAt: number): void {
    if (this.lifecycle.kind === "idle") {
      return;
    }

    this.resolveInitialRealtimeSeqWaiters(null);
    const socket = this.lifecycle.socket;

    if (this.lifecycle.kind === "open") {
      this.exitOpenState(this.lifecycle);
      this.disconnectedAt ??= disconnectedAt;
    }

    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close();
    this.lifecycle = { kind: "idle" };
    this.connect();
  }

  private installBrowserEvents(): void {
    if (this.unsubscribeBrowserEvents) {
      return;
    }

    if (!this.browserEvents.isDocumentVisible()) {
      this.hiddenAt ??= Date.now();
    }

    const unsubscribeVisibility = this.browserEvents.subscribeToVisibility(
      () => {
        this.handleVisibilityChange();
      },
    );

    const unsubscribeOnline = this.browserEvents.subscribeToOnline(() => {
      this.handleOnline();
    });

    this.unsubscribeBrowserEvents = () => {
      unsubscribeVisibility();
      unsubscribeOnline();
    };
  }

  private handleVisibilityChange(): void {
    if (!this.browserEvents.isDocumentVisible()) {
      this.hiddenAt ??= Date.now();
      this.stopPingLoop();

      return;
    }

    const hiddenAt = this.hiddenAt;
    this.hiddenAt = null;

    if (
      hiddenAt !== null &&
      Date.now() - hiddenAt >= REALTIME_RESUME_HIDDEN_THRESHOLD_MS
    ) {
      this.notifyResumed();
    }

    this.probeOrReconnect();
    this.startPingLoop();
  }

  private handleOnline(): void {
    if (!this.browserEvents.isDocumentVisible()) {
      return;
    }

    this.notifyResumed();
    this.probeOrReconnect();
  }

  private notifyResumed(): void {
    if (this.lifecycle.kind === "idle") {
      return;
    }

    for (const callback of this.resumedCallbacks) {
      callback();
    }
  }

  private probeOrReconnect(): void {
    const socket = this.currentSocket();

    if (!socket || !this.browserEvents.isDocumentVisible()) {
      return;
    }

    switch (socket.readyState) {
      case WebSocket.OPEN:
        if (
          this.lifecycle.kind === "open" &&
          (this.lifecycle.probe.kind === "resume-first" ||
            this.lifecycle.probe.kind === "resume-retry")
        ) {
          return;
        }

        this.sendPing({
          ignoreRecentActivity: true,
          timeoutMs: REALTIME_RESUME_PONG_TIMEOUT_MS,
          mode: "resume",
        });

        return;
      case WebSocket.CONNECTING:
        return;
      default:
        this.reconnectNow();
    }
  }

  private startPingLoop(): void {
    if (
      this.lifecycle.kind !== "open" ||
      this.lifecycle.pingTimer !== null ||
      !this.browserEvents.isDocumentVisible()
    ) {
      return;
    }

    if (this.lifecycle.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const openState = this.lifecycle;

    openState.pingTimer = setInterval(() => {
      this.sendPing({
        ignoreRecentActivity: false,
        timeoutMs: REALTIME_PONG_TIMEOUT_MS,
        mode: "periodic",
      });
    }, REALTIME_PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.lifecycle.kind !== "open") {
      return;
    }

    this.exitOpenState(this.lifecycle);
  }

  private sendPing({
    ignoreRecentActivity,
    timeoutMs,
    mode,
  }: {
    ignoreRecentActivity: boolean;
    timeoutMs: number;
    mode: "periodic" | "resume";
  }): void {
    if (
      this.lifecycle.kind !== "open" ||
      this.lifecycle.socket.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const openState = this.lifecycle;

    if (
      mode === "periodic" &&
      (openState.probe.kind === "resume-first" ||
        openState.probe.kind === "resume-retry")
    ) {
      return;
    }

    const now = Date.now();

    if (
      !ignoreRecentActivity &&
      now - this.lastServerActivityAt < REALTIME_PONG_TIMEOUT_MS
    ) {
      return;
    }

    this.sendMessage({ type: "ping" });
    const deadline = now + timeoutMs;

    if (openState.probe.kind !== "idle") {
      if (openState.probe.deadline <= deadline) {
        return;
      }

      clearTimeout(openState.probe.timer);
      openState.probe = { kind: "idle" };
    }

    const armPongTimer = (
      kind: Exclude<OpenProbeState["kind"], "idle">,
      waitMs: number,
    ) => {
      if (openState.probe.kind !== "idle") {
        clearTimeout(openState.probe.timer);
      }

      const timer = setTimeout(() => {
        if (this.lifecycle !== openState) {
          return;
        }

        if (openState.probe.kind === "resume-first") {
          this.sendMessage({ type: "ping" });
          armPongTimer("resume-retry", REALTIME_RESUME_RETRY_PONG_TIMEOUT_MS);

          return;
        }

        openState.probe = { kind: "idle" };
        this.reconnectNow();
      }, waitMs);

      openState.probe = {
        kind,
        deadline: Date.now() + waitMs,
        timer,
      };
    };

    armPongTimer(mode === "resume" ? "resume-first" : "periodic", timeoutMs);
  }

  private clearPongTimer(): void {
    if (
      this.lifecycle.kind === "open" &&
      this.lifecycle.probe.kind !== "idle"
    ) {
      clearTimeout(this.lifecycle.probe.timer);
      this.lifecycle.probe = { kind: "idle" };
    }
  }

  private noteServerActivity(): void {
    this.lastServerActivityAt = Date.now();
  }

  private markSocketLost(at: number): void {
    this.stopPingLoop();

    if (this.lifecycle.kind === "open") {
      const now = Date.now();
      this.disconnectedAt ??= at;

      this.lifecycle = {
        kind: "reconnecting",
        socket: this.lifecycle.socket,
        host: this.lifecycle.host,
        disconnectedAt: this.disconnectedAt,
        since: now,
        failedAttempts: 0,
      };
    }

    this.publishConnectionStatus();
  }

  handleIncomingMessage(data: string): void {
    let parsed: unknown;

    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }

    const result = parseRealtimeMessage(parsed);

    if (result === null) {
      console.error("Ignored invalid realtime message", parsed);

      return;
    }

    if (!result.success) {
      console.error("Ignored invalid realtime message", result.error);

      return;
    }

    const message = result.data;

    switch (message.type) {
      case "pong": {
        this.clearPongTimer();

        if (typeof parsed === "object" && parsed !== null) {
          const seq: unknown = Reflect.get(parsed, "realtimeSeq");

          if (typeof seq === "number" && Number.isFinite(seq)) {
            this.serverRealtimeSeq = seq;
            this.resolveInitialRealtimeSeqWaiters(seq);
          }
        }

        return;
      }

      case "thread-open":
        if (message.file !== null) {
          this.pendingOpenFileByThreadId.set(message.threadId, message.file);
        }

        for (const cb of this.threadOpenCallbacks) {
          cb(message);
        }

        return;
      case "thread-pane-action":
        for (const cb of this.threadPaneActionCallbacks) {
          cb(message);
        }

        return;
      case "plugin-signal":
        if (isForegroundThreadOpenBusy()) {
          this.deferForegroundMessage(message);

          return;
        }

        for (const cb of this.pluginSignalCallbacks) {
          cb(message);
        }

        return;
      case "changed":
        if (this.initialRealtimeSeqWaiters.size > 0) {
          this.resolveInitialRealtimeSeqWaiters(null);
        }

        if (
          isForegroundThreadOpenBusy() &&
          this.shouldDeferChangedMessage(message)
        ) {
          this.deferForegroundMessage(message);

          return;
        }

        for (const cb of this.callbacks) {
          cb(message);
        }
    }
  }

  private shouldDeferChangedMessage(message: ChangedMessage): boolean {
    if (message.entity !== "thread") return true;

    if (message.id === undefined) return true;

    if (message.changes.includes("thread-deleted")) return false;

    return !isForegroundThreadOpenTarget(message.id);
  }

  private deferForegroundMessage(message: PluginSignal | ChangedMessage): void {
    if (
      this.deferredForegroundMessages.length >= MAX_DEFERRED_FOREGROUND_MESSAGES
    ) {
      this.flushDeferredForegroundMessages();
    }

    this.deferredForegroundMessages.push(message);

    if (this.deferredFlushScheduled) return;
    this.deferredFlushScheduled = true;
    void whenForegroundThreadIdle().then(() => {
      this.flushDeferredForegroundMessages();
    });
  }

  private flushDeferredForegroundMessages(): void {
    this.deferredFlushScheduled = false;

    if (this.deferredForegroundMessages.length === 0) return;
    const queued = this.deferredForegroundMessages;
    this.deferredForegroundMessages = [];

    for (const message of queued) {
      if (message.type === "plugin-signal") {
        for (const cb of this.pluginSignalCallbacks) {
          cb(message);
        }
      } else {
        for (const cb of this.callbacks) {
          cb(message);
        }
      }
    }
  }

  private resolveInitialRealtimeSeqWaiters(seq: number | null): void {
    if (this.initialRealtimeSeqWaiters.size === 0) return;

    const waiters = [...this.initialRealtimeSeqWaiters];
    this.initialRealtimeSeqWaiters.clear();

    for (const resolve of waiters) resolve(seq);
  }

  waitForInitialRealtimeSeq(timeoutMs = 250): Promise<number | null> {
    if (this.serverRealtimeSeq !== null) {
      return Promise.resolve(this.serverRealtimeSeq);
    }

    const socket = this.currentSocket();

    if (socket === null || socket.readyState === WebSocket.CLOSED) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (seq: number | null) => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }

        this.initialRealtimeSeqWaiters.delete(finish);
        resolve(seq);
      };

      this.initialRealtimeSeqWaiters.add(finish);
      timer = setTimeout(() => finish(this.serverRealtimeSeq), timeoutMs);
    });
  }

  disconnect(): void {
    this.stopPingLoop();
    this.serverRealtimeSeq = null;
    this.deferredForegroundMessages = [];
    this.deferredFlushScheduled = false;
    this.resolveInitialRealtimeSeqWaiters(null);

    if (this.hasConnected && this.disconnectedAt === null) {
      this.disconnectedAt = Date.now();
    }

    if (this.unsubscribeBrowserEvents) {
      this.unsubscribeBrowserEvents();
      this.unsubscribeBrowserEvents = null;
    }

    this.hiddenAt = null;
    const socket = this.currentSocket();
    this.lifecycle = { kind: "idle" };

    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }

    this.publishConnectionStatus();
  }

  subscribe(target: RealtimeSubscriptionTarget): void {
    if (!this.subscriptions.retain(target)) return;

    const socket = this.currentSocket();

    if (socket?.readyState === WebSocket.OPEN) {
      this.sendMessage({ type: "subscribe", target });
    }
  }

  unsubscribe(target: RealtimeSubscriptionTarget): void {
    if (!this.subscriptions.release(target)) return;

    const socket = this.currentSocket();

    if (socket?.readyState === WebSocket.OPEN) {
      this.sendMessage({ type: "unsubscribe", target });
    }
  }

  onChanged(callback: ChangeCallback): () => void {
    this.callbacks.add(callback);

    return () => {
      this.callbacks.delete(callback);
    };
  }

  onThreadOpen(callback: ThreadOpenCallback): () => void {
    this.threadOpenCallbacks.add(callback);

    return () => {
      this.threadOpenCallbacks.delete(callback);
    };
  }

  onThreadPaneAction(callback: ThreadPaneActionCallback): () => void {
    this.threadPaneActionCallbacks.add(callback);

    return () => {
      this.threadPaneActionCallbacks.delete(callback);
    };
  }

  onPluginSignal(callback: PluginSignalCallback): () => void {
    this.pluginSignalCallbacks.add(callback);

    return () => {
      this.pluginSignalCallbacks.delete(callback);
    };
  }

  consumePendingOpenFile(threadId: string): ThreadOpenFile | null {
    const pending = this.pendingOpenFileByThreadId.get(threadId);

    if (!pending) {
      return null;
    }

    this.pendingOpenFileByThreadId.delete(threadId);

    return pending;
  }

  onConnected(callback: ConnectedCallback): () => void {
    this.connectedCallbacks.add(callback);

    return () => {
      this.connectedCallbacks.delete(callback);
    };
  }

  onResumed(callback: ResumedCallback): () => void {
    this.resumedCallbacks.add(callback);

    return () => {
      this.resumedCallbacks.delete(callback);
    };
  }

  onConnectionStateChange(callback: ConnectionStateCallback): () => void {
    this.connectionStateCallbacks.add(callback);

    return () => {
      this.connectionStateCallbacks.delete(callback);
    };
  }

  getConnectionState(): WebSocketConnectionState {
    return this.connectionStatus.state;
  }

  getConnectionStatus(): WebSocketConnectionStatus {
    return this.connectionStatus;
  }

  private sendMessage(msg: ClientMessage): void {
    const socket = this.currentSocket();

    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
    }
  }

  private publishConnectionStatus(): void {
    let state: WebSocketConnectionState;
    let host: string | null;
    let since: number | null;
    let failedAttempts: number;

    switch (this.lifecycle.kind) {
      case "idle":
        state = this.hasConnected ? "reconnecting" : "connecting";
        host = this.connectionStatus.host;
        since = this.initialConnectStartedAt;
        failedAttempts = 0;
        break;
      case "connecting":
        state = "connecting";
        host = this.lifecycle.host;
        since = this.lifecycle.since;
        failedAttempts = this.lifecycle.failedAttempts;
        break;
      case "reconnecting":
        state = "reconnecting";
        host = this.lifecycle.host;
        since = this.lifecycle.since;
        failedAttempts = this.lifecycle.failedAttempts;
        break;
      case "open":
        state = "connected";
        host = this.lifecycle.host;
        since = null;
        failedAttempts = 0;
        break;
      default:
        return assertNever(this.lifecycle);
    }

    const current = this.connectionStatus;

    if (
      current.state === state &&
      current.host === host &&
      current.since === since &&
      current.failedAttempts === failedAttempts
    ) {
      return;
    }

    this.connectionStatus = {
      state,
      host,
      since,
      failedAttempts,
    };

    for (const callback of this.connectionStateCallbacks) {
      callback();
    }
  }
}

function createOrReuse(): WebSocketManager {
  if (import.meta.hot?.data) {
    const existing = import.meta.hot.data.wsManager as
      | WebSocketManager
      | undefined;

    if (existing) return existing;
    const instance = new WebSocketManager();
    import.meta.hot.data.wsManager = instance;

    return instance;
  }

  return new WebSocketManager();
}

export const wsManager = createOrReuse();

import type { ChangedMessage, RealtimeSubscriptionTarget } from "@omnyo/domain";
import type {
  OmnyoRealtime,
  OmnyoRealtimeCallback,
  OmnyoRealtimeConnectionEvent,
  OmnyoRealtimeEventMap,
  OmnyoRealtimeEventName,
  OmnyoRealtimeSubscribeArgs,
  OmnyoRealtimeSubscribeArgsUnion,
  OmnyoRealtimeUnsubscribe,
  SystemRealtimeEvent,
} from "@omnyo/sdk/browser";
import type { WebSocketConnectedEvent, WebSocketConnectionStatus } from "./ws";

export interface RealtimeBridgeManager {
  subscribe(target: RealtimeSubscriptionTarget): void;
  unsubscribe(target: RealtimeSubscriptionTarget): void;
  onChanged(callback: (message: ChangedMessage) => void): () => void;
  onConnected(callback: (event: WebSocketConnectedEvent) => void): () => void;
  onConnectionStateChange(callback: () => void): () => void;
  getConnectionStatus(): WebSocketConnectionStatus;
}

type IdScopedChangedEventName =
  | "thread:changed"
  | "project:changed"
  | "environment:changed"
  | "host:changed";

type UnscopedChangedEventName = "system:changed" | "system:config-changed";

interface IdScopedChangedListenerRecord<
  TEventName extends IdScopedChangedEventName,
> {
  active: boolean;
  callback: OmnyoRealtimeCallback<TEventName>;
  event: TEventName;
  selectorId?: string;
  target: RealtimeSubscriptionTarget;
}

interface UnscopedChangedListenerRecord<
  TEventName extends UnscopedChangedEventName,
> {
  active: boolean;
  callback: OmnyoRealtimeCallback<TEventName>;
  event: TEventName;
  target: RealtimeSubscriptionTarget;
}

type ChangedListenerRecord =
  | {
      [
        TEventName in IdScopedChangedEventName
      ]: IdScopedChangedListenerRecord<TEventName>;
    }[IdScopedChangedEventName]
  | {
      [
        TEventName in UnscopedChangedEventName
      ]: UnscopedChangedListenerRecord<TEventName>;
    }[UnscopedChangedEventName];

interface ConnectionListenerRecord {
  active: boolean;
  callback: OmnyoRealtimeCallback<"realtime:connection">;
  event: "realtime:connection";
}

type RealtimeListenerRecord = ChangedListenerRecord | ConnectionListenerRecord;

function threadRealtimeTarget(
  threadId: string | undefined,
): RealtimeSubscriptionTarget {
  return threadId
    ? { kind: "thread-detail", threadId }
    : { kind: "thread-list" };
}

function projectRealtimeTarget(
  projectId: string | undefined,
): RealtimeSubscriptionTarget {
  return projectId
    ? { kind: "project-detail", projectId }
    : { kind: "project-list" };
}

function environmentRealtimeTarget(
  environmentId: string | undefined,
): RealtimeSubscriptionTarget {
  return environmentId
    ? { kind: "environment-detail", environmentId }
    : { kind: "environment-list" };
}

function hostRealtimeTarget(
  hostId: string | undefined,
): RealtimeSubscriptionTarget {
  return hostId ? { kind: "host-detail", hostId } : { kind: "host-list" };
}

function optionalTargetIdMatches(
  messageId: string | undefined,
  selectorId: string | undefined,
): boolean {
  return selectorId === undefined || messageId === selectorId;
}

function isTargetedListener(
  listener: RealtimeListenerRecord,
): listener is ChangedListenerRecord {
  return listener.event !== "realtime:connection";
}

function isIdScopedChangedListenerFor<
  TEventName extends IdScopedChangedEventName,
>(
  listener: RealtimeListenerRecord | IdScopedChangedListenerRecord<TEventName>,
  event: TEventName,
): listener is IdScopedChangedListenerRecord<TEventName> {
  return listener.event === event;
}

function callListener<TEventName extends OmnyoRealtimeEventName>(
  callback: OmnyoRealtimeCallback<TEventName>,
  event: OmnyoRealtimeEventMap[TEventName],
): void {
  try {
    callback(event);
  } catch (error) {
    console.error("Omnyo realtime listener failed", error);
  }
}

function sameConnectionEvent(
  left: OmnyoRealtimeConnectionEvent | null,
  right: OmnyoRealtimeConnectionEvent,
): boolean {
  return (
    left !== null &&
    left.state === right.state &&
    left.reconnected === right.reconnected &&
    left.reconnectDelayMs === right.reconnectDelayMs
  );
}

/**
 * Route SDK realtime subscriptions through the app's existing WebSocketManager
 * so browser plugins share one `/ws` socket instead of opening a duplicate.
 */
export function createWsManagerRealtimeAdapter(
  manager: RealtimeBridgeManager,
): OmnyoRealtime {
  const listeners = new Set<RealtimeListenerRecord>();
  let lastConnectionEvent: OmnyoRealtimeConnectionEvent | null = null;
  let detachManager: (() => void) | null = null;

  const emitConnection = (event: OmnyoRealtimeConnectionEvent): void => {
    lastConnectionEvent = event;

    for (const listener of [...listeners]) {
      if (listener.event !== "realtime:connection" || !listener.active) {
        continue;
      }

      callListener(listener.callback, event);
    }
  };

  const dispatchIdScopedChanged = <TEventName extends IdScopedChangedEventName>(
    event: TEventName,
    message: OmnyoRealtimeEventMap[TEventName],
  ): void => {
    for (const listener of [...listeners]) {
      if (
        !isIdScopedChangedListenerFor(listener, event) ||
        !listener.active ||
        !optionalTargetIdMatches(message.id, listener.selectorId)
      ) {
        continue;
      }

      callListener(listener.callback, message);
    }
  };

  const dispatchSystemChanged = (message: SystemRealtimeEvent): void => {
    for (const listener of [...listeners]) {
      if (!listener.active) {
        continue;
      }

      if (listener.event === "system:changed") {
        callListener(listener.callback, message);
      }

      if (
        listener.event === "system:config-changed" &&
        message.changes.includes("config-changed")
      ) {
        callListener(listener.callback, message);
      }
    }
  };

  const handleChanged = (message: ChangedMessage): void => {
    switch (message.entity) {
      case "thread":
        dispatchIdScopedChanged("thread:changed", message);
        break;
      case "project":
        dispatchIdScopedChanged("project:changed", message);
        break;
      case "environment":
        dispatchIdScopedChanged("environment:changed", message);
        break;
      case "host":
        dispatchIdScopedChanged("host:changed", message);
        break;
      case "system":
        dispatchSystemChanged(message);
        break;
    }
  };

  const handleConnected = (event: WebSocketConnectedEvent): void => {
    emitConnection({
      state: "connected",
      reconnected: event.reconnected,
      reconnectDelayMs: null,
    });
  };

  const handleConnectionStateChange = (): void => {
    const status = manager.getConnectionStatus();

    const nextEvent: OmnyoRealtimeConnectionEvent =
      status.state === "connected"
        ? { state: "connected", reconnected: false, reconnectDelayMs: null }
        : { state: "connecting", reconnected: false, reconnectDelayMs: null };

    if (
      status.state === "connected" &&
      lastConnectionEvent?.state === "connected"
    ) {
      return;
    }

    if (sameConnectionEvent(lastConnectionEvent, nextEvent)) {
      return;
    }

    emitConnection(nextEvent);
  };

  const ensureAttached = (): void => {
    if (detachManager !== null) {
      return;
    }

    const stopChanged = manager.onChanged(handleChanged);
    const stopConnected = manager.onConnected(handleConnected);

    const stopState = manager.onConnectionStateChange(
      handleConnectionStateChange,
    );

    const status = manager.getConnectionStatus();

    lastConnectionEvent =
      status.state === "connected"
        ? { state: "connected", reconnected: false, reconnectDelayMs: null }
        : { state: "connecting", reconnected: false, reconnectDelayMs: null };

    detachManager = () => {
      stopChanged();
      stopConnected();
      stopState();
    };
  };

  const maybeDetach = (): void => {
    if (listeners.size > 0 || detachManager === null) {
      return;
    }

    const detach = detachManager;
    detachManager = null;
    detach();
  };

  const removeListener = (listener: RealtimeListenerRecord): void => {
    if (!listener.active) {
      return;
    }

    listener.active = false;
    listeners.delete(listener);

    if (isTargetedListener(listener)) {
      manager.unsubscribe(listener.target);
    }

    maybeDetach();
  };

  const activateListener = (
    listener: RealtimeListenerRecord,
  ): OmnyoRealtimeUnsubscribe => {
    ensureAttached();
    listeners.add(listener);

    if (isTargetedListener(listener)) {
      manager.subscribe(listener.target);
    }

    return () => removeListener(listener);
  };

  const addConnectionListener = (
    listener: ConnectionListenerRecord,
  ): OmnyoRealtimeUnsubscribe => {
    const unsubscribe = activateListener(listener);
    const snapshot = lastConnectionEvent;

    if (snapshot !== null) {
      queueMicrotask(() => {
        if (listener.active && lastConnectionEvent === snapshot) {
          callListener(listener.callback, snapshot);
        }
      });
    }

    return unsubscribe;
  };

  const addListener = (
    args: OmnyoRealtimeSubscribeArgsUnion,
  ): OmnyoRealtimeUnsubscribe => {
    switch (args.event) {
      case "thread:changed":
        return activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.threadId,
          target: threadRealtimeTarget(args.threadId),
        });
      case "project:changed":
        return activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.projectId,
          target: projectRealtimeTarget(args.projectId),
        });
      case "environment:changed":
        return activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.environmentId,
          target: environmentRealtimeTarget(args.environmentId),
        });
      case "host:changed":
        return activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.hostId,
          target: hostRealtimeTarget(args.hostId),
        });
      case "system:changed":
        return activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          target: { kind: "system" },
        });
      case "system:config-changed":
        return activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          target: { kind: "system" },
        });
      case "realtime:connection":
        return addConnectionListener({
          active: true,
          callback: args.callback,
          event: args.event,
        });
    }
  };

  return {
    subscribe<TEventName extends OmnyoRealtimeEventName>(
      args: OmnyoRealtimeSubscribeArgs<TEventName>,
    ): OmnyoRealtimeUnsubscribe {
      return addListener(args);
    },
  };
}

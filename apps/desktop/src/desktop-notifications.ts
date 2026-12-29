import { createNodeOmnyoSdk } from "@omnyo/sdk";
import { z } from "zod";
import { createDesktopRealtimeSocketFactory } from "./desktop-realtime-socket.js";

const notificationKindSchema = z.enum([
  "pending-interaction",
  "thread-error",
  "turn-finished",
]);

export type NotificationKind = z.infer<typeof notificationKindSchema>;

const notificationSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string(),
  body: z.string(),
  threadId: z.string().nullable(),
  kind: notificationKindSchema.nullable().optional(),
  sound: z
    .string()
    .regex(/^[a-z0-9-]{1,64}\.wav$/u)
    .nullable()
    .optional(),
  channels: z.array(z.enum(["web", "desktop"])),
});

const pendingSchema = z.object({
  ok: z.literal(true),
  result: z.object({ messages: z.array(notificationSchema) }),
});

const acknowledgmentSchema = z.object({
  ok: z.literal(true),
  result: z.object({
    ok: z.literal(true),
    acceptedTargetCount: z.number().int().positive(),
  }),
});

const notificationSignalSchema = z.object({
  type: z.literal("plugin-signal"),
  pluginId: z.literal("push-notifications"),
  channel: z.enum(["notification", "omnyo-notification-v1"]),
});

const notificationDismissSignalSchema = z.object({
  type: z.literal("plugin-signal"),
  pluginId: z.literal("push-notifications"),
  channel: z.literal("omnyo-notification-dismiss-v1"),
  payload: z.object({
    threadId: z.string().min(1),
    kinds: z.array(notificationKindSchema).optional(),
  }),
});

const staleResponseSchema = z.object({
  ok: z.literal(true),
  result: z.object({
    stale: z.array(
      z.object({
        threadId: z.string().min(1),
        kind: notificationKindSchema.nullable().optional(),
      }),
    ),
  }),
});

const staleUnsupportedRpcErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.literal("unknown_method"),
  }),
});

const presenceAcknowledgmentSchema = z.object({
  ok: z.literal(true),
  result: z.object({ ok: z.literal(true) }),
});

const threadReadSchema = z.object({
  type: z.literal("changed"),
  entity: z.literal("thread"),
  id: z.string().min(1),
  changes: z.array(z.string()),
  metadata: z.object({
    listEntry: z.object({ lastReadAt: z.number() }),
  }),
});

const threadDeletedSchema = z.object({
  type: z.literal("changed"),
  entity: z.literal("thread"),
  id: z.string().min(1),
  changes: z
    .array(z.string())
    .refine((changes) => changes.includes("thread-deleted")),
});

const CHECK_STALE_BATCH_SIZE = 200;

class DesktopNotificationsUnavailableError extends Error {}

class DesktopPresenceUnsupportedError extends Error {}

class DesktopStaleUnsupportedError extends Error {}

type NotificationMessage = z.infer<typeof notificationSchema>;

export interface DesktopPresence {
  idleSeconds: number;
  locked: boolean;
}

interface NativeNotification {
  once(
    event: "show" | "click" | "close" | "failed",
    callback: () => void,
  ): unknown;
  show(): void;
  close(): void;
}

export interface DeliveredDesktopNotification {
  id: string;
  threadId: string;
  kind: NotificationKind | null;
}

interface DesktopNotificationOptions {
  isSupported(): boolean;
  foregroundWindowId(): number | null;
  createNotification(message: NotificationMessage): NativeNotification;
  openThread(threadId: string | null): void;
  removeThreadNotifications(threadId: string): void;
  removeNotificationIds?(ids: readonly string[]): void;
  listDeliveredNotifications?(): Promise<
    readonly DeliveredDesktopNotification[]
  >;
  onError(error: unknown): void;
}

export function macNotificationAudio(sound: string | null | undefined) {
  if (sound === null) return { silent: true };

  return sound === undefined ? {} : { sound };
}

const DESKTOP_GROUP_ID_PREFIX = "omnyo-thread:";

const DESKTOP_NOTIFICATION_ID_PREFIX = "omnyo-notice:";

export function desktopNotificationGroupId(threadId: string): string {
  return `${DESKTOP_GROUP_ID_PREFIX}${threadId}`;
}

export function parseDesktopNotificationGroupThreadId(
  groupId: string | null | undefined,
): string | null {
  if (!groupId || !groupId.startsWith(DESKTOP_GROUP_ID_PREFIX)) return null;
  const threadId = groupId.slice(DESKTOP_GROUP_ID_PREFIX.length);

  return threadId.length > 0 ? threadId : null;
}

export function desktopNotificationId(
  id: string,
  kind: NotificationKind | null | undefined,
): string {
  return kind ? `${DESKTOP_NOTIFICATION_ID_PREFIX}${kind}:${id}` : id;
}

export function parseDesktopNotificationKind(
  id: string | null | undefined,
): NotificationKind | null {
  if (!id || !id.startsWith(DESKTOP_NOTIFICATION_ID_PREFIX)) return null;
  const rest = id.slice(DESKTOP_NOTIFICATION_ID_PREFIX.length);
  const separator = rest.indexOf(":");

  if (separator <= 0) return null;
  const parsed = notificationKindSchema.safeParse(rest.slice(0, separator));

  return parsed.success ? parsed.data : null;
}

interface ShownDesktopNotification {
  notification: NativeNotification;
  id: string;
  kind: NotificationKind | null;
}

export function createDesktopNotificationDelivery(
  args: DesktopNotificationOptions,
) {
  const recent = new Map<string, "foreground" | "native">();
  const accepted = new Set<string>();
  const pending = new Map<string, Promise<boolean>>();
  const active = new Map<NativeNotification, () => void>();
  const shownByThread = new Map<string, Set<ShownDesktopNotification>>();
  let stopped = false;

  function remember(id: string, owner: "foreground" | "native"): void {
    recent.set(id, owner);

    if (recent.size > 100) recent.delete(recent.keys().next().value!);
  }

  function presentation(
    windowId: number,
    id?: string,
  ): "foreground" | "background" | "skip" {
    if (stopped) return "skip";
    const focused = args.foregroundWindowId();

    if (
      id !== undefined &&
      (pending.has(id) || accepted.has(id) || recent.get(id) === "native")
    )
      return "skip";

    if (focused === null) return "background";

    if (focused !== windowId) return "skip";

    if (id !== undefined) remember(id, "foreground");

    return "foreground";
  }

  function release(
    notification: NativeNotification,
    threadId: string | null,
  ): void {
    active.delete(notification);

    if (threadId === null) return;
    const shown = shownByThread.get(threadId);

    if (!shown) return;

    for (const entry of shown) {
      if (entry.notification === notification) {
        shown.delete(entry);
        break;
      }
    }

    if (shown.size === 0) shownByThread.delete(threadId);
  }

  function deliver(
    payload: unknown,
    legacyWindowId?: number,
  ): Promise<boolean> {
    const parsed = notificationSchema.safeParse(payload);

    if (!parsed.success || stopped || !args.isSupported())
      return Promise.resolve(false);
    const message = parsed.data;

    if (!message.channels.includes("desktop")) return Promise.resolve(false);

    if (accepted.has(message.id)) return Promise.resolve(true);
    const existing = pending.get(message.id);

    if (existing) return existing;

    const focused = args.foregroundWindowId();

    if (
      (focused !== null && focused !== legacyWindowId) ||
      recent.has(message.id)
    )
      return Promise.resolve(false);

    const result = new Promise<boolean>((resolve) => {
      let notification: NativeNotification;

      try {
        notification = args.createNotification(message);
      } catch (error) {
        args.onError(error);
        resolve(false);

        return;
      }

      let settled = false;

      const finish = (shown: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (shown) {
          accepted.add(message.id);
          remember(message.id, "native");
        }

        resolve(shown);
      };

      const timer = setTimeout(() => {
        args.onError(new Error("System notification display timed out"));
        finish(false);
        notification.close();
        release(notification, message.threadId);
      }, 10_000);

      active.set(notification, () => finish(false));
      notification.once("show", () => {
        finish(true);

        if (message.threadId === null || !active.has(notification)) return;
        const shown = shownByThread.get(message.threadId) ?? new Set();
        shown.add({
          notification,
          id: desktopNotificationId(message.id, message.kind),
          kind: message.kind ?? null,
        });
        shownByThread.set(message.threadId, shown);
      });
      notification.once("click", () => {
        args.openThread(message.threadId);
        notification.close();
        release(notification, message.threadId);
      });
      notification.once("close", () => {
        finish(false);
        release(notification, message.threadId);
      });
      notification.once("failed", () => {
        args.onError(new Error("The system refused the notification"));
        finish(false);
        release(notification, message.threadId);
      });

      try {
        notification.show();
      } catch (error) {
        args.onError(error);
        finish(false);
        release(notification, message.threadId);
      }
    }).finally(() => pending.delete(message.id));

    pending.set(message.id, result);

    return result;
  }

  return {
    deliver,
    presentation,
    acceptedIds: () => [...accepted],
    acknowledge: (id: string) => accepted.delete(id),
    listShown(): DeliveredDesktopNotification[] {
      const items: DeliveredDesktopNotification[] = [];

      for (const [threadId, entries] of shownByThread) {
        for (const entry of entries) {
          items.push({ id: entry.id, threadId, kind: entry.kind });
        }
      }

      return items;
    },
    withdrawThread(
      threadId: string,
      kinds?: readonly NotificationKind[],
    ): void {
      if (stopped) return;

      if (kinds === undefined) {
        const shown = [...(shownByThread.get(threadId) ?? [])];
        shownByThread.delete(threadId);

        for (const entry of shown) {
          entry.notification.close();
          active.delete(entry.notification);
        }

        args.removeThreadNotifications(threadId);

        return;
      }

      const shown = shownByThread.get(threadId);
      const removedIds: string[] = [];
      const removedSet = new Set<string>();

      if (shown) {
        for (const entry of [...shown]) {
          if (entry.kind !== null && !kinds.includes(entry.kind)) continue;
          entry.notification.close();
          active.delete(entry.notification);
          shown.delete(entry);
          removedIds.push(entry.id);
          removedSet.add(entry.id);
        }

        if (shown.size === 0) shownByThread.delete(threadId);
      }

      if (removedIds.length > 0) {
        args.removeNotificationIds?.(removedIds);
      }

      if (args.listDeliveredNotifications && args.removeNotificationIds) {
        const removeIds = args.removeNotificationIds;
        void args
          .listDeliveredNotifications()
          .then((delivered) => {
            if (stopped) return;

            const extraIds = delivered
              .filter(
                (item) =>
                  item.threadId === threadId &&
                  !removedSet.has(item.id) &&
                  (item.kind === null || kinds.includes(item.kind)),
              )
              .map((item) => item.id);

            if (extraIds.length > 0) removeIds(extraIds);
          })
          .catch((error: unknown) => {
            if (!stopped) args.onError(error);
          });
      }
    },
    stop(): void {
      stopped = true;

      for (const [notification, finish] of active) {
        finish();
        notification.close();
      }

      active.clear();
      shownByThread.clear();
    },
  };
}

export function startDesktopNotifications(
  args: DesktopNotificationOptions & {
    serverUrl: string;
    clientId: string;
    fetchImpl: typeof fetch;
    getCookie(): Promise<string>;
    getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
    readPresence(): DesktopPresence;
    onSystemConfigChanged?: () => void;
  },
) {
  const delivery = createDesktopNotificationDelivery(args);

  const legacyRequests = new Map<string, number>();
  let stopped = false;
  let refreshing: Promise<Set<string>> | null = null;
  let refreshRequested = false;
  let reconciling: Promise<void> | null = null;
  let reconcileRequested = false;
  let presenceSupported = true;
  let presenceFailing = false;
  let staleSupported = true;
  let staleFailing = false;

  async function rpc(method: string, input: object): Promise<unknown> {
    const response = await args.fetchImpl(
      new URL(
        `/api/v1/plugins/push-notifications/rpc/${method}`,
        args.serverUrl,
      ).href,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (method === "presence.report" && response.status === 404)
      throw new DesktopPresenceUnsupportedError(
        "The server does not accept presence reports",
      );

    if (method === "notifications.stale" && response.status === 404)
      throw new DesktopStaleUnsupportedError(
        "The server does not support notification staleness checks",
      );

    if (
      method === "notifications.pending" &&
      (response.status === 404 || response.status === 503)
    )
      throw new DesktopNotificationsUnavailableError(
        "Desktop notifications are unavailable",
      );

    if (!response.ok) {
      if (method === "notifications.stale") {
        let body: unknown = null;

        try {
          body = await response.json();
        } catch {}

        if (staleUnsupportedRpcErrorSchema.safeParse(body).success) {
          throw new DesktopStaleUnsupportedError(
            "The server does not support notification staleness checks",
          );
        }
      }

      throw new Error(
        `Desktop notification ${method} failed (${response.status})`,
      );
    }

    return response.json();
  }

  function refresh(): Promise<Set<string>> {
    if (stopped) return Promise.resolve(new Set());
    refreshRequested = true;

    if (refreshing) return refreshing;
    refreshing = (async () => {
      const acknowledged = new Set<string>();

      while (refreshRequested && !stopped) {
        refreshRequested = false;

        const { result } = pendingSchema.parse(
          await rpc("notifications.pending", { channel: "desktop" }),
        );

        for (const message of result.messages) {
          if (stopped) return acknowledged;
          await delivery.deliver(message, legacyRequests.get(message.id));
        }

        for (const id of delivery.acceptedIds()) {
          if (stopped) return acknowledged;
          acknowledgmentSchema.parse(
            await rpc("notifications.ack", {
              id,
              clientId: args.clientId,
              channel: "desktop",
            }),
          );
          delivery.acknowledge(id);
          acknowledged.add(id);
        }
      }

      return acknowledged;
    })().finally(() => {
      legacyRequests.clear();
      refreshing = null;
    });

    return refreshing;
  }

  function reportPresence(presence: DesktopPresence = args.readPresence()) {
    if (stopped || !presenceSupported) return;

    void rpc("presence.report", { clientId: args.clientId, ...presence })
      .then((result) => {
        presenceAcknowledgmentSchema.parse(result);
        presenceFailing = false;
      })
      .catch((error: unknown) => {
        if (stopped) return;

        if (error instanceof DesktopPresenceUnsupportedError) {
          presenceSupported = false;

          return;
        }

        if (!presenceFailing) args.onError(error);
        presenceFailing = true;
      });
  }

  let socketController: ReturnType<
    typeof createDesktopRealtimeSocketFactory
  > | null = null;

  function requestRefresh(): void {
    void refresh().catch((error: unknown) => {
      if (stopped) return;
      args.onError(error);

      if (error instanceof DesktopNotificationsUnavailableError) return;
      socketController?.closeActiveSocket();
    });
  }

  function reconcile(): Promise<void> {
    if (stopped || !staleSupported) return Promise.resolve();
    reconcileRequested = true;

    if (reconciling) return reconciling;
    reconciling = (async () => {
      while (reconcileRequested && !stopped && staleSupported) {
        reconcileRequested = false;

        const merged = new Map<string, DeliveredDesktopNotification>();
        const delivered = (await args.listDeliveredNotifications?.()) ?? [];

        for (const item of delivered) merged.set(item.id, item);

        for (const item of delivery.listShown()) merged.set(item.id, item);

        if (merged.size === 0 || stopped) return;

        const uniquePairs = new Map<
          string,
          { threadId: string; kind: NotificationKind | null }
        >();

        const deliveredByThread = new Map<
          string,
          DeliveredDesktopNotification[]
        >();

        for (const item of merged.values()) {
          const list = deliveredByThread.get(item.threadId) ?? [];
          list.push(item);
          deliveredByThread.set(item.threadId, list);
          uniquePairs.set(`${item.threadId}\0${item.kind ?? ""}`, {
            threadId: item.threadId,
            kind: item.kind,
          });
        }

        const pairs = [...uniquePairs.values()];

        const staleItems: {
          threadId: string;
          kind: NotificationKind | null;
        }[] = [];

        for (
          let offset = 0;
          offset < pairs.length;
          offset += CHECK_STALE_BATCH_SIZE
        ) {
          if (stopped || !staleSupported) return;
          const chunk = pairs.slice(offset, offset + CHECK_STALE_BATCH_SIZE);

          const { result } = staleResponseSchema.parse(
            await rpc("notifications.stale", { items: chunk }),
          );

          for (const item of result.stale) {
            staleItems.push({
              threadId: item.threadId,
              kind: item.kind ?? null,
            });
          }
        }

        staleFailing = false;

        const staleByThread = new Map<string, "all" | Set<NotificationKind>>();

        for (const item of staleItems) {
          if (item.kind === null) {
            staleByThread.set(item.threadId, "all");
            continue;
          }

          const existing = staleByThread.get(item.threadId);

          if (existing === "all") continue;

          if (existing) existing.add(item.kind);
          else staleByThread.set(item.threadId, new Set([item.kind]));
        }

        for (const [threadId, staleKinds] of staleByThread) {
          if (staleKinds === "all") {
            delivery.withdrawThread(threadId);
            continue;
          }

          const threadDelivered = deliveredByThread.get(threadId) ?? [];

          const coversAll =
            threadDelivered.length > 0 &&
            threadDelivered.every(
              (item) => item.kind !== null && staleKinds.has(item.kind),
            );

          if (coversAll) delivery.withdrawThread(threadId);
          else delivery.withdrawThread(threadId, [...staleKinds]);
        }
      }
    })()
      .catch((error: unknown) => {
        if (stopped) return;

        if (error instanceof DesktopStaleUnsupportedError) {
          staleSupported = false;

          return;
        }

        if (!staleFailing) args.onError(error);
        staleFailing = true;
      })
      .finally(() => {
        reconciling = null;
      });

    return reconciling;
  }

  function requestReconcile(): void {
    void reconcile();
  }

  socketController = createDesktopRealtimeSocketFactory({
    origin: new URL(args.serverUrl).origin,
    handshakeTimeoutMs: 10_000,
    getCookie: args.getCookie,
    ...(args.getHeaders === undefined ? {} : { getHeaders: args.getHeaders }),
    heartbeatIntervalMs: 30_000,
    heartbeatTimeoutMs: 10_000,
    onHeartbeatTick: () => reportPresence(),
    onMessage(rawText) {
      if (stopped) return true;

      if (
        !rawText.includes('"push-notifications"') &&
        !rawText.includes('"read-state-changed"') &&
        !rawText.includes('"thread-deleted"') &&
        !rawText.includes('"system"') &&
        (rawText.includes('"type":"changed"') ||
          rawText.includes('"type": "changed"') ||
          rawText.includes('"type":"plugin-signal"') ||
          rawText.includes('"type": "plugin-signal"'))
      ) {
        return true;
      }

      try {
        const message: unknown = JSON.parse(rawText);

        if (typeof message !== "object" || message === null) {
          return true;
        }

        const type: unknown = Reflect.get(message, "type");

        if (type === "plugin-signal") {
          const pluginId: unknown = Reflect.get(message, "pluginId");

          if (pluginId !== "push-notifications") {
            return true;
          }

          const channel: unknown = Reflect.get(message, "channel");

          if (channel === "omnyo-notification-dismiss-v1") {
            const dismissSignal =
              notificationDismissSignalSchema.safeParse(message);

            if (dismissSignal.success) {
              delivery.withdrawThread(
                dismissSignal.data.payload.threadId,
                dismissSignal.data.payload.kinds,
              );
            }

            return true;
          }

          if (
            channel === "notification" ||
            channel === "omnyo-notification-v1"
          ) {
            const signal = notificationSignalSchema.safeParse(message);

            if (signal.success) requestRefresh();
          }

          return true;
        }

        if (type !== "changed") {
          return false;
        }

        const entity: unknown = Reflect.get(message, "entity");

        if (entity === "system") {
          return false;
        }

        if (entity !== "thread") {
          return true;
        }

        const changes: unknown = Reflect.get(message, "changes");

        if (!Array.isArray(changes)) {
          return true;
        }

        if (changes.includes("read-state-changed")) {
          const threadRead = threadReadSchema.safeParse(message);

          if (threadRead.success) {
            delivery.withdrawThread(threadRead.data.id);
          }
        }

        if (changes.includes("thread-deleted")) {
          const threadDeleted = threadDeletedSchema.safeParse(message);

          if (threadDeleted.success) {
            delivery.withdrawThread(threadDeleted.data.id);
          }
        }

        return true;
      } catch {
        args.onError(new Error("Invalid notification socket message"));

        return true;
      }
    },
    onError(error) {
      if (!stopped) args.onError(error);
    },
  });

  const sdk = createNodeOmnyoSdk({
    baseUrl: args.serverUrl,
    fetch: args.fetchImpl,
    websocket: socketController.websocket,
  });

  const unsubscribeConnection = sdk.subscribe({
    event: "realtime:connection",
    callback(event) {
      if (stopped || event.state !== "connected") return;
      presenceSupported = true;
      staleSupported = true;
      requestRefresh();
      requestReconcile();
      reportPresence();
      args.onSystemConfigChanged?.();
    },
  });

  const unsubscribeThreads = sdk.subscribe({
    event: "thread:changed",
    callback() {},
  });

  const unsubscribeSystem = sdk.subscribe({
    event: "system:changed",
    callback(event) {
      if (stopped) return;

      if (event.changes.includes("plugins-changed")) {
        requestRefresh();
      }
    },
  });

  const unsubscribeSystemConfig = sdk.subscribe({
    event: "system:config-changed",
    callback() {
      if (!stopped) args.onSystemConfigChanged?.();
    },
  });

  return {
    refresh: requestRefresh,
    reconcile: requestReconcile,
    presentation: delivery.presentation,
    reportPresence,
    async deliver(id: string, legacyWindowId?: number): Promise<boolean> {
      if (
        !stopped &&
        legacyWindowId !== undefined &&
        legacyWindowId === args.foregroundWindowId()
      )
        legacyRequests.set(id, legacyWindowId);

      return (await refresh()).has(id);
    },
    stop(): void {
      stopped = true;
      unsubscribeSystemConfig();
      unsubscribeSystem();
      unsubscribeThreads();
      unsubscribeConnection();
      socketController?.closeActiveSocket();
      delivery.stop();
    },
  };
}

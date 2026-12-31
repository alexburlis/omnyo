import { toast } from "sonner";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_useAppNavigate,
  experimental_useAppContext,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  useSettings,
} from "@omnyo/plugin-sdk/app";
import {
  CLIENT_NOTIFICATION_CHANNEL,
  CLIENT_NOTIFICATION_DISMISS_CHANNEL,
  clientNotificationDismissSchema,
  type pushNotificationsRpcContract,
} from "./contract.js";
import type { PushNotificationKind } from "./preferences.js";
import {
  clientChannel,
  createClientDelivery,
  NotificationStateMigrationErrorV1,
  notificationPermission,
} from "./client.js";
import { NotificationIcon } from "./notification-icons.js";
import { notificationsThreadAction } from "./notificationsAction.js";
import {
  chatNoticeReducer,
  EMPTY_CHAT_NOTICE_STACK,
  type ChatNoticeAction,
} from "./chat-notice-model.js";
import { ChatNotices } from "./chat-notices.js";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import {
  NotificationDeviceSettingsView,
  type NotificationSettingsMessage,
} from "./device-settings.js";

function NotificationDelivery() {
  const navigate = experimental_useAppNavigate();
  const { threadId } = experimental_useAppContext();
  const completionToasts = useRef(new Map<string, string>());
  const currentThread = useRef(threadId);
  currentThread.current = threadId;

  const [migrationError, setMigrationError] = useState<string | null>(null);

  const [notices, dispatch] = useReducer(
    chatNoticeReducer,
    EMPTY_CHAT_NOTICE_STACK,
  );

  const send = useCallback(
    (action: ChatNoticeAction) => dispatch({ action, now: Date.now() }),
    [],
  );

  const rpc = useRpc<typeof pushNotificationsRpcContract>();
  const { values } = useSettings();
  const webEnabled = values?.webEnabled === true;
  const desktopEnabled = values?.desktopEnabled === true;
  const connection = useRealtimeConnectionState();

  const receive = useRef<(payload: unknown) => Promise<void>>(
    async () => undefined,
  );

  const drain = useRef<() => Promise<void>>(async () => undefined);

  const withdrawThread = useRef<
    (threadId: string, kinds?: readonly PushNotificationKind[]) => void
  >(() => undefined);

  useEffect(() => {
    const next = createClientDelivery(
      (id) => navigate.toThread(id),
      (message) => {
        const { threadId, routePath } = message;

        if (threadId !== null && threadId === currentThread.current)
          return true;

        if (threadId === null || message.kind === "turn-finished") {
          const id = "omnyo-notice-" + message.id;

          const forget = () => {
            if (
              threadId !== null &&
              completionToasts.current.get(threadId) === id
            ) {
              completionToasts.current.delete(threadId);
            }
          };

          if (threadId !== null) {
            const previous = completionToasts.current.get(threadId);

            if (previous !== undefined && previous !== id)
              toast.dismiss(previous);
            completionToasts.current.set(threadId, id);
          }

          const action =
            threadId !== null
              ? {
                  label: "Open chat",
                  onClick: () => {
                    forget();
                    navigate.toThread(threadId, {
                      experimental_userInitiated: true,
                    });
                  },
                }
              : routePath && navigate.experimental_navigateToPath
                ? {
                    label: "Open",
                    onClick: () =>
                      navigate.experimental_navigateToPath?.(routePath),
                  }
                : undefined;

          toast(message.title, {
            className: threadId !== null ? "omnyo-chat-toast" : undefined,
            id,
            onAutoClose: forget,
            onDismiss: forget,
            description:
              message.body !== message.title ? message.body : undefined,
            action,
          });

          return true;
        }

        send({
          type: "receive",
          notice: {
            id: message.id,
            threadId,
            title: message.title,
            body: message.body,
          },
        });

        return true;
      },
      (routePath) => navigate.experimental_navigateToPath?.(routePath),
    );

    let disposed = false;
    let draining = false;
    let requested = false;
    const identity = next.prepare();
    setMigrationError(null);
    void identity.catch(() => {
      if (!disposed) {
        next.dispose();
        setMigrationError(
          "Notifications are paused because saved device state needs review.",
        );
      }
    });

    const accept = async (payload: unknown): Promise<void> => {
      const clientId = await identity;

      if (disposed) return;
      const channel = clientChannel();

      let result: Awaited<ReturnType<typeof next.deliver>>;

      try {
        result = await next.deliver(
          payload,
          channel === "web" ? webEnabled : desktopEnabled,
        );
      } catch (error) {
        if (!disposed && error instanceof NotificationStateMigrationErrorV1)
          setMigrationError(
            "Notifications are paused because saved device state needs review.",
          );
        throw error;
      }

      if (result.status === "renderer" && !disposed)
        await rpc.call("notifications.ack", {
          id: result.id,
          clientId,
          channel: result.channel,
        });
    };

    receive.current = accept;

    const flush = async (): Promise<void> => {
      if (disposed) return;
      await identity;

      if (disposed) return;

      if (draining) {
        requested = true;

        return;
      }

      draining = true;

      try {
        const channel = clientChannel();

        if (channel === null || disposed) return;

        const { messages } = await rpc.call("notifications.pending", {
          channel,
        });

        for (const message of messages) {
          if (disposed) return;

          await accept(message);
        }
      } finally {
        draining = false;

        if (requested && !disposed) {
          requested = false;
          void flush().catch(() => undefined);
        }
      }
    };

    drain.current = flush;
    withdrawThread.current = next.withdrawThread;

    let lastResumeRefreshAt = 0;

    const refresh = () => {
      const now = Date.now();

      if (now - lastResumeRefreshAt < 5_000) return;
      lastResumeRefreshAt = now;
      void flush().catch(() => undefined);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };

    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void flush().catch(() => undefined);

    return () => {
      disposed = true;
      drain.current = async () => undefined;
      withdrawThread.current = () => undefined;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      receive.current = async () => undefined;
      next.dispose();
    };
  }, [navigate, rpc, webEnabled, desktopEnabled, connection, send]);
  useRealtime(CLIENT_NOTIFICATION_CHANNEL, (payload) => {
    void receive
      .current(payload)
      .finally(() => drain.current())
      .catch(() => undefined);
  });
  useRealtime(CLIENT_NOTIFICATION_DISMISS_CHANNEL, (payload) => {
    const parsed = clientNotificationDismissSchema.safeParse(payload);

    if (!parsed.success) return;
    const { threadId, kinds } = parsed.data;
    withdrawThread.current(threadId, kinds);

    if (kinds === undefined || kinds.includes("turn-finished")) {
      const id = completionToasts.current.get(threadId);

      if (id !== undefined) {
        completionToasts.current.delete(threadId);
        toast.dismiss(id);
      }
    }
  });

  return (
    <>
      {migrationError ? (
        <Notice
          role="alert"
          tone="error"
          actions={
            <Button
              type="button"
              size="xs"
              variant="soft"
              onClick={() => window.location.reload()}
            >
              Reload Omnyo
            </Button>
          }
        >
          {migrationError}
        </Notice>
      ) : null}
      <ChatNotices stack={notices} send={send} openThreadId={threadId} />
    </>
  );
}

function NotificationSettings() {
  const rpc = useRpc<typeof pushNotificationsRpcContract>();
  const { values } = useSettings();
  const channel = clientChannel();
  const [permission, setPermission] = useState(notificationPermission);
  const [busy, setBusy] = useState(false);

  const [message, setMessage] = useState<NotificationSettingsMessage | null>(
    null,
  );

  useEffect(() => {
    const refresh = () => setPermission(notificationPermission());

    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);

    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  if (channel === null) return null;
  const enabled = values?.[`${channel}Enabled`] === true;

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);

    try {
      await action();
    } catch (error) {
      setMessage({
        tone: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <NotificationDeviceSettingsView
      channel={channel}
      permission={permission}
      enabled={enabled}
      busy={busy}
      message={message}
      onAllow={() =>
        void runAction(async () => {
          setPermission(await Notification.requestPermission());
        })
      }
      onTest={() =>
        void runAction(async () => {
          await rpc.call("notifications.test", { channel });
          setMessage({
            tone: "success",
            text: `Test queued for ${channel === "desktop" ? "desktop apps" : "browsers"}.`,
          });
        })
      }
    />
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: "push-notifications/ringing",
    component: NotificationIcon,
  });
  app.experimental_icons.register({
    name: "push-notifications/off",
    component: ({ className }) => (
      <NotificationIcon className={className} muted />
    ),
  });
  app.slots.experimental_appOverlay({
    id: "delivery",
    component: NotificationDelivery,
  });
  app.slots.settingsSection({ id: "device", component: NotificationSettings });
  app.slots.experimental_threadAction(notificationsThreadAction);
});

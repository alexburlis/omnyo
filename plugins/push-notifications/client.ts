import {
  clientNotificationSchema,
  pushNotificationsRpcContract,
  type ClientNotification,
} from "./contract.js";

export type ClientChannel = "web" | "desktop";

export class NotificationStateMigrationErrorV1 extends Error {}

const CLIENT_ID_STORAGE_KEY = "omnyo.push-notifications.client-id";

function withNotificationLock<T>(
  name: string,
  task: () => T | Promise<T>,
): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;

  if (locks && typeof locks.request === "function") {
    return locks.request(name, () => task());
  }

  return Promise.resolve().then(task);
}

export function ensureNotificationClientId(
  storage: Pick<Storage, "getItem" | "setItem">,
  createId: () => string = () => crypto.randomUUID(),
): string {
  const identitySchema =
    pushNotificationsRpcContract["notifications.ack"].input.shape.clientId;

  let existing: string | null;

  try {
    existing = storage.getItem(CLIENT_ID_STORAGE_KEY);
  } catch {
    throw new NotificationStateMigrationErrorV1(
      "Saved notification state could not be read.",
    );
  }

  if (existing !== null) {
    const parsed = identitySchema.safeParse(existing);

    if (!parsed.success) {
      throw new NotificationStateMigrationErrorV1(
        "Saved notification state is invalid. Existing data was preserved.",
      );
    }

    return parsed.data;
  }

  const generated = identitySchema.safeParse(createId());

  if (!generated.success) {
    throw new NotificationStateMigrationErrorV1(
      "Notification identity could not be created.",
    );
  }

  const clientId = generated.data;

  try {
    storage.setItem(CLIENT_ID_STORAGE_KEY, clientId);

    if (storage.getItem(CLIENT_ID_STORAGE_KEY) !== clientId) {
      throw new Error("Saved notification state changed.");
    }
  } catch {
    throw new NotificationStateMigrationErrorV1(
      "Saved notification state could not be verified. Existing data was preserved.",
    );
  }

  return clientId;
}

export function clientChannel(): ClientChannel | null {
  if ("omnyoDesktop" in window) return "desktop";

  if (
    "omnyo" in window &&
    typeof window.omnyo === "object" &&
    window.omnyo !== null &&
    "native" in window.omnyo
  )
    return null;

  return "web";
}

export function notificationPermission():
  | NotificationPermission
  | "unsupported" {
  return typeof Notification === "undefined" || !window.isSecureContext
    ? "unsupported"
    : Notification.permission;
}

function nativeDesktopDelivery(): ((id: string) => Promise<boolean>) | null {
  if (
    clientChannel() === "desktop" &&
    "omnyoDesktopNotifications" in window &&
    typeof window.omnyoDesktopNotifications === "object" &&
    window.omnyoDesktopNotifications !== null &&
    "deliver" in window.omnyoDesktopNotifications &&
    typeof window.omnyoDesktopNotifications.deliver === "function"
  ) {
    const deliver = window.omnyoDesktopNotifications.deliver;

    return async (id) => (await deliver(id)) === true;
  }

  return null;
}

export type ClientDeliveryResult =
  | { status: "ignored" }
  | { status: "renderer"; id: string; channel: ClientChannel }
  | { status: "native" };

export function createClientDelivery(
  navigate: (threadId: string) => void,
  foreground?: (message: ClientNotification, nativeMac: boolean) => boolean,
  navigateRoute?: (routePath: string) => void,
) {
  const nativeDelivery = nativeDesktopDelivery();
  const active = new Set<Notification>();
  let disposed = false;
  let preparation: Promise<string> | null = null;

  function prepare(): Promise<string> {
    if (preparation === null)
      preparation = withNotificationLock("omnyo-notifications-identity", () => {
        if (disposed)
          throw new NotificationStateMigrationErrorV1(
            "Notification storage owner was disposed.",
          );

        return ensureNotificationClientId(localStorage);
      });

    return preparation;
  }

  const isMacDesktop =
    "omnyoDesktop" in window &&
    typeof window.omnyoDesktop === "object" &&
    window.omnyoDesktop !== null &&
    "platform" in window.omnyoDesktop &&
    window.omnyoDesktop.platform === "macos";

  function display(message: ClientNotification): boolean {
    if (disposed || notificationPermission() !== "granted") return false;

    const notification = new Notification(message.title, {
      body: message.body,
      ...(isMacDesktop
        ? {}
        : { icon: new URL("/icon-192.png", window.location.origin).href }),
      tag: `omnyo-${message.threadId ?? message.id}`,
    });

    active.add(notification);
    notification.onclose = () => active.delete(notification);
    notification.onclick = () => {
      if (disposed) return;
      window.focus();

      if (
        "omnyoDesktop" in window &&
        typeof window.omnyoDesktop === "object" &&
        window.omnyoDesktop !== null &&
        "platform" in window.omnyoDesktop &&
        window.omnyoDesktop.platform === "linux" &&
        "focusWindow" in window.omnyoDesktop &&
        typeof window.omnyoDesktop.focusWindow === "function"
      ) {
        window.omnyoDesktop.focusWindow();
      }

      if (
        message.routePath !== undefined &&
        /^\/(?!\/)[^\\\r\n]*$/u.test(message.routePath)
      ) {
        navigateRoute?.(message.routePath);
      } else if (message.threadId !== null) {
        navigate(message.threadId);
      }

      notification.close();
      active.delete(notification);
    };

    return true;
  }

  async function deliver(
    payload: unknown,
    enabled: boolean,
  ): Promise<ClientDeliveryResult> {
    const parsed = clientNotificationSchema.safeParse(payload);
    const channel = clientChannel();

    if (
      !enabled ||
      disposed ||
      channel === null ||
      !parsed.success ||
      !parsed.data.channels.includes(channel)
    )
      return { status: "ignored" };
    await prepare();

    if (disposed) return { status: "ignored" };
    const message = parsed.data;
    const accepted = { status: "renderer", id: message.id, channel } as const;

    const claim = async (): Promise<ClientDeliveryResult> => {
      if (disposed) return { status: "ignored" };
      const key = `omnyo.push-notifications.seen.${channel}`;
      let ids: string[];

      try {
        ids = clientNotificationSchema.shape.id
          .array()
          .parse(JSON.parse(localStorage.getItem(key) ?? "[]"));
      } catch {
        throw new NotificationStateMigrationErrorV1(
          "Saved notification state is invalid. Existing data was preserved.",
        );
      }

      if (ids.includes(message.id)) return accepted;

      const shownInApp =
        message.threadId !== null &&
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        foreground?.(message, isMacDesktop && nativeDelivery !== null) === true;

      if (!shownInApp) {
        if (notificationPermission() !== "granted")
          return { status: "ignored" };

        if (channel === "desktop" && nativeDelivery)
          return (await nativeDelivery(message.id))
            ? { status: "native" }
            : { status: "ignored" };

        if (!display(message)) return { status: "ignored" };
      }

      try {
        localStorage.setItem(
          key,
          JSON.stringify([...ids.slice(-99), message.id]),
        );
      } catch {
        return accepted;
      }

      return accepted;
    };

    return withNotificationLock(`omnyo-notifications-${channel}`, claim);
  }

  return {
    prepare,
    deliver,
    dispose() {
      disposed = true;

      for (const notification of active) notification.close();
      active.clear();
    },
  };
}

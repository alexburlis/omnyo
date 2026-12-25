import {
  clientNotificationSchema,
  pushNotificationsRpcContract,
  type ClientNotification,
} from "./contract.js";
import type { PushNotificationKind } from "./preferences.js";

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

type Presentation = "foreground" | "background" | "skip";

interface DesktopNotifications {
  deliver(id: string, route?: "background"): Promise<boolean>;
  presentation?(id: string): Promise<Presentation>;
}

const FOREGROUND_LOCK = "omnyo-notifications-web-foreground";

function focused(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

function trackWebFocus(): () => void {
  const locks = navigator.locks;

  if (!locks?.query) return () => {};

  let release: (() => void) | undefined;

  const clear = () => {
    release?.();
    release = undefined;
  };

  const sync = () => {
    if (!focused()) return clear();

    if (release) return;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    void locks.request(FOREGROUND_LOCK, { mode: "shared" }, () => held);
  };

  window.addEventListener("focus", sync);
  window.addEventListener("blur", clear);
  window.addEventListener("pagehide", clear);
  window.addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", sync);
  sync();

  return () => {
    clear();
    window.removeEventListener("focus", sync);
    window.removeEventListener("blur", clear);
    window.removeEventListener("pagehide", clear);
    window.removeEventListener("pageshow", sync);
    document.removeEventListener("visibilitychange", sync);
  };
}

export type ClientDeliveryResult =
  | { status: "ignored" }
  | { status: "renderer"; id: string; channel: ClientChannel }
  | { status: "native" };

export function createClientDelivery(
  navigate: (threadId: string) => void,
  foreground?: (message: ClientNotification) => boolean,
  navigateRoute?: (routePath: string) => void,
) {
  const shell: Window & { omnyoDesktopNotifications?: DesktopNotifications } =
    window;

  const desktop =
    clientChannel() === "desktop" ? shell.omnyoDesktopNotifications : undefined;

  const stopTracking =
    foreground && clientChannel() === "web" ? trackWebFocus() : undefined;

  async function presentation(
    id: string,
    channel: ClientChannel,
  ): Promise<Presentation> {
    if (desktop?.presentation) return desktop.presentation(id);

    if (
      desktop?.deliver &&
      isMacDesktop &&
      notificationPermission() === "granted"
    )
      return "background";

    if (focused()) return "foreground";

    if (channel === "web" && navigator.locks?.query) {
      const { held } = await navigator.locks.query();

      if (focused()) return "foreground";

      if (held?.some((lock) => lock.name === FOREGROUND_LOCK)) return "skip";
    }

    return "background";
  }

  const active = new Map<
    Notification,
    { threadId: string | null; kind: PushNotificationKind | null }
  >();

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

    active.set(notification, {
      threadId: message.threadId,
      kind: message.kind,
    });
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

      const route = await presentation(message.id, channel);

      if (disposed || route === "skip") return { status: "ignored" };

      if (route === "foreground") {
        if (!foreground?.(message)) return { status: "ignored" };
      } else {
        if (notificationPermission() !== "granted")
          return { status: "ignored" };

        if (desktop?.deliver) {
          const shown = desktop.presentation
            ? await desktop.deliver(message.id, "background")
            : await desktop.deliver(message.id);

          return shown ? { status: "native" } : { status: "ignored" };
        }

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
    withdrawThread(
      threadId: string,
      kinds?: readonly PushNotificationKind[],
    ): void {
      for (const [notification, meta] of [...active]) {
        if (meta.threadId !== threadId) continue;

        if (
          kinds !== undefined &&
          meta.kind !== null &&
          !kinds.includes(meta.kind)
        )
          continue;

        notification.close();
        active.delete(notification);
      }
    },
    dispose() {
      disposed = true;
      stopTracking?.();

      for (const notification of active.keys()) notification.close();
      active.clear();
    },
  };
}

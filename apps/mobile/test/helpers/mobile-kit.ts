import type { DesktopSession } from "@omnyo/connect-client";
import { vi } from "vitest";
import type {
  PushNotificationsModule,
  PushPermissionState,
} from "@/data/notifications/push-registration";
import type { PushSubscriptionsApi } from "@/data/notifications/push-subscriptions-api";
import type {
  ConnectServerProfile,
  DirectServerProfile,
} from "@/lib/profiles/profile";
import type {
  AppStateLike,
  AppStateStatusLike,
} from "@/lib/realtime/app-state";

export const DIRECT_PROFILE: DirectServerProfile = {
  id: "d1",
  mode: "direct",
  serverUrl: "http://127.0.0.1:41999",
  label: "Simulator",
  createdAt: 0,
};

export const CONNECT_PROFILE: ConnectServerProfile = {
  id: "c1",
  mode: "connect",
  serverUrl: "https://bee.example.test",
  label: "bee",
  handle: "bee",
  credential: "bbcm_one",
  createdAt: 0,
};

export function createSessionCookie(
  value = "sess",
  expiresAt = Date.now() + 3_600_000,
): DesktopSession {
  return {
    cookie: {
      name: "omnyo_desktop_session",
      value,
      domain: ".example.test",
      expiresAt,
    },
  };
}

export function signInHtmlResponse(): Response {
  return new Response("<html>sign in</html>", {
    status: 401,
    headers: { "content-type": "text/html" },
  });
}

export function okJsonResponse(body: unknown = { ok: true }): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

export async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

export function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((r) => {
    resolve = r;
  });

  return { promise, resolve };
}

export function createFakeAppState(): AppStateLike & {
  emit(state: AppStateStatusLike): void;
} {
  const handlers = new Set<(state: AppStateStatusLike) => void>();

  return {
    currentState: "active",
    addEventListener(_type, handler) {
      handlers.add(handler);

      return {
        remove: () => {
          handlers.delete(handler);
        },
      };
    },
    emit(state) {
      for (const handler of handlers) handler(state);
    },
  };
}

export interface FakePushModuleOptions {
  platform?: "ios" | "android";
  projectId?: string | null;
  permission?: PushPermissionState;
  token?: string | (() => Promise<string>);
}

export function createFakePushModule(options: FakePushModuleOptions = {}) {
  let permission: PushPermissionState = options.permission ?? "granted";
  const listeners = new Set<(deviceToken: string) => void>();

  const requestPermissionMock = vi.fn(
    async (): Promise<PushPermissionState> => {
      permission = "granted";

      return permission;
    },
  );

  const module: PushNotificationsModule & {
    requestPermissionMock: typeof requestPermissionMock;
    rollToken(deviceToken: string): void;
    setPermission(next: PushPermissionState): void;
  } = {
    projectId:
      options.projectId === undefined ? "eas-project" : options.projectId,
    platform: options.platform ?? "ios",
    getPermission: async () => permission,
    requestPermissionMock,
    requestPermission: () => requestPermissionMock(),
    unregisterDevicePushToken: vi.fn(async () => undefined),
    getExpoPushToken: vi.fn(async () => {
      const token = options.token ?? "ExponentPushToken[abc]";

      return typeof token === "function" ? token() : token;
    }),
    addTokenListener: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    setBadgeCount: async () => undefined,
    getPresentedNotifications: vi.fn(async () => []),
    dismissNotification: vi.fn(async () => undefined),
    rollToken: (deviceToken) => {
      for (const listener of listeners) listener(deviceToken);
    },
    setPermission: (next) => {
      permission = next;
    },
  };

  return module;
}

export function createFakePushApi(platform: "ios" | "android" = "ios") {
  return {
    register: vi.fn<PushSubscriptionsApi["register"]>(async () => ({
      subscriptionId: "sub_1",
    })),
    unregister: vi.fn<PushSubscriptionsApi["unregister"]>(
      async () => undefined,
    ),
    list: vi.fn<PushSubscriptionsApi["list"]>(async () => [
      {
        id: "sub_1",
        platform,
        deviceLabel: "Sawyer's iPhone",
        createdAt: 1_000,
        lastSeenAt: 1_000,
        tokenSuffix: "suffix",
      },
    ]),
    checkStale: vi.fn<PushSubscriptionsApi["checkStale"]>(async () => []),
  };
}

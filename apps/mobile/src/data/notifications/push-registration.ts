import { describeError } from "@/lib/describe-error";
import type { PushPlatform, PushSubscriptionRecord } from "./push-contract";
import type { PushRegistrationRecord, PushStore } from "./push-store";
import {
  PUSH_NOTIFICATIONS_PLUGIN_DISABLED_STATUS,
  type PushSubscriptionsApi,
} from "./push-subscriptions-api";

export type PushPermissionState = "granted" | "denied" | "undetermined";

export interface PresentedPushNotification {
  identifier: string;
  data: Record<string, unknown>;
}

export interface PushNotificationsModule {
  readonly projectId: string | null;
  readonly platform: PushPlatform;
  getPermission(): Promise<PushPermissionState>;
  requestPermission(): Promise<PushPermissionState>;
  getExpoPushToken(projectId: string): Promise<string>;
  unregisterDevicePushToken(): Promise<void>;
  addTokenListener(listener: (deviceToken: string) => void): () => void;
  setBadgeCount(count: number): Promise<void>;
  getPresentedNotifications(): Promise<PresentedPushNotification[]>;
  dismissNotification(identifier: string): Promise<void>;
}

export type PushSkipReason =
  | "disabled"
  | "insecure-http"
  | "no-project-id"
  | "permission-undetermined"
  | "permission-denied"
  | "up-to-date";

export type PushSyncOutcome =
  | { action: "registered"; expoPushToken: string }
  | { action: "unregistered" }
  | { action: "skipped"; reason: PushSkipReason }
  | {
      action: "failed";
      step: "token" | "verify" | "register" | "unregister";
      error: string;
    };

export interface PushSyncDeps {
  notifications: PushNotificationsModule;
  api: PushSubscriptionsApi;
  store: PushStore;
  deviceLabel: string;
  now?: () => number;
  refreshAfterMs?: number;
}

export interface PushSyncProfile {
  id: string;
  serverUrl: string;
  mode: "direct" | "connect";
}

export const PUSH_REGISTRATION_REFRESH_MS = 24 * 60 * 60 * 1000;

export const PUSH_TOKEN_TIMEOUT_MS = 20_000;

async function settleWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isPushRegistrationAllowed(profile: PushSyncProfile): boolean {
  if (profile.mode === "connect") return true;

  try {
    const url = new URL(profile.serverUrl);

    return url.protocol !== "http:" || LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export type PushSyncDecision =
  | { action: "skip"; reason: Exclude<PushSkipReason, "up-to-date"> }
  | { action: "unregister" }
  | { action: "fetch-token" };

export function decidePushSync(input: {
  enabled: boolean;
  projectId: string | null;
  permission: PushPermissionState;
  existing: PushRegistrationRecord | null;
}): PushSyncDecision {
  if (!input.enabled) {
    return input.existing
      ? { action: "unregister" }
      : { action: "skip", reason: "disabled" };
  }

  if (input.projectId === null) {
    return { action: "skip", reason: "no-project-id" };
  }

  if (input.permission === "denied") {
    return input.existing
      ? { action: "unregister" }
      : { action: "skip", reason: "permission-denied" };
  }

  if (input.permission === "undetermined") {
    return { action: "skip", reason: "permission-undetermined" };
  }

  return { action: "fetch-token" };
}

export function shouldReregister(input: {
  existing: PushRegistrationRecord | null;
  expoPushToken: string;
  platform: PushPlatform;
  serverUrl: string;
  now: number;
  refreshAfterMs: number;
}): boolean {
  const { existing } = input;

  if (!existing) return true;

  if (existing.expoPushToken !== input.expoPushToken) return true;

  if (existing.platform !== input.platform) return true;

  if (existing.serverUrl !== input.serverUrl) return true;

  return input.now - existing.registeredAt >= input.refreshAfterMs;
}

export async function syncPushRegistration(
  deps: PushSyncDeps,
  profile: PushSyncProfile,
  options?: { skipServerVerify?: boolean },
): Promise<PushSyncOutcome> {
  const now = deps.now ?? Date.now;
  const refreshAfterMs = deps.refreshAfterMs ?? PUSH_REGISTRATION_REFRESH_MS;
  const { notifications, api, store } = deps;
  const existing = store.getRegistration(profile.id);

  if (!isPushRegistrationAllowed(profile)) {
    if (existing) return unregisterPushRegistration(deps, profile.id);

    return { action: "skipped", reason: "insecure-http" };
  }

  const decision = decidePushSync({
    enabled: store.isEnabled(profile.id),
    projectId: notifications.projectId,
    permission: await notifications.getPermission(),
    existing,
  });

  if (decision.action === "skip") {
    return { action: "skipped", reason: decision.reason };
  }

  if (decision.action === "unregister") {
    return unregisterPushRegistration(deps, profile.id);
  }

  let expoPushToken: string;

  try {
    expoPushToken = await settleWithin(
      notifications.getExpoPushToken(notifications.projectId ?? ""),
      PUSH_TOKEN_TIMEOUT_MS,
      `No push token from Apple or Expo after ${PUSH_TOKEN_TIMEOUT_MS / 1000} s`,
    );
  } catch (error) {
    return { action: "failed", step: "token", error: describeError(error) };
  }

  const platform = notifications.platform;

  if (
    existing !== null &&
    !shouldReregister({
      existing,
      expoPushToken,
      platform,
      serverUrl: profile.serverUrl,
      now: now(),
      refreshAfterMs,
    })
  ) {
    if (options?.skipServerVerify === true) {
      return { action: "skipped", reason: "up-to-date" };
    }

    let rows: PushSubscriptionRecord[];

    try {
      rows = await api.list(profile.serverUrl);
    } catch (error) {
      return { action: "failed", step: "verify", error: describeError(error) };
    }

    if (
      rows.some((row) =>
        existing.subscriptionId === null
          ? row.tokenSuffix === existing.tokenSuffix
          : row.id === existing.subscriptionId,
      )
    )
      return { action: "skipped", reason: "up-to-date" };
  }

  if (
    existing &&
    (existing.expoPushToken !== expoPushToken ||
      existing.serverUrl !== profile.serverUrl)
  ) {
    try {
      await api.unregister(existing.serverUrl, existing);
    } catch {}
  }

  let subscriptionId: string;

  try {
    ({ subscriptionId } = await api.register(profile.serverUrl, {
      expoPushToken,
      platform,
      deviceLabel: deps.deviceLabel,
    }));
  } catch (error) {
    return { action: "failed", step: "register", error: describeError(error) };
  }

  store.setRegistration(profile.id, {
    subscriptionId,
    expoPushToken,
    tokenSuffix: expoPushToken.slice(-6),
    platform,
    serverUrl: profile.serverUrl,
    registeredAt: now(),
  });

  return { action: "registered", expoPushToken };
}

export async function unregisterPushRegistration(
  deps: Pick<PushSyncDeps, "api" | "store">,
  profileId: string,
): Promise<PushSyncOutcome> {
  const existing = deps.store.getRegistration(profileId);

  if (!existing) return { action: "skipped", reason: "disabled" };

  try {
    await deps.api.unregister(existing.serverUrl, existing);
  } catch (error) {
    return {
      action: "failed",
      step: "unregister",
      error: describeError(error),
    };
  }

  deps.store.setRegistration(profileId, null);

  return { action: "unregistered" };
}

async function askForPushPermission(
  deps: Pick<PushSyncDeps, "notifications" | "store">,
): Promise<PushPermissionState> {
  let permission = await deps.notifications.getPermission();

  if (permission === "undetermined") {
    permission = await deps.notifications.requestPermission();
  }

  deps.store.markPrompted();

  return permission;
}

export async function enablePushForProfile(
  deps: Pick<PushSyncDeps, "notifications" | "store">,
  profileId: string,
): Promise<PushPermissionState> {
  const permission = await askForPushPermission(deps);
  deps.store.setEnabled(profileId, permission === "granted");

  return permission;
}

export async function enablePushForFirstServer(
  deps: Pick<PushSyncDeps, "notifications" | "store">,
): Promise<PushPermissionState> {
  const permission = await askForPushPermission(deps);
  deps.store.setEnableFirstServer(permission === "granted");

  return permission;
}

export async function adoptFirstServer(
  deps: Pick<PushSyncDeps, "notifications" | "store">,
  profile: PushSyncProfile,
): Promise<void> {
  if (
    !deps.store.getSnapshot().enableFirstServer ||
    !isPushRegistrationAllowed(profile)
  )
    return;
  deps.store.setEnableFirstServer(false);

  if ((await deps.notifications.getPermission()) === "granted")
    deps.store.setEnabled(profile.id, true);
}

export function shouldShowPushPrompt(input: {
  revealed: boolean;
  available: boolean;
  prompted: boolean;
  presented: boolean;
  serversLoaded: boolean;
  hasServers: boolean;
  serverConnected: boolean;
}): boolean {
  if (
    !input.revealed ||
    !input.available ||
    input.prompted ||
    input.presented ||
    !input.serversLoaded
  )
    return false;

  return !input.hasServers || input.serverConnected;
}

export function shouldOfferPushPrompt(input: {
  permission: PushPermissionState;
  enabled: boolean;
}): boolean {
  return input.permission !== "denied" && !input.enabled;
}

export function describePushStatus(input: {
  profile: PushSyncProfile;
  projectId: string | null;
  enabled: boolean;
  permission: PushPermissionState | null;
  registration: PushRegistrationRecord | null;
  lastOutcome: PushSyncOutcome | null;
}): string {
  if (!isPushRegistrationAllowed(input.profile)) {
    return "Push needs HTTPS or Omnyo connect";
  }

  if (input.projectId === null) {
    return "Push unavailable until the app is built with EAS";
  }

  if (!input.enabled) return "Off";

  if (input.permission === "denied") {
    return "Notifications are blocked in system settings";
  }

  if (input.lastOutcome?.action === "failed") {
    if (input.lastOutcome.error === PUSH_NOTIFICATIONS_PLUGIN_DISABLED_STATUS) {
      return PUSH_NOTIFICATIONS_PLUGIN_DISABLED_STATUS;
    }

    return `Could not register: ${input.lastOutcome.error}`;
  }

  if (input.registration) return "On · registered with this server";

  if (input.permission === "undetermined") return "Waiting for permission";

  return "Registering…";
}

import CookieManager, { type Cookie } from "@react-native-cookies/cookies";
import * as SecureStore from "expo-secure-store";
import { Alert, AppState, Platform } from "react-native";
import { createMMKV, type MMKV } from "react-native-mmkv";
import {
  createProfileStore,
  type ProfileStore,
} from "../profiles/profile-store";
import type { SecureStorageLike } from "../profiles/secure-storage";
import { isSupportedRelayServer } from "../profiles/supported-relay";
import type { AppStateLike } from "../realtime/app-state";
import {
  createAccountSessionStore,
  type AccountSessionStore,
} from "../session/account-session-store";
import { endBotAccess, type CookieStoreLike } from "../session/cookie-store";
import { createSessionCache } from "../session/session-cache";

const GATE_COOKIE_NAME = "__Host-omnyo-gate";

export const NATIVE_COOKIE_TIMEOUT_MS = 10_000;

const NATIVE_COOKIE_TIMEOUT_MESSAGE =
  "Timed out waiting for device cookie storage.";

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
  });

  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    timeout,
  ]);
}

function cookieCall<T>(work: Promise<T>): Promise<T> {
  return withTimeout(
    work,
    NATIVE_COOKIE_TIMEOUT_MS,
    NATIVE_COOKIE_TIMEOUT_MESSAGE,
  );
}

export const nativeCookieManager = {
  get: (url: string, useWebKit?: boolean) =>
    cookieCall(CookieManager.get(url, useWebKit)),
  set: (url: string, cookie: Cookie, useWebKit?: boolean) =>
    cookieCall(CookieManager.set(url, cookie, useWebKit)),
  clearByName: (url: string, name: string, useWebKit?: boolean) =>
    cookieCall(CookieManager.clearByName(url, name, useWebKit)),
  clearAll: (useWebKit?: boolean) =>
    cookieCall(CookieManager.clearAll(useWebKit)),
  setFromResponse: (url: string, cookie: string) =>
    cookieCall(CookieManager.setFromResponse(url, cookie)),
};

export const nativeAppState: AppStateLike = AppState;

export const nativeCookieStore: CookieStoreLike = {
  set: (url, cookie, useWebKit) =>
    nativeCookieManager.set(url, cookie, useWebKit),
  async clearGateCookie(serverUrl) {
    if (Platform.OS === "ios") {
      await Promise.all([
        nativeCookieManager.clearByName(serverUrl, GATE_COOKIE_NAME, true),
        nativeCookieManager.clearByName(serverUrl, GATE_COOKIE_NAME, false),
      ]);
    } else {
      await nativeCookieManager.setFromResponse(
        serverUrl,
        `${GATE_COOKIE_NAME}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`,
      );
    }
  },
};

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const expoSecureStorage: SecureStorageLike = {
  getItem: (key) => SecureStore.getItemAsync(key, SECURE_STORE_OPTIONS),
  setItem: (key, value) =>
    SecureStore.setItemAsync(key, value, SECURE_STORE_OPTIONS),
  deleteItem: (key) => SecureStore.deleteItemAsync(key, SECURE_STORE_OPTIONS),
};

export const nativeSessionCache = createSessionCache(expoSecureStorage);

let accountSessionStore: AccountSessionStore | null = null;

export function getAccountSessionStore(): AccountSessionStore {
  if (!accountSessionStore) {
    accountSessionStore = createAccountSessionStore(expoSecureStorage);
  }

  return accountSessionStore;
}

let preferencesStorage: MMKV | null = null;

export function getPreferencesStorage(): MMKV {
  if (preferencesStorage !== null) return preferencesStorage;
  preferencesStorage = createMMKV({ id: "omnyo.preferences" });

  return preferencesStorage;
}

let profileStore: ProfileStore | null = null;

export function getProfileStore(): ProfileStore {
  if (!profileStore) {
    profileStore = createProfileStore({
      storage: expoSecureStorage,
      async beforeDeactivate(profile) {
        if (
          profile.mode === "connect" &&
          !isSupportedRelayServer(profile.serverUrl)
        )
          return;

        const result = await endBotAccess(
          nativeCookieManager,
          profile.serverUrl,
          Platform.OS === "ios",
          fetch,
        );

        if (result === "local-only") {
          Alert.alert(
            "Bot access cleared on this device",
            "The server could not confirm sign-out. Revoke this device from a trusted session.",
          );
        }
      },
    });
  }

  return profileStore;
}

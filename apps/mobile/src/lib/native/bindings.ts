import CookieManager from "@react-native-cookies/cookies";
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

export const nativeAppState: AppStateLike = AppState;

export const nativeCookieStore: CookieStoreLike = {
  set: (url, cookie, useWebKit) => CookieManager.set(url, cookie, useWebKit),
  async clearGateCookie(serverUrl) {
    if (Platform.OS === "ios") {
      await Promise.all([
        CookieManager.clearByName(serverUrl, GATE_COOKIE_NAME, true),
        CookieManager.clearByName(serverUrl, GATE_COOKIE_NAME, false),
      ]);
    } else {
      await CookieManager.setFromResponse(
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
          CookieManager,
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

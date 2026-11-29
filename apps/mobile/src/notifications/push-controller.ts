import { useSyncExternalStore } from "react";
import {
  createPushRegistrationController,
  createPushStore,
  createPushSubscriptionsApi,
  type PushRegistrationController,
  type PushStore,
  type PushStoreSnapshot,
  type PushSubscriptionsApi,
} from "@/data/notifications";
import { describeThisDevice } from "@/lib/device-label";
import { getPreferencesStorage } from "@/lib/native/preferences-storage";
import { createMobileFetch } from "@/lib/sdk/mobile-fetch";
import { getPushNotificationsModule } from "./expo-push-module";

let store: PushStore | null = null;

let api: PushSubscriptionsApi | null = null;

let controller: PushRegistrationController | null = null;

export function getPushStore(): PushStore {
  store ??= createPushStore(getPreferencesStorage());

  return store;
}

export function getPushSubscriptionsApi(): PushSubscriptionsApi {
  api ??= createPushSubscriptionsApi(
    createMobileFetch((input, init) => fetch(input, init)),
  );

  return api;
}

export function getPushRegistrationController(): PushRegistrationController {
  controller ??= createPushRegistrationController({
    notifications: getPushNotificationsModule(),
    api: getPushSubscriptionsApi(),
    store: getPushStore(),
    deviceLabel: describeThisDevice(),
  });

  return controller;
}

export function usePushStoreSnapshot(): PushStoreSnapshot {
  const pushStore = getPushStore();

  return useSyncExternalStore(
    pushStore.subscribe,
    pushStore.getSnapshot,
    pushStore.getSnapshot,
  );
}

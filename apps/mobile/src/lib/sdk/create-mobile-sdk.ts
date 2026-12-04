import {
  createBrowserOmnyoSdk,
  type BrowserOmnyoSdk,
} from "@omnyo/sdk/browser";
import type { ServerProfile } from "../profiles/profile";
import {
  createMobileRealtime,
  type CreateMobileRealtimeOptions,
  type MobileRealtime,
} from "../realtime/mobile-realtime";
import { realtimeUrlForServer } from "../realtime/realtime-url";
import { createRealtimeSocketFactory } from "../realtime/socket";
import { createMobileFetch, type MobileFetchOptions } from "./mobile-fetch";

export interface MobileSdk {
  sdk: BrowserOmnyoSdk;
  realtime: MobileRealtime;
  fetch: typeof fetch;
}

export interface CreateMobileSdkOptions {
  fetch?: typeof fetch;
  onAuthFailure?: MobileFetchOptions["onAuthFailure"];
  onServerMoved?: MobileFetchOptions["onServerMoved"];
  realtime?: Omit<CreateMobileRealtimeOptions, "url">;
}

export function createMobileSdk(
  profile: Pick<ServerProfile, "serverUrl"> & { localAuthToken?: string },
  options: CreateMobileSdkOptions = {},
): MobileSdk {
  const baseFetch = options.fetch ?? ((input, init) => fetch(input, init));

  const authHeaders =
    profile.localAuthToken === undefined
      ? undefined
      : { "x-omnyo-local-token": profile.localAuthToken };

  const mobileFetch = createMobileFetch(baseFetch, {
    headers: authHeaders,
    onAuthFailure: options.onAuthFailure,
    onServerMoved: options.onServerMoved,
  });

  const sdk = createBrowserOmnyoSdk({
    baseUrl: profile.serverUrl,
    fetch: mobileFetch,
  });

  const realtime = createMobileRealtime({
    ...(authHeaders === undefined
      ? {}
      : { socketFactory: createRealtimeSocketFactory(authHeaders) }),
    ...options.realtime,
    url: realtimeUrlForServer(profile.serverUrl),
  });

  return { sdk, realtime, fetch: mobileFetch };
}

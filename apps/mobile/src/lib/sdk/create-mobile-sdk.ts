import {
  createMobileBrowserSdk,
  realtimeUrlForServer,
  type MobileBrowserSdk,
} from "@omnyo/sdk/mobile";
import type { ServerProfile } from "../profiles/profile";
import {
  createMobileRealtime,
  type CreateMobileRealtimeOptions,
  type MobileRealtime,
} from "../realtime/mobile-realtime";
import { createRealtimeSocketFactory } from "../realtime/socket";
import { verifyBotAccess } from "./bot-access";
import { createMobileFetch, type MobileFetchOptions } from "./mobile-fetch";

export interface MobileSdk {
  sdk: MobileBrowserSdk;
  realtime: MobileRealtime;
  fetch: typeof fetch;
  verifyBotAccess(id: string): Promise<boolean>;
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

  const sdk = createMobileBrowserSdk({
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

  return {
    sdk,
    realtime,
    fetch: mobileFetch,
    verifyBotAccess: (id) => verifyBotAccess(baseFetch, profile.serverUrl, id),
  };
}

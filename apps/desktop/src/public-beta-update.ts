import {
  PUBLIC_LINUX_RELEASE_URL,
  PUBLIC_MAC_APP_ID,
  PUBLIC_MAC_RELEASE_URL,
  PUBLIC_WINDOWS_RELEASE_URL,
} from "@omnyo/config/public-mac-release";

import type { DesktopAutoUpdateFeedConfig } from "./desktop-update-provider.js";

export const PUBLIC_BETA_UPDATE_APP_ID = PUBLIC_MAC_APP_ID;

export const PUBLIC_BETA_UPDATE_URL = PUBLIC_MAC_RELEASE_URL;

export const PUBLIC_BETA_WINDOWS_UPDATE_URL = PUBLIC_WINDOWS_RELEASE_URL;

export const PUBLIC_BETA_LINUX_UPDATE_URL = PUBLIC_LINUX_RELEASE_URL;

export function publicBetaUpdateFeed(
  platform: "macos" | "windows" | "linux" = "macos",
  arch: string = process.arch,
): DesktopAutoUpdateFeedConfig {
  if (platform === "windows") {
    return {
      provider: "generic",
      channel: arch === "arm64" ? "public-beta-arm64" : "public-beta",
      url: PUBLIC_BETA_WINDOWS_UPDATE_URL,
    };
  }

  if (platform === "linux") {
    return {
      provider: "generic",
      channel: "public-beta",
      url: PUBLIC_BETA_LINUX_UPDATE_URL,
    };
  }

  return {
    provider: "generic",
    channel: "public-beta",
    url: PUBLIC_BETA_UPDATE_URL,
  };
}

export function assertPublicBetaUpdatePolicy(
  feed: DesktopAutoUpdateFeedConfig,
  appId: string | undefined,
  platform: string,
): void {
  const isPublicChannel =
    feed.channel === "public-beta" || feed.channel === "public-beta-arm64";

  if (!isPublicChannel && appId !== PUBLIC_BETA_UPDATE_APP_ID) return;

  const validPlatformFeed =
    (platform === "macos" &&
      feed.channel === "public-beta" &&
      feed.url === PUBLIC_BETA_UPDATE_URL) ||
    (platform === "windows" &&
      (feed.channel === "public-beta" ||
        feed.channel === "public-beta-arm64") &&
      feed.url === PUBLIC_BETA_WINDOWS_UPDATE_URL) ||
    (platform === "linux" &&
      feed.channel === "public-beta" &&
      feed.url === PUBLIC_BETA_LINUX_UPDATE_URL);

  if (
    feed.provider !== "generic" ||
    appId !== PUBLIC_BETA_UPDATE_APP_ID ||
    !validPlatformFeed
  )
    throw new Error(
      "Public desktop update policy differs from the pinned distribution",
    );
}

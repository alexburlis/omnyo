export const RELEASES_REPOSITORY = "alexburlis/omnyo";

export const RELEASE_TAG = "macos";

export const ALIAS_ASSET_NAME = "Omnyo-macOS.zip";

export const FEED_NAME = "public-beta-mac.yml";

export const PUBLIC_MAC_APP_ID = "dev.omnyo.beta";

export const PUBLIC_MAC_TEAM_ID = "Z7T4C33A35";

export const PUBLIC_MAC_RELEASE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases/download/${RELEASE_TAG}/`;

export const WINDOWS_RELEASE_TAG = "windows";

export const WINDOWS_ALIAS_ASSET_NAMES = Object.freeze({
  x64: "Omnyo-Windows-x64.exe",
  arm64: "Omnyo-Windows-arm64.exe",
});

export const WINDOWS_FEED_NAMES = Object.freeze({
  x64: "public-beta.yml",
  arm64: "public-beta-arm64.yml",
});

export const PUBLIC_WINDOWS_RELEASE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases/download/${WINDOWS_RELEASE_TAG}/`;

export const LINUX_RELEASE_TAG = "linux";

export const LINUX_ALIAS_ASSET_NAMES = Object.freeze({
  x64: "Omnyo-Linux-x64.AppImage",
  arm64: "Omnyo-Linux-arm64.AppImage",
});

export const LINUX_FEED_NAMES = Object.freeze({
  x64: "public-beta-linux.yml",
  arm64: "public-beta-linux-arm64.yml",
});

export const PUBLIC_LINUX_RELEASE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases/download/${LINUX_RELEASE_TAG}/`;

export const ANDROID_RELEASE_TAG = "android";

export const ANDROID_PACKAGE_NAME = "com.omnyohq.app";

export const ANDROID_ALIAS_ASSET_NAME = "Omnyo-Android.apk";

export const ANDROID_METADATA_NAME = "latest.json";

export const PUBLIC_ANDROID_RELEASE_URL = `https://github.com/${RELEASES_REPOSITORY}/releases/download/${ANDROID_RELEASE_TAG}/`;

export const PUBLIC_IOS_TESTFLIGHT_URL =
  "https://testflight.apple.com/join/5FJT3CyH";

import {
  ANDROID_DOWNLOAD_URL,
  IOS_TESTFLIGHT_URL,
  LINUX_ARM64_DOWNLOAD_URL,
  LINUX_X64_DOWNLOAD_URL,
  MACOS_DOWNLOAD_URL,
  WINDOWS_ARM64_DOWNLOAD_URL,
  WINDOWS_X64_DOWNLOAD_URL,
} from "./site";

export type PlatformId = "mac" | "windows" | "linux" | "ios" | "android";

export interface PlatformSecondaryDownload {
  label: string;
  href: string;
  title: string;
}

export interface Platform {
  id: PlatformId;
  name: string;
  action: string;
  href: string;
  title?: string;
  external?: boolean;
  secondary?: PlatformSecondaryDownload;
  soon?: boolean;
}

export const PLATFORMS: readonly Platform[] = [
  {
    id: "mac",
    name: "Mac",
    action: "Apple Silicon .zip",
    href: MACOS_DOWNLOAD_URL,
    title: "Download Omnyo for Mac (Apple Silicon)",
  },
  {
    id: "windows",
    name: "Windows",
    action: "Unsigned x64 .exe",
    href: WINDOWS_X64_DOWNLOAD_URL,
    title: "Download unsigned Omnyo Windows x64 installer",
    secondary: {
      label: "ARM64 (unsigned)",
      href: WINDOWS_ARM64_DOWNLOAD_URL,
      title: "Download unsigned Omnyo Windows ARM64 installer",
    },
  },
  {
    id: "linux",
    name: "Linux",
    action: "x64 AppImage",
    href: LINUX_X64_DOWNLOAD_URL,
    title: "Download Omnyo Linux x64 AppImage",
    secondary: {
      label: "ARM64 AppImage",
      href: LINUX_ARM64_DOWNLOAD_URL,
      title: "Download Omnyo Linux ARM64 AppImage",
    },
  },
  {
    id: "ios",
    name: "iOS",
    action: "TestFlight",
    href: IOS_TESTFLIGHT_URL,
    title: "Join Omnyo on iOS via TestFlight",
    external: true,
  },
  {
    id: "android",
    name: "Android",
    action: "Direct APK (arm64)",
    href: ANDROID_DOWNLOAD_URL,
    title: "Download Omnyo Android APK (arm64-v8a)",
  },
];

export const PLATFORM_LINE =
  "Mac · Windows (unsigned) · Linux · iOS (TestFlight) · Android (APK)";

export const DOWNLOAD_DISCLOSURE =
  "Windows installers are unsigned (SmartScreen may warn). iOS installs via TestFlight; Android installs as a direct arm64-v8a APK.";

export const PLATFORMS_ANCHOR = "/#download";

export interface DirectDownload {
  id: PlatformId;
  label: string;
  tabletLabel?: string;
  note: string;
}

export const DIRECT_DOWNLOADS: readonly DirectDownload[] = [
  {
    id: "mac",
    label: "Download for Mac",
    note: "Apple Silicon · macOS 13 or later",
  },
  {
    id: "windows",
    label: "Download for Windows (unsigned)",
    note: "Unsigned x64 installer (SmartScreen may warn) · ARM64 below",
  },
  {
    id: "linux",
    label: "Download Linux AppImage",
    note: "x64 AppImage · ARM64 below",
  },
  {
    id: "ios",
    label: "Join iOS TestFlight",
    tabletLabel: "Join iPad TestFlight",
    note: "TestFlight · iPhone and iPad",
  },
  {
    id: "android",
    label: "Download Android APK",
    note: "Direct APK (arm64-v8a)",
  },
];

export const FALLBACK_DOWNLOAD = {
  label: "Get Omnyo",
  note: "Pick your platform below",
} as const;

export const platformHref = (id: PlatformId) =>
  PLATFORMS.find((platform) => platform.id === id)?.href;

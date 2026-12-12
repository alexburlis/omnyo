import {
  ALIAS_ASSET_NAME,
  ANDROID_ALIAS_ASSET_NAME,
  LINUX_ALIAS_ASSET_NAMES,
  PUBLIC_ANDROID_RELEASE_URL,
  PUBLIC_IOS_TESTFLIGHT_URL,
  PUBLIC_LINUX_RELEASE_URL,
  PUBLIC_MAC_RELEASE_URL,
  PUBLIC_WINDOWS_RELEASE_URL,
  RELEASES_REPOSITORY,
  WINDOWS_ALIAS_ASSET_NAMES,
} from "@omnyo/config/public-mac-release";

declare const __SITE_ORIGIN__: string;

export const SITE_URL = __SITE_ORIGIN__;

export const MACOS_DOWNLOAD_URL = PUBLIC_MAC_RELEASE_URL + ALIAS_ASSET_NAME;

export const WINDOWS_X64_DOWNLOAD_URL =
  PUBLIC_WINDOWS_RELEASE_URL + WINDOWS_ALIAS_ASSET_NAMES.x64;

export const WINDOWS_ARM64_DOWNLOAD_URL =
  PUBLIC_WINDOWS_RELEASE_URL + WINDOWS_ALIAS_ASSET_NAMES.arm64;

export const LINUX_X64_DOWNLOAD_URL =
  PUBLIC_LINUX_RELEASE_URL + LINUX_ALIAS_ASSET_NAMES.x64;

export const LINUX_ARM64_DOWNLOAD_URL =
  PUBLIC_LINUX_RELEASE_URL + LINUX_ALIAS_ASSET_NAMES.arm64;

export const IOS_TESTFLIGHT_URL = PUBLIC_IOS_TESTFLIGHT_URL;

export const ANDROID_DOWNLOAD_URL =
  PUBLIC_ANDROID_RELEASE_URL + ANDROID_ALIAS_ASSET_NAME;

export const PUBLIC_MAC_DOWNLOAD_PATH = "/api/public-mac-download";

export const PUBLIC_MAC_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:\+private\.\d+)?$/u;

export interface PublicMacDownload {
  version: string;
  url: string;
}

export function publicMacInstallerUrl(version: string): string {
  return new URL(
    encodeURIComponent(`omnyo-${version}-arm64.zip`),
    PUBLIC_MAC_RELEASE_URL,
  ).href;
}

export function parsePublicMacDownloadPayload(
  value: unknown,
): PublicMacDownload | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("version" in value) ||
    !("url" in value)
  ) {
    return null;
  }

  const { version, url } = value;

  if (
    typeof version !== "string" ||
    typeof url !== "string" ||
    !PUBLIC_MAC_VERSION_PATTERN.test(version)
  ) {
    return null;
  }

  const expectedUrl = publicMacInstallerUrl(version);

  if (url !== expectedUrl) return null;

  return { version, url: expectedUrl };
}

export const BB_URL = "https://github.com/get-bb/bb";

export const REPO_URL = `https://github.com/${RELEASES_REPOSITORY}`;

export const GITHUB_URL = `${REPO_URL}/releases`;

export const TERMS_URL = "/terms";

export const OPERATOR = {
  name: "Burlis Management GmbH",
  addressLines: ["Philippstraße 27", "52349 Düren", "Germany"],
  representative: "Alexander Burlis",
  registerCourt: "Amtsgericht Düren",
  commercialRegister: "HRB 7595",
  vatId: "DE316238171",
  phone: "+49 177 6436530",
  email: "hello@omnyohq.com",
} as const;

export const ABUSE_EMAIL = "abuse@omnyo.link";

export function unfurlMeta(
  title: string,
  description: string,
  path: string,
  image = {
    path: "/og.png",
    width: 2400,
    height: 1260,
    alt: "The Omnyo logo beside the words: Run Claude Code and Codex side by side. Free, MIT-licensed, on your own machines.",
  },
) {
  return [
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:type", content: "website" },
    { property: "og:url", content: `${SITE_URL}${path}` },
    { property: "og:site_name", content: "Omnyo" },
    { property: "og:image", content: `${SITE_URL}${image.path}` },
    { property: "og:image:width", content: String(image.width) },
    { property: "og:image:height", content: String(image.height) },
    {
      property: "og:image:alt",
      content: image.alt,
    },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: `${SITE_URL}${image.path}` },
  ];
}

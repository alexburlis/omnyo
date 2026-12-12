import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OsDownload } from "../home/os-download";
import { DownloadButton, DownloadPanel, PlatformRail } from "./download";
import {
  PublicMacDownloadProvider,
  fetchLatestPublicMacDownload,
} from "./mac-download-context";
import { parsePublicMacDownload } from "./mac-download.server";
import { PLATFORMS, PLATFORMS_ANCHOR, PLATFORM_LINE } from "./platforms";
import {
  ANDROID_DOWNLOAD_URL,
  IOS_TESTFLIGHT_URL,
  LINUX_ARM64_DOWNLOAD_URL,
  LINUX_X64_DOWNLOAD_URL,
  MACOS_DOWNLOAD_URL,
  PUBLIC_MAC_DOWNLOAD_PATH,
  WINDOWS_ARM64_DOWNLOAD_URL,
  WINDOWS_X64_DOWNLOAD_URL,
} from "./site";

const anchors = (html: string) =>
  [...html.matchAll(/<a\b[^>]*>/gu)].map((match) => match[0]);

describe("download controls", () => {
  it("links every supported device to its real build and labels TestFlight, Android APK, and unsigned Windows", () => {
    for (const size of ["md", "lg"] as const) {
      const html = renderToStaticMarkup(<DownloadButton size={size} />);
      const links = anchors(html);

      expect(links).toHaveLength(6);
      expect(html).not.toMatch(/<a (?![^>]*href=)/u);

      for (const link of links) {
        expect(link).toContain(`get-btn--${size}`);
      }

      expect(html).toContain(`href="${MACOS_DOWNLOAD_URL}"`);
      expect(html).toContain(`href="${WINDOWS_X64_DOWNLOAD_URL}"`);
      expect(html).toContain(`href="${LINUX_X64_DOWNLOAD_URL}"`);
      expect(html).toContain(`href="${IOS_TESTFLIGHT_URL}"`);
      expect(html).toContain(`href="${ANDROID_DOWNLOAD_URL}"`);
      expect(html).toContain(`href="${PLATFORMS_ANCHOR}"`);
      expect(html).toContain("Download for Windows (unsigned)");
      expect(html).toContain("Download Linux AppImage");
      expect(html).toContain("Join iOS TestFlight");
      expect(html).toContain("Join iPad TestFlight");
      expect(html).toContain("Download Android APK");
      expect(html).not.toContain("coming soon");
      expect(html).not.toMatch(/beta/iu);
    }
  });

  it("lists all five platforms including ARM64 variants and clear distribution labels", () => {
    const html = renderToStaticMarkup(<PlatformRail />);

    expect(anchors(html)).toHaveLength(7);
    expect(html).toContain(`href="${MACOS_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${WINDOWS_X64_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${WINDOWS_ARM64_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${LINUX_X64_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${LINUX_ARM64_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${IOS_TESTFLIGHT_URL}"`);
    expect(html).toContain(`href="${ANDROID_DOWNLOAD_URL}"`);
    expect(html).toContain("Unsigned x64 .exe");
    expect(html).toContain("ARM64 (unsigned)");
    expect(html).toContain("x64 AppImage");
    expect(html).toContain("ARM64 AppImage");
    expect(html).toContain("TestFlight");
    expect(html).toContain("Direct APK (arm64)");
    expect(html).not.toContain("is-soon");
    expect(html).not.toContain("App Store");
    expect(html).not.toMatch(/<a (?![^>]*href=)/u);
  });

  it("keeps the panel free of links without a destination and includes distribution disclosures", () => {
    const html = renderToStaticMarkup(<DownloadPanel />);

    expect(html).not.toMatch(/<a (?![^>]*href=)/u);
    expect(PLATFORM_LINE).toBe(
      "Mac · Windows (unsigned) · Linux · iOS (TestFlight) · Android (APK)",
    );
    expect(PLATFORMS.filter((platform) => platform.href)).toHaveLength(5);
    expect(html).toContain("Windows installers are unsigned");
    expect(html).toContain("iOS installs via TestFlight");
    expect(html).toContain("direct arm64-v8a APK");
  });

  it("wires hero OsDownload directly to all five builds with explicit labels", () => {
    const html = renderToStaticMarkup(<OsDownload />);

    expect(html).toContain(`href="${MACOS_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${WINDOWS_X64_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${LINUX_X64_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${IOS_TESTFLIGHT_URL}"`);
    expect(html).toContain(`href="${ANDROID_DOWNLOAD_URL}"`);
    expect(html).toContain(`href="${PLATFORMS_ANCHOR}"`);
    expect(html).toContain("Download (unsigned)");
    expect(html).toContain("Windows (unsigned)");
    expect(html).toContain("Join TestFlight");
    expect(html).toContain("iOS (TestFlight)");
    expect(html).toContain("Download APK");
    expect(html).toContain("Android (APK)");
    expect(html).toContain("Download AppImage");
  });

  it("pairs the Mac version with its versioned installer on both download controls", () => {
    const macDownload = parsePublicMacDownload(
      "version: 1.2.3\nfiles:\n  - url: omnyo-1.2.3-arm64.zip\n",
    );

    const html = renderToStaticMarkup(
      <DownloadPanel macDownload={macDownload} />,
    );

    expect(macDownload).toEqual({
      version: "1.2.3",
      url: new URL("omnyo-1.2.3-arm64.zip", MACOS_DOWNLOAD_URL).href,
    });
    expect(
      anchors(html).filter((link) => link.includes("omnyo-1.2.3-arm64.zip")),
    ).toHaveLength(2);
    expect(html.match(/v1\.2\.3/gu)).toHaveLength(2);
    expect(html).toContain(`href="${PLATFORMS_ANCHOR}"`);
  });

  it("omits a version when the feed names a different installer", () => {
    const macDownload = parsePublicMacDownload(
      "version: 1.2.3\nfiles:\n  - url: omnyo-1.2.2-arm64.zip\n",
    );

    const html = renderToStaticMarkup(
      <DownloadPanel macDownload={macDownload} />,
    );

    expect(macDownload).toBeNull();
    expect(html).not.toContain("v1.2.3");
    expect(html).toContain(`href="${MACOS_DOWNLOAD_URL}"`);
  });

  it("overrides older props with live PublicMacDownloadProvider state", () => {
    const older = parsePublicMacDownload(
      "version: 1.0.1\nfiles:\n  - url: omnyo-1.0.1-arm64.zip\n",
    );

    const live = parsePublicMacDownload(
      "version: 1.0.2\nfiles:\n  - url: omnyo-1.0.2-arm64.zip\n",
    );

    const html = renderToStaticMarkup(
      <PublicMacDownloadProvider initial={live}>
        <DownloadPanel macDownload={older} />
      </PublicMacDownloadProvider>,
    );

    expect(
      anchors(html).filter((link) => link.includes("omnyo-1.0.2-arm64.zip")),
    ).toHaveLength(2);
    expect(html).not.toContain("omnyo-1.0.1-arm64.zip");
    expect(html.match(/v1\.0\.2/gu)?.length).toBeGreaterThanOrEqual(2);
    expect(html).not.toContain("v1.0.1");
  });

  it("validates live JSON payloads and rejects tampered URLs", async () => {
    const valid = {
      version: "1.0.258",
      url: "https://github.com/alexburlis/omnyo/releases/download/macos/omnyo-1.0.258-arm64.zip",
    };

    const requests: string[] = [];

    const accepted = await fetchLatestPublicMacDownload(async (input) => {
      requests.push(String(input));

      return new Response(JSON.stringify(valid), { status: 200 });
    });

    expect(requests).toEqual([PUBLIC_MAC_DOWNLOAD_PATH]);
    expect(accepted).toEqual(valid);

    for (const invalid of [
      {
        version: "1.0.258",
        url: "https://evil.example/omnyo-1.0.258-arm64.zip",
      },
      {
        version: "1.0.258",
        url: "https://github.com/alexburlis/omnyo/releases/download/macos/omnyo-1.0.257-arm64.zip",
      },
      null,
      { version: "latest", url: MACOS_DOWNLOAD_URL },
    ]) {
      await expect(
        fetchLatestPublicMacDownload(
          async () => new Response(JSON.stringify(invalid), { status: 200 }),
        ),
      ).resolves.toBeNull();
    }

    await expect(
      fetchLatestPublicMacDownload(
        async () => new Response("", { status: 503 }),
      ),
    ).resolves.toBeNull();
  });
});

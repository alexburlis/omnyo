import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DownloadButton, DownloadPanel, PlatformRail } from "./download";
import {
  PublicMacDownloadProvider,
  fetchLatestPublicMacDownload,
} from "./mac-download-context";
import { parsePublicMacDownload } from "./mac-download.server";
import { PLATFORMS, PLATFORMS_ANCHOR, PLATFORM_LINE } from "./platforms";
import { MACOS_DOWNLOAD_URL, PUBLIC_MAC_DOWNLOAD_PATH } from "./site";

const anchors = (html: string) =>
  [...html.matchAll(/<a\b[^>]*>/gu)].map((match) => match[0]);

describe("download controls", () => {
  it("links Mac to its build and every other device to the platforms panel", () => {
    for (const size of ["md", "lg"] as const) {
      const html = renderToStaticMarkup(<DownloadButton size={size} />);
      const links = anchors(html);

      expect(links).toHaveLength(4);
      expect(html).not.toMatch(/<a (?![^>]*href=)/u);

      for (const link of links) {
        expect(link).toContain(`get-btn--${size}`);
        expect(
          link.includes(`href="${MACOS_DOWNLOAD_URL}"`) ||
            link.includes(`href="${PLATFORMS_ANCHOR}"`),
        ).toBe(true);
      }

      expect(html).toContain("Windows app coming soon");
      expect(html).toContain("iPhone app coming soon");
      expect(html).toContain("iPad app coming soon");
      expect(html).not.toContain("Download for Windows");
    }
  });

  it("lists every platform and renders the ones without a link as plain cells", () => {
    const html = renderToStaticMarkup(<PlatformRail />);

    expect(anchors(html)).toHaveLength(1);
    expect(anchors(html)[0]).toContain(`href="${MACOS_DOWNLOAD_URL}"`);
    expect(html.match(/get-rail-cell is-soon/gu)).toHaveLength(3);
    expect(html).not.toContain("App Store");
    expect(html).not.toMatch(/<a (?![^>]*href=)/u);
  });

  it("keeps the panel free of links without a destination", () => {
    const html = renderToStaticMarkup(<DownloadPanel />);

    expect(html).not.toMatch(/<a (?![^>]*href=)/u);
    expect(PLATFORM_LINE).toBe("Mac · Web · Windows, iOS and Android soon");
    expect(PLATFORMS.filter((platform) => platform.href)).toHaveLength(1);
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

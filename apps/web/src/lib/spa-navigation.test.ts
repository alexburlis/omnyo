import { describe, expect, it } from "vitest";

import { isSpaPath, resolveSpaTarget } from "./spa-navigation";

function fakeAnchor({
  href,
  currentHref = "https://omnyohq.com/features",
  target = "",
  rel = "",
  download = false,
  dataReload = false,
}: {
  href?: string;
  currentHref?: string;
  target?: string;
  rel?: string;
  download?: boolean;
  dataReload?: boolean;
}): HTMLAnchorElement {
  return {
    href: href ? new URL(href, currentHref).href : "",
    target,
    rel,
    getAttribute: (name: string) => (name === "href" ? (href ?? null) : null),
    hasAttribute: (name: string) =>
      (name === "download" && download) ||
      (name === "data-reload" && dataReload),
  } as unknown as HTMLAnchorElement;
}

describe("isSpaPath", () => {
  it("matches client-navigable website routes", () => {
    for (const path of [
      "/",
      "/features",
      "/features/inbox",
      "/guides/run-an-agent-on-a-schedule",
      "/compare/conductor-alternatives",
      "/explore",
      "/explore/plugins/browser-automation",
      "/workflows",
      "/workflows/weekly-content-feed",
      "/plugin-guide",
      "/privacy",
      "/terms",
      "/imprint",
      "/cookies",
      "/abuse",
    ]) {
      expect(isSpaPath(path)).toBe(true);
    }
  });

  it("excludes APIs, downloads, static files, and raw artifact routes", () => {
    for (const path of [
      "/api/consent-default",
      "/api/v0/health",
      "/_serverFn/abc",
      "/downloads/Omnyo-Weekly-Content-Feed-Setup.zip",
      "/releases/latest.json",
      "/assets/index-123.js",
      "/w/abcdef0123456789abcdef0123456789",
      "/ox/static/array.js",
      "/robots.txt",
      "/sitemap.xml",
      "/llms.txt",
      "/explore/catalog.json",
      "/explore/prompts/review-a-product-update/text",
      "/workflows/weekly-content-feed/file/abc123",
      "/workflows/weekly-content-feed/preview.png",
      "/explore/skills/foo/file/abc123",
    ]) {
      expect(isSpaPath(path)).toBe(false);
    }
  });
});

describe("resolveSpaTarget", () => {
  const current = "https://omnyohq.com/features?view=all";

  it("resolves same-origin SPA links with path, search, and hash", () => {
    expect(resolveSpaTarget(fakeAnchor({ href: "/" }), current)).toBe("/");
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/explore?type=prompt#top" }),
        current,
      ),
    ).toBe("/explore?type=prompt#top");
  });

  it("defers same-page hashes, external links, downloads, and non-SPA routes", () => {
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "#chapters", currentHref: current }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/features?view=all#chapters", currentHref: current }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "https://github.com/alexburlis/omnyo" }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/features/inbox", target: "_blank" }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/features/inbox", rel: "noopener external" }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/features/inbox", download: true }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/features/inbox", dataReload: true }),
        current,
      ),
    ).toBeNull();
    expect(
      resolveSpaTarget(
        fakeAnchor({ href: "/downloads/Omnyo-Weekly-Content-Feed-Setup.zip" }),
        current,
      ),
    ).toBeNull();
  });
});

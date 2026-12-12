import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { developerLinks } from "../docs/docs-areas";
import { WorkflowNavigation } from "../workflow-catalog/navigation";
import { guideMenu } from "./content-links";
import { PublicMacDownloadProvider } from "./mac-download-context";
import { parsePublicMacDownload } from "./mac-download.server";
import {
  ANDROID_DOWNLOAD_URL,
  GITHUB_URL,
  IOS_TESTFLIGHT_URL,
  LINUX_X64_DOWNLOAD_URL,
  MACOS_DOWNLOAD_URL,
  REPO_URL,
  WINDOWS_X64_DOWNLOAD_URL,
} from "./site";
import { SiteFooter, SiteNav } from "./site-chrome";

const DROPPED_LINKS = [
  'href="/marketplace',
  'href="/blog',
  'href="/changelog',
  'href="/compare',
  'href="/dashboard',
  'href="/download',
  'href="/brand',
  'href="/uninstall',
  "getbb.app",
];

const hrefs = (html: string) =>
  [...html.matchAll(/<a [^>]*href="([^"]+)"/gu)].map((match) => match[1]);

const section = (html: string, className: string) => {
  const start = html.indexOf(`class="${className}"`);
  const end = html.indexOf("</nav>", start);

  return html.slice(start, end);
};

describe("site navigation", () => {
  const guideHrefs = guideMenu().flatMap((item) =>
    "links" in item ? item.links.map((link) => link.href) : [item.href],
  );

  it("links features, every guide, GitHub and the macOS download", () => {
    const html = renderToStaticMarkup(<SiteNav />);

    for (const menu of ["site-nav-links", "site-nav-sheet"]) {
      expect(hrefs(section(html, menu))).toEqual(
        menu === "site-nav-links"
          ? ["/features", ...guideHrefs, REPO_URL]
          : ["/features", ...guideHrefs, GITHUB_URL],
      );
    }

    expect(html).toContain(`href="${MACOS_DOWNLOAD_URL}"`);
    expect(html).toContain("Download for Mac");
    expect(html).not.toContain("site-nav-cta");
    expect(html).not.toContain('href="#download"');
    expect(html).not.toMatch(/<a (?![^>]*href=)/u);

    expect(html).not.toMatch(/beta/iu);

    for (const dropped of DROPPED_LINKS) {
      expect(html).not.toContain(dropped);
    }
  });

  it("adds Workflows when the catalog is published", () => {
    const html = renderToStaticMarkup(
      <WorkflowNavigation.Provider value>
        <SiteNav current="workflows" path="/workflows" />
      </WorkflowNavigation.Provider>,
    );

    expect(hrefs(section(html, "site-nav-links"))).toEqual([
      "/features",
      ...guideHrefs,
      "/workflows",
      REPO_URL,
    ]);
    expect(html).toContain(
      'class="is-current" href="/workflows" aria-current="page">Workflows',
    );
  });

  it("marks Features as the current section in the mobile menu on detail pages", () => {
    const html = renderToStaticMarkup(
      <SiteNav current="features" path="/features/parallel-agents" />,
    );

    const mobile = section(html, "site-nav-sheet");
    expect(mobile).toContain('class="is-current" href="/features">Features');
    expect(mobile).not.toContain('href="/features" aria-current="page"');
  });

  it("marks the current section and page", () => {
    const html = renderToStaticMarkup(
      <SiteNav current="features" path="/features" />,
    );

    expect(html).toContain(
      'class="is-current" href="/features" aria-current="page">Features',
    );

    const guide = guideHrefs[0] ?? "";

    const onGuide = renderToStaticMarkup(
      <SiteNav current="guides" path={guide} />,
    );

    expect(onGuide).toContain('<summary class="is-current">Guides');
    expect(onGuide).toContain(`href="${guide}" aria-current="page"`);
  });
});

describe("site footer", () => {
  it("credits bb and links only pages the site serves", () => {
    const footer = renderToStaticMarkup(<SiteFooter current="/privacy" />);

    expect(footer).toContain('href="https://github.com/get-bb/bb">bb</a>');
    expect(footer).toContain("(MIT License)");
    expect(footer).not.toContain("original authors");
    expect(footer).toMatch(/© \d{4} Omnyo/u);
    expect(footer).toContain('href="/privacy" aria-current="page">Privacy');
    expect(footer).toContain('href="/terms"');
    expect(footer).toContain('href="/imprint"');
    expect(footer).toContain('href="/cookies"');
    expect(footer).toContain(`href="${GITHUB_URL}"`);
    expect(footer).toContain(`href="${MACOS_DOWNLOAD_URL}">Download for Mac`);
    expect(footer).toContain(
      `href="${WINDOWS_X64_DOWNLOAD_URL}">Windows (unsigned x64)`,
    );
    expect(footer).toContain(
      `href="${LINUX_X64_DOWNLOAD_URL}">Linux (x64 AppImage)`,
    );
    expect(footer).toContain(`href="${IOS_TESTFLIGHT_URL}">iOS (TestFlight)`);
    expect(footer).toContain(`href="${ANDROID_DOWNLOAD_URL}">Android (APK)`);
    expect(footer).toMatch(
      /<button type="button" class="site-footer-button" data-cookie-settings="true">Cookie settings<\/button>/u,
    );
    expect(footer).not.toContain("iubenda");
    expect(footer).not.toMatch(/open source/iu);

    for (const title of ["Product", "Guides", "Docs"]) {
      expect(footer).toContain(`<h2 class="footer-title">${title}</h2>`);
    }

    for (const link of developerLinks) {
      expect(footer).toContain(`href="${link.href}">${link.label}</a>`);
    }

    expect(footer).not.toContain("plugin-guide");

    for (const dropped of DROPPED_LINKS) {
      expect(footer).not.toContain(dropped);
    }
  });

  it("propagates live macOS release version and asset URL to nav and footers", () => {
    const live = parsePublicMacDownload(
      "version: 1.0.258\nfiles:\n  - url: omnyo-1.0.258-arm64.zip\n",
    );

    const navHtml = renderToStaticMarkup(
      <PublicMacDownloadProvider initial={live}>
        <SiteNav />
      </PublicMacDownloadProvider>,
    );

    expect(navHtml).toContain("omnyo-1.0.258-arm64.zip");
    expect(navHtml).toContain('title="Download Omnyo 1.0.258 for Mac"');
    expect(navHtml).not.toContain(MACOS_DOWNLOAD_URL);

    const siteFooterHtml = renderToStaticMarkup(
      <PublicMacDownloadProvider initial={live}>
        <SiteFooter current="/privacy" />
      </PublicMacDownloadProvider>,
    );

    expect(siteFooterHtml).toContain(
      'href="https://github.com/alexburlis/omnyo/releases/download/macos/omnyo-1.0.258-arm64.zip"',
    );
    expect(siteFooterHtml).toContain("Download for Mac (v1.0.258)");
    expect(siteFooterHtml).not.toContain(MACOS_DOWNLOAD_URL);

    const homeFooterHtml = renderToStaticMarkup(
      <PublicMacDownloadProvider initial={live}>
        <SiteFooter variant="home" />
      </PublicMacDownloadProvider>,
    );

    expect(homeFooterHtml).toContain("omnyo-1.0.258-arm64.zip");
    expect(homeFooterHtml).toContain("Version 1.0.258 for macOS");
    expect(homeFooterHtml).not.toContain(MACOS_DOWNLOAD_URL);
  });
});

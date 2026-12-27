import { afterEach, describe, expect, it, vi } from "vitest";

import {
  installSpaNavigation,
  isSpaPath,
  resolveSpaTarget,
} from "./spa-navigation";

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
      "/docs",
      "/docs/plugins",
      "/docs/plugins/composer",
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
      "/explore/skills/foo/item/bar/abc123",
      "/explore/skills/foo/zip/abc123",
    ]) {
      expect(isSpaPath(path)).toBe(false);
    }
  });
});

describe("resolveSpaTarget", () => {
  const current = "https://omnyohq.com/features?view=all";

  it("leaves skill item and archive requests to the browser", () => {
    for (const href of [
      "/explore/skills/foo/item/bar/abc123",
      "/explore/skills/foo/item/bar/abc123?format=pack",
      "/explore/skills/foo/item/bar/abc123?format=zip",
      "/explore/skills/foo/zip/abc123",
    ]) {
      expect(resolveSpaTarget(fakeAnchor({ href }), current)).toBeNull();
    }
  });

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
        fakeAnchor({
          href: "/features?view=all#chapters",
          currentHref: current,
        }),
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

class FakeDetails extends EventTarget {
  open = false;
  classes: Set<string>;
  guideAnchor: HTMLAnchorElement | null = null;

  constructor(classes: string[]) {
    super();
    this.classes = new Set(classes);
  }

  get classList() {
    return {
      contains: (name: string) => this.classes.has(name),
    };
  }

  querySelector(selector: string) {
    return selector === 'a[href^="/guides/"]' ? this.guideAnchor : null;
  }
}

describe("installSpaNavigation", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setupDom({
    readyState,
    pathname = "/features",
    navAnchors = [],
  }: {
    readyState: DocumentReadyState;
    pathname?: string;
    navAnchors?: Array<HTMLAnchorElement & { hiddenDetails?: boolean }>;
  }) {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();

    const head = {
      querySelectorAll: () => [],
      append: vi.fn(),
    };

    const windowMock = Object.assign(winTarget, {
      location: new URL(`https://omnyohq.com${pathname}`),
    });

    const documentMock = Object.assign(docTarget, {
      readyState,
      head,
      querySelectorAll: (selector: string) =>
        selector === "header.site-nav a[href]" ? navAnchors : [],
    });

    vi.stubGlobal("window", windowMock);
    vi.stubGlobal("document", documentMock);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("Element", EventTarget);
    vi.stubGlobal("HTMLDetailsElement", FakeDetails);

    return { windowMock, documentMock };
  }

  it("defers idle preloading until load + settle and skips closed dropdown links", async () => {
    vi.useFakeTimers();

    const preloadRoute = vi.fn<
      (target: { to: string; href: string }) => Promise<never[]>
    >(async () => []);

    const makeNavAnchor = (href: string, hiddenDetails: boolean) =>
      Object.assign(fakeAnchor({ href }), {
        closest: (selector: string) =>
          selector === "details:not([open])" && hiddenDetails ? {} : null,
      });

    const { windowMock } = setupDom({
      readyState: "loading",
      pathname: "/features",
      navAnchors: [
        makeNavAnchor("/", false),
        makeNavAnchor("/guides/hidden-item", true),
        makeNavAnchor("/workflows", false),
      ],
    });

    const cleanup = installSpaNavigation({
      preloadRoute,
      navigate: vi.fn(async () => {}),
    } as never);

    vi.advanceTimersByTime(3000);
    expect(preloadRoute).not.toHaveBeenCalled();

    windowMock.dispatchEvent(new Event("load"));
    vi.advanceTimersByTime(1100);
    expect(preloadRoute).not.toHaveBeenCalled();

    vi.advanceTimersByTime(600);
    await Promise.resolve();

    expect(preloadRoute.mock.calls.map(([arg]) => arg)).toEqual([
      { to: "/features/inbox", href: "/features/inbox" },
      { to: "/", href: "/" },
      { to: "/workflows", href: "/workflows" },
    ]);

    cleanup();
  });

  it("preloads guides when opening header.site-nav details.site-nav-menu", async () => {
    const preloadRoute = vi.fn<
      (target: { to: string; href: string }) => Promise<never[]>
    >(async () => []);

    const { documentMock } = setupDom({
      readyState: "complete",
      pathname: "/",
    });

    const cleanup = installSpaNavigation({
      preloadRoute,
      navigate: vi.fn(async () => {}),
    } as never);

    const details = new FakeDetails(["site-nav-menu"]);
    details.open = true;
    details.guideAnchor = fakeAnchor({
      href: "/guides/run-an-agent-on-a-schedule",
      currentHref: "https://omnyohq.com/",
    });

    const event = new Event("toggle");
    Object.defineProperty(event, "target", { value: details });
    documentMock.dispatchEvent(event);

    await Promise.resolve();
    expect(preloadRoute).toHaveBeenCalledWith({
      to: "/guides/run-an-agent-on-a-schedule",
      href: "/guides/run-an-agent-on-a-schedule",
    });

    cleanup();
  });
});

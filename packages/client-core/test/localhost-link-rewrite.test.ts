import { describe, expect, it } from "vitest";
import {
  parseLoopbackPreviewUrl,
  resolveOwnerLoopbackHref,
  rewriteLocalhostLinkHref,
} from "../src/localhost-link-rewrite.js";

describe("device-aware preview links", () => {
  const href = "http://localhost:4399/compare/superwhisper?debug=1#ready";
  const remoteBaseUrl = "/preview/prv_original_host";
  it.each([
    [
      "http://localhost:4399/compare/superwhisper?debug=1#ready",
      "http://localhost:4399/compare/superwhisper?debug=1#ready",
    ],
    [
      "http://127.0.0.1:4399/compare/superwhisper?debug=1#ready",
      "http://localhost:4399/compare/superwhisper?debug=1#ready",
    ],
    [
      "http://[::1]:4399/compare/superwhisper?debug=1#ready",
      "http://localhost:4399/compare/superwhisper?debug=1#ready",
    ],
    [
      "https://127.0.0.1:8443/compare/superwhisper?debug=1#ready",
      "https://127.0.0.1:8443/compare/superwhisper?debug=1#ready",
    ],
    [
      "https://[::1]:8443/compare/superwhisper?debug=1#ready",
      "https://[::1]:8443/compare/superwhisper?debug=1#ready",
    ],
  ])(
    "normalizes owner HTTP loopback links to localhost while preserving TLS hosts: %s",
    (input, expected) => {
      expect(
        rewriteLocalhostLinkHref({
          enabled: true,
          href: input,
          sourceHostId: "mac",
          viewerHostId: "mac",
          remoteBaseUrl,
        }),
      ).toBe(expected);
      expect(
        resolveOwnerLoopbackHref({
          href: input,
          sourceHostId: "mac",
          viewerHostId: "mac",
        }),
      ).toBe(expected);
    },
  );
  it("supports overriding route parts in resolveOwnerLoopbackHref and rejects unproven viewers", () => {
    expect(
      resolveOwnerLoopbackHref({
        href: "http://127.0.0.1:4399/initial?a=1#old",
        sourceHostId: "mac",
        viewerHostId: "mac",
        pathname: "/next/page",
        search: "?b=2",
        hash: "#new",
      }),
    ).toBe("http://localhost:4399/next/page?b=2#new");
    expect(
      resolveOwnerLoopbackHref({
        href: "http://[::1]:4399/initial",
        sourceHostId: "mac",
        viewerHostId: "phone",
      }),
    ).toBeNull();
    expect(
      resolveOwnerLoopbackHref({
        href: "https://example.com/initial",
        sourceHostId: "mac",
        viewerHostId: "mac",
      }),
    ).toBeNull();
  });
  it.each(["phone", null, undefined, ""])(
    "uses Omnyo access for a different or unproven viewer %s",
    (viewerHostId) => {
      expect(
        rewriteLocalhostLinkHref({
          enabled: true,
          href,
          sourceHostId: "mac",
          viewerHostId,
          remoteBaseUrl,
        }),
      ).toBe(`${remoteBaseUrl}/compare/superwhisper?debug=1#ready`);
    },
  );
  it("never invents a coordinator hostname with a development port", () => {
    expect(rewriteLocalhostLinkHref({ enabled: true, href })).toBe(href);
  });
  it.each(["http://127.0.0.1:4399/a?q=1#x", "https://[::1]:8443/a?q=1#x"])(
    "preserves paths, query and fragment for %s",
    (href) => {
      expect(
        rewriteLocalhostLinkHref({ enabled: true, href, remoteBaseUrl }),
      ).toBe(`${remoteBaseUrl}/a?q=1#x`);
    },
  );
  it("keeps two owners on the same port separate", () => {
    expect(
      rewriteLocalhostLinkHref({
        enabled: true,
        href,
        sourceHostId: "air",
        viewerHostId: "mac",
        remoteBaseUrl: "/preview/prv_air",
      }),
    ).toBe("/preview/prv_air/compare/superwhisper?debug=1#ready");
  });
  it.each([
    "https://example.com/docs",
    "mailto:hi@example.com",
    "/projects/proj_123",
    "file:///workspace/app.ts",
    "http://localhost.evil:4399/",
    "http://user:password@localhost:4399/",
    "ftp://localhost:4399/",
    "not a url",
    undefined,
  ])("leaves other links unchanged: %s", (href) => {
    expect(parseLoopbackPreviewUrl(href)).toBeNull();
    expect(
      rewriteLocalhostLinkHref({ enabled: true, href, remoteBaseUrl }),
    ).toBe(href);
  });
  it("honors an explicit disabled preference", () => {
    expect(
      rewriteLocalhostLinkHref({ enabled: false, href, remoteBaseUrl }),
    ).toBe(href);
  });
});

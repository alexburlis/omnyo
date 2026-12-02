// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { sameOriginWorkerUrl } from "./same-origin-worker-url";

describe("sameOriginWorkerUrl", () => {
  it("keeps same-origin URLs and root-relative paths untouched", () => {
    const same = new URL("/assets/worker.js?v=1", window.location.origin);

    expect(sameOriginWorkerUrl(same).href).toBe(same.href);
    expect(sameOriginWorkerUrl("/assets/worker.js").href).toBe(
      `${window.location.origin}/assets/worker.js`,
    );
  });

  it("rewrites cross-origin CDN asset URLs onto window.location.origin", () => {
    const cdnHref =
      "https://assets.omnyo.link/assets/markdown-parse.worker-abc123.js?foo=1";

    expect(sameOriginWorkerUrl(new URL(cdnHref)).href).toBe(
      `${window.location.origin}/assets/markdown-parse.worker-abc123.js?foo=1`,
    );
    expect(sameOriginWorkerUrl(cdnHref).href).toBe(
      `${window.location.origin}/assets/markdown-parse.worker-abc123.js?foo=1`,
    );
  });
});

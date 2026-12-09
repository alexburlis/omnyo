import { describe, expect, it } from "vitest";

import { siteUsageEventSchema } from "../src/site-usage.js";
import { parseSiteUsageEvent } from "../src/site-usage-client.js";

describe("parseSiteUsageEvent", () => {
  it("accepts the same valid events as the Zod schema", () => {
    const samples = [
      { name: "route_view", route: "home" },
      { name: "download_click", os: "mac" },
      { name: "marketplace_results", count: "21-100" },
      { name: "listing_open", kind: "skill" },
      { name: "install_intent", kind: "connector" },
    ];

    for (const sample of samples) {
      const schemaResult = siteUsageEventSchema.safeParse(sample);

      expect(schemaResult.success).toBe(true);
      expect(parseSiteUsageEvent(sample)).toEqual(sample);
    }
  });

  it("rejects invalid payloads, bad enum values, and extra keys", () => {
    const invalid = [
      null,
      undefined,
      "route_view",
      [],
      {},
      { name: "unknown_event", route: "home" },
      { name: "route_view", route: "nonexistent" },
      { name: "route_view", route: "home", extra: 1 },
      { name: "download_click", os: "linux" },
      { name: "marketplace_results", count: "999" },
      { name: "listing_open", kind: "theme" },
      { name: "install_intent", kind: 123 },
    ];

    for (const sample of invalid) {
      expect(siteUsageEventSchema.safeParse(sample).success).toBe(false);
      expect(parseSiteUsageEvent(sample)).toBeNull();
    }
  });
});

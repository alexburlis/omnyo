import { describe, expect, it } from "vitest";
import { loadServerConfig } from "../src/server.js";
import { parseUsageCollectorOrigin } from "../src/usage-collector-url.js";

describe("collector configuration", () => {
  it("ignores legacy PostHog destination in runtime settings and preserves disablement", () => {
    expect(
      loadServerConfig({
        mode: "prod",
        homeDir: "/fixture",
        env: { OMNYO_POSTHOG_API_KEY: "old-project" },
      }).OMNYO_USAGE_COLLECTOR_URL,
    ).toBe("https://omnyo.link");
    expect(
      loadServerConfig({
        mode: "prod",
        homeDir: "/fixture",
        env: { OMNYO_USAGE_COLLECTOR_URL: "" },
      }).OMNYO_USAGE_COLLECTOR_URL,
    ).toBeUndefined();
    expect(
      loadServerConfig({
        mode: "prod",
        homeDir: "/fixture",
        env: { OMNYO_POSTHOG_API_KEY: "", OMNYO_TELEMETRY: "true" },
      }).OMNYO_TELEMETRY,
    ).toBe(false);
  });

  it("requires an explicit collector origin and never infers a region", () => {
    expect(parseUsageCollectorOrigin(undefined)).toBeUndefined();
    expect(
      loadServerConfig({ mode: "prod", homeDir: "/fixture", env: {} })
        .OMNYO_USAGE_COUNT_REGION,
    ).toBeUndefined();
    expect(
      loadServerConfig({
        mode: "prod",
        homeDir: "/fixture",
        env: {
          OMNYO_USAGE_COLLECTOR_URL: "https://usage.example.test/",
          OMNYO_USAGE_COUNT_REGION: "us",
        },
      }),
    ).toMatchObject({
      OMNYO_USAGE_COLLECTOR_URL: "https://usage.example.test",
      OMNYO_USAGE_COUNT_REGION: "US",
    });
    expect(parseUsageCollectorOrigin("http://127.0.0.1:9999")).toBe(
      "http://127.0.0.1:9999",
    );

    for (const origin of [
      "http://usage.example.test",
      "https://user@usage.example.test",
      "https://usage.example.test/path",
      "https://usage.example.test/?token=x",
      "https://usage.example.test/#",
      "#",
    ])
      expect(() => parseUsageCollectorOrigin(origin)).toThrow();
  });
});

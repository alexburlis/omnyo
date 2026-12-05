import { describe, expect, it } from "vitest";
import { sentryNavBadge } from "../src/ui/badge";

describe("Sentry SDK badge", () => {
  const badge = { count: 201, watchedRoutes: 2, freshness: "live", lastSyncedAt: null } as const;
  it("keeps watched-route totals informational without inventing assigned-owner counts", () => {
    expect(sentryNavBadge(badge)).toEqual({
      count: 201,
      tone: "info",
      stale: false,
      label: "201 open Sentry issues",
    });
  });
  it("describes stale and partial data without turning it amber", () => {
    expect(sentryNavBadge({ ...badge, freshness: "partial" })).toEqual({
      count: 201,
      tone: "info",
      stale: true,
      label: "Last known: 201 open Sentry issues · partial data",
    });
    expect(sentryNavBadge(badge, true)).toMatchObject({ tone: "info", stale: true });
  });
  it("omits an unconfigured badge", () => {
    expect(sentryNavBadge({ ...badge, count: 0, freshness: "unconfigured" })).toBeNull();
  });
});

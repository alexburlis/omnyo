import { describe, expect, it } from "vitest";
import { isLive } from "../src/index.js";

describe("isLive", () => {
  const base = { now: 1_000_000, offlineAfterMs: 90_000 };

  it("trusts the tunnel object over a stale or fresh timestamp", () => {
    expect(isLive({ ...base, lastSeenMs: null, tunnelConnected: true })).toBe(
      true,
    );
    expect(
      isLive({ ...base, lastSeenMs: base.now - 1_000, tunnelConnected: false }),
    ).toBe(false);
  });

  it("falls back to the timestamp window when the tunnel object is unknown", () => {
    expect(
      isLive({ ...base, lastSeenMs: base.now - 89_000, tunnelConnected: null }),
    ).toBe(true);
    expect(
      isLive({ ...base, lastSeenMs: base.now - 90_000, tunnelConnected: null }),
    ).toBe(false);
    expect(isLive({ ...base, lastSeenMs: null, tunnelConnected: null })).toBe(
      false,
    );
  });
});

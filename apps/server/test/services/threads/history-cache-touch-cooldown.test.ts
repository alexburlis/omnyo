import { describe, expect, it } from "vitest";
import {
  HISTORY_CACHE_TOUCH_COOLDOWN_MS,
  selectUncooledHistoryCacheTouchKeys,
} from "../../../src/services/threads/history-cache-writer.js";

describe("selectUncooledHistoryCacheTouchKeys", () => {
  it("deduplicates repeated keys within the cooldown window and allows re-touch after expiry", () => {
    const tracked = new Map<string, number>();

    expect(
      selectUncooledHistoryCacheTouchKeys(tracked, ["a", "b", "a"], 1_000),
    ).toEqual(["a", "b"]);

    expect(
      selectUncooledHistoryCacheTouchKeys(
        tracked,
        ["a", "b", "c"],
        1_000 + HISTORY_CACHE_TOUCH_COOLDOWN_MS - 1,
      ),
    ).toEqual(["c"]);

    expect(
      selectUncooledHistoryCacheTouchKeys(
        tracked,
        ["a", "b"],
        1_000 + HISTORY_CACHE_TOUCH_COOLDOWN_MS,
      ),
    ).toEqual(["a", "b"]);
  });

  it("bounds tracked keys at maxTrackedKeys using LRU eviction order", () => {
    const tracked = new Map<string, number>();
    selectUncooledHistoryCacheTouchKeys(
      tracked,
      ["k1", "k2", "k3"],
      100,
      60_000,
      3,
    );
    selectUncooledHistoryCacheTouchKeys(tracked, ["k4"], 200, 60_000, 3);

    expect(tracked.size).toBe(3);
    expect(tracked.has("k1")).toBe(false);
    expect(tracked.has("k2")).toBe(true);
    expect(tracked.has("k3")).toBe(true);
    expect(tracked.has("k4")).toBe(true);
  });
});

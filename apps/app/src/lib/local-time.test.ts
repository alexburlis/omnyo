import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLocalTimestamp } from "./local-time";

describe("formatLocalTimestamp", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the current time zone again on the next render task", async () => {
    const date = new Date("2026-01-01T04:05:06Z");

    for (const zone of ["America/Los_Angeles", "Asia/Tokyo"]) {
      vi.stubEnv("TZ", zone);
      expect(formatLocalTimestamp(date, "yearMonthDay")).toBe(
        date.toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          year: "numeric",
        }),
      );

      for (const timeStyle of ["short", "long"] as const) {
        expect(
          formatLocalTimestamp(
            date,
            timeStyle === "short" ? "fullShort" : "fullLong",
          ),
        ).toBe(
          date.toLocaleString(undefined, { dateStyle: "full", timeStyle }),
        );
      }

      await Promise.resolve();
    }
  });

  it("keeps the native label for invalid dates", () => {
    const invalid = new Date(Number.NaN);
    expect(formatLocalTimestamp(invalid, "monthDay")).toBe(
      invalid.toLocaleDateString(),
    );
  });
});

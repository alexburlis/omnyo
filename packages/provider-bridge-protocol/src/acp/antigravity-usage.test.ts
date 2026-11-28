import { describe, expect, it } from "vitest";
import { normalizeAntigravityUsage } from "./antigravity-usage.js";

describe("normalizeAntigravityUsage", () => {
  it("converts remaining fractions into used percentages and drops epoch-zero reset times", () => {
    const result = normalizeAntigravityUsage({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.75,
                  reset_time: "2026-12-04T21:31:32Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0,
                  reset_time: "2026-11-29T00:18:50Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 1,
                  reset_time: "1970-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });

    expect(result).toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountEmail: null,
        planLabel: null,
        windows: [
          {
            label: "Gemini Models · Weekly",
            usedPercent: 25,
            resetsAt: "2026-12-04T21:31:32.000Z",
          },
          {
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-11-29T00:18:50.000Z",
          },
          {
            label: "Claude and GPT models · Weekly",
            usedPercent: 0,
            resetsAt: null,
          },
        ],
      },
    });
  });

  it("returns an error status when the CLI payload is malformed or failed", () => {
    expect(normalizeAntigravityUsage({ status: "ERROR" })).toMatchObject({
      supported: true,
      usage: { status: "error" },
    });
    expect(
      normalizeAntigravityUsage({
        status: "SUCCESS",
        command: { name: "usage", data: { groups: [] } },
      }),
    ).toMatchObject({
      supported: true,
      usage: { status: "error" },
    });
  });
});

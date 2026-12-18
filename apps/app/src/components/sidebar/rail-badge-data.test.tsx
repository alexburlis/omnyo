// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailBadgeRowIndicator } from "./RailBadgeRowIndicator";
import {
  aggregateRailBadges,
  railAttentionBadge,
  railBadgeLabel,
  railSpaceBadge,
  railToolBadge,
} from "./rail-badge-data";

afterEach(cleanup);

describe("rail marks only waiting work", () => {
  it.each([undefined, "info"] as const)(
    "keeps %s counts, dots, running and stale state off the rail",
    (tone) => {
      const badge = { count: 48, dot: true, tone, running: 8, stale: true };

      expect(railSpaceBadge(badge)).toBeUndefined();
      expect(railToolBadge(badge)).toBeUndefined();
    },
  );

  it("counts waiting items on an app and lets a failure set the colour", () => {
    expect(railSpaceBadge({ count: 120, tone: "attention" })).toEqual({
      count: 120,
      tone: "attention",
    });
    expect(
      railSpaceBadge(railAttentionBadge({ needs: 2, failed: 1, running: 9 })),
    ).toEqual({ count: 3, tone: "failed" });
  });

  it("marks a tool with a dot, and not at all when nothing waits", () => {
    expect(railToolBadge({ count: 3, tone: "failed" })).toEqual({
      tone: "failed",
    });
    expect(railToolBadge({ count: 2, tone: "attention" })).toEqual({
      tone: "attention",
    });
    expect(railToolBadge({ count: 0, tone: "failed" })).toBeUndefined();
  });

  it("keeps tool totals muted in launcher rows and adds a dot only for owner attention", () => {
    const { container, rerender } = render(
      <RailBadgeRowIndicator
        badge={{ count: 48, tone: "info", stale: true }}
      />,
    );

    expect(screen.getByText("48").className).toContain("text-muted-foreground");
    expect(container.querySelector("[data-rail-row-indicator]")).toBeNull();
    rerender(<RailBadgeRowIndicator badge={{ count: 2, tone: "attention" }} />);
    expect(
      container.querySelector("[data-rail-row-indicator=attention]"),
    ).toBeTruthy();
  });
  it("aggregates only folded waiting counts, including failed ones once", () => {
    const aggregate = aggregateRailBadges([
      { count: 48, tone: "info" },
      { count: 2, tone: "attention" },
      { count: 1, tone: "failed", stale: true },
      { running: 9 },
    ]);

    expect(aggregate).toMatchObject({ count: 3, tone: "failed" });
    expect(railBadgeLabel(aggregate)).toBe(
      "3 waiting for you · includes failures",
    );
    expect(
      aggregateRailBadges([{ count: 20, tone: "info", stale: true }]),
    ).toBeUndefined();
  });
});

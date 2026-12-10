// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailBadge, RailBadgeRowIndicator } from "./RailBadge";
import {
  aggregateRailBadges,
  railAttentionBadge,
  railBadgeLabel,
} from "./rail-badge-data";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-window-vibrancy");
  document
    .querySelectorAll("style[data-rail-badge-test]")
    .forEach((style) => style.remove());
});

describe("rail marks only waiting work", () => {
  it.each([undefined, "info"] as const)(
    "keeps %s counts, dots, running and stale state off the rail",
    (tone) => {
      const { container } = render(
        <RailBadge
          kind="tool"
          badge={{ count: 48, dot: true, tone, running: 8, stale: true }}
        />,
      );

      expect(container.querySelector("[data-rail-badge]")).toBeNull();
    },
  );
  it("caps the single amber space count and keeps opaque backdrop separation", () => {
    const { container } = render(
      <RailBadge kind="space" badge={{ count: 120, tone: "attention" }} />,
    );

    const mark = container.querySelector("[data-rail-badge]");
    expect(mark?.textContent).toBe("99+");
    expect(mark?.classList.contains("bg-attention")).toBe(true);
    expect(mark?.classList.contains("ring-2")).toBe(true);
    expect(mark?.classList.contains("ring-(--omnyo-rail-surface)")).toBe(true);
  });
  it("cuts the face beneath a mark instead of painting an opaque ring over native material", () => {
    const style = document.createElement("style");
    style.dataset.railBadgeTest = "";
    style.textContent = readFileSync(
      resolve(__dirname, "RailBadge.css"),
      "utf8",
    );
    document.head.append(style);

    const { container } = render(
      <button>
        <span data-rail-badge-face="">Project</span>
        <RailBadge kind="project" badge={{ count: 1, tone: "attention" }} />
      </button>,
    );

    const face = container.querySelector("[data-rail-badge-face]");
    const mark = container.querySelector("[data-rail-badge]");

    if (!face || !mark) throw new Error("Missing real badge face or mark");
    expect(getComputedStyle(face).maskImage).toBe("");
    document.documentElement.setAttribute("data-window-vibrancy", "");
    expect(getComputedStyle(face).maskImage).toContain("radial-gradient");
    expect(
      getComputedStyle(mark)
        .getPropertyValue("--tw-ring-shadow")
        .replace(/\s/g, ""),
    ).toBe("00#0000");
  });

  it("uses one 9px project dot with failed precedence and no number", () => {
    const { container } = render(
      <RailBadge
        kind="project"
        badge={railAttentionBadge({ needs: 2, failed: 1, running: 9 })}
      />,
    );

    const mark = container.querySelector("[data-rail-badge]");
    expect(mark?.getAttribute("data-tone")).toBe("failed");
    expect(mark?.textContent).toBe("");
    expect(mark?.classList.contains("size-[9px]")).toBe(true);
  });
  it("shows a destructive dot on failed tool badges, amber otherwise, and no mark for zero", () => {
    const { container, rerender } = render(
      <RailBadge kind="tool" badge={{ count: 3, tone: "failed" }} />,
    );

    const mark = container.querySelector("[data-rail-badge]");
    expect(mark?.classList.contains("bg-destructive")).toBe(true);
    expect(mark?.classList.contains("size-[7px]")).toBe(true);
    expect(mark?.textContent).toBe("");
    rerender(<RailBadge kind="tool" badge={{ count: 2, tone: "attention" }} />);
    expect(
      container
        .querySelector("[data-rail-badge]")
        ?.classList.contains("bg-attention"),
    ).toBe(true);
    rerender(<RailBadge kind="tool" badge={{ count: 0, tone: "failed" }} />);
    expect(container.querySelector("[data-rail-badge]")).toBeNull();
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

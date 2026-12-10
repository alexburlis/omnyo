// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { TimelineTitle } from "@omnyo/thread-view";
import { afterEach, describe, expect, it } from "vitest";
import { TimelineTitleView } from "./TimelineTitleView";

afterEach(cleanup);

function title(
  segments: { text: string; shimmer?: boolean; truncate?: boolean }[],
): TimelineTitle {
  return {
    segments: segments.map((segment) => ({
      text: segment.text,
      em: false,
      shimmer: segment.shimmer ?? false,
      truncate: segment.truncate ?? false,
    })),
    decorations: [],
    tone: "default",
    action: null,
    plain: segments.map((segment) => segment.text).join(" "),
  };
}

describe("TimelineTitleView", () => {
  it("lets a lone shimmering segment shrink and ellipsize in a narrow pane", () => {
    render(
      <TimelineTitleView
        title={title([{ text: "Waiting for permissions", shimmer: true }])}
      />,
    );

    const shimmer = screen.getByText("Waiting for permissions");
    expect(shimmer.className).toContain("animate-shine");
    expect(shimmer.className).toContain("truncate");
    expect(shimmer.className).toContain("min-w-0");
    expect(shimmer.className).not.toContain("shrink-0");
    expect(shimmer.className).not.toContain("shrink-[0.001]");
  });

  it("shrinks a shimmering title from its detail, then its connector, then its verb", () => {
    render(
      <TimelineTitleView
        title={title([
          { text: "Waiting for permission", shimmer: true },
          { text: "to use" },
          { text: "some-tool", truncate: true },
        ])}
      />,
    );

    const shimmer = screen.getByText("Waiting for permission");
    const connector = screen.getByText("to use");
    const detail = screen.getByText("some-tool");

    expect(shimmer.className).toContain("animate-shine");
    expect(shimmer.className).toContain("truncate");
    expect(shimmer.className).not.toMatch(/\bshrink-/);
    expect(connector.className).toContain("truncate");
    expect(connector.className).toContain("shrink-[1000000]");
    expect(detail.className).toContain("shrink-[1000000000]");
  });

  it("keeps the verb fixed and only the detail shrinking in titles without a shimmer", () => {
    render(
      <TimelineTitleView
        title={title([
          { text: "Ran" },
          { text: "pnpm exec turbo run build", truncate: true },
        ])}
      />,
    );

    expect(screen.getByText("Ran").className).toContain("shrink-0");
    expect(
      screen.getByText("pnpm exec turbo run build").className,
    ).not.toContain("shrink-[1000000000]");
  });
});

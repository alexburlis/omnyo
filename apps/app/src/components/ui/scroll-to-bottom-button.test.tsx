// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_PAGE_HEADER_SURFACE_CLASS } from "@/components/layout/AppPageHeader";
import { ScrollToBottomButton } from "./scroll-to-bottom-button";

const appSourceRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

afterEach(() => {
  cleanup();
});

describe("timeline and overlay materials", () => {
  it("keeps the translucent jump button distinct from the timeline", () => {
    const view = render(
      <ScrollToBottomButton visible active onClick={() => {}} />,
    );

    const button = view.getByRole("button", { name: "Jump to latest" });
    expect(button.textContent).toBe("Latest");
    expect(button.classList.contains("backdrop-blur-sm")).toBe(true);
    expect(button.classList.contains("bg-background/95")).toBe(true);
    expect(button.className).not.toContain("hover:bg-state-hover");
    expect(button.className).toContain("hover:bg-accent");
    expect(button.className).not.toContain("invisible");
    expect(button.className).not.toContain("visibility");
    expect(button.querySelector(".animate-shine-icon")).not.toBeNull();
  });

  it("scopes the lens to each visible pane and drops it at the bottom", () => {
    const pair = (firstVisible: boolean) => (
      <>
        <ScrollToBottomButton visible={firstVisible} onClick={() => {}} />
        <ScrollToBottomButton visible onClick={() => {}} />
      </>
    );

    const view = render(pair(true));
    const filters = view.container.querySelectorAll("filter");
    expect(filters).toHaveLength(2);
    expect(filters[0]?.id).not.toBe(filters[1]?.id);
    view.getAllByRole("button").forEach((button, index) => {
      expect(button.style.getPropertyValue("--latest-lens")).toBe(
        `url("#${filters[index]?.id}")`,
      );
      expect(filters[index]?.querySelector("feDisplacementMap")).not.toBeNull();
    });
    view.rerender(pair(false));
    expect(view.container.querySelectorAll("filter")).toHaveLength(1);
    expect(view.container.querySelector("filter")).toBe(filters[1]);
  });

  it("stops the shimmer and hides the button while it is not shown", () => {
    const view = render(
      <ScrollToBottomButton visible={false} active onClick={() => {}} />,
    );

    const button = view.getByRole("button", {
      name: "Jump to latest",
      hidden: true,
    });

    expect(button.className).toContain("invisible");
    expect(button.querySelector(".animate-shine-icon")).toBeNull();
  });

  it("keeps the jump button out of the popper :has selector during scroll", () => {
    const onClick = () => {};

    const view = render(
      <ScrollToBottomButton visible={false} onClick={onClick} />,
    );

    const button = view.getByRole("button", { hidden: true });

    expect(button.matches(".pointer-events-none")).toBe(false);
    expect(getComputedStyle(button).pointerEvents).toBe("none");

    view.rerender(<ScrollToBottomButton visible onClick={onClick} />);
    expect(getComputedStyle(button).pointerEvents).toBe("auto");
    expect(view.getByRole("button")).toBe(button);
  });

  it("keeps the shared page-header surface free of blur", () => {
    expect(APP_PAGE_HEADER_SURFACE_CLASS).not.toContain("backdrop-blur");
  });

  it.each([
    ["glass.css", ".omnyo-glass-popover"],
    ["glass-toast.css", ".lg-toast-root"],
    ["glass-toast.css", "[data-sonner-toast]:is(.omnyo-app-toast"],
  ])(
    "keeps %s solid unless accessible backdrop blur is available",
    (file, selector) => {
      const css = readFileSync(
        join(appSourceRoot, "components/ui", file),
        "utf8",
      );

      const [base, enhanced] = css.split(
        /@media (?=[^{]*\(forced-colors: none\))/u,
      );

      expect(base).toContain(selector);
      expect(base).toMatch(/background(?:-color)?: var\(--popover\)/u);
      expect(base).toContain("box-shadow: var(--material-shadow-");
      expect(base).not.toContain("backdrop-filter");
      const condition = enhanced?.split("{")[0];
      expect(condition).toContain("(forced-colors: none)");
      expect(condition).toContain("(prefers-contrast: no-preference)");
      expect(condition).toContain(
        "(not (prefers-reduced-transparency: reduce))",
      );

      const supported = enhanced?.split(
        "@supports (backdrop-filter: blur(1px))",
      )[1];

      expect(supported).toContain(selector);
      expect(supported?.split(selector)[1]?.split("}")[0]).toContain(
        "backdrop-filter: blur(",
      );
    },
  );

  it("keeps the shared overlay backdrops free of blur", () => {
    const sharedUiRoot = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../packages/shared-ui",
    );

    for (const file of [
      "src/components/ui/dialog.tsx",
      "src/components/ui/drawer.tsx",
      "src/components/ui/responsive-overlay.tsx",
    ]) {
      const source = readFileSync(join(sharedUiRoot, file), "utf8");
      expect(source, file).not.toContain("backdrop-blur");
    }
  });

  it("keeps continuous shell surfaces free of backdrop filters", () => {
    for (const file of [
      "components/ui/theme.css",
      "components/layout/AppShellFrame.tsx",
      "components/layout/AppLayout.tsx",
      "components/ui/sidebar.tsx",
      "components/sidebar/AppNavRail.tsx",
      "components/promptbox/PromptBoxInternal.tsx",
      "components/promptbox/banner/ThreadGoalCard.tsx",
      "components/notifications/NotificationCenter.tsx",
      "components/AppToasterView.tsx",
      "components/ui/app-toast.tsx",
    ]) {
      const source = readFileSync(join(appSourceRoot, file), "utf8");
      const filters = source.match(/backdrop-(?:blur|filter)[^\s"']*/gu) ?? [];
      expect(filters, file).toEqual([]);
    }
  });

  const shellCss = readFileSync(join(appSourceRoot, "app.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//gu,
    "",
  );

  it("keeps the working sweep and only skips both blurs when the footer is in flow", () => {
    const css = shellCss.replace(/\s+/gu, " ");
    expect(css).toContain("--footer-fade-filter: blur(18px) saturate(160%);");
    expect(css).toContain(
      "container-name: chat-footer; container-type: scroll-state;",
    );

    const working = css.match(
      /\[data-scroll-footer\] > \[data-page-shell-footer\]:has\( [^{}]+? > \[data-composer-working\] \) \{ ([^{}]+)@container chat-footer scroll-state\(stuck: none\) \{ ([^{}]+) \}/u,
    );

    expect(working?.[1]?.trim()).toBe(
      "--material-composer-filter: var(--material-composer-frost);",
    );
    expect(working?.[2]).toBe(
      "--material-composer-filter: none; --footer-fade-filter: none;",
    );
    expect(css).toContain(
      "animation: omnyo-composer-sweep var(--composer-sweep-duration) linear infinite;",
    );
  });

  it("limits shell filters to the composer, edge fades and active mobile backdrop", () => {
    const banner =
      "[data-follow-up-composer-anchor]:not([data-composer-prompt-visible],[data-composer-mobile-action]):has([data-composer-banner-attached]>[data-omnyo-plugin-root]>:not(:empty,[hidden]))::before";

    const backdrop =
      '[data-sidebar-mobile-backdrop]:is([data-state="open"],[data-vaul-animate="false"])';

    const filters = [];

    for (const [, selector, body] of shellCss.matchAll(
      /([^{}]+)\{([^{}]*)\}/gu,
    )) {
      const declarations = Array.from(
        body.matchAll(/((?:-webkit-)?backdrop-filter)\s*:\s*([^;}]+)/gu),
        ([, name, value]) => [name, value.trim()],
      );

      if (declarations.length)
        filters.push([selector.replace(/\s+/gu, ""), declarations]);
    }

    const filter = (selector: string, value: string) => [
      selector,
      [
        ["-webkit-backdrop-filter", value],
        ["backdrop-filter", value],
      ],
    ];

    expect(filters).toEqual([
      filter(
        "[data-promptbox].omnyo-glass-panel",
        "var(--material-composer-filter)",
      ),
      filter(
        ":is([data-follow-up-composer-anchor][data-composer-prompt-visible],[data-follow-up-composer-anchor][data-composer-mobile-action])",
        "var(--material-composer-filter)",
      ),
      filter(
        "[data-scroll-footer]>[data-page-shell-footer]::before,.omnyo-compact-composer-dock::before",
        "var(--footer-fade-filter)",
      ),
      filter(".omnyo-compact-home-top-fade", "var(--material-header-filter)"),
      [banner, [["backdrop-filter", "var(--material-raised-filter)"]]],
      ["html[data-window-vibrancy]" + banner, [["backdrop-filter", "none"]]],
      filter(backdrop, "blur(10px)"),
      filter(backdrop, "none"),
    ]);

    const reduced = shellCss.match(
      /@media \(prefers-reduced-transparency: reduce\)\s*\{[\s\S]*?\n\}/gu,
    );

    expect(
      reduced?.some((block) =>
        block
          .replace(/\s+/gu, "")
          .includes(
            backdrop + "{-webkit-backdrop-filter:none;backdrop-filter:none;}",
          ),
      ),
    ).toBe(true);
  });
});

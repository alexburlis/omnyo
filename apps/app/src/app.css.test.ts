import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "app.css"),
  "utf8",
);

describe("app.css chrome geometry", () => {
  it("owns the shared app chrome row height", () => {
    expect(css).toMatch(/--omnyo-app-chrome-row-height:\s*3rem;/);
  });
});

describe("chat style invalidation", () => {
  it("limits the footer sibling queries to rendered Glance elements", () => {
    const targets = css.match(
      /\[data-omnyo-plugin-slot-id="glance-ready\/ready"\]\s*>\s*\*/g,
    );

    expect(targets).toHaveLength(3);
    expect(css).toContain(":where([data-conversation-timeline]):only-child");
    expect(css).not.toMatch(
      /\[data-sidebar-thread-trailing-indicator\]\s*>\s*\*/,
    );
  });
});

describe("app.css compact prompt controls", () => {
  it("reserves the full composer height only in roomy desktop thread panes", () => {
    const rules = css.replace(/\s+/gu, " ");
    expect(rules).toContain(
      ".thread-composer-placeholder { min-height: 4rem; }",
    );
    expect(rules).toContain(
      "@media (width >= 48rem) { @container thread-pane (width > 30rem) and (height > 26rem) { .thread-composer-placeholder { min-height: 8rem; }",
    );
  });

  it("lets designated controls shrink in both compact containers", () => {
    expect(
      css.match(
        /\[data-promptbox(?:-shell)?\] \[data-promptbox-shrinkable-control\] \{\s*flex-shrink: 1 !important;\s*\}/g,
      ),
    ).toHaveLength(2);
  });

  it("reveals compact chips and pills in both compact containers", () => {
    expect(css).toMatch(
      /\[data-promptbox-compact-chip\] \{\s*display: none;\s*\}/,
    );
    expect(
      css.match(
        /\[data-promptbox(?:-shell)?\] \[data-promptbox-compact-chip\] \{\s*display: inline-flex;\s*\}/g,
      ),
    ).toHaveLength(2);
    expect(
      css.match(
        /\[data-promptbox(?:-shell)?\] \[data-model-picker-reasoning-same\] \{[^}]*display: inline-flex;[^}]*background-color: var\(--state-hover\);[^}]*\}/g,
      ),
    ).toHaveLength(2);
  });
});

describe("app.css selected sidebar row", () => {
  const rule = css
    .match(
      /\.omnyo-sidebar-selected-row:not\(\[data-sidebar-touch-armed="true"\]\),\s*\[data-sidebar-sticky-stack\]\s*\[data-sidebar-sticky-tier\]\.omnyo-sidebar-selected-row:not\(\s*\[data-sidebar-touch-armed="true"\]\s*\)\s*\{([^}]*)\}/,
    )?.[1]
    .replace(/\s+/g, "");

  it("paints one neutral selection image above sticky shields", () => {
    expect(rule).toContain(
      "background-image:linear-gradient(var(--sidebar-selected),var(--sidebar-selected));",
    );
    expect(rule).not.toContain("box-shadow");
  });
});

describe("app.css sidebar drag cursor", () => {
  it("scopes the grabbing cursor to the sidebar panel on fine pointers only", () => {
    expect(css).not.toMatch(/body\[data-sidebar-dragging="true"\]\s*\*/);

    const block = css.match(/@media \(pointer: fine\) \{([^}]+)\}/)?.[1];

    expect(
      block?.match(/html:not\(\[data-desktop-platform="macos"\]\)/g),
    ).toHaveLength(2);
    expect(block).toMatch(
      /body\[data-sidebar-dragging="true"\]\s*\[data-sidebar="panel"\]\s*\*/,
    );

    expect(block).toBeDefined();
    expect(block).toMatch(/cursor:\s*grabbing !important;/);
  });
});

describe("app.css mobile drawer backdrop", () => {
  const flatCss = css.replace(/\s+/g, " ");

  /**
   * The trigger animates the backdrop with data-vaul-animate="false" before
   * data-state turns "open", so both states must carry the blur.
   */
  const BLURRED_BACKDROP =
    '[data-sidebar-mobile-backdrop]:is( [data-state="open"], [data-vaul-animate="false"] )';

  it("blurs the page while the drawer is open or its opacity is being driven", () => {
    const rule = flatCss
      .split(`${BLURRED_BACKDROP} {`)[1]
      ?.split("}")[0]
      ?.replace(/\s+/g, "");

    expect(rule).toContain("-webkit-backdrop-filter:blur(");
    expect(rule).toMatch(/(^|;)backdrop-filter:blur\(/);
  });

  it("drops the backdrop blur under Reduce Transparency", () => {
    const reduced = flatCss.match(
      /@media \(prefers-reduced-transparency: reduce\) \{(.*?)\} \}/,
    )?.[1];

    expect(reduced).toContain(`${BLURRED_BACKDROP} {`);
    expect(reduced).toContain("backdrop-filter: none;");
    expect(reduced).toContain("background-color: var(--sidebar);");
  });

  it("uses a borderless transparent panel over a full-bleed sweeping feathered veil", () => {
    const panelRule = flatCss
      .split('[data-sidebar="panel"][data-vaul-drawer-direction] {')[1]
      ?.split("}")[0];

    const veilRule = flatCss
      .split("[data-sidebar-mobile-veil] {")[1]
      ?.split("}")[0];

    expect(panelRule).toContain("border-right: none;");
    expect(panelRule).toContain("background-color: transparent;");
    expect(veilRule).toContain("background-image: linear-gradient( to right,");
    expect(veilRule).toContain("transparent 100%");
  });
});

describe("app.css mobile bottom rail actions", () => {
  it("keeps compact 32x36 touch sizing and resting 0.8 task icon opacity in mobile coarse rails", () => {
    const mobileCoarseBlock = css
      .split("@media (max-width: 767px) and (pointer: coarse) {")[1]
      ?.split("/* Full-viewport progressive frosted blur layer")[0];

    expect(mobileCoarseBlock).toBeDefined();
    expect(mobileCoarseBlock).toMatch(
      /\[data-testid="sidebar-bottom-rail"\] \.ct-task-toggle \{\s*width: 32px;\s*height: 36px;/,
    );
    expect(mobileCoarseBlock).toMatch(
      /\[data-testid="sidebar-bottom-rail"\]\s+\.ct-task-toggle:not\(\[aria-checked="true"\]\)\s+\[data-icon-root\] \{\s*opacity: 0\.8;/,
    );
    expect(mobileCoarseBlock).toMatch(
      /\[data-testid="sidebar-bottom-rail"\]\s+\[data-mobile-rail-actions\]\s+\[data-sidebar="menu-button"\] \{\s*width: 32px;\s*height: 36px;/,
    );
  });
});

describe("app.css desktop scrollbars and iOS safe bottom", () => {
  it("defines custom thin desktop scrollbars without disabling webkit styling globally", () => {
    expect(css).toContain("--scrollbar-size: 10px;");
    expect(css).toContain("@supports selector(::-webkit-scrollbar)");
    expect(css).toContain("@supports not selector(::-webkit-scrollbar)");
    expect(css).toContain("scrollbar-gutter: stable;");
    expect(css).toContain("--animate-glance-sweep:");
  });

  it("tightens the iOS effective safe-bottom floor", () => {
    expect(css).toContain("--omnyo-ios-bottom-trim: 16px;");
    expect(css).toMatch(/max\(\s*16px,/);
  });
});

describe("desktop popup entry", () => {
  const rules = css.replace(/\s+/gu, " ");

  it("keeps positioned menu and suggestion text readable at the start of the animation", () => {
    const rule = rules.match(
      /@media \(width >= 48rem\) \{ (\[data-radix-popper-content-wrapper\][^{}]+) \{ ([^{}]+) \}/u,
    );

    expect(rule?.[1]).toContain('> [data-state="open"]:is(');

    for (const role of ["menu", "listbox", "dialog"])
      expect(rule?.[1]).toContain(`[role="${role}"]`);
    expect(rule?.[1]).toContain("[data-promptbox-typeahead-menu]");
    expect(rule?.[1]).not.toContain("closed");
    expect(rule?.[2]).toBe("--tw-enter-opacity: 1;");
  });

  it("keeps the palette visible from frame one without changing the backdrop or mobile fade", () => {
    expect(rules).toMatch(
      /@media \(width >= 48rem\) \{ [^@]+?\.omnyo-spotlight\[data-state="open"\] \{ --spotlight-enter-opacity: 1; \}/u,
    );
    expect(rules).toContain(
      "@keyframes omnyo-spotlight-fade-in { from { opacity: var(--spotlight-enter-opacity, 0);",
    );
    expect(rules.match(/--spotlight-enter-opacity:/gu)).toHaveLength(1);
  });
});

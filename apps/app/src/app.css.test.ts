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
  it("rotates spinners and working indicators smoothly on compositor-only timing", () => {
    const spinnerCss = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../packages/shared-ui/src/components/ui/spinner.css",
      ),
      "utf8",
    );

    const themeCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "components/ui/theme.css"),
      "utf8",
    );

    expect(spinnerCss).toMatch(
      /animation:\s*omnyo-spinner-turn var\(--spinner-turn\) linear infinite;/,
    );
    expect(themeCss).toMatch(/--animate-spin:\s*spin 2s linear infinite;/);
    expect(themeCss).toMatch(
      /--animate-pulse:\s*pulse 2s var\(--motion-ease-in-out\) infinite;/,
    );
    expect(themeCss).toMatch(
      /animation:\s*omnyo-shine-pulse 1\.8s var\(--motion-ease-in-out\) infinite;/,
    );
    expect(spinnerCss).not.toContain("steps(");
    expect(css).not.toContain("steps(");
    expect(themeCss).not.toContain("steps(");
  });

  it("pauses looping indicators inside hidden surfaces without stopping their transitions", () => {
    const rule = css.match(
      /:is\([^{}]*\.omnyo-spinner[^{}]*\{\s*animation-play-state: paused;\s*\}/,
    )?.[0];

    expect(rule).toContain("[data-queued-message-row][inert]");
    expect(rule).toContain("[data-composer-status-tray]:not([data-shown])");
    expect(rule).toContain('.invisible[aria-hidden="true"]');
    expect(rule).toContain("[data-secondary-panel-dragging]");
    expect(rule).toContain(".animate-indeterminate-progress");
    expect(rule).toContain(".motion-safe\\:animate-spin");
    expect(rule).toContain(".omnyo-voice-eq-bar");
    expect(rule).not.toContain(".animate-out");
  });

  it("keeps live spinners running when unfocused while pausing the working composer rim and keeping glass blur intact", () => {
    expect(css).not.toMatch(
      /html\[data-window-focused="false"\][^{]*\.(?:omnyo-spinner|ctf-orbit|ct-dot-ring|ctf-wait-watch)[^{]*\{\s*animation-play-state:\s*paused;\s*\}/,
    );
    expect(css).not.toContain(":root[data-slow-frames]");

    const workingRule = css.match(/\[data-composer-working\] \{([^}]*)\}/)?.[1];

    expect(workingRule).toContain("contain: layout style paint;");
    expect(workingRule).not.toContain("mask-composite: exclude");

    const workingMotionRule = css.match(
      /@media \(prefers-reduced-motion: no-preference\) and \(forced-colors: none\) \{\s*\[data-composer-working\] \{([^}]*)\}/,
    )?.[1];

    expect(workingMotionRule).not.toContain("will-change: opacity;");
    expect(workingMotionRule).toContain("omnyo-composer-rim-breathe");
    expect(workingMotionRule).toContain("var(--motion-ease-in-out)");
    expect(css).toMatch(
      /html\[data-window-focused="false"\] \[data-composer-working\],[\s\S]*?animation-play-state:\s*paused;/,
    );
    expect(css).toMatch(
      /\[data-scroll-footer\] > \[data-page-shell-footer\] \[data-glance-glass\] \{\s*@container chat-footer scroll-state\(stuck: none\) \{[^}]*backdrop-filter:\s*none;/,
    );
    expect(css).not.toMatch(
      /html\[data-window-focused="false"\][^{]*backdrop-filter:\s*none;/,
    );
    expect(css).not.toContain("mask-composite: exclude");
    expect(css).toMatch(
      /\[data-sidebar="content"\]:has\(\.ct-shell\)\s*\{\s*overflow:\s*hidden;/,
    );
  });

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

  it("scopes hidden-document animation pauses to looping indicators outside :is()", async () => {
    expect(css).not.toMatch(/:root\[data-document-hidden\]\s*:is\(\*/);

    const rule = css.match(
      /:root\[data-document-hidden\][^{]*\{\s*animation-play-state:\s*paused;\s*\}/,
    )?.[0];

    expect(rule).toBeDefined();
    expect(rule).toContain("[data-composer-working]");
    expect(rule).toContain(".omnyo-spinner");
    expect(rule).toContain(".animate-spin");
    expect(rule).toContain(".motion-safe\\:animate-spin");
    expect(rule).toContain(".animate-pulse");
    expect(rule).toContain(".animate-indeterminate-progress");
    expect(rule).toContain(".animate-glance-sweep");
    expect(rule).not.toMatch(/\.animate-in(?![\w-])/u);
    expect(rule).not.toMatch(/\.animate-out(?![\w-])/u);
    expect(rule).not.toContain("*");

    const isBlock = rule?.match(/:is\(([^{}]*)\)/)?.[1] ?? "";
    expect(isBlock).not.toContain("::before");
    expect(isBlock).not.toContain("::after");

    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);

    let transform:
      | ((options: {
          filename: string;
          code: Uint8Array;
          minify: boolean;
          errorRecovery: boolean;
        }) => { code: Uint8Array })
      | undefined;

    try {
      ({ transform } = require("lightningcss") as {
        transform: NonNullable<typeof transform>;
      });
    } catch {
      transform = undefined;
    }

    if (transform) {
      const compiled = new TextDecoder().decode(
        transform({
          filename: "app.css",
          code: new TextEncoder().encode(css),
          minify: false,
          errorRecovery: true,
        }).code,
      );

      expect(compiled).toMatch(
        /:root\[data-document-hidden\][^{]*\[data-composer-working\]/,
      );
      expect(compiled).toMatch(
        /:root\[data-document-hidden\][^{]*\.omnyo-spinner/,
      );
    }

    const chatTopicsCss = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../standalone-plugins/chat-topics/app.css",
      ),
      "utf8",
    );

    expect(chatTopicsCss).toMatch(
      /\.ctf-orbit\s*\{[^}]*animation:\s*ct-status-spin 2s linear infinite;/,
    );
    expect(chatTopicsCss).toMatch(
      /\.ctf-wait-watch\[data-checking\]\s*\{[^}]*animation:\s*ct-status-spin 2s linear infinite;/,
    );
    expect(chatTopicsCss).toMatch(
      /\.ctf-wait-pulse\s*\{[^}]*animation:\s*ctf-wait-breathe 2s var\(--motion-ease-in-out, ease-in-out\) infinite;/,
    );
    expect(chatTopicsCss).not.toContain("steps(");
    expect(chatTopicsCss).toContain(
      ":root[data-document-hidden] .ctf-orbit-svg",
    );
    expect(chatTopicsCss).toContain(
      ":root[data-document-hidden] .ctf-wait-pulse",
    );
    expect(chatTopicsCss).toContain(
      ":root[data-document-hidden] .ctf-wait-watch[data-checking]",
    );

    const projectActionsCss = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../standalone-plugins/project-actions/app.css",
      ),
      "utf8",
    );

    expect(projectActionsCss).toContain(
      ":root[data-document-hidden] .pa-meter-indeterminate .pa-meter-fill",
    );
  });
});

describe("app.css compact prompt controls", () => {
  it("matches the resting composer height on mobile and desktop without layout shift", () => {
    const rules = css.replace(/\s+/gu, " ");
    expect(rules).toContain(
      "[data-composer-prompt-placeholder] .thread-composer-placeholder { min-height: calc(56px + 3rem); }",
    );
    expect(rules).toContain(
      "[data-composer-placeholder-strip] { min-height: 2.5rem; }",
    );
    expect(rules).toContain(
      ".thread-route-loading .thread-composer-placeholder { min-height: calc(56px + 3rem + 2.5rem); }",
    );
    expect(rules).toContain(
      "@media (width >= 48rem) { .thread-composer-placeholder { min-height: 87.5px; }",
    );
    expect(rules).toContain(
      "[data-follow-up-composer] [data-promptbox-editor-content]:empty { min-height: 1.7em; }",
    );

    const panelsCss = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "components/promptbox/composer-panels.css",
      ),
      "utf8",
    ).replace(/\s+/gu, " ");

    expect(panelsCss).toContain(
      "min-height: calc(2lh + var(--editor-top) + var(--editor-bottom))",
    );
    expect(panelsCss).toContain(
      "[data-promptbox-resize] { position: absolute;",
    );
    expect(panelsCss).toContain("scroll-padding-top: var(--editor-top)");
    expect(panelsCss).toContain(
      ":is( [data-composer-prompt-visible], [data-composer-mobile-action], [data-composer-prompt-placeholder] )",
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

  it("blurs the page lightly without extra saturate or nested sidebar filter layers", () => {
    const rule = flatCss
      .split(`${BLURRED_BACKDROP} {`)[1]
      ?.split("}")[0]
      ?.replace(/\s+/g, "");

    expect(rule).toContain("-webkit-backdrop-filter:blur(10px)");
    expect(rule).toMatch(/(^|;)backdrop-filter:blur\(10px\)/);
    expect(rule).not.toContain("saturate(");

    const sidebarInnerRule = flatCss
      .split(
        '[data-sidebar="panel"][data-vaul-drawer-direction] [data-sidebar="sidebar"] {',
      )[1]
      ?.split("}")[0];

    expect(sidebarInnerRule).not.toContain("will-change: filter");
    expect(flatCss).not.toContain(
      '[data-sidebar="panel"][data-vaul-drawer-direction] [data-sidebar="sidebar"] { will-change: filter;',
    );

    const chatTopicsCss = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../standalone-plugins/chat-topics/app.css",
      ),
      "utf8",
    );

    const ctToolbarRule = chatTopicsCss
      .replace(/\s+/g, " ")
      .split(
        '[data-sidebar="panel"][data-vaul-drawer-direction] .ct-toolbar {',
      )[1]
      ?.split("}")[0];

    expect(ctToolbarRule).toBeDefined();
    expect(ctToolbarRule).not.toContain("backdrop-filter");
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

describe("app.css phone sidebar header actions", () => {
  it("keeps compact 32x36 touch sizing and resting 0.8 task icon opacity on coarse phones", () => {
    const mobileCoarseBlock = css
      .split("@media (max-width: 767px) and (pointer: coarse) {")[1]
      ?.split("/* Full-viewport progressive frosted blur layer")[0];

    expect(mobileCoarseBlock).toBeDefined();
    expect(mobileCoarseBlock).toMatch(
      /\[data-sidebar-header-actions\] \.ct-task-toggle,\s*\[data-sidebar-header-actions\] \[data-sidebar="menu-button"\] \{\s*width: 32px;\s*height: 36px;/,
    );
    expect(mobileCoarseBlock).toMatch(
      /\[data-sidebar-header-actions\]\s+\.ct-task-toggle:not\(\[aria-checked="true"\]\)\s+\[data-icon-root\] \{\s*opacity: 0\.8;/,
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

  it("keeps the New chat launcher on a single pure CSS backdrop blur without stacked backdrop blur or data-slow-frames", () => {
    const launcher = readFileSync(
      new URL("./components/new-chat-launcher/new-chat.css", import.meta.url),
      "utf8",
    ).replace(/\s+/gu, " ");

    expect(launcher).not.toContain("data-slow-frames");
    expect(launcher).not.toContain("omnyo-new-chat-pane");
    expect(launcher).not.toMatch(
      /\.omnyo-new-chat-backdrop \{ [^}]*backdrop-filter:/u,
    );
    expect(launcher).toMatch(
      /\.omnyo-new-chat-launcher \{ [^}]*backdrop-filter: blur\(22px\)/u,
    );
    expect(launcher).toContain("--spotlight-enter-opacity: 0.25;");
    expect(launcher).toContain(
      "@media (prefers-reduced-motion: no-preference) { --spotlight-backdrop-duration: calc(var(--motion-duration-base) * 2);",
    );
    expect(rules).toContain(
      "omnyo-spotlight-fade-in var(--spotlight-backdrop-duration, var(--motion-duration-base))",
    );
  });

  it("shares the ⌘N dock geometry and prominent active tile styling across Home and the launcher", () => {
    const launcher = readFileSync(
      new URL("./components/new-chat-launcher/new-chat.css", import.meta.url),
      "utf8",
    ).replace(/\s+/gu, " ");

    expect(launcher).toContain(
      ".new-chat-glass:not(.omnyo-compact-new-chat-dock) [data-new-chat-dock] { gap: 0.625rem; padding-top: 0.625rem; }",
    );
    expect(launcher).toContain(
      '.new-chat-glass:not(.omnyo-compact-new-chat-dock) [aria-label="Machines"] .new-chat-tile { flex-grow: 1; max-width: 5.75rem; height: 3.25rem; }',
    );
    expect(launcher).toContain(
      '.new-chat-glass :is(.new-chat-tile, .new-chat-machine-chip):is( [aria-pressed="true"], [aria-expanded="true"] )',
    );
    expect(launcher).toContain("outline: 1.5px solid");
    expect(launcher).toContain("font-weight: 600;");
    expect(launcher).not.toContain(
      '.omnyo-new-chat-launcher [aria-label="Machines"] .new-chat-tile',
    );
    expect(launcher).not.toContain(
      ".omnyo-new-chat-launcher .new-chat-tile:is(",
    );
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

describe("mobile composer dock rounding and queue attachment", () => {
  const composerPanelsCss = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "components/promptbox/composer-panels.css",
    ),
    "utf8",
  ).replace(/\s+/gu, " ");

  const flatAppCss = css.replace(/\s+/gu, " ");

  it("gives mobile prompts and action rows the same outer corners while typing", () => {
    expect(composerPanelsCss).toContain(
      '.chat-prompt-box:has( [data-app-composer-role="primary"] :is( [data-composer-prompt-visible], [data-composer-mobile-action], [data-composer-prompt-placeholder] ) ) { padding: 0 calc(var(--spacing) * 3) calc(var(--spacing) * 0.5); }',
    );
    expect(composerPanelsCss).toContain(
      '[data-app-composer-role="primary"][data-has-dock-surface="true"] { --composer-gap: 0.5rem; --mobile-composer-radius: 20px;',
    );
    expect(composerPanelsCss).not.toContain("--composer-gap: 0px;");
    expect(composerPanelsCss).not.toMatch(
      /\[data-composer-upper-chrome\]\s*\{[^}]*position:\s*absolute/u,
    );

    expect(composerPanelsCss).toMatch(
      /\[data-composer-banner-band\] \{ display: grid; [^}]*grid-template-columns: minmax\(0, 1fr\);/u,
    );

    const selectors = composerPanelsCss.replace(/\( | \)/gu, (token) =>
      token.trim(),
    );

    expect(selectors).toContain(
      "& > [data-composer-upper-chrome], & [data-composer-banner-band]:not(:has([data-composer-strip][data-has-trailing])) { grid-template-rows: 0fr; opacity: 0; pointer-events: none; visibility: hidden; }",
    );
    expect(selectors).toContain(
      "[data-composer-banner-band-content]:has(> [data-composer-strip][data-has-trailing])",
    );
    expect(selectors).toContain(
      "&[data-scrolled-above] { mask-image: linear-gradient(to bottom, transparent calc(var(--editor-top) - 6px), black var(--editor-top)); }",
    );
    expect(composerPanelsCss).toContain(
      "--composer-leading-radius: var(--mobile-composer-radius);",
    );
    expect(composerPanelsCss).toContain(
      "border-bottom-left-radius: var(--mobile-composer-radius); border-bottom-right-radius: var(--mobile-composer-radius);",
    );
    expect(composerPanelsCss).not.toContain(
      "border-bottom-left-radius: 0; border-bottom-right-radius: 0;",
    );
    expect(composerPanelsCss).not.toContain("& [data-queue-attached]");
    expect(composerPanelsCss).toContain("[data-composer-panels-compact]");
    expect(composerPanelsCss).toContain(
      "& > [data-panel-toggle] { flex: 0 0 auto; padding-inline: 0.75rem; gap: 0.375rem;",
    );
  });

  it("keeps chromeless compact chats with a top blur fade, safe-area composer padding, and no bottom-bar leak", () => {
    const appPageHeaderCss = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "components/layout/AppPageHeader.css",
      ),
      "utf8",
    ).replace(/\s+/gu, " ");

    const glassCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "components/ui/glass.css"),
      "utf8",
    ).replace(/\s+/gu, " ");

    const keyboardSection = composerPanelsCss.slice(
      composerPanelsCss.indexOf('body[data-software-keyboard="composer"]'),
    );

    expect(composerPanelsCss).not.toContain("data-compact-bottom-bar");
    expect(appPageHeaderCss).not.toContain("data-compact-bottom-bar");
    expect(composerPanelsCss).toContain(
      "[data-app-content-shell][data-compact-chat-chromeless]",
    );
    expect(composerPanelsCss).toContain(
      "padding-bottom: max( 0.5rem, var(--omnyo-effective-safe-bottom, env(safe-area-inset-bottom, 0px)) );",
    );
    expect(composerPanelsCss).toContain(
      "backdrop-filter: var(--material-header-filter);",
    );
    expect(keyboardSection).not.toMatch(/display:\s*none\b/u);
    expect(flatAppCss).toContain("--material-composer-filter");
    expect(flatAppCss).toContain(".omnyo-compact-composer-dock::before");
    expect(flatAppCss).toContain(
      "[data-scroll-footer] > [data-page-shell-footer]::before",
    );
    expect(flatAppCss).not.toContain(
      ".omnyo-compact-composer-dock { position: relative; isolation: isolate; }",
    );
    expect(flatAppCss).toContain(
      '[data-compact-composer-dock-host] [data-overflow-fade="above"]',
    );
    expect(flatAppCss).toContain(
      "inset: -0.75rem 0 calc(-1 * var(--omnyo-effective-safe-bottom, 0px));",
    );
    expect(flatAppCss).toContain(
      "[data-compact-composer-dock-host] [data-promptbox] { border-radius: 20px; }",
    );
    expect(flatAppCss).toContain(
      "[data-promptbox-editor-content]:not([data-promptbox-suggestion] ~ *)",
    );
    expect(flatAppCss).toContain(
      "[data-compact-composer-dock-host] [data-promptbox-action-row]:not([data-promptbox-compact] *) { padding: calc(var(--spacing) * 0.5) calc(var(--spacing) * 2.5) calc(var(--spacing) * 2); }",
    );
    expect(glassCss).toContain(".omnyo-glass-sheet");
  });

  it("renders flush queue sections and unified strip dividers inside the dock band", () => {
    expect(flatAppCss).toContain(
      "[data-composer-queue-section] + [data-composer-queue-section]",
    );
    expect(flatAppCss).toContain("[data-composer-strip],");
    expect(flatAppCss).toContain(
      "~ [data-composer-queue] > [data-composer-queue-section]:first-child",
    );
    expect(flatAppCss).toContain('[data-glance-status-surface="composer"]');
    expect(flatAppCss).toContain(
      "[data-composer-upper-chrome-content] > [data-composer-banner-stack]:not(",
    );
    expect(flatAppCss).toContain(
      "[data-thread-companion-toolbar]:not( :has([data-omnyo-plugin-root] > :not([hidden])) )",
    );
    expect(flatAppCss).not.toContain(
      "> :is([data-composer-prompt-visible], [data-composer-mobile-action]) { --composer-leading-radius: 0px; }",
    );
    expect(flatAppCss).toContain(
      '[data-composer-card][data-composer-card-tone="error"]',
    );
    expect(flatAppCss).toContain(
      "[data-composer-upper-chrome-content] > :is( [data-composer-machine-status]:not(:empty), [data-thread-companion-inline]:not(:empty), [data-composer-status-line]:not(.contents), [data-composer-status-tray][data-shown], [data-composer-card] )",
    );
    expect(flatAppCss).toContain(
      ":is([data-composer-prompt-visible], [data-composer-mobile-action]) > [data-composer-banner-band]",
    );
    expect(flatAppCss).toContain("[data-composer-banner-band-content] > :is(");
    expect(flatAppCss).toContain("var(--color-status-needs-you)");
    expect(flatAppCss).not.toContain("var(--status-needs-you)");
    expect(composerPanelsCss).toContain(
      "[data-composer-strip] > [data-composer-panels]:not(:empty) { display: contents; }",
    );
    expect(composerPanelsCss).toContain(
      "[data-composer-strip-idle] > [data-composer-panels]:empty[data-composer-panels-reserved]",
    );
    expect(composerPanelsCss).toContain(
      "[data-composer-strip]:not([data-composer-strip-idle]) > [data-composer-panels]:empty { display: none; }",
    );
    expect(composerPanelsCss).toContain(
      "> [data-panel-toggle] :is([data-panel-title], [data-panel-status-text])",
    );
    expect(composerPanelsCss).not.toContain(
      "> [data-panel-toggle] > :is([data-panel-title], [data-panel-status] [data-panel-status-text])",
    );
    expect(composerPanelsCss).toContain(
      "@container composer-strip (width < 28rem)",
    );
    expect(composerPanelsCss).toContain("height: 2.5rem;");
  });

  it("aligns mobile voice recording bar padding with the docked action row", () => {
    expect(composerPanelsCss).toContain(
      "& [data-voice-recording-bar]:not([data-promptbox-compact] *) { padding: 0 calc(var(--spacing) * 2) calc(var(--spacing) * 2); }",
    );
  });
});

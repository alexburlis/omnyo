# Motion values

Literal durations, bare easing keywords and hand-written curves in plugin stylesheets and scripts move onto the motion tokens and helpers, and a `will-change` that never switches off moves onto the open or moving state. Target: [Motion](../foundations/motion.md).

The host page declares every `--motion-*` token on `:root`, so plugin CSS, CSS strings in scripts and Tailwind classes all read the same values. [`motion-literals.test.ts`](../../../apps/app/src/components/ui/motion-literals.test.ts) enforces the rules in `apps/app/src` and `packages/shared-ui/src`; it does not scan `plugins` or `standalone-plugins`, where nearly all the sites are.

| Token | Value | Tailwind | CSS |
| --- | --- | --- | --- |
| `--motion-duration-fast` | 150 ms | default for `transition-*`; `duration-(--motion-duration-fast)` | `var(--motion-duration-fast)` |
| `--motion-duration-base` | 250 ms | default for `animate-in`; `duration-(--motion-duration-base)` | `var(--motion-duration-base)` |
| `--motion-duration-slow` | 350 ms | `duration-(--motion-duration-slow)` | `var(--motion-duration-slow)` |
| `--motion-ease-standard` | `cubic-bezier(0.25, 0.1, 0.25, 1)` (= `ease`) | default; `ease-standard` | `var(--motion-ease-standard)` |
| `--motion-ease-out` | `cubic-bezier(0, 0, 0.58, 1)` (= `ease-out`) | `ease-out` | `var(--motion-ease-out)` |
| `--motion-ease-in-out` | `cubic-bezier(0.42, 0, 0.58, 1)` (= `ease-in-out`) | `ease-in-out` | `var(--motion-ease-in-out)` |
| `--motion-ease-smooth` | `linear(…)` spring, no overshoot | `ease-smooth` | `var(--motion-ease-smooth)` |
| `--motion-ease-snappy` | `linear(…)` spring, small controls | `ease-snappy` | `var(--motion-ease-snappy)` |

The full list (sheet, drawer, sidebar, panel, stagger) and the JavaScript mirrors (`MOTION_DURATION_MS`, `MOTION_EASE`, `resolveMotionEase`, `prefersReducedMotion`, `usePrefersReducedMotion`) are on [Motion](../foundations/motion.md).

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Literal duration in plugin CSS | `transition: background 120ms;`, `opacity 350ms ease,`, `transition-duration: 120ms, 160ms, 160ms;`, `animation: ct-hint-in 0.12s ease-out;` | `standalone-plugins/canvas/app.css`, `canvas/project.css`, `chat-topics/app.css`, `stats/app.css`, `report-bug/app.css` |
| B. Bare easing keyword after a token | `var(--motion-duration-fast, 150ms) ease` | `canvas/app.css:788`, `canvas/project.css` 309, 310, 622, 1032, 1078, 1079, `chat-topics/app.css:1954` |
| C. Hand-written curve | `cubic-bezier(0.16, 1, 0.3, 1)`, `cubic-bezier(0.22, 1, 0.36, 1)`, `cubic-bezier(0.45, 0, 0.55, 1)` | `report-bug/app.css` 123–160; `plugins/ask-user-question/src/sidebar/callback-links-dom.ts:160` |
| D. Literal timing in a CSS string in a script | `animation: needs-you-link-in 140ms ease-out;` inside a template literal | `callback-links-dom.ts` 141, 160, 190, 223 |
| E. Numeric or literal Tailwind timing | `duration-150`, `duration-0`, `[animation-delay:200ms]` | `apps/app/src/components/settings/ChatWidthSetting.tsx:70`, `apps/app/src/components/secondary-panel/panelTransitionTokens.ts:6`, `plugins/monaco-editor/components/FileToolbar.tsx:143` |
| F. Inline Reduce Motion query | `window.matchMedia("(prefers-reduced-motion: reduce)").matches` | `apps/app/src/components/onboarding/OnboardingIntro.tsx:24`, `standalone-plugins/canvas/components/panel.tsx:494`, `project.tsx:1096`, `world.tsx:1529`, `standalone-plugins/chime/client-audio.ts:104` |
| G. Hand sites the rules do not find | A bare `transition` class, a keyword in a style string or a WAAPI option | See [Inventory](#inventory) `sites` |
| H. Standing `will-change` | `will-change: transform;` in a CSS rule that always applies, or `will-change-[…]` on an element that stays mounted | `apps/app/src/components/ui/sidebar.tsx` 2379, 2396, 2421, 2907; `apps/app/src/components/promptbox/PromptBoxInternal.tsx:4703`; `standalone-plugins/canvas/app.css` 314, 351, 1208; `standalone-plugins/canvas/components/world.tsx:1853`; `standalone-plugins/chat-topics/app.css:49` |

Variant A, `standalone-plugins/chat-topics/app.css:45`:

```css
transition:
  opacity 350ms ease,
  width 160ms ease,
  background-color 160ms ease;
```

Variant B, `standalone-plugins/canvas/project.css:622`:

```css
transition: transform var(--motion-duration-fast, 150ms) ease;
```

Variant C, `standalone-plugins/report-bug/app.css:136`:

```css
animation: report-bug-ring-pop 380ms cubic-bezier(0.22, 1, 0.36, 1) both;
```

Variant E, `apps/app/src/components/settings/ChatWidthSetting.tsx:70`:

```tsx
className="mx-auto flex w-full flex-col gap-1.5 transition-[max-width] duration-150 ease-out"
```

Variant F, `standalone-plugins/canvas/components/world.tsx:1529`:

```ts
window.matchMedia("(prefers-reduced-motion: reduce)").matches;
```

### Where this family stops

| Site | Owner |
| --- | --- |
| A fallback inside `var(--motion-…, <value>)`, right or wrong (`var(--motion-duration-fast, 120ms)`) | [token-fallbacks](token-fallbacks.md). A line with both a fallback and a literal outside it (`canvas/app.css:1046`, `canvas/project.css:622`) is counted on both pages; each fixes its own part. |
| `sd-modal-in 140ms` (`skill-discovery/app.css:1520`) | [dialogs](dialogs.md): the hand-built `.sd-modal` moves to `Dialog`, which brings `MODAL_CONTENT_MOTION`. [token-fallbacks](token-fallbacks.md) names this line as motion-values'; the component family owns its whole component, so it is not counted here. |
| Spin loops (`bt-spin`, `cnv-project-spin`, `pa-spin`, `ct-status-spin`, `ct-spin`, `stm-brief-spin`) | [spinners](spinners.md) and [status-marks](status-marks.md) |
| Shimmer loops (`report-bug-shimmer`, `sd-shimmer`) | [empty-loading-states](empty-loading-states.md) (`Skeleton`) |
| `pa-sweep` (`project-actions/app.css:86`, the indeterminate meter) | [progress-bars](progress-bars.md) (`Progress`) |
| `.cnv-switch-track` and `.cnv-switch-thumb` (`canvas/app.css` 894, 909) | [switches](switches.md) (`Switch`) |
| `transition-colors duration-250` on the hand-made switch in `standalone-plugins/workspace-github/components/repository-settings.tsx` 293, 296 | [switches](switches.md) |
| `h-full bg-primary transition-all` in `plugins/team-chat/app/SlackImportView.tsx` 1223, 1550 | [progress-bars](progress-bars.md) (`Progress`) |

## Recipe

### Durations

Pick the token by role, not by the nearest number. [`DESIGN.md`, Durations](../../../DESIGN.md#durations) has the roles.

| Literal | Role on these sites | Token |
| --- | --- | --- |
| `120ms`, `0.12s`, `140ms`, `150ms`, `0.15s`, `160ms`, `180ms` | Hover colour, small fades, a thumb, a hint entrance | `var(--motion-duration-fast)` |
| `200ms`, `250ms`, `260ms` | An entrance, a pop | `var(--motion-duration-base)` |
| `320ms`, `350ms`, `380ms` | A larger reveal, a jump, a fade that is meant to be slow | `var(--motion-duration-slow)` |
| `540ms`, `580ms`, `1s` (a one-shot flash) | A cue that should be noticed | `calc(var(--motion-duration-slow) * N)`, as `--animate-glance-attention` does (`* 3`, 1.05 s). Ask before keeping a separate number. |
| A delay (`70ms`, `90ms`, `110ms`, `120ms`) | Staggered parts of one badge | `calc(var(--motion-duration-fast) / 3)`, as `.omnyo-check-draw` does, or `var(--motion-duration-stagger)` steps |

```css
/* before (standalone-plugins/chat-topics/app.css:45) */
transition:
  opacity 350ms ease,
  width 160ms ease,
  background-color 160ms ease;
/* after */
transition:
  opacity var(--motion-duration-slow) var(--motion-ease-standard),
  width var(--motion-duration-fast) var(--motion-ease-smooth),
  background-color var(--motion-duration-fast) var(--motion-ease-standard);
```

`width` is travel, so it takes `smooth`; colour and opacity take `standard`. Line 53 (`transition-duration: 120ms, 160ms, 160ms;`) becomes `transition-duration: var(--motion-duration-fast);`, one value for all three.

```css
/* before (standalone-plugins/stats/app.css:27) */
transition:
  background 150ms ease,
  border-color 150ms ease,
  color 150ms ease;
/* after */
transition-property: background-color, border-color, color;
transition-duration: var(--motion-duration-fast);
transition-timing-function: var(--motion-ease-standard);
```

```css
/* before (standalone-plugins/canvas/project.css:299, the animated world move) */
transition-duration: 350ms;
/* after */
transition-duration: var(--motion-duration-slow);
```

### Curves

| Literal | Token |
| --- | --- |
| `ease` | `var(--motion-ease-standard)` |
| `ease-out` | `var(--motion-ease-out)` |
| `ease-in-out` on a loop or a symmetric move | `var(--motion-ease-in-out)` |
| `ease-in-out` or `ease` on a transform that travels (a slide, a jump, a pan) | `var(--motion-ease-smooth)` |
| `cubic-bezier(0.16, 1, 0.3, 1)`, `cubic-bezier(0.22, 1, 0.36, 1)` (fast start, long tail) on a pop or a scale | `var(--motion-ease-snappy)` for a small mark, `var(--motion-ease-smooth)` for text that rises |
| `cubic-bezier(0.45, 0, 0.55, 1)` on a loop | `var(--motion-ease-in-out)` (closest; ask if the difference matters) |
| `linear` | Keep for spinners, countdowns and progress. It is not a violation. |

```css
/* before (standalone-plugins/canvas/project.css:622) */
transition: transform var(--motion-duration-fast, 150ms) ease;
/* after: drop the fallback (token-fallbacks) and name the curve */
transition: transform var(--motion-duration-fast) var(--motion-ease-smooth);
```

`ease`, `ease-out` and `ease-in-out` equal the tokens today, so variant B changes nothing on screen. Name the token anyway: a theme may set `--motion-ease-*` ([`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md)), and a keyword does not follow it.

### The report-bug success badge

`standalone-plugins/report-bug/app.css` 110–160 draw a success badge by hand: a halo, a ring pop, a check draw, sparkles and rising text, each with its own curve and delay. Replace the markup with [`SuccessCheck`](../components/success-check.md), which draws the check on `--motion-duration-base` and `snappy` and turns off under Reduce Motion, and delete the five classes and their keyframes. The sparkles go too: `DESIGN.md` gives success confirmation one owner (`CheckMark`, `SuccessCheck`) and says to delete local copies. Its two curves (`cubic-bezier(0.16, 1, 0.3, 1)`, `cubic-bezier(0.22, 1, 0.36, 1)`) are steep ease-outs with no token; they do not overshoot.

`.report-bug-auto-close-fill` (line 178, `report-bug-auto-close-bar 1250ms linear`) is a countdown bar coupled to the auto-close timer. Keep `linear`. Set the duration from the same constant as the timer, as a custom property (`style={{ "--report-bug-auto-close": \`${THANK_YOU_AUTOCLOSE_MS}ms\` }}`, `app.tsx:77`), so the two cannot drift.

### CSS strings in scripts

```ts
// before (plugins/ask-user-question/src/sidebar/callback-links-dom.ts:141)
animation: needs-you-link-in 140ms ease-out;
// after
animation: needs-you-link-in var(--motion-duration-fast) var(--motion-ease-out);
```

Line 160 (`needs-you-link-pulse ${PULSE_MS}ms cubic-bezier(0.45, 0, 0.55, 1) infinite both`) is a loop. Keep `PULSE_MS` (1800, line 66; the loop's period, not a transition) and use `var(--motion-ease-in-out)` for the curve. Line 1001 keeps the pulse in phase across redraws with a computed negative `animation-delay`; it is not a literal and stays.

### Tailwind classes

| Before | After |
| --- | --- |
| `duration-150` | Nothing (`transition-*` defaults to `fast`), or `duration-(--motion-duration-fast)` |
| `duration-250` | `duration-(--motion-duration-base)` |
| `duration-0` | `[transition-duration:0ms]`, as `PANEL_SLIDE_OPEN_CLASS` in the same file does |
| `[animation-delay:200ms]` | `[animation-delay:var(--motion-duration-base)]`, or drop the delay |
| A bare `transition` | Name the properties: `CONTROL_PRESS_TRANSITION` for a control that changes fill and scale on press |

```tsx
// before (apps/app/src/components/settings/ChatWidthSetting.tsx:70)
"mx-auto flex w-full flex-col gap-1.5 transition-[max-width] duration-150 ease-out"
// after
"mx-auto flex w-full flex-col gap-1.5 transition-[max-width] ease-out"
```

`DESIGN.md` (Implementation rules, "Compositor first") animates `transform`, `translate`, `scale` and `opacity`, not `max-width`. This mockup animates its width on purpose, to show the setting change; ask before removing the transition.

### Reduce Motion in scripts

```ts
// before (standalone-plugins/canvas/components/world.tsx:1529)
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
// after (a standalone plugin in this repository imports from @omnyo/shared-ui)
import { prefersReducedMotion } from "@omnyo/shared-ui/motion";
const reduce = prefersReducedMotion();
```

In a React component that re-renders when the setting changes, use `usePrefersReducedMotion()` from the same module. `OnboardingIntro.tsx:20` declares its own `prefersReducedMotion()`; delete it and import the shared one.

### WAAPI and inline styles

A `var()` string does not work as a WAAPI `easing`. Resolve the token and skip the animation on `""`:

```ts
// before (standalone-plugins/chime/client-audio.ts:118)
{ duration: CHAT_HIGHLIGHT_MS, easing: reduceMotion ? "steps(1, end)" : "ease" }
// after
const easing = resolveMotionEase("standard");
{ duration: CHAT_HIGHLIGHT_MS, easing: reduceMotion || !easing ? "steps(1, end)" : easing }
```

An inline `style.transition` can use the `var()` string directly. `apps/app/src/components/ui/sidebar.tsx:825` ends in a bare `ease-out`; it becomes `opacity ${Math.min(75, settle.durationMs)}ms ${MOTION_EASE.out}` (the file already imports from `@omnyo/shared-ui/motion`).

### Standing `will-change`

[`DESIGN.md`](../../../DESIGN.md#implementation-rules) (Compositor first): "Apply `will-change` only while open or dragging." A rule or class that is always on keeps a compositor layer for the element's whole life ([Motion, Rules](../foundations/motion.md#rules)). Move it onto the state that animates:

| Site | What moves it | After |
| --- | --- | --- |
| `PromptBoxInternal.tsx:4703` (voice controls) | A transition when `isVoiceActionVisible` flips | Move `will-change-[opacity,transform]` from the base string into the visible branch (`:4705`), as `responsive-overlay.tsx:1237` sets `willChange` only while `open`. |
| `canvas/app.css:1208` (`.cnv-island-label`) | Opacity when the labels show | Move the declaration into `.cnv-island-labels[data-visible="true"] .cnv-island-label` (`:1214`). |
| `chat-topics/app.css:49` (`.ct-scrollbar-thumb`) | `transform`, set on every scroll (`components/overlay-scrollbar.tsx:62`) | Move it into `.ct-scrollbar:not([data-phase="hidden"]) .ct-scrollbar-thumb` (`:51`), so the layer lasts while the thumb shows. |
| `canvas/app.css` 314 (`.cnv-grid`), 351 (`.cnv-world`), `canvas/components/world.tsx:1853` (the minimap's viewport box) | `transform`, set on every pan and zoom | Set it while a pan or zoom runs and clear it after, as `prompt-box-height-glide.ts` saves, sets and restores `style.willChange` (19, 35, 45). The board already marks a drag with `data-dragging="true"` (`world.tsx:321`, `app.css:298`); a wheel zoom needs the same mark. |
| `sidebar.tsx` 2379, 2396, 2421, 2907 (the phone drawer's scrim, veil, panel and shelf) | The drawer on compact screens | Wait: [Motion, Open questions](../foundations/motion.md#open-questions) asks whether a drawer that must not repaint is an exception. **Until decided:** leave them. |

Delete a `will-change` that names a property nothing animates. Add no new standing one.

### Imports

| Where | `prefersReducedMotion`, `usePrefersReducedMotion`, `MOTION_EASE`, `MOTION_DURATION_MS`, `resolveMotionEase`, `CONTROL_PRESS_TRANSITION` |
| --- | --- |
| App | `@omnyo/shared-ui/motion` |
| Bundled plugin (`plugins/*`) | `@/components/ui/motion` |
| Standalone plugin in this repo (`standalone-plugins/*`) | `@omnyo/shared-ui/motion` (needs `"@omnyo/shared-ui": "workspace:*"` in `package.json`; `inline-ui` and `local-voice` lack it, see the [playbook](README.md#when-a-package-cannot-import-shared-ui-yet)) |
| Plugin built outside the repo | `npx shadcn add ./vendor/omnyo-ui/motion.json` ([`motion.json`](../../../packages/plugin-registry/r/motion.json)), then `@/components/ui/motion` |

Plain CSS needs no import; the tokens are on the host page.

## Leave alone

| Site | Why |
| --- | --- |
| Fallbacks inside `var(--motion-…, …)` | [token-fallbacks](token-fallbacks.md) removes them. |
| `apps/app/src/components/onboarding/onboarding-intro.css`, `onboarding-brand.css` | The first-run intro has its own timeline and curve (`--omnyo-intro-expo`); `NAMED_LOOP_PATTERN` allows it. |
| Named loops in `apps/app/src/app.css` and `theme.css` (`ultracode-*`, `omnyo-working-*`, `omnyo-search-flash`, `omnyo-count-flash`, `omnyo-rail-wiggle`, `omnyo-hero-*`, `indeterminate-progress`) | Allowed by `NAMED_LOOP_PATTERN`; listed in `DESIGN.md`, Durations. The rules do not scan app CSS. |
| `0s`, `0ms` and `0.01s` (`chat-topics/app.css` 2202, 2205, `chat-topics/task-manager.css:313`, `theme.css` `transition-duration: 0ms`) | Reduce Motion and instant-state overrides; zero is not a timing to tokenise. |
| `visibility 0s linear ${ms}ms` (`CompactSecondaryPanelShelf.tsx:34`, `splitDragSession.ts:349`) | The step trick that hides an element after its exit. |
| `plugins/agent-annotations/page-script.ts:126` | Injected into a third-party page, which has no host tokens. |
| `linear` on spinners, progress and countdowns | `DESIGN.md`: spinners and determinate progress are linear. |
| Timer constants such as `CHAT_HIGHLIGHT_MS = 1_200`, `DONE_FLASH_MS = 2500` | How long a state lasts, not an animation duration. Couple a timer to `MOTION_DURATION_MS` only when it waits for an animation to end. |

## Check your work

Plugin CSS has no unit test of its motion. Run the tests of the scripts you change:

```sh
node scripts/build-queue.mjs --label motion-values -- pnpm --filter @omnyo/app exec vitest run src/components/ui/motion-literals.test.ts src/components/onboarding/OnboardingIntro.test.tsx
node scripts/build-queue.mjs --label motion-values -- pnpm --filter @omnyo/app exec vitest run src/components/ui/sidebar.test.tsx src/components/promptbox/PromptBoxInternal.test.tsx
node scripts/build-queue.mjs --label motion-values -- pnpm --filter omnyo-plugin-ask-user-question exec vitest run src/sidebar/overlay.test.tsx
node scripts/build-queue.mjs --label motion-values -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/ui.test.tsx
node scripts/build-queue.mjs --label motion-values -- pnpm --filter omnyo-plugin-omnyo--report-bug exec vitest run tests/app.test.tsx
node scripts/build-queue.mjs --label motion-values -- pnpm --filter omnyo-plugin-chime-local exec vitest run client-audio.test.ts
node scripts/build-queue.mjs --label motion-values -- pnpm --filter omnyo-plugin-chat-topics test
```

`overlay.test.tsx` covers `callback-links-dom.ts` through `overlay.tsx`. Chat Topics has its own runner, so it runs whole.

When a file gains a `motion` import, run its package's `typecheck` the same way (`pnpm --filter <package> typecheck`).

`motion-literals.test.ts` fails today on sites in this family: `ChatWidthSetting.tsx:70` (`duration-150`), `panelTransitionTokens.ts:6` (`duration-0`), the bare `transition` on the two drag tiles and the bare `ease-in-out` at `app.css:1449`. CI does not run the app's tests (`.github/workflows/ci.yml` runs lint, typecheck, the build and `pnpm test:scripts`), so nothing stopped them landing. It passes once those sites move.

When the family is done, the [playbook](README.md#done) turns its rules into a guard: extend `motion-literals.test.ts` to `plugins` and `standalone-plugins`, and add the plugin loop keyframes that stay (spinners, pulses) to `NAMED_LOOP_PATTERN`.

Catalog: Foundations → Motion (`foundations--motion`), "Durations", "Curves" and "Try them" play each token so you can compare.

Then look:

- **Reduce Motion** (macOS Accessibility → Display → Reduce motion, or DevTools → Rendering → `prefers-reduced-motion: reduce`): plugin animations that had their own `@media (prefers-reduced-motion: reduce)` block still stop. Scripts that now call `prefersReducedMotion()` behave as before.
- **Light and dark, coarse pointer, forced colours**: no motion token changes with them; check only that nothing jumps where it used to ease.
- **A custom theme** that sets `--motion-duration-fast: 400ms` in `:root` slows the migrated plugin transitions too.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "plugin-css-literal-motion",
      "pattern": "^\\s*(?:(?:-webkit-)?(?:transition|animation)(?:-[a-z-]+)?\\s*:\\s*)?(?:[^;{}]*?[\\s(])?(?<![,(]\\s*)(?:\\d*\\.?\\d+m?s\\b|(?:ease|ease-in|ease-out|ease-in-out)(?![\\w-])|cubic-bezier\\()",
      "unless": "\\b[\\w-]*(?:spin|shimmer|sweep)\\b|\\bsd-modal-in\\b|(?<![\\d.])0(?:\\.0\\d*)?s\\b|^\\s*transition: (?:background|transform) 120ms;\\s*$|^\\s*--motion-",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "A literal duration, bare keyword or cubic-bezier in plugin CSS, outside a var() fallback. Variants A, B and C."
    },
    {
      "id": "script-css-literal-motion",
      "pattern": "(?<![\\w-])(?:transition|animation)(?:-[a-z-]+)?\\s*:\\s*(?:[^;]*?\\s)?(?<![,(]\\s*)(?:\\d*\\.?\\d+m?s\\b|(?:ease|ease-in|ease-out|ease-in-out)(?![\\w-])|cubic-bezier\\()",
      "unless": "\\b[\\w-]*(?:spin|shimmer|sweep)\\b|\\[(?:transition|animation)[\\w-]*:",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["ts", "tsx"],
      "exclude": ["plugins/agent-annotations/page-script.ts"],
      "note": "The same in a CSS string inside a script. Variant D."
    },
    {
      "id": "tailwind-literal-motion",
      "pattern": "(?<![\\w-])(?:duration|delay)-(?:\\d+|\\[\\d*\\.?\\d+m?s\\])(?![\\w.-])|\\[(?:transition|animation)[\\w-]*:[^\\]]*?[1-9]\\d*m?s\\b|(?<![\\w-])transition-all(?![\\w-])",
      "unless": "\\bbg-primary transition-all\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "standalone-plugins/workspace-github/components/repository-settings.tsx"
      ],
      "note": "Numeric or literal Tailwind timing and transition-all. Variant E. The progress fills in SlackImportView and the repository-settings switch belong to other families."
    },
    {
      "id": "standing-will-change",
      "pattern": "will-change:\\s*(?!auto)|(?<![\\w-])will-change-(?!auto)",
      "fileTypes": ["ts", "tsx", "css"],
      "exclude": ["apps/app/src/components/ui/theme.css", "apps/app/src/app.css", "packages/plugin-registry"],
      "note": "A compositor layer kept for the element's whole life. Variant H. The commented layers in theme.css and app.css are the open question on Motion."
    },
    {
      "id": "inline-reduced-motion-query",
      "pattern": "matchMedia\\(\\s*[\"'`]\\(prefers-reduced-motion",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "Reads Reduce Motion with its own query string. Variant F."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/permissions/MacosAppDragTile.tsx", "symbol": "drag tile className (80)", "note": "Bare `transition` with `active:scale-[0.985]` and a hover fill. `CONTROL_PRESS_TRANSITION`." },
    { "file": "apps/app/src/components/settings/MacosSpotlightSection.tsx", "symbol": "drag tile className (174)", "note": "Same tile, same fix." },
    { "file": "apps/app/src/app.css", "symbol": "omnyo-composer-glow-pulse (1449)", "note": "Bare `ease-in-out` on a named loop. `var(--motion-ease-in-out)`; keep 3.2 s." },
    { "file": "apps/app/src/components/ui/sidebar.tsx", "symbol": "veil settle transition (825)", "note": "`opacity …ms ease-out` in a style string. `${MOTION_EASE.out}`." },
    { "file": "standalone-plugins/chime/client-audio.ts", "symbol": "highlightChat easing (118)", "note": "WAAPI `easing: \"ease\"`. `resolveMotionEase(\"standard\")`, skip on \"\"." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**77 matching lines in 16 files** (standalone plugins 64 · plugins 5 · app 8), plus 5 listed by hand.

### `plugin-css-literal-motion` — 53 lines in 5 files

A literal duration, bare keyword or cubic-bezier in plugin CSS, outside a var() fallback. Variants A, B and C.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 355, 788, 1046, 1205, 1221, 1222 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 299, 309, 310, 622, 1032, 1078, 1079, 1441 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 46, 47, 48, 53, 491, 492, 1666, 1954, 2136, 2175 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 46, 47, 48, 53, 491, 492, 1666, 1954, 2136, 2175 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 46, 47, 48, 53, 491, 492, 1666, 1954, 2136, 2175 |
| [standalone-plugins/report-bug/app.css](../../../standalone-plugins/report-bug/app.css) | 123, 136, 142, 156, 160, 178 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 29, 30, 31 |

### `script-css-literal-motion` — 4 lines in 1 files

The same in a CSS string inside a script. Variant D.

| File | Lines |
| --- | --- |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 141, 160, 190, 223 |

### `tailwind-literal-motion` — 3 lines in 3 files

Numeric or literal Tailwind timing and transition-all. Variant E. The progress fills in SlackImportView and the repository-settings switch belong to other families.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/panelTransitionTokens.ts](../../../apps/app/src/components/secondary-panel/panelTransitionTokens.ts) | 6 |
| [apps/app/src/components/settings/ChatWidthSetting.tsx](../../../apps/app/src/components/settings/ChatWidthSetting.tsx) | 70 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 143 |

### `standing-will-change` — 12 lines in 5 files

A compositor layer kept for the element's whole life. Variant H. The commented layers in theme.css and app.css are the open question on Motion.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 4722 |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 2379, 2396, 2421, 2907 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 314, 351, 1208 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1866 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 49 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 49 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 49 |

### `inline-reduced-motion-query` — 5 lines in 5 files

Reads Reduce Motion with its own query string. Variant F.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingIntro.tsx](../../../apps/app/src/components/onboarding/OnboardingIntro.tsx) | 24 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 527 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 1082 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1532 |
| [standalone-plugins/chime/client-audio.ts](../../../standalone-plugins/chime/client-audio.ts) | 110 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | `drag tile className (80)` | Bare `transition` with `active:scale-[0.985]` and a hover fill. `CONTROL_PRESS_TRANSITION`. |
| [apps/app/src/components/settings/MacosSpotlightSection.tsx](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) | `drag tile className (174)` | Same tile, same fix. |
| [apps/app/src/app.css](../../../apps/app/src/app.css) | `omnyo-composer-glow-pulse (1449)` | Bare `ease-in-out` on a named loop. `var(--motion-ease-in-out)`; keep 3.2 s. |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | `veil settle transition (825)` | `opacity …ms ease-out` in a style string. `${MOTION_EASE.out}`. |
| [standalone-plugins/chime/client-audio.ts](../../../standalone-plugins/chime/client-audio.ts) | `highlightChat easing (118)` | WAAPI `easing: "ease"`. `resolveMotionEase("standard")`, skip on "". |

<!-- inventory:end -->

# Materials

Hand-made frosted glass (`backdrop-blur-*`, `backdrop-saturate-*`, literal `backdrop-filter`) moves onto the raised material, whose filter turns off under Reduce Transparency and increased contrast. Target: [`--material-raised-filter`](../foundations/elevation.md#materials).

The raised material is three tokens used together:

```tsx
"bg-(--material-raised) [backdrop-filter:var(--material-raised-filter)] shadow-(--material-shadow-raised)"
```

| Token | Light | Dark | Reduce Transparency | Increased contrast |
| --- | --- | --- | --- | --- |
| `--material-raised` | `color-mix(in oklab, var(--popover) 92%, transparent)` | popover 94% | `var(--popover)` | `var(--popover)` |
| `--material-raised-filter` | `blur(30px) saturate(180%)` | same | `none` | `none` |
| `--material-shadow-raised` | `inset 0 0 0 0.5px var(--material-line)`, `inset 0 0.5px 0 var(--material-highlight)`, `0 10px 28px -8px var(--material-shadow)` | same | same | `--material-line` becomes ink 40% |

`--material-line` is `var(--border)` in light and ink 10% in dark; `--material-highlight` is `transparent` in light and ink 6% in dark. Source: [`theme.css`](../../../apps/app/src/components/ui/theme.css) (the light and dark blocks, then the `prefers-reduced-transparency` and `prefers-contrast` blocks). The shared menus build the trio from `MENU_CONTENT_BASE_CLASS` in [`menu-styles.ts`](../../../packages/shared-ui/src/components/ui/menu-styles.ts). `backdrop-filter-(--material-raised-filter)` (in `packages/shared-ui/src/components/ui/hover-card.tsx:20`, `navigation-menu.tsx:98` and `apps/app/src/components/ui/app-toast.tsx:281`) compiles to the same declaration as `[backdrop-filter:var(--material-raised-filter)]`.

A `backdrop-blur-*` utility ignores Reduce Transparency and increased contrast, so the glass stays when the person asked for opaque surfaces. `DESIGN.md` (Window chrome) also says never to imitate the window's native material with CSS `backdrop-filter`.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Raised material with its own blur | `bg-(--material-raised)` with `backdrop-blur-xl` instead of the filter token | `standalone-plugins/glance/components/card.tsx` 993, 1201, 1294; `standalone-plugins/glance/components/companion.tsx` 211, 409; `apps/app/src/components/new-chat-launcher/new-chat-launcher.ts:13` |
| B. Hand-made frosted floating surface | A translucent fill (`bg-popover/90` to `/95`, `bg-background/90`, `/95`, `bg-surface-scrim/95`), a scale or literal shadow, a ring or border, and `backdrop-blur-*` | `apps/app/src/components/commands/AppCommandShortcutOverlay.tsx` 608, 668, 685, 983; `apps/app/src/components/ui/scroll-to-bottom-button.tsx:21`; `apps/app/src/components/ui/markdown-mermaid-diagram.tsx` 946, 951; `plugins/push-notifications/chat-notices.tsx` 249, 342; `standalone-plugins/report-bug/app.tsx:758` |
| C. iOS bar glass | `color-mix(… var(--canvas) 80% …)` with `blur(20px) saturate(180%)`, or the iOS 26 glass circle | `apps/app/src/components/layout/AppPageHeader.tsx:145`, `AppPageHeader.css:29`–`30`, `apps/app/src/components/thread/timeline/StickyUserMessage.tsx:347`, `apps/app/src/components/native-shell/NativeShellPage.tsx:27`. No token yet: see [Build first](#build-first). |
| D. Plugin CSS glass | `backdrop-filter: blur(Npx)` in a plugin stylesheet | `standalone-plugins/chat-topics/app.css:85`–`86` (`.ct-toolbar` inside the phone drawer), `standalone-plugins/skill-discovery/app.css:1503` (`.sd-modal-backdrop`) |

Variant A, `standalone-plugins/glance/components/companion.tsx:211`:

```tsx
className="flex … rounded-2xl border border-border-hairline bg-(--material-raised) text-sm shadow-(--material-shadow-raised) backdrop-blur-xl"
```

Variant B, `apps/app/src/components/ui/scroll-to-bottom-button.tsx:21`:

```tsx
"z-20 -mt-11 flex h-7 … rounded-full border border-border bg-background/95 … shadow-md backdrop-blur-sm transition-[translate,opacity,visibility,background-color,scale] hover:bg-accent …"
```

Variant B, `plugins/push-notifications/chat-notices.tsx:342`:

```tsx
`… rounded-2xl border border-foreground/10 bg-popover/92 … shadow-[0_14px_34px_-10px_var(--shadow-color),0_3px_8px_-2px_var(--shadow-color)] backdrop-blur-[18px] backdrop-saturate-[1.4] …`
```

Variant C, `apps/app/src/components/thread/timeline/StickyUserMessage.tsx:347`:

```tsx
'… [[data-native-platform="ios"]_&]:bg-[color-mix(in_oklab,var(--canvas)_80%,transparent)] [[data-native-platform="ios"]_&]:backdrop-blur-[20px] [[data-native-platform="ios"]_&]:backdrop-saturate-[180%]'
```

Variant D, `standalone-plugins/chat-topics/app.css:83`:

```css
[data-sidebar="panel"][data-vaul-drawer-direction] .ct-toolbar {
  background: color-mix(in oklab, var(--sidebar, var(--background)) 72%, transparent);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
}
```

Overlaps with other families:

- `companion.tsx:409` is a hand-built portaled popover (`role="dialog"`, `fixed z-50`). Moving it to [`Popover`](../components/popover.md) ([menus-and-popovers](menus-and-popovers.md)) removes the blur with it. Its `z-50` is also counted on [layers](layers.md).
- `AppCommandShortcutOverlay.tsx:983` (`z-95`) and `:571`–`:682` (`z-90`) are counted on [layers](layers.md) for their z-index; only the glass is counted here.
- The [surface-fills](surface-fills.md) family (`bg-popover/95` and similar) and the [shadows](shadows.md) family (`shadow-[…]` on `chat-notices.tsx` 249 and 342) also see these lines. This page owns them, because the fix is the whole material, not a fill or a shadow on its own.
- `skill-discovery/app.css:1503` is the blur on a hand-built modal backdrop. The modal belongs on [dialogs](dialogs.md); its colour on [scrims](scrims.md).

## Recipe

### A. Raised material with its own blur

1. Replace `backdrop-blur-xl` with `[backdrop-filter:var(--material-raised-filter)]`.
2. Keep `bg-(--material-raised)` and any shadow token.
3. Drop `border border-border-hairline`: `--material-shadow-raised` and `--material-shadow-float` already draw a 0.5 px `--material-line` edge inside the shadow, so a border doubles it.

```tsx
// before (standalone-plugins/glance/components/companion.tsx:211)
"flex … rounded-2xl border border-border-hairline bg-(--material-raised) text-sm shadow-(--material-shadow-raised) backdrop-blur-xl"
// after
"flex … rounded-2xl bg-(--material-raised) text-sm shadow-(--material-shadow-raised) [backdrop-filter:var(--material-raised-filter)]"
```

```ts
// before (apps/app/src/components/new-chat-launcher/new-chat-launcher.ts:13)
"border-0 bg-(--material-raised) shadow-(--material-shadow-raised) backdrop-blur-xl sm:rounded-2xl"
// after
"border-0 bg-(--material-raised) shadow-(--material-shadow-raised) [backdrop-filter:var(--material-raised-filter)] sm:rounded-2xl"
```

`glance/components/card.tsx:993` (the status bar) and `:1201` (the failed row) have no shadow token, so their `border-border-hairline` is the only edge: keep it there. Line 993 also tints that border by status (`data-[kind=needs-you]:border-warning/30`).

### B. Hand-made frosted floating surface

First ask whether a shared component owns the surface. A popover or menu goes to [`Popover`](../components/popover.md) or [`DropdownMenu`](../components/dropdown-menu.md) ([menus-and-popovers](menus-and-popovers.md)); a modal goes to [`Dialog`](../components/dialog.md) ([dialogs](dialogs.md)). Both bring the material. Otherwise, swap the four parts:

| Hand-made part | Replace with |
| --- | --- |
| `bg-popover/90`, `/92`, `/95`, `bg-background/90`, `/95`, `bg-surface-scrim/95` | `bg-(--material-raised)` |
| `backdrop-blur-*`, `backdrop-saturate-*` | `[backdrop-filter:var(--material-raised-filter)]` |
| `shadow-sm`, `shadow-md`, `shadow-lg`, `shadow-[…var(--shadow-color)…]` | `shadow-(--material-shadow-raised)` |
| `shadow-xl` on a large floating panel | `shadow-(--material-shadow-float)`, as `app-toast.tsx:281` pairs it with the raised fill |
| `ring-1 ring-border`, `border border-border`, `border-foreground/10` | Nothing; the shadow token draws the edge |
| `hover:bg-accent`, `hover:bg-popover` | `hover:bg-state-hover` ([States](../foundations/states.md)) |

```tsx
// before (apps/app/src/components/ui/scroll-to-bottom-button.tsx:21)
"… rounded-full border border-border bg-background/95 pr-3 pl-2 text-xs font-medium text-foreground shadow-md backdrop-blur-sm transition-[translate,opacity,visibility,background-color,scale] hover:bg-accent motion-reduce:translate-y-0"
// after
"… rounded-full bg-(--material-raised) pr-3 pl-2 text-xs font-medium text-foreground shadow-(--material-shadow-raised) [backdrop-filter:var(--material-raised-filter)] transition-[translate,opacity,visibility,background-color,scale] hover:bg-state-hover motion-reduce:translate-y-0"
```

```tsx
// before (apps/app/src/components/commands/AppCommandShortcutOverlay.tsx:983, the shortcut editor)
"fixed z-95 rounded-2xl bg-popover/95 p-3 text-popover-foreground shadow-xl ring-1 ring-border backdrop-blur-xl outline-none animate-in …"
// after
"fixed z-95 rounded-2xl bg-(--material-raised) p-3 text-popover-foreground shadow-(--material-shadow-float) [backdrop-filter:var(--material-raised-filter)] outline-none animate-in …"
```

`AppCommandShortcutOverlay.tsx:685` (the centred shortcut sheet, `bg-popover/90 … shadow-xl`) takes the same swap. It sits in a `pointer-events-none fixed inset-0` layer with no backdrop, so it stays a floating material, not a `Dialog`.

`markdown-mermaid-diagram.tsx:946` styles `DialogContent`'s close button with `[&>button]:bg-surface-scrim/95 [&>button]:backdrop-blur-sm`; `:951` is the zoom toolbar over the diagram. Both float over content: use the raised material on the toolbar, and `[&>button]:bg-(--material-raised) [&>button]:[backdrop-filter:var(--material-raised-filter)]` on the close button.

`report-bug/app.tsx:758` is a drop-target overlay (`bg-background/90 backdrop-blur-xs`, dashed border) inside the panel. A drop target is drawn by [`FileDropZone`](../components/file-drop-zone.md); if it stays an overlay, drop the blur and use `bg-surface-scrim` (canvas 92%, see [Color](../foundations/color.md)).

Text on `bg-(--material-raised)` steps up a tier by itself (it is in the on-fill list in `theme.css`); do not set `text-muted-foreground` to compensate.

### C. iOS bar glass

There is no bar material. Add the tokens in [Build first](#build-first), then:

```tsx
// before (apps/app/src/components/layout/AppPageHeader.tsx:145)
"border-b-[0.5px] border-border-hairline bg-[color-mix(in_oklab,var(--canvas)_80%,transparent)] backdrop-blur-[20px] backdrop-saturate-[180%]"
// after
"border-b-(length:--hairline) border-border-hairline bg-(--material-bar) [backdrop-filter:var(--material-bar-filter)]"
```

```css
/* before (apps/app/src/components/layout/AppPageHeader.css:28) */
background: color-mix(in oklab, var(--canvas) 80%, transparent);
-webkit-backdrop-filter: blur(20px) saturate(180%);
backdrop-filter: blur(20px) saturate(180%);
/* after; delete the prefers-reduced-transparency block below it, the tokens carry it */
background: var(--material-bar);
backdrop-filter: var(--material-bar-filter);
```

The class string and the CSS rule frost the same header under the same condition: `useToolbarScrollEdge` sets the `data-toolbar-scrolled` attribute and the context value that `AppPageHeader.tsx:144` reads in the same pass. `AppPageHeader.css` is unlayered, so its rule beats the Tailwind utilities and is the copy that paints, and only it has the Reduce Transparency fallback. Swap both so they stay equal. `AppPageHeader.test.tsx:235` checks the class string for `backdrop-blur-[20px]`; change it to `[backdrop-filter:var(--material-bar-filter)]`.

`StickyUserMessage.tsx:347`: `[[data-native-platform="ios"]_&]:bg-(--material-bar) [[data-native-platform="ios"]_&]:[backdrop-filter:var(--material-bar-filter)]`.

`NativeShellPage.tsx:27` (`GLASS_CLASS`, "the 44 pt glass circle and capsule of the iOS 26 navigation bar") has its own values: card 70%, 12 px blur, 150% saturation. Its comment names a `--ios-glass` token that exists nowhere in the repository. Leave it for now; see [Open questions](#open-questions).

The border literal `border-b-[0.5px]` belongs to the [borders](borders.md) family; fix it on the same line if you touch it.

### D. Plugin CSS glass

Plain CSS reads the same variables; no Tailwind needed.

```css
/* before (standalone-plugins/chat-topics/app.css:83) */
background: color-mix(in oklab, var(--sidebar, var(--background)) 72%, transparent);
-webkit-backdrop-filter: blur(12px);
backdrop-filter: blur(12px);
/* after: the toolbar sits in the phone drawer, so it takes the drawer glass */
background: var(--material-drawer-surface);
backdrop-filter: var(--material-bar-filter);
```

`--material-drawer-surface` is sidebar 74% (light) and 72% (dark), and plain `var(--sidebar)` under Reduce Transparency. Nothing reads it yet (only `theme.test.ts`). The toolbar's hand-written 72% becomes 74% in light; take the token and do not keep 72%. `--material-bar-filter` comes from [Build first](#build-first); until it lands, use `var(--material-raised-filter)`. Keep the two `--…-foreground: var(--…-on-fill)` lines in the rule; `text-tier-guard.test.ts` requires them in this sheet.

`skill-discovery/app.css:1503`: the modal moves to `Dialog` on [dialogs](dialogs.md). `DialogOverlay` has no blur; delete the line.

### Imports

None. These are tokens in `theme.css`, which every app, bundled plugin and standalone plugin page loads. `MENU_CONTENT_BASE_CLASS` is available as `@omnyo/shared-ui/menu-styles` (app), `@/components/ui/menu-styles` (plugins) and [`menu-styles.json`](../../../packages/plugin-registry/r/menu-styles.json) (standalone plugins) if you build a menu-like surface.

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/app.css:2251`–`2252` (`[data-sidebar-mobile-backdrop]`, `blur(18px) saturate(160%)`) | The compact sidebar drawer's backdrop blur, specified in `DESIGN.md` (Motion, "Compact side drawers": "a backdrop that blurs to 18 px"). It is dropped under Reduce Transparency (`app.css:2347`) and guarded by `app.css.test.ts` ("mobile drawer backdrop"). The inventory rule skips it. |
| `apps/app/src/app.css:1320` | Already reads `var(--material-raised-filter)` (the attached composer banner). |
| `backdrop-filter-(--material-raised-filter)` in `hover-card.tsx`, `navigation-menu.tsx`, `app-toast.tsx` | Correct; same output as the bracket form. |
| `standalone-plugins/self-improvement/snapshot.ts:75` (`["backdropFilter", "backdrop-filter"]`) | A list of CSS properties to copy into a snapshot, not styling. |
| Opaque `bg-popover` floating panels with a scale shadow and no blur (`TimelineSelectionMenu.tsx:24`, `plugins/voice-mode/app.tsx:202`, `plugins/tasks/editor/tasks-editor.tsx:612`) | Not counted here. Whether every floating panel must become translucent is open on [Elevation](../foundations/elevation.md#open-questions); the panels themselves belong to [menus-and-popovers](menus-and-popovers.md) (which leaves `TimelineSelectionMenu` alone: it is already Radix popover content) and [surface-fills](surface-fills.md). |

## Check your work

Run the tests for the files you changed, one queue job at a time:

```sh
node scripts/build-queue.mjs --label materials -- pnpm --filter @omnyo/app test src/components/ui/theme.test.ts src/components/ui/text-tier-guard.test.ts
node scripts/build-queue.mjs --label materials -- pnpm --filter @omnyo/app test src/components/ui/scroll-to-bottom-button.test.tsx src/components/commands/AppCommandShortcutOverlay.test.tsx src/components/new-chat-launcher/new-chat-launcher.test.ts src/components/new-chat-launcher/NewChatLauncherOverlay.test.tsx
node scripts/build-queue.mjs --label materials -- pnpm --filter @omnyo/app test src/components/layout/AppPageHeader.test.tsx src/components/thread/timeline/StickyUserMessage.test.ts src/components/ui/markdown-mermaid-diagram.render.test.tsx
node scripts/build-queue.mjs --label materials -- pnpm --filter omnyo-plugin-glance test tests/card-actions.test.tsx
node scripts/build-queue.mjs --label materials -- pnpm --filter omnyo-plugin-push-notifications test app.test.tsx
```

`chat-topics` has no test of its stylesheet; `text-tier-guard.test.ts` covers its on-fill lines.

Two tests pin today's class strings. `theme-preview-fixture-anatomy.test.ts:219` requires the exact `new-chat-launcher.ts` string with `backdrop-blur-xl`; update it with variant A. `scroll-to-bottom-button.test.tsx` is covered in [Open questions](#open-questions).

Catalog: Foundations → Elevation, "Materials" (`foundations--elevation`) shows the raised and float surfaces to compare with.

Look at each moved surface:

- **Light and dark.** In light the raised material is near-opaque popover white with a hairline edge; in dark it lifts above the canvas. A doubled edge means a leftover `border` or `ring`.
- **Reduce Transparency** (macOS Accessibility → Display, or DevTools → Rendering → `prefers-reduced-transparency: reduce`): the surface turns opaque and the blur stops. A surface that still blurs has a leftover `backdrop-blur-*`.
- **Increased contrast** (`prefers-contrast: more`): opaque, with a darker 40% edge.
- **Forced colours** (DevTools → Rendering → `forced-colors: active`): shadows and blur do not paint; Radix popper content gets `outline: 1px solid CanvasText`. A hand-placed surface that is not inside `[data-radix-popper-content-wrapper]` has no edge in forced colours; add `forced-colors:border forced-colors:border-border`, as `DialogContent` does (`dialog.tsx:338`).
- **Coarse pointer**: no change.
- **iOS** (variant C): scroll a page under the header in the iOS app or the native-shell preview; the bar should frost exactly as before.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

Variant C has no shared owner. Add a bar material to [`theme.css`](../../../apps/app/src/components/ui/theme.css), beside the other `--material-*` tokens, derived from the three bar sites (`AppPageHeader.css`, `AppPageHeader.tsx:145`, `StickyUserMessage.tsx:347`), which all use the same values.

[Color](../foundations/color.md) offers `bg-surface-scrim` or `bg-(--material-raised)` for the canvas 80% class. Both change the bar: the scrim is canvas 92% with no blur, and the raised material is popover 92% with a 30 px blur. Only these bar tokens keep today's look, so this family uses them.

| Token | Light (`:root, .light`) | Dark (`.dark`) | `prefers-reduced-transparency: reduce` | `prefers-contrast: more` | Use for |
| --- | --- | --- | --- | --- | --- |
| `--material-bar` | `color-mix(in oklab, var(--canvas) 80%, transparent)` | the same | `var(--canvas)` (as `AppPageHeader.css` does today) | `var(--canvas)` | A bar that content scrolls under: the iOS page header and sticky message strip, the iOS 26 glass buttons |
| `--material-bar-filter` | `blur(20px) saturate(180%)` | the same | `none` | `none` | Its backdrop filter |

- Usage: `bg-(--material-bar) [backdrop-filter:var(--material-bar-filter)]`; plain CSS `background: var(--material-bar); backdrop-filter: var(--material-bar-filter);`.
- Add `[class~="bg-(--material-bar)"]` to the normal on-fill list in `theme.css` (the `:where(…)` block that sets `--muted-foreground: var(--muted-foreground-on-fill)`), as `bg-(--material-raised)` is.
- Guard: extend `theme.test.ts` "theme.css shell material" so the new pair is present in both mode blocks and becomes opaque under Reduce Transparency and increased contrast, like `--material-raised`.
- Catalog: add a "Bar" specimen to the "Materials" section of `theme.stories.tsx` (`Elevation`), and a row to the Materials table on [Elevation](../foundations/elevation.md#materials).
- Forced colours: nothing extra; the filter and fill do not paint.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "backdrop-blur-utility",
      "pattern": "(?<![\\w-])backdrop-(?:blur|saturate)(?:-[\\w.%\\[\\]]+)?(?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A Tailwind backdrop blur or saturate utility. Variants A, B and C."
    },
    {
      "id": "backdrop-filter-literal",
      "pattern": "(?<![\\w-])backdrop-filter:(?!\\s*(?:var\\(|none))",
      "unless": "blur\\(18px\\) saturate\\(160%\\)",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/components/ui/theme.css"],
      "note": "A literal backdrop-filter in CSS (the -webkit- twin on the line above is not counted). Skips the phone drawer backdrop in app.css. Variants C and D."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**24 matching lines in 15 files** (app 13 · plugins 2 · standalone plugins 9).

### `backdrop-blur-utility` — 21 lines in 12 files

A Tailwind backdrop blur or saturate utility. Variants A, B and C.

| File | Lines |
| --- | --- |
| [apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx](../../../apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx) | 191 |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 608, 670, 688, 980 |
| [apps/app/src/components/layout/AppPageHeader.tsx](../../../apps/app/src/components/layout/AppPageHeader.tsx) | 145 |
| [apps/app/src/components/native-shell/NativeShellPage.tsx](../../../apps/app/src/components/native-shell/NativeShellPage.tsx) | 27 |
| [apps/app/src/components/new-chat-launcher/new-chat-launcher.ts](../../../apps/app/src/components/new-chat-launcher/new-chat-launcher.ts) | 13 |
| [apps/app/src/components/thread/timeline/StickyUserMessage.tsx](../../../apps/app/src/components/thread/timeline/StickyUserMessage.tsx) | 347 |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | 946, 951 |
| [apps/app/src/components/ui/scroll-to-bottom-button.tsx](../../../apps/app/src/components/ui/scroll-to-bottom-button.tsx) | 21 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 249, 342 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 993, 1201, 1294 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 210 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 210 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 210 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 758 |

### `backdrop-filter-literal` — 3 lines in 3 files

A literal backdrop-filter in CSS (the -webkit- twin on the line above is not counted). Skips the phone drawer backdrop in app.css. Variants C and D.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/AppPageHeader.css](../../../apps/app/src/components/layout/AppPageHeader.css) | 30 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 86 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 1500 |

<!-- inventory:end -->

## Open questions

- **Owner:** the iOS 26 glass buttons (`GLASS_CLASS`, `NativeShellPage.tsx:26`) are card 70% with a 12 px blur, and their comment (line 24) names a `--ios-glass` token that does not exist. Share `--material-bar` (canvas 80%, 20 px), or add `--ios-glass` with today's values? **Until decided:** leave `GLASS_CLASS` as it is and move the other three bar sites.
- `scroll-to-bottom-button.test.tsx` still asserts the rule from before the raised material: no `backdrop-blur`, `bg-background` and `hover:bg-accent` on the button (lines 26–29), and no `backdrop-(blur|filter)` in a list of shell files (line 92). It fails on today's source: the button has had `backdrop-blur-sm` since 9dd83581f4, `app.css:1320` and `app-toast.tsx:281` read `--material-raised-filter`, and `app.css:2251` is the drawer backdrop blur that `DESIGN.md` specifies. **Until decided:** move the button as the recipe says, change those assertions to `bg-(--material-raised)`, `[backdrop-filter:var(--material-raised-filter)]` and `hover:bg-state-hover`, and let the file check accept the `--material-*-filter` tokens and the drawer backdrop while still failing on any other blur.

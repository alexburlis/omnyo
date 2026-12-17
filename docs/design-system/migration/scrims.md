# Scrims

Raw black and white over images (`bg-black/45` to `/80`, `from-black/80`, `text-white`) move onto named media scrim tokens with one alpha per role. Target: **Build first**, new [`--media-scrim` tokens](scrims.md#build-first) in `theme.css`.

A media scrim is the dark layer that keeps a control or a caption readable over a picture of unknown colour. It stays black in both modes, because the picture does not change with the theme. Today the same role uses seven alphas (35, 40, 45, 55, 65, 70, 80 %), and `--surface-scrim` (canvas 92 %, see [Color](../foundations/color.md)) is a frosted bar, not a media scrim. [Elevation](../foundations/elevation.md#media-scrims-38) lists the raw values and proposes `--media-scrim` and `--media-scrim-foreground`; this page specifies them.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Full-window backdrop behind a viewed image | `fixed inset-0 … bg-black/70` | `apps/app/src/components/ui/image-lightbox.tsx` 244 (exit frame), 288 |
| B. Control floating over an image | `rounded-full bg-black/45 text-white hover:bg-black/60`, or `bg-black/65 text-white` | `image-lightbox.tsx` 334, 349, 376 (previous, next, close); `apps/app/src/components/ui/zoomable-image.tsx:296` (zoom toolbar); `standalone-plugins/report-bug/app.tsx` 872, 947 (exclude screenshot) |
| C. Caption or status over an image | `text-white` on the backdrop, or a `from-black/80 via-black/45 to-transparent` gradient | `image-lightbox.tsx:366` (position status); `report-bug/app.tsx:861` ("Redacted view" label) |
| D. Placeholder on the backdrop | `bg-black/35 text-white/60` | `image-lightbox.tsx:317` (loading tile) |
| E. Image well inside a dialog | `bg-black/40` behind an `<img>` | `report-bug/app.tsx:1102` |

Variant A, `apps/app/src/components/ui/image-lightbox.tsx:288`:

```tsx
className="fixed inset-0 z-50 flex h-dvh w-full cursor-zoom-out overflow-hidden items-center justify-center bg-black/70 p-4 outline-none animate-in fade-in-0"
```

Variant B, `image-lightbox.tsx:376`:

```tsx
className="absolute right-[max(0.5rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] size-11 rounded-full bg-black/45 text-white hover:bg-black/60 hover:text-white"
```

Variant C, `standalone-plugins/report-bug/app.tsx:861`:

```tsx
<span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-1.5 py-1 text-[10px] font-medium text-white">
```

Variant D, `image-lightbox.tsx:317`:

```tsx
className="flex size-32 flex-col items-center justify-center gap-2 rounded-xl bg-black/35 text-sm text-white/60 sm:size-48"
```

Owned by other families (not counted here):

| Site | Owner | Why |
| --- | --- | --- |
| `apps/app/src/components/promptbox/AttachmentPreview.tsx` 198, 200, 472, 475 (`bg-black/55 … group-hover/attachment-remove-image:bg-black/70`, `text-white`) | [attachments](attachments.md) | A component family owns its whole component: `AttachmentPreview` moves to [`AttachmentChip`](../components/attachment-chip.md). If an image tile stays, use variant B here. |
| `plugins/tasks/views/detail/attachments.tsx:216` (remove button), `:338` (caption, `color-mix(in oklab, var(--ink) 55%, transparent)` on `var(--canvas)`) | [attachments](attachments.md) (`AttachmentsGrid`) | Same. |
| `plugins/tasks/views/detail/attachments.tsx:151` (`Lightbox` backdrop, ink 60 %) | [app-parts-to-share](../app-parts.md) | The plugin `Lightbox` moves to `ImageLightbox` through the SDK's `experimental_ImagePreview`, which brings variant A. |
| `standalone-plugins/skill-discovery/app.css:1502` (`.sd-modal-backdrop`, `rgb(0 0 0 / 0.44)`) | [dialogs](dialogs.md) | A hand-built modal; `DialogOverlay` brings its own backdrop. |

Lines this page also shares with other families: `image-lightbox.tsx` 334, 349, 376 resize an icon `Button` to `size-11` ([icon-buttons](icon-buttons.md)); `report-bug/app.tsx` 872 and 947 hide the button until hover ([hover-reveal](hover-reveal.md)); `image-lightbox.tsx` 244 and 288 use `z-50` ([layers](layers.md)). Each family changes a different class on the line, so each counts it.

## Recipe

Add the tokens in [Build first](#build-first), then swap the classes. The roles are:

| Role | Before | After |
| --- | --- | --- |
| Backdrop behind a viewed image | `bg-black/70` | `bg-media-backdrop` |
| Control or caption fill over an image | `bg-black/45`, `/55`, `/65` | `bg-media-scrim` |
| Its hover and pressed fill | `hover:bg-black/60`, `hover:bg-black/70` | `hover:bg-media-scrim-hover` |
| Text and glyphs on either | `text-white`, `hover:text-white`, `text-white/60` | `text-media-scrim-foreground`; on a `Button variant="ghost"` also `hover:text-media-scrim-foreground`, because the ghost variant sets `hover:text-foreground` ([`button.tsx`](../../../packages/shared-ui/src/components/ui/button.tsx) line 19) |
| Caption gradient | `from-black/80 via-black/45 to-transparent` | `from-media-backdrop via-media-scrim to-transparent` |

### A. Backdrop

```tsx
// before (image-lightbox.tsx:288)
"fixed inset-0 z-50 flex h-dvh w-full cursor-zoom-out overflow-hidden items-center justify-center bg-black/70 p-4 outline-none animate-in fade-in-0"
// after
"fixed inset-0 z-50 flex h-dvh w-full cursor-zoom-out overflow-hidden items-center justify-center bg-media-backdrop p-4 outline-none animate-in fade-in-0"
```

Change line 244 (the exit frame) the same way, or the close fades to a different darkness than the open.

### B. Control over an image

```tsx
// before (image-lightbox.tsx:376)
"absolute right-[max(0.5rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] size-11 rounded-full bg-black/45 text-white hover:bg-black/60 hover:text-white"
// after
"absolute right-[max(0.5rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] size-11 rounded-full bg-media-scrim text-media-scrim-foreground hover:bg-media-scrim-hover hover:text-media-scrim-foreground forced-colors:border forced-colors:border-border"
```

```tsx
// before (standalone-plugins/report-bug/app.tsx:872)
"absolute top-1 right-1 inline-flex size-5 … rounded-full bg-black/65 text-white opacity-0 …"
// after
"absolute top-1 right-1 inline-flex size-5 … rounded-full bg-media-scrim text-media-scrim-foreground hover:bg-media-scrim-hover opacity-0 …"
```

The three lightbox controls (334, 349, 376) are `Button variant="ghost" size="icon"`. Keep the `hover:text-…` class: without it the ghost variant's `hover:text-foreground` turns the glyph near-black on the scrim in light mode. `cn` merges the classes, so the later `hover:bg-media-scrim-hover` and `hover:text-media-scrim-foreground` win over the variant's `hover:bg-state-hover` and `hover:text-foreground`.

`zoomable-image.tsx:296` (the toolbar box): `rounded-full bg-media-scrim text-media-scrim-foreground`. The three ghost `Button`s inside it (zoom out, reset, zoom in) inherit the white text but not on hover: today their glyph turns `text-foreground` (dark in light mode) on hover. Give each `className="hover:bg-media-scrim-hover hover:text-media-scrim-foreground"`.

The 45 % controls get darker (55 %). That is the point: white on 55 % black over a white picture is about 4.7:1, on 45 % about 3.4:1, under the 4.5:1 for text. See [Open questions](#open-questions).

### C. Caption or status

```tsx
// before (image-lightbox.tsx:366)
"absolute bottom-[max(1rem,env(safe-area-inset-bottom))] max-w-full px-4 text-center text-sm text-white"
// after
"absolute bottom-[max(1rem,env(safe-area-inset-bottom))] max-w-full px-4 text-center text-sm text-media-scrim-foreground"
```

```tsx
// before (report-bug/app.tsx:861)
"… bg-gradient-to-t from-black/80 via-black/45 to-transparent px-1.5 py-1 text-[10px] font-medium text-white"
// after
"… bg-gradient-to-t from-media-backdrop via-media-scrim to-transparent px-1.5 py-1 text-[10px] font-medium text-media-scrim-foreground"
```

`text-[10px]` on that line belongs to [text-sizes](text-sizes.md). The `text-emerald-400` glyph inside it belongs to [raw-colors](raw-colors.md).

### D. Placeholder on the backdrop

```tsx
// before (image-lightbox.tsx:317)
"flex size-32 flex-col items-center justify-center gap-2 rounded-xl bg-black/35 text-sm text-white/60 sm:size-48"
// after
"flex size-32 flex-col items-center justify-center gap-2 rounded-xl bg-media-scrim text-sm text-media-scrim-foreground sm:size-48"
```

`text-white/60` dims text with opacity; [Type](../foundations/type.md) says secondary text takes a colour tier, never an opacity. the tile carries "Loading image" for screen readers and a spinner, so full-strength text is fine.

### E. Image well inside a dialog

`report-bug/app.tsx:1102` (`rounded-md border border-border bg-black/40 p-1`) is not over a picture; it is the frame behind one, inside `DialogContent`. Use `bg-media-backdrop` so a transparent screenshot reads the same as in the lightbox. If the dialog moves to `ImageLightbox` through `experimental_ImagePreview`, the line goes away.

### Imports

None. The tokens are colours in `theme.css`, so `bg-media-scrim` works in the app, in bundled plugins and in standalone plugins once `packages/plugin-build` is regenerated (see [Build first](#build-first)). Plain CSS uses `var(--media-scrim)`.

### When a role is missing

There are four roles. A scrim that is not over a picture is not a media scrim: a modal backdrop is `DialogOverlay` ([dialogs](dialogs.md)); a bar over scrolling content is `bg-surface-scrim` or a [material](materials.md); a tint on a surface is [surface-fills](surface-fills.md). If a picture needs a fifth alpha, ask before adding one.

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/secondary-panel/FilePreview.tsx:1335` (`<video>` with `bg-black`) | The letterbox of a video player is black by convention in both modes. The rule needs an alpha, so it skips this line. |
| `apps/app/src/components/settings/MobileAppSection.tsx:76`, `plugins/connect/app.tsx:324` (`bg-white` behind a QR code) | A QR code needs a white quiet zone to scan, in both modes. |
| `plugins/docs/app.tsx:1441` (`bg-white` on an `<iframe>`) | The page inside the frame assumes a white canvas. |
| `plugins/plugin-api-docs/src/wireframes.tsx:938` | A grey-box wireframe of a dialog, not product UI. Excluded. |
| `apps/app/src/components/ui/theme.css` 1500–1506, 1612–1613 (`[class~="bg-black/N"]`) | The on-fill list that steps text up a tier on these fills. Add the new token classes there; remove the black ones once no site uses them. |
| Shared modal backdrops: `bg-black/25 dark:bg-black/45` (`dialog.tsx`, `alert-dialog.tsx`, `drawer.tsx`, `sheet.tsx`), `bg-black/40` (`responsive-overlay.tsx`) | The owners; out of scope. Which token they should use is open on [Dialog](../components/dialog.md). |
| `apps/app/src/app.css:2234`–`2240` (`[data-sidebar-mobile-backdrop]`) | The phone drawer veil. `app.css` is unlayered, so its tint (`--sidebar` 14 % light, black 16 % dark) wins over the `bg-(--material-drawer-scrim)` class on the same element (`sidebar.tsx:2379`); that is the light veil over an 18 px blur that `DESIGN.md` (Compact side drawers) describes, and `app.css.test.ts` ("mobile drawer backdrop") guards it. The token's own values (ink 28 %, black 60 %) never paint. Not a media scrim. |
| `IMAGE_TRANSPARENCY_CHECKER_*` in `image-lightbox.tsx` (lines 21–29) | The checkerboard behind transparent pixels, not a scrim. |

## Check your work

```sh
node scripts/build-queue.mjs --label scrims -- pnpm --filter @omnyo/app exec vitest run src/components/ui/theme.test.ts src/components/ui/text-tier-guard.test.ts src/components/ui/design-tokens.test.ts
node scripts/build-queue.mjs --label scrims -- pnpm --filter @omnyo/app exec vitest run src/components/ui/image-lightbox.test.ts src/components/ui/image-lightbox.interaction.test.tsx
node scripts/build-queue.mjs --label scrims -- pnpm --filter omnyo-plugin-omnyo--report-bug exec vitest run tests/app.test.tsx
node scripts/build-queue.mjs --label scrims -- pnpm --filter @omnyo/mobile exec vitest run --config vitest.config.ts src/theme
```

The last line runs the mobile theme guards after [Build first](#build-first) step 5.

Catalog: Foundations → Color, "Surfaces" (`foundations--color`) once the media specimen from [Build first](#build-first) is added.

Open the lightbox on a white screenshot and on a dark photo:

- **Light and dark.** The scrims do not change with the mode; that is intended. Hover each control: the fill darkens, the glyph stays white.
- **Contrast.** On the white screenshot, the position status (`image-lightbox.tsx:366`) and the report-bug "Redacted view" caption read clearly.
- **Coarse pointer.** The lightbox controls are 44 px (`size-11`); the report-bug exclude button grows to 28 px (`pointer-coarse:size-7`) and shows without hover.
- **Forced colours.** Fills drop out and the white text becomes `CanvasText`. The round controls need an edge (`forced-colors:border forced-colors:border-border`) to show where they are.
- **Reduce Transparency.** No change: a scrim is a fixed alpha, not a material.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

No token covers a scrim over media. Add four colours to [`theme.css`](../../../apps/app/src/components/ui/theme.css), derived from the alphas in use (backdrop 70 %; controls 45, 55, 65 %; hover 60, 70 %; text white).

| Token | Value (light and dark) | Tailwind | Use for | Replaces |
| --- | --- | --- | --- | --- |
| `--media-backdrop` | `hsl(0 0% 0% / 0.7)` | `bg-media-backdrop`, `from-media-backdrop` | The full-window backdrop behind a viewed image; the dark end of a caption gradient | `bg-black/70`, `from-black/80`, `bg-black/40` image wells |
| `--media-scrim` | `hsl(0 0% 0% / 0.55)` | `bg-media-scrim`, `via-media-scrim` | A control, toolbar, caption or placeholder over an image | `bg-black/35`, `/45`, `/55`, `/65`, `via-black/45` |
| `--media-scrim-hover` | `hsl(0 0% 0% / 0.7)` | `hover:bg-media-scrim-hover` | Hover and pressed fill of a control on `--media-scrim` | `hover:bg-black/60`, `/70` |
| `--media-scrim-foreground` | `hsl(0 0% 100%)` | `text-media-scrim-foreground` | Text and glyphs on either | `text-white`, `text-white/60` |

1. Declare the four in the `:root, .light` block, beside `--surface-scrim`. They do not change in `.dark`, under `prefers-contrast: more` or under Reduce Transparency, so one declaration is enough; say so in a comment.
2. Add `--color-media-backdrop`, `--color-media-scrim`, `--color-media-scrim-hover` and `--color-media-scrim-foreground` to the first `@theme inline` block of `theme.css`, beside `--color-surface-scrim`.
3. Add `[class~="bg-media-backdrop"]` and `[class~="bg-media-scrim"]` to the on-fill list (the `:where(…)` block that holds `[class~="bg-black/55"]`), so muted text on them steps up a tier.
4. Regenerate the plugin theme: `node packages/plugin-build/scripts/generate-plugin-theme.mjs` (writes `packages/plugin-build/src/generated/plugin-theme.generated.ts`), so plugin Tailwind can compile `bg-media-scrim`.
5. Mobile, in the same commit ([Mobile tokens](../foundations/mobile-tokens.md#during-the-web-migration)). Add the four `--color-media-*` lines from step 2 to the `@theme inline` block of [`apps/mobile/global.css`](../../../apps/mobile/global.css) (`:19`), beside `--color-surface-scrim` (`:67`). Then run `node scripts/build-queue.mjs --label scrims -- pnpm --filter @omnyo/mobile theme:generate` and commit `apps/mobile/src/theme/theme.native.ts`. The generator reads `:root` into both modes (`generate-native-theme.ts:148`), so each token becomes a key in every palette. Without both, `theme-vars.test.ts:93` ("global.css exposes every web --color-* utility and only tokens the provider supplies") and `generate-native-theme.test.ts:77` ("matches the committed theme.native.ts") fail.
6. Guard: in `design-tokens.test.ts`, fail on `bg-black/`, `from-black/`, `via-black/` and `text-white` in `apps/app/src` (outside `theme.css`), once this family is done.
7. Catalog: add a "Media" specimen to the "Surfaces" section of `theme.stories.tsx` (Foundations → Color): a photo tile with a close control, a caption and the backdrop, and the four token names. Add the rows to [Color](../foundations/color.md) and [Elevation](../foundations/elevation.md#media-scrims-38).
8. Accessibility: `--media-scrim` at 55 % gives white text at least 4.5:1 over a white picture. Forced colours repaint the fills; controls on a scrim add `forced-colors:border forced-colors:border-border`, as `DialogContent` does.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "raw-black-white-on-media",
      "pattern": "(?<![\\w-])(?:bg|from|via)-black/\\d+(?![\\w-])|(?<![\\w-])text-white(?:/\\d+)?(?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "apps/app/src/components/promptbox/AttachmentPreview.tsx",
        "plugins/tasks/views/detail/attachments.tsx"
      ],
      "note": "A black scrim with an alpha or white text over media. AttachmentPreview and the tasks attachments grid belong to the attachments family."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**12 matching lines in 3 files** (app 8 · standalone plugins 4).

### `raw-black-white-on-media` — 12 lines in 3 files

A black scrim with an alpha or white text over media. AttachmentPreview and the tasks attachments grid belong to the attachments family.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/image-lightbox.tsx](../../../apps/app/src/components/ui/image-lightbox.tsx) | 244, 288, 317, 334, 349, 366, 376 |
| [apps/app/src/components/ui/zoomable-image.tsx](../../../apps/app/src/components/ui/zoomable-image.tsx) | 296 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 861, 872, 947, 1102 |

<!-- inventory:end -->

## Open questions

- One alpha, 55 %, serves every control and caption over an image: it darkens the lightbox controls from 45 % and lightens the report-bug button from 65 %. White text needs 55 % for 4.5:1 over a white picture; a 20 px glyph alone would pass at 45 % (3:1). **Until decided:** build `--media-scrim` at 55 % as specified.
- The shared modal backdrops (`bg-black/25 dark:bg-black/45` in `dialog.tsx`, `alert-dialog.tsx`, `drawer.tsx`, `sheet.tsx`; `bg-black/40` in `responsive-overlay.tsx`) have no token, and `--material-drawer-scrim` is no candidate because it never paints (see Leave alone). The same question is open on [Dialog](../components/dialog.md). **Until decided:** leave them; this family does not touch them.
- The plugin `Lightbox` backdrop (`plugins/tasks/views/detail/attachments.tsx:151`, ink 60 %) turns light grey in dark mode, because `--ink` is near-white there (`theme.css:1190`). **Until decided:** leave it; its move to `ImageLightbox` on [App parts to share](app-parts-to-share.md) replaces the backdrop.

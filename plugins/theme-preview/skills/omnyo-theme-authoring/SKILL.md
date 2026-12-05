---
name: omnyo-theme-authoring
description: "Create or edit Omnyo color themes and inspect them in the Theme Preview panel."
---

# Authoring an Omnyo theme

An Omnyo theme is one CSS file that overrides the app's CSS custom properties. Omnyo
discovers custom themes on disk and the **Theme Preview** panel shows every
resolved token, its validation state, and an app mock that repaints as you
edit. Work in a split: your agent thread on one side, Theme Preview on the
other. Nothing needs a restart.

Theme Preview is visualization and validation only. It never creates, writes,
forks, repairs, or deletes a theme resource. Create and update `theme.css` from
the separate agent thread; use the existing `omnyo theme` commands to locate,
inspect, and activate themes. Validation reports inconsistent or inaccessible
results, but it never changes authored values.

## Where themes live

```sh
omnyo theme dir          # the custom-theme directory, e.g. ~/.omnyo/theme
```

One directory per theme, one file inside it:

```
<theme dir>/<name>/theme.css
```

`<name>` is the theme id: lowercase, letters, digits and dashes, a single path
segment. Create the directory and the file and it is listed immediately — the
Theme Preview dropdown picks it up on its next catalog refresh while the panel
is open, and `omnyo theme list` shows it at once.

## File shape

Two top-level blocks. Light values in `:root, .light`, dark values in `.dark`.
Every declaration is a `--token: value;` custom property.

```css
:root,
.light {
  --canvas: #f4f4f4;
  --ink: #0a0a0a;
  --primary: #2e6f95;
  --primary-foreground: #ffffff;
}

.dark {
  --canvas: #1a1a1a;
  --ink: #dbd8d1;
  --primary: #9db6c6;
  --primary-foreground: #0a0a0a;
}
```

You only need to declare what you change; everything else derives from Omnyo's
base theme. The anchors that drive the most are `--canvas`, `--ink`,
`--primary` and `--sidebar`.

### Tokens worth knowing

| group            | tokens                                                                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surfaces         | `--canvas` `--sidebar` `--card` `--popover` `--secondary` `--muted` `--surface-recessed-solid` `--surface-scrim`                                                                   |
| Ink              | `--ink` (body) `--foreground` `--muted-foreground` `--subtle-foreground` `--muted-foreground-on-fill` `--subtle-foreground-on-fill` `--readback-foreground` `--sidebar-foreground` |
| Accent and state | `--primary` `--primary-foreground` `--file-accent` `--timeline-accent` `--surface-selected` `--state-hover` `--state-active` `--sidebar-accent`                                    |
| Status           | `--success` `--warning` `--warning-text` `--destructive` `--destructive-text` `--pr-merged` `--diff-added` `--diff-removed`                                                        |
| Lines            | `--border` `--border-hairline` `--border-seam` `--sidebar-border` `--input` `--ring`                                                                                               |
| Type             | `--font-sans` `--font-mono` `--font-terminal` (declare once in `:root`)                                                                                                            |

How Omnyo uses them (from Omnyo's own components, so you can predict the result):
sidebar rows use neutral `--sidebar-selected` and emphasize with
`--system-selection` only while the active sidebar has keyboard focus. macOS
rows have no hover fill. The default button uses `--control-primary` and its
foreground; the composer sits on `--material-raised`. Code blocks and message
bubbles use a recessed wash with `--border-seam`.
The integrated terminal uses `--font-terminal`, independently of
`--font-mono`.

Element-scoped blocks are allowed — for example `.dark .fixed.bg-sidebar { … }`
to give only the sidebar a different value — but keep palette values in the
two top-level blocks so tooling can read them.

## Apply and iterate

```sh
omnyo theme set <name>   # activate it app-wide
omnyo theme show         # what is active now
```

Or activate it from the Theme Preview dropdown and use the adjacent mode
control to check light and dark. Once active, **every save of `theme.css`
repaints the app and the preview automatically** while the panel is open (the
plugin watches the active theme's file and re-applies it). Edit in the agent
thread, glance at the split, edit again.

## Verify before you call it done

In Theme Preview, read the Style sheet measurements:

- **Ink rows show a WCAG ratio** against the surface they sit on; the floor is
  4.5:1 for body text. The ratios are representative measurements, not a theme-level accessibility verdict.
- **Status rows** show their ratio against the tinted surface where they are
  painted.
- **Surfaces** with an amber outline are overridden inside the sidebar scope —
  make sure that is intentional.
- Check both modes with the dropdown, and the Split and Settings views, not
  just Thread.

Treat failures as authoring guidance. Fix them in `theme.css` from the agent
thread; Theme Preview does not block or automatically adjust the theme.

Keep dark-mode text below ~12:1 on near-black surfaces; higher blooms on OLED.

For manifest-contributed themes, read
[references/plugin-themes.md](references/plugin-themes.md).

### Text tiers on tinted surfaces

Bare cards use the widened `--muted-foreground` and `--subtle-foreground` tiers.
The on-fill tokens mix each tier toward the theme's ink, so custom hues stay
intact. A zero-specificity guard switches to those values inside shared tinted
surfaces and only while a state fill is active. Strong selected fills use the
muted on-fill value for both tiers.

For plugin CSS that paints a fill, add `data-on-fill` to its surface, or
`data-on-fill="strong"` for an active/selected fill. CSS can also use
`--muted-foreground-on-fill` and `--subtle-foreground-on-fill` directly.
Keep these tokens derived from your palette, rather than fixed grey colours.
Backdrop text uses `--muted-foreground` or `--chrome-foreground`; it never uses
the subtle tier directly. Verify text contrast at 4.5:1 in both appearances.

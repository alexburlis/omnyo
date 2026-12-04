---
name: inline-vis
description: "Show an HTML chart, sortable or filterable table, diagram, comparison, mockup or report inline in Omnyo chat: write a small self-contained page in the reply as an inline-vis fenced block, or show a workspace or thread-storage HTML or Markdown file with the inline-vis directive."
---

# Inline visualizations

Use this when the reader should see an HTML page or a Markdown document
**inside the assistant message**. Build dashboards and reports for the
conversation inline instead of creating or opening a separate HTML file.
Prefer Canvas (`omnyo canvas on`) with `html` nodes for an evolving
interactive dashboard or visual workspace. Use a fenced `inline-vis` block for
a small, self-contained visual.

Honor explicit HTML-only, file, download and standalone-website requests with
the requested output. Open a separate page with `omnyo thread open <file.html>`
when that presentation is requested.

| Form                               | Use it for                                                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| ` ```inline-vis ` fenced block     | A small, self-contained HTML page written directly in the reply. Nothing is written to disk.                    |
| `::inline-vis{file="…"}` directive | An existing or requested HTML or Markdown file in the workspace or thread storage, including pages with assets. |

The reader sees the page as part of your reply: no card, no title bar, on the
thread's own background, as tall as its content. Put the block where the page
belongs. Do not announce the page, say where it is or restate it; write only
what the page does not say.

Check every draft block with the `inline_vis_validate` tool and fix each error
before sending.

## Fenced block

Write a fenced code block whose language is `inline-vis`. Its body is the page,
either a fragment or a full document:

````text
```inline-vis
<div style="display:flex;gap:12px">…</div>
```
````

- While you write it, the reader sees one quiet "Writing visualization…" line.
  The page replaces that line once the closing fence arrives and the page has
  measured itself, so close the fence.
- If the page contains three backticks, open and close the block with four.
- The block takes no attributes. It must stay under 65,536 characters; a
  larger page shows as its source with a note. Every character is part of your
  reply, so keep it small and move larger evolving dashboards to Canvas.
- There are no sibling files. Inline CSS, JavaScript and data, use `data:`
  URLs, or load scripts, styles, images and fonts from absolute `https://`
  URLs.
- The reader can reveal the HTML source from a button over the page. If the
  reply ends before the closing fence, or the block is empty, the reader sees
  an ordinary code block.

## Directive

Write (or update) a source-relative file, then emit the directive alone on its
own line, outside any code fence:

```text
::inline-vis{file="demo.html"}
::inline-vis{file="notes.md"}
::inline-vis{source="thread-storage" file="reports/result.html"}
```

- `source` is optional: `workspace` (the default) or `thread-storage`.
  Thread-storage paths are relative to `$OMNYO_THREAD_STORAGE`; prefer it for
  read-only generated reports.
- `file` is relative to the source. Never use an absolute path or `..`.
  `.html`, `.htm`, `.md` and `.markdown` files up to 5 MiB are accepted.
- `height` is optional, a whole number of pixels from 80 to 2000. For HTML it
  caps the frame and a taller page scrolls inside it; for Markdown it sets the
  preview height (256px by default) and the reader expands the rest in place.
- Emit the directive only after the file exists. Relative images, styles,
  media and scripts next to an HTML file are embedded into the preview by default.
- Incomplete directives stay literal text until the closing `}` arrives, so
  emit each one in one piece.

An HTML file shows a button on hover that opens it in the sidebar. A Markdown
file shows in a card with its file name, a copy button and the same open
action.

## What runs in the frame

Each page runs in a sandboxed frame with an opaque origin and this policy:

- **Loads:** inline and `data:` scripts and styles; `data:` and `blob:`
  images, fonts and media; `https://` scripts, stylesheets, images, fonts and
  media.
- **Blocked:** `fetch`, XHR, WebSockets, EventSource and beacons; plain
  `http://` resources; nested iframes, objects and embeds; `localStorage`,
  `sessionStorage`, IndexedDB and cookies (they throw); `alert`, `confirm`,
  `prompt`; pop-ups and downloads; form submission.
- A link to another site opens in a browser tab when the reader clicks it. A
  link to `#section` moves within the page.
- The page cannot read the Omnyo page, its cookies or its storage. Its
  `https://` loads still reach their servers, so never put secrets or private
  data in a page that loads from a third party.
- A frame far outside the visible chat is unloaded to save memory and
  reloaded at the same height when the reader scrolls back, so in-page state
  such as a sort order resets. Rebuild state from the page's own data.

## Layout

The frame has no border and is as wide as the reply column (about 710px on
desktop, about 360px on phones). Its left edge lines up with your reply text.

- Leave `html`, `body` and the outermost element without a background colour;
  the page sits on the thread's background.
- Use a fluid width with no horizontal padding on the outermost element, and no
  outer card, border or banner title.
- If a box needs its own background (a mock of a specific screen, a panel that
  must stand apart), give it at least 16px of padding and `var(--radius)`
  corners.
- Give charts fixed pixel heights rather than heights that scale with width.
- Let content set the height. The frame fits the page, up to 2000 pixels and
  70% of the viewport; a taller page scrolls inside it. Never put `100vh` or
  `height: 100%` on `html` or `body`: the frame ignores growth that only
  follows its own height.
- For a sortable or filterable table, keep the rows in a script array, render
  them into a `<tbody>`, and re-render on header clicks or input events.

## Theme

Omnyo injects its active theme as CSS custom properties on `:root`. They follow
the user's theme and light/dark mode live, without reloading the page:

- Surfaces and text: `--background` (identical to the thread around the
  frame), `--foreground`, `--muted`, `--muted-foreground`,
  `--subtle-foreground`, `--card`, `--card-foreground`, `--popover`,
  `--popover-foreground`, `--surface-raised`, `--surface-recessed`.
- Controls: `--primary`, `--primary-foreground`, `--secondary`,
  `--secondary-foreground`, `--accent`, `--accent-foreground`, `--border`,
  `--input`, `--ring`.
- Colour: `--brand` (the theme's accent), `--destructive`,
  `--destructive-foreground`, `--destructive-text`, `--warning`,
  `--warning-text`, `--success`, `--attention`, `--diff-added`,
  `--diff-removed`.
- Charts: `--chart-1` is the theme's accent; `--chart-2` … `--chart-6` are a
  fixed categorical palette with separate light and dark values.
- Shape and type: `--radius`, `--shadow-xs`, `--shadow-sm`, `--shadow-md`,
  `--shadow-lg`, `--font-sans`, `--font-mono`.

The base stylesheet sets the page's background, colour and font from these
(14px system sans), sets `body` margin to 0 and hides the page's scrollbar.
Your own CSS overrides it.

If the Inline Visualizations plugin is disabled, readers see the directive
source or an ordinary code block.

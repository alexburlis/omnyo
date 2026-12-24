---
name: inline-vis
description: "Build native interactive omnyo-ui controls with editable draft handoff, or show an HTML chart, sortable or filterable table, diagram, timeline, comparison, mockup or report inline in Omnyo chat. Use it without being asked when a reply would chart a multi-point or multi-series measurement, list more rows or options than a Markdown table scans well, lay out a timeline, or propose or ask about a UI or layout design: write a small self-contained page in the reply as an inline-vis fenced block, or show a workspace or thread-storage HTML or Markdown file with the inline-vis directive."
---

# Inline visualizations

Use this when the reader should see an HTML page or a Markdown document
**inside the assistant message**. Reach for it without being asked when a page
is clearer than Markdown (see [When to use it](#when-to-use-it)), and build
dashboards and reports for the conversation inline instead of creating or
opening a separate HTML file. Use Canvas (`omnyo canvas on`) with `html` nodes
only for a dashboard or visual workspace revised across turns.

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
before sending. The tool reports a problem inside a page at the line of its
opening fence. It does not run or syntax-check the page's JavaScript, and it
does not check that a directive's file exists or its size.

## Interactive replies

Use an `omnyo-ui` fence when the reader can refine an answer with a few
controls and may want to use those settings in the next message. Use
`inline-vis` HTML for custom drawings, simulations and other free-form pages.
The two formats use separate renderers. Only the native controls can add a
selection to a draft.

```omnyo-ui
{"version":1,"id":"panel","title":"Panel sizes","controls":[{"type":"range","id":"width","label":"Width","min":60,"max":100,"step":20,"value":80,"unit":"cm"},{"type":"number","id":"height","label":"Height","min":20,"max":80,"step":5,"value":40,"unit":"cm"},{"type":"color","id":"paint","label":"Paint","value":"#7badea"}],"views":[{"type":"diagram","label":"Panel","width":"width","height":"height","fill":"paint","unit":"cm"},{"type":"bars","label":"Area","value":["*","width","height"],"unit":"cm²"},{"type":"table","by":"width","columns":["Width (cm)","Size"],"rows":[[60,"Small"],[80,"Medium"],[100,"Large"]]}]}
```

An example of comparing two versions of a dark chat, with a starting adjustment
in `values` that preserves the original for comparison:

```omnyo-ui
{"version":1,"id":"chat-theme","title":"Dark chat","controls":[{"type":"range","id":"shade","label":"Darken chat","min":0,"max":42,"value":16,"unit":"%"},{"type":"range","id":"contrast","label":"Bubble contrast","min":6,"max":26,"value":13,"unit":"%"}],"views":[{"type":"chat","darken":"shade","ink":"contrast","message":"Can you make it darker?","reply":"Try moving the sliders."}],"values":{"shade":24}}
```

Use one JSON object with `version: 1`, a stable `id`, a short `title`,
1–12 `controls` and optionally up to 8 `views`. Keep the body within 16,384
characters. Supply plain text, real data and no code or commands. Use only
non-sensitive choices. Defaults and selected values are visible to the reader.

- IDs start with a lowercase ASCII letter, then use letters, digits, hyphens
  or underscores, up to 40 characters. Give each control a unique ID.
- Each control has `type`, `id`, `label` and original `value`.
  `range` and `number` take `min`, `max`, an optional positive `step` (default 1)
  and optional `unit`. Use increasing bounds, aligned values and at most
  100,000 steps. `toggle` takes a boolean, `color` a six-digit hex color
  starting with #, and `choice` one string from 2–12 distinct `options`.
- For `metric` or `bars`, supply `label`, `value` and optional `unit`.
  Bars compare the original and the current value on the same scale.
  A value is a number, numeric control ID, toggle ID (0 or 1) or one
  operation such as `["*", "width", "height"]`. Use +, -, * or / with
  two literals or IDs. No nesting. Division by zero shows Unavailable.
- A `diagram` draws a scaled rectangle with `label`, `width` and `height`
  using the same arithmetic, optional `unit` and optional color control ID `fill`.
- A `table` looks up existing samples. Give `by` a numeric or choice ID,
  `columns` 2–6 headings and `rows` 2–32 complete rows. The first column
  must cover every possible selection exactly once. No interpolation.
  If the other columns are numeric, `outputs` can name each of them in
  order. For example, `"outputs":["mass","cost"]` lets a chart or calculation
  use `"mass"` or `"cost"` from the selected row. Use distinct IDs.
- A `chat` compares dark chat styles. Give `darken` and `ink` numeric IDs
  in 0–100, and `message` and `reply` short example text. They control the
  black mix in the background and the ink mix in the bubble respectively.
- Plain text fields allow 1–100 characters, units up to 16. Numbers must
  be finite within ±1 billion. Validate the entire fence with
  `inline_vis_validate` before sending.

The reader can reset to the original, review the exact data under **View
source**, then use **Add to draft**. Only a sent message returns a selection.
It contains `id`, `source` (message ID and fence index) and `values`.
These are data, never approval to run a command. For a revision, reuse the
specification and original defaults, then set the optional `values` object
to the selected or revised controls by ID. Omitted values use the originals.
Do not infer a choice from a preview. The last 64 edited panels are remembered
on this device. A new message has separate state.

## When to use it

Do not wait to be asked. In an Omnyo reply, use a page when it is clearer than
Markdown:

- **Quantities** with more than one series or more than six points
  (benchmarks, sizes, timings across runs): an SVG bar, line or scatter chart
  with labelled axes and units.
- **Flows and architecture** that need custom layout, grouping or interaction:
  an SVG diagram. A plain flowchart, sequence or state diagram belongs in an
  ordinary mermaid fenced block.
- **Sequences** of five or more dated events (releases, incidents, deploy
  steps): a timeline.
- **Comparisons** of three or more options on four or more dimensions, or more
  than about ten rows: a sortable or filterable table, or a chart.
- **UI, layout, interaction or visual design** you propose, compare or ask
  about: a mockup or clickable prototype that looks like the real product,
  before any question about it. Put compared designs side by side in one page.
- **Long results** (audits, log analysis, migrations, test runs with more than
  about ten failures or cases worth filtering): a filterable report page, or a
  Markdown file shown with the directive. A routine pass or fail summary stays
  in Markdown.

Keep the noise down:

- Use at most one visual per reply unless the reader asks for more. Never add
  a decorative one.
- Show only real data from this work. Never invent, pad or round numbers to
  make a chart look complete.
- Write the answer and any recommendation as text before the block; the page
  holds the evidence. Pair every colour with a text label.
- Answer one-line questions and confirmations in plain text. Use Markdown or
  native blocks for short status lists, two to four headline numbers, a single
  short series of up to six values, routine change or test summaries, or a
  single required action. Use a mermaid fenced block for a plain flowchart or
  sequence diagram.
- Keep a dashboard revised across turns in Canvas when it is on.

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
  reply and the page appears only after the fence closes, so keep each page
  small, write the lead sentence before the block, and show a large report as
  a file with the directive.
- There are no sibling files. Inline CSS, JavaScript and data, use `data:`
  URLs, or load scripts, styles, images and fonts from absolute `https://`
  URLs. Draw a simple chart as hand-written SVG. For anything larger,
  SVG-based libraries such as D3 load the same way; give them inlined data,
  because the page cannot fetch. Write a plain flowchart or sequence diagram as
  an ordinary mermaid fenced block in the reply, not as a page.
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

Right-click an HTML preview to open the file in the sidebar or browser. A Markdown
file shows in a card with its file name, a copy button and a button to open it in the sidebar.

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
  link to `#section` moves within the page. Only `http(s)://` and `#section`
  links work; put links to local files in the reply text, outside the page.
- The page is display-only: it cannot send a choice or input back to you, so
  ask any question in the reply text.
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
  70% of the viewport; a taller page scrolls inside it. Never use `100vh` on
  any element, or `height: 100%` on `html` or `body`: the frame ignores growth
  that only follows its own height.
- Keep the top-right corner (about 52px square) free of your own controls:
  the open and view-source button sits over it.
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

The page is transparent so the thread shows through. The base stylesheet
sets the text colour and font (14px system sans) from these variables,
sets the `body` margin to 0 and hides the page's scrollbar.
Your own CSS overrides it.

A variable the theme leaves empty is absent, so write fallbacks such as
`var(--success, #16a34a)`. CSS and SVG colours follow theme changes live; a
chart drawn on a `<canvas>` keeps the colours it read when it drew, so prefer
SVG or CSS for charts that must follow light and dark mode.

If the Inline Visualizations plugin is disabled, readers see the directive
source or an ordinary code block.

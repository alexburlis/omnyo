---
name: inline-vis
description: "Build native interactive omnyo-ui controls with editable draft handoff, or show an HTML chart, sortable or filterable table, diagram, timeline, comparison, mockup or report inline in Omnyo chat. Use it without being asked when a reply would chart a multi-point or multi-series measurement, list more rows or options than a Markdown table scans well, lay out a timeline, or propose or ask about a UI or layout design: write a small self-contained page in the reply as an inline-vis fenced block, or show a workspace or thread-storage HTML or Markdown file with the inline-vis directive."
---

# Inline visualizations

Show an HTML page, Markdown document, or native interactive controls **inside
the assistant message**. Use Canvas (`omnyo canvas on`) with `html` nodes only
for dashboards revised across turns. Honor explicit HTML-only, file, download
and standalone-website requests (`omnyo thread open <file.html>` when asked).

## Validate first

Check every draft `inline-vis` or `omnyo-ui` block with `inline_vis_validate`
and fix every error before sending. It reports the line of the opening fence; it
does not run/syntax-check JS or verify directive file existence or size.

## Choose the form

| Form                               | Use it for                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| ` ```inline-vis ` fenced block     | Small self-contained HTML page inline (< 65,536 chars; nothing on disk).       |
| `::inline-vis{file="…"}` directive | Existing/requested workspace or `thread-storage` HTML/Markdown file (≤ 5 MiB). |
| ` ```omnyo-ui ` fenced block       | Native interactive controls (≤ 16,384 chars) with **Add to draft** handoff.    |

Do not announce the page, say where it is, or restate it; put the lead answer
and recommendation before the block, and write only what the page does not say.

## When to use it

Use a visual without being asked when clearer than Markdown:

- **Quantities:** > 1 series or > 6 points (SVG bar, line, scatter with axes/units).
- **Flows/architecture:** custom layout, grouping or interaction (plain flowcharts/sequences stay `mermaid`).
- **Sequences:** ≥ 5 dated events (timeline).
- **Comparisons:** ≥ 3 options on ≥ 4 dimensions, or > ~10 rows (sortable/filterable table or chart).
- **UI/layout design proposals:** side-by-side mockup/prototype before asking about it.
- **Long results:** audits, logs, migrations, > ~10 failures (filterable report or file directive).

Keep noise down: at most one visual per reply unless asked, real data only, pair
every colour with a text label, and use plain text/Markdown for one-line answers,
routine summaries, or ≤ 6 single-series points.

## Read the relevant reference

- **`omnyo-ui` schema, controls, views, examples, and draft handoff:**
  read [references/omnyo-ui.md](references/omnyo-ui.md).
- **`inline-vis` fenced block, directive attributes, sandbox policy, layout, and theme CSS variables:**
  read [references/frames-and-theme.md](references/frames-and-theme.md).

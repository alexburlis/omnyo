---
name: inline-ui
description: Compose glanceable Omnyo chat replies with native status tables, file cards, metrics, charts, comparison bars, ordered steps, callouts, progress bars and badges, with short prose between blocks.
---

# Inline UI

The reader is a busy owner deciding between many chats. **Standard Markdown is
the default**; use Inline UI blocks only when a specialized widget clearly
communicates better or an Omnyo workflow expects one:

1. **Answer first.** Open with the answer or decision in one plain sentence with key words in bold.
2. **Standard Markdown by default.** Use headings, bullets, inline code, links, and Markdown tables whenever cells contain backticks, links, `@thread` mentions, or more than 3 columns.
3. **Images inline; saved plans and key deliverables as cards.** Render images as Markdown images (`![Description](/abs/path.png)`). Add a `file-card` for saved plan documents and key deliverables only after checking `test -e <path>` on this chat's machine.
4. **Widgets only when clearer.** Use `mini-chart`, `comparison-bars`, `progress`, `metric-row`, explicit `ordered-steps`, at most one `callout`, or a compact plain-text `status-table`.
5. **Validate before sending.** Before emitting any directive or `status-table`/`file-card` fence, call `inline_ui_validate` with `{ "markdown": "<draft>" }` (or `omnyo inline-ui validate --markdown "<draft>" --json` / `--markdown-stdin --json`). Fix every error or fall back to standard Markdown.
6. **Say each fact once.** Keep prose between blocks to 1–2 short sentences. A one-line answer stays plain text.

## Core syntax rules

- Emit each directive on **one complete line**, outside code fences, ending with `"}`. No body, no closing `::`.
- Text inside blocks is plain: Markdown, links, backticks, `@thread` mentions, and HTML tags are rejected or render literally. Put them in ordinary Markdown beside the block.
- Quotes inside values are written plainly, as `\"`, `&quot;`, or curly quotes (`“…”`). Pipe-delimited fields cannot contain a literal `|`.
- Never put credentials or customer identifiers in directives. Never emit empty/placeholder blocks.
- Keep `label` as the caption; only `callout` and `file-card` take `title`.
- Only `status-table` and `file-card` code fences are parsed; every other fence stays code.
- Disabling Inline UI leaves directives literal.

## Quick block picker

- `status-table`: 1–20 plain-text rows; attributes are whole columns (`labels`, `values`, `tones`, `details`) joined with `|` in matching row order.
- `file-card`: verified local path or URL (`title`, `href`/`path`, `meta`, `kind`).
- `metric-row`: 1–4 headline quantities (`labels`, `values`, `details`).
- `mini-chart`: 2–80 finite decimal values (`line`/`bar`, comma-delimited).
- `comparison-bars`: 1–12 categories; paired bars add `values2`, `series`, `series2`.
- `ordered-steps`: 1–12 `labels` (never `items`) with optional explicit `states`.
- `callout` / `inline-badge`: `text` (optional `title` on callout), `tone`.
- `progress`: real `value` toward known `max` (no invented percentages).

Tones everywhere: `neutral`, `info`, `positive`, `warning`, `negative`, `muted` (`success`/`error`/`note` alias to `positive`/`negative`/`info`).

## Read the relevant reference

- **Format selection table, tones semantics, image rules, and full examples:**
  read [references/format-and-examples.md](references/format-and-examples.md).
- **Exact attributes, limits, validation rules, and examples for every block:**
  read [references/blocks.md](references/blocks.md).

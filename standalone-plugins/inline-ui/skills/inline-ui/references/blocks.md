# Inline UI block specifications

Data lives directly in the message; no files, server, extra tools or iframe.
React renders strings as text. Put dates, units, sources and material
uncertainty beside the relevant values.

## Status table

A row label and one short colored value per row, with an optional third column for each row's detail. One to twenty rows.

Allowed attributes only: `label`, `columns`, `labels`, `values`, `tones`, `details`, `note`. `labels` and `values` are pipe-delimited with matching counts; label entries <=160, values <=1200; paragraph-length values wrap without truncation. Optional `columns` names two headers, or three when the details get their own column (each <=60); never more. Optional `tones` must match the row count, each one from [Tones](format-and-examples.md#tones); the default `neutral` shows the value in bold. Optional `details` (<=500 each, blanks allowed) add a muted second line under the row label, or fill the third column when `columns` names one. label<=120, note<=400. Text may contain a bracketed address such as `Support Team <support@example.com>`; an HTML tag such as `<b>` or `<a href=…>` invalidates the whole table. Put command placeholders such as `<id>` inside backticks; a bare `<id>` reads as a tag.

Each attribute is one whole column, and `|` moves to that column's next row: the reverse of a Markdown table, where `|` moves to the next cell. Never write a row's cells one after another; `labels="Build|Passed|Tests|Passed"` is four row names, not two rows. `columns` names the headers only.

Build complete rows first, each with one label, one value, one tone and one detail. Put the row name in `labels` and its explanation in `details`; an explanation is not another label. Then join each field with `|`, preserving row order. Use an empty detail for a row without an explanation. Before sending, count entries: `labels`, `values`, `tones` and `details` must all have the same count. If omitting `tones` or `details`, omit the whole attribute. Fix a mismatch before emitting the directive; never infer pairs from extra labels.

Two opportunities need two labels, two values, two tones and two details:

::status-table{columns="Opportunity|Value" labels="Cache npm downloads for clean consumer installs|Profile slow release checks and setup" values="Best first candidate|Second priority" tones="info|info" details="Concrete gap; current cache covers pnpm only|Find avoidable work in the roughly 10-minute sweep"}

A value states the evidence-backed state; never upgrade it to sound finished.

::status-table{label="Checks" columns="Check|Result" labels="Typecheck|Browser E2E|Device install" values="Passed|71/71 passed|Not run" tones="positive|positive|muted" details="||No device connected"}

## File card

A deliverable link with an icon and a muted meta line. Use one per file; adjacent cards stack.

Link only a file that exists at that exact path on the machine running this chat. Check it there just before sending (`test -e <path>`). A file you read from another branch or ref (`git show origin/main:<path>`), another worktree or another machine is not at that path: link the copy that exists, or name the branch or commit in prose instead. The same rule applies to Markdown file links. A card whose file is missing shows **File not found** with the checked path and offers no link or plan actions.

Whenever you create or update a saved plan document, include a `file-card` with its actual local Markdown path. When the Plans and waits plugin is installed, it reads the card's plan and adds its execution status; only implementation-ready plans with remaining executable work and acceptance checks show the machine and model pickers beside **Execute**. The laptop icon lets you choose a machine for this run. It defaults to the current chat’s machine. Finished plans show **Completed**; exhausted progress shows **No remaining steps**. Linked live owners show **Running** with **Open run**. Manual execution without a linked owner shows **In progress**, never a new Execute action. Required gates show **Blocked**; an unfinished idle run shows **Stopped** with **Open run**. Ambiguous starts retain **Check run**. Without Plans and waits, plan cards stay ordinary file cards. Ordinary documents and web links keep their file-opening behavior. These rules apply to existing cards, including fences. Execute preserves current authority and spending gates.

Allowed attributes only: `title`, `href`, `path`, `meta`, `kind`. title<=160 and cannot contain `<` or `>`; meta<=200. `href` is an `http(s)://` URL, an absolute path or a workspace-relative path, exactly as you would write it in a Markdown link; Omnyo opens it the same way. `path` is an alias for `href` in both directives and fences; prefer `href` when writing new cards. If both are supplied, they must name the same destination. `kind` is `file` (default), `download` or `link`.

::file-card{title="Download fixed Level 55 loot filter" href="/absolute/path/filter.txt" meta="12 rules · Season 15 · Blazing Scream Warlock" kind="download"}

## Metric row

One to four items. Allowed attributes only: `labels`, `values`, `details`; a metric row has no tones or caption. Pipe-delimited labels/values/details must have matching lengths. Details optional.

::metric-row{labels="Accounts|Weekly visitors|Google clicks" values="46|339|274" details="Oct 11|Oct 4–10 · +8%|Oct 2–8 · +24.5%"}

## Mini chart

Two to eighty finite decimal values, comma-delimited. Optional pipe-delimited labels must match point count. kind="line" (default) or "bar"; tone from [Tones](format-and-examples.md#tones), default "neutral". label<=120, unit<=40, note<=400. Values must be within +/-1e12. Use observed series; do not insert zeros for unavailable observations. Hover/focus points for exact values; arrow keys/Home/End navigate; expandable data table supplies all values.

::mini-chart{label="Google clicks per full week" values="26,35,91,143,159,203,223,238" labels="Aug 10|Aug 17|Aug 24|Aug 31|Sep 7|Sep 14|Sep 21|Sep 28" kind="bar" unit="clicks" note="Finalized Google web search; weekly dates are Pacific."}

## Comparison bars

One to twelve full category labels, pipe-delimited in `labels`, with matching comma-delimited `values`. Category order is preserved. Exact decimal text stays visible. Signed bars share one zero-inclusive scale; they do not imply a time trend. Arrow keys/Home/End navigate the bars; an expandable data table supplies all values.

Allowed attributes only: `label`, `labels`, `values`, `unit`, `note`, `series`, `values2`, `series2`. label defaults to "Comparison" and is <=120; each category <=120; unit<=40; note<=400; series names<=40. Values are finite decimals within +/-1e12; nonzero decimal underflow is invalid. Single-series `series` defaults to "Values".

::comparison-bars{label="Storage reported on Oct 7" labels="Projects|Library|Omnyo|Temporary files|Colima" values="242.3,184.7,134.1,64.4,45.4" unit="GB" note="Historical logical sizes. Shared APFS blocks mean these are not additive reclaimable totals."}

For paired bars, supply `values2` plus explicit, nonempty, distinct `series` and `series2`. Both series must have the same category count and unit. Use separate blocks or a table for mixed units. `series2` without `values2` is invalid. Keep sample size and unmeasured surfaces in the note.

::comparison-bars{label="Historical backend benchmark" labels="Median rewrite|p90 rewrite|Guard wait" values="383,677,0" series="Old" values2="606,784,289" series2="Prepared" unit="ms" note="Oct 11 report · Frankfurt backend · 10 requests per condition; native insertion and authenticated US latency unmeasured."}

## Ordered steps

One to twelve pipe-delimited `labels` in the supplied order; the attribute is `labels`, never `items`. Each label is a short step name, with any longer instruction in `details`. Omitting `states` produces a neutral numbered sequence. Use that form for a process or plan whose execution status is not supplied.

Allowed attributes only: `label`, `labels`, `details`, `states`, `asof`, `note`, `refs`. label defaults to "Steps" and is <=120; each label<=120; each detail<=500; each ref<=240; asof<=120; note<=400. Optional pipe-delimited `details`, `refs` and `states` must each match the label count. Details and refs may have blank entries. States must be exactly `pending`, `queued`, `running`, `done`, `waiting`, `blocked`, `failed` or `unknown`. States are explicit, with no inferred progress, ETA or completion percentage.

::ordered-steps{label="Coach response flow" labels="Generate|First review|Second review|Reply" note="Ordered processing stages; execution status is not reported."}

Refs are inert plain text, including thread mentions. Put clickable sources in ordinary Markdown immediately beside the block; do not invent thread URLs. Timestamps appear only when supplied. Do not use a historical state as a current live state.

::ordered-steps{label="Example release stages" labels="Source checks|Device check|Publication" states="done|blocked|pending" details="Checks passed|Device unavailable|Awaiting device proof" asof="Illustrative example" note="Example data, not a report of a real release."}

## Callout and badge

Use a callout for an important conclusion or measurement note, not redundant reassurance. A callout is one line: its message goes in `text="…"`, never in lines below the directive, and there is no closing `::`. text<=1200, optional title<=120, tone from [Tones](format-and-examples.md#tones), default "info". Badge text<=120 with the same tones; a badge renders as a compact leaf block, not inside a sentence.

::callout{title="Measurement note" text="Visitor counts include consented visitors and a 20% eligible sample." tone="info"}

::inline-badge{text="Verified live" tone="positive"}

## Progress

A real quantity toward a known total. value>=0, max>0, value<=max, max<=1e12; max defaults to 100. No invented completion percentages. label<=120, optional note<=400.

::progress{label="Checks passed" value="4" max="4"}

Use restrained bold, short paragraphs, whitespace, lists for parallel items and Markdown tables by default. Visuals inherit Omnyo's theme. Rendered strings remain inert, including Markdown punctuation. Status-table, comparison and step text fields reject HTML tags, comments and control characters at render time; use `inline_ui_validate` before sending to catch column mismatches, literal backticks, unknown attributes, missing local `file-card` paths, or invalid tones before they fall back to plain text (`ReadableFallback`). Disabling Inline UI leaves directives literal.

---
name: canvas
description: Compose, inspect, edit, verify and undo modules in a Omnyo Canvas board, including island and bento layouts and connected data. Use when Canvas is on for the chat or working with a project canvas.
---

# Canvas boards

Prefer Canvas for evolving dashboards, comparisons and spatial explanations.
Build independent modules directly on the board. Use `canvas_compose` by default
for dashboards and arrange them as question-led islands. Small visuals stay inline in chat. Explicit HTML-only, file,
download and standalone-page requests keep their requested output.

Run `omnyo canvas on` inside the chat to receive the brief. A new chat whose first
message starts with `Continue from @thread:<chat>` receives that chat's board
automatically while its Canvas is on. When this chat continues another chat in
any other way and that chat has a board, run `omnyo canvas move-from <that chat>`
here instead of rebuilding it: the board, islands, history, sources and datasets
move, and the old chat keeps Canvas off. For an adopted board, the new chat
inherits its project-section link instead of moving project content. Users can enable Canvas
through the composer's **+** menu. Turning Canvas off keeps the board. Desktop
Canvas opens beside its own chat without switching chats or focusing another
pane. Compact screens use the header button and composition reading order.

Keep explanations in chat and show artifacts on the board. Do not add goal,
status or progress notes: the chat already shows them. Name changed nodes in one
short chat line. Archive superseded nodes and finish with a Result section containing proof and links.

## Project canvas

Read the [project canvas guide](references/project-canvas.md) before working with sections, views or canvas chats. Run `omnyo canvas project show --json` to inspect the board. Join the intended section and read its brief before writing.

## Inspect, edit and verify

1. Resume with `canvas_show` or `omnyo canvas show`. Reuse stable node IDs.
2. Inspect an existing module with `canvas_inspect({"id":"reach"})`.
   Inspect returns the authored node, `boardRevision`, `fieldVersions`, source
   previews and a connected-render report.
3. Apply only the intended fields with `canvas_edit`. Copy their current
   `expectedVersions` from inspection. Supply a short `label` for history.
4. Run `canvas_verify({})` for board overlaps, then `canvas_verify({"id":"reach"})` for the edited module. Check report currency, readiness and
   issues. Use browser automation for the final visual check.
5. Use `canvas_history`, `canvas_undo` or `canvas_redo` when revising a change.

An edit has this shape. The example version `7` must be replaced with the
version returned by the current inspection.

```json
{
  "id": "reach",
  "fields": { "title": "Where discovery grows" },
  "expectedVersions": { "title": 7 },
  "label": "Clarify acquisition heading"
}
```

Only actually changed fields require versions. A stale version fails before any
field changes. On conflict, inspect again and preserve the newer values. Do not
resubmit an old whole-node snapshot. Legacy `canvas_update` remains useful for
agent-owned status and content. It rejects changes to human-owned fields until
the agent inspects them and uses `canvas_edit`.

A current native render report matches the node, board and bound-source dataset
revisions and is less than two minutes old. It includes bounds, rendered text,
readiness and detected layout issues. Current does not mean issue-free. Missing
or stale reports are unverified. Open Canvas to obtain current measurements.
These reports are not screenshots and do not prove pixel appearance. Use browser
automation and inspect captures for typography, charts and visual acceptance.

## History and ownership

Authored mutations record an actor, label, timestamp and before/after field diff.
They include add, edit, update, duplicate, link, hide, move, pin and composition.
Undo preserves later changes to unrelated fields. A later writer to the same
field causes a visible conflict. Inspection versions also reject an old edit
after a value changes and returns through undo.

History retains 200 original operations per board. `canvas_history({})` returns
ten recent entries. `limit` accepts 1–20. Each summary shows at most ten fields,
with 250 characters for each before and after value. `fieldCount` reports the
full count. For full values, request `{"changeId":"7","fieldOffset":0}` and
continue with `nextFieldOffset` until it is null. Full-detail pages contain at
most 20 fields and have a bounded byte budget.

`canvas_undo({})` selects the latest applied original change.
`canvas_redo({})` selects the most recently undone change. Either accepts an
explicit `changeId`. Neither overwrites a conflicting later writer. Dataset
refreshes are separate from authored history and survive undo of a heading,
width or interpretation.

## Module fields and kinds

Use `canvas_add({"nodes":[...]})` for new nodes. Give each a short, stable `id`
and `section`. IDs contain 1–40 lowercase letters, digits or hyphens and start with a letter or
digit. `after`
orders a new node after an existing node. `wide` controls legacy section width.

| Kind             | Content                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `html`           | Sandboxed HTML, SVG, CSS and JavaScript, with shared Canvas styles.                            |
| `note`           | Short Markdown in `body`.                                                                      |
| `status`         | `state` running, done, failed, blocked or waiting, and `progress` from 0 to 1.                 |
| `code`           | `body` and `language`; `diff` highlights additions and removals.                               |
| `image`, `video` | Use `canvas_image` with a local path; do not add these through `canvas_add`.                   |
| `file`, `link`   | An absolute or workspace-relative file path, or an HTTPS `href`.                               |
| `decision`       | A question in `title`, 1–4 `options`, and optional `recommended`. Clicking submits the option. |

Use tone `neutral`, `positive`, `warning`, `negative` or `info`. Native node
references put that module's authored content into chat context.

The following optional fields can be added or edited. Set the entire field to
`null` to clear it.

| Field      | Shape and behavior                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `width`    | 240–1600 canvas pixels. An automatic flow node is capped at its allocated slot. A manually placed node uses its explicit width. Null uses the flow or section default.                                 |
| `views`    | Optional HTML strings `overview`, `evidence` and `sources`, each at most 32,000 characters.                                                                                                            |
| `binding`  | `{sourceId,view,x?,y?,format?,sources?}`. View is `metric`, `bar`, `line`, `table` or `html`. Format is `number`, `percent` or `currency`. `sources` adds up to 8 more source IDs for the `html` view. |
| `evidence` | `{sourceIds:[...],revisions:{sourceId:revision,...}}`, recording the datasets behind an authored interpretation.                                                                                       |

A binding renders source values instead of the module's normal body. Use numeric
`y` and label `x` column keys explicitly. A metric displays the first source row.
Percent formatting expects fractions. Keep the unit visible in provenance.
Bindings preserve authored titles, width, views and notes when data changes.
Custom HTML remains available for diagrams and unusual visualizations.

The `html` view keeps the module's own HTML and gives every authored view the
bound dataset as `window.canvasData` (`sourceId`, `columns`, `rows`,
`provenance`, `revision` and `capturedAt`, or `null` before the first refresh)
before its scripts run. `window.canvasSources` maps the primary source and each
ID in `binding.sources` to its dataset or `null`, so one chart can combine
several sources. The frame reloads with each new dataset, so render the
chart from `window.canvasData` instead of hard-coding values. Use it for live
custom charts, stacked series, annotations and client-side grouping.

## Compose dashboards as islands

For dashboards, add independent modules, then call `canvas_compose`. Arrange
them as a map of **islands**: one island per question the reader asks, laid
out on the board like land on the dotted sea. An island is any flow group with
an `id` and an `island` object. Its surface, name, question and accent are
drawn for it; modules inside stay unframed. Read
[canvas-style](../canvas-style/SKILL.md) for recipes and the design checklist.

Use both axes for multi-island dashboards unless the reader asks for a linear
layout or the content needs a strict sequence. Place the main decision and
its controls near the top left. Arrange related islands side by side with
`flow: "row"`. For uneven heights, put independent `column` groups in that
row so shorter islands can stack. Preserve the compact reading order.
Check the whole map at overview zoom after adding islands. If the minimap
shows a narrow vertical strip, widen the composition and redistribute islands.
Columns inside a single bento only arrange the modules in that island.

```json
{
  "composition": {
    "width": 1880,
    "root": {
      "id": "board",
      "flow": "column",
      "children": [
        { "node": "takeaway", "emphasis": "lead" },
        {
          "id": "map",
          "flow": "row",
          "children": [
            {
              "id": "discovery",
              "flow": "bento",
              "columns": 3,
              "weight": 1.6,
              "island": {
                "title": "Discovery",
                "question": "How do people find us?",
                "accent": "blue"
              },
              "children": [
                { "node": "clicks" },
                { "node": "impressions" },
                { "node": "ctr" },
                { "node": "search-trend", "span": 2, "emphasis": "lead" },
                {
                  "id": "search-reading",
                  "flow": "column",
                  "children": [{ "node": "search-finding" }, { "node": "search-caveat" }]
                }
              ]
            },
            {
              "id": "browsing",
              "flow": "bento",
              "columns": 2,
              "island": {
                "title": "Browsing",
                "question": "What happens after people arrive?",
                "accent": "teal"
              },
              "children": [
                { "node": "pageviews" },
                { "node": "depth" },
                { "node": "browse-trend", "span": 2 }
              ]
            }
          ]
        },
        {
          "id": "sources",
          "flow": "wrap",
          "minWidth": 320,
          "island": { "title": "Sources", "surface": "none" },
          "children": [{ "node": "source-notes", "emphasis": "quiet" }]
        }
      ]
    }
  }
}
```

| Field                   | Shape and behavior                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `island`                | `{title, question?, accent?, surface?}` on a group with an `id`. Title 1–60 characters, shown as a short name; question up to 160, shown as the heading.                                                                               |
| `accent`                | `neutral` (default), `blue`, `teal`, `violet`, `rose` or `amber`. Tints the surface and colors charts and `--canvas-accent` inside the island.                                                                                         |
| `surface`               | `soft` (default) draws the island surface; `none` keeps the name and question without a surface, for quiet footers.                                                                                                                    |
| `flow: "bento"`         | Aligned tracks. `columns` 1–6 (default 3). Children take `span` 1–`columns` (default 1) and wrap into rows; the last module of a short row absorbs the unused tracks. Narrow islands drop tracks automatically and keep reading order. |
| `row`, `column`, `wrap` | Unchanged. `row` divides width by child `weight` (0.25–8); `wrap` forms rows using `minWidth` (160–1200, default 280).                                                                                                                 |
| `gap`                   | 0–120 pixels. Defaults: 20 inside bento, 56 between groups that hold islands, otherwise 24.                                                                                                                                            |

Content sets every height, so a short module next to a tall chart leaves blank
space. Fill it deliberately: stack related short modules in a `column` group and
give that stack the slot beside the chart. Islands may not nest, the root cannot
be an island, `span` works only inside bento, and bento children use `span`
instead of `weight`. Composition width is 480–4000 pixels. Limits are 8 levels,
400 items, 200 node references and 24 islands. Group ids, including island ids, must be unique.

- **Design notes.** Every `canvas_compose` response returns `notes`: one-module
  islands, missing questions, underfilled bento rows, neighbouring islands with
  the same accent and competing leads. Fix them or keep a deliberate exception.
- **One island at a time.** `canvas_compose({"island":{...}})` replaces the island
  with the same `id` in place. A new id is added at the end of the root, or after
  the group or island named by `after`. Modules it references move out of their
  previous groups; groups left empty are removed; the response lists each move.
- **History.** Each island's layout is its own history entry, labelled
  “Arrange Discovery”, “Move Browsing” or “Add Business”. Undoing one island
  never conflicts with a later change to another island.
- **Human edits.** People rename, recolor and drag islands by their title. An
  island a person changed is protected: replace it only with the inspected board
  `expectedRevision`. Other islands stay editable without the guard. A moved
  island keeps its flow slot until **Return to flow**.
- **Verify.** `canvas_verify({"island":"discovery"})` checks every member's
  current render and reports `Uneven row` gaps, overlap, overflow and the
  island's design notes. Missing or stale member reports stay unverified.
- **Zoom.** Below 15% zoom, island names become map labels and modules without
  `views.overview` show only their title. Below 12%, every module is a title
  tile. Clicking a label flies to that island. Keep island names to one to
  three words and module titles short and specific: they are the zoomed-out
  board.

Preserve manual positions. A dragged node retains its reserved slot until reset.
`resetPositions:true` clears manual positions only for referenced nodes. Added
nodes omitted from the composition remain visible below it. Archived nodes
disappear without breaking the flow; an island that loses every module
disappears with them. `composition:null` restores sections. For a guarded
arrangement edit, supply the board's inspected `expectedRevision`; a newer board
revision causes a conflict. An unchanged arrangement remains a no-op.

## Semantic detail and spatial reading

Keep primary charts visible at overview scale. Supply `views.overview` only when
its visual summary uses a similar height to the evidence. Omit it when a tiny
claim or a few values would leave a large reserved slot empty; put short
interpretations in adjacent annotation modules.
`views.evidence` replaces normal `html` for an unbound HTML module. A bound module
uses its native data renderer for evidence. `views.sources` adds definitions or
provenance below evidence rather than replacing the chart.

Overview activates at zoom 0.15 or below. Evidence returns at 0.18 or above.
At 0.12 or below every module becomes a title tile until zoom returns above 0.14.
Sources activate at 1.15 or above and remain visible until zoom reaches 1.05.
These separate thresholds prevent flicker near a boundary. Selecting a module
or using compact mode exposes evidence and sources. Without authored views,
normal content stays visible.

Frames stay mounted and reserve the largest measured view footprint. Switching
zoom detail does not move surrounding nodes, connectors or minimap content.
Content changes can still grow naturally. Verify unselected modules at overview
scale and confirm the render report's `view` is `overview`. A measured overview
using less than half its reserved height with more than 120px blank reports a
`Sparse overview` issue. Keep useful visual evidence in that space or omit the
overview; do not collapse semantic footprints to fix it.

Inactive views stay out of keyboard navigation. Unhandled HTML wheel gestures
navigate desktop Canvas. Native controls and custom handlers that call
`preventDefault()` retain local behavior.

Keep primary evidence and comparisons visible together. See [Interactive HTML](#interactive-html) for controls that help readers explore a module.

Use custom HTML, SVG and CSS for expressive charts and flows. Connect independent
modules with `canvas_link` only when the relationship helps. Its shape is
`{from,to,label?,remove?,expectedRevision?}`. Changing or removing a human-owned
connection requires the current board `expectedRevision`. Use
[canvas-style](../canvas-style/SKILL.md) for a focused composition and readability
pass while preserving manual edits and source meaning.

## Connected sources

Read the [connected sources guide](references/connected-sources.md) before adding, changing or refreshing a data source. Inspect the saved definition first. Report refresh failures and label cached data with its age.

## Interactive HTML

Keep primary evidence and comparisons visible together. Use interactive controls
when they help readers do something in a module. Put secondary actions in a
menu, switch between alternate views with tabs, and use filters to narrow a
list or dataset. Link a selected row or chart point to detail in another
module. Use pinnable tooltips for contextual evidence and what-if controls for
explicit assumptions. The [interactive HTML examples](references/interactive-modules.md)
include all six patterns.

After adding, moving, or resizing modules, run `canvas_verify({})` or
`omnyo canvas verify`. Fix unintended overlaps by using flow layout or
repositioning the named modules. Board verification reports whether geometry is
rendered or estimated. Open the board for current rendered proof, and check
interactive content both closed and open at the intended width.

## Shared visual styles

Canvas supplies typography, spacing, table, control and SVG defaults to every
HTML node. Leave most modules transparent on the island. Use `canvas-surface`
when a group of controls, selected state or standalone prototype needs a
background. Use `canvas-popover` for a menu or other overlay that needs to
cover content beneath it. Use these theme surfaces and skip decorative fills,
gradients and stacks of nested cards. The node's `title`
owns its primary heading; use internal headings only for meaningful subsections.
Metadata and drag handles appear on hover, selection or keyboard focus. Touch
surfaces keep their handles visible.

Wrap individual HTML values in elements with stable `data-canvas-value` keys
so a value can be highlighted when an authored update or source refresh
changes it in an open board. `.canvas-value` elements also work in a fixed
order. Give values explicit keys when they can be reordered. Keep hover
overlays inside the module and reserve their space so nearby content stays in place.

| Classes                                             | Use                                            |
| --------------------------------------------------- | ---------------------------------------------- |
| `canvas-stack`, `canvas-section`                    | Vertical rhythm or a separated section         |
| `canvas-row`, `canvas-columns`                      | A wrapping row or responsive two-column layout |
| `canvas-metrics`, `canvas-metric`                   | Unboxed metrics with a shared grid             |
| `canvas-label`, `canvas-value`                      | A muted label and prominent tabular value      |
| `canvas-note`, `canvas-caption`                     | Supporting detail and source dates             |
| `canvas-positive`, `canvas-warning`, `canvas-badge` | Meaningful color or a quiet inline label       |
| `canvas-controls`, `canvas-table`                   | Shared controls and tables                     |
| `canvas-surface`, `canvas-popover`                  | Neutral 6% tint and opaque overlay surface     |
| `canvas-chart`, `canvas-gridline`, `canvas-bar`     | SVG sizing, grid lines and series color        |
| `canvas-callout`, `canvas-lessons`, `canvas-lesson` | A left-rule annotation or spaced takeaways     |
| `canvas-line`, `canvas-area`, `canvas-accent`       | Island-accented SVG line, soft area and text   |

For example, an HTML node titled **Search traffic** can use this CSS-free body:

```html
<div class="canvas-stack">
  <p class="canvas-caption">Oct 3–30 compared with Sep 5–Oct 2</p>
  <div class="canvas-metrics">
    <div class="canvas-metric">
      <div class="canvas-label">Google clicks</div>
      <div class="canvas-value">4,899</div>
      <p class="canvas-positive">+504% versus the previous 28 days</p>
    </div>
    <div class="canvas-metric">
      <div class="canvas-label">Search CTR</div>
      <div class="canvas-value">2.05%</div>
    </div>
  </div>
  <p class="canvas-note">Clicks are not unique visitors.</p>
</div>
```

Inside an island, `--canvas-accent`, `--chart-1` and `--brand` resolve to the
island's accent in light and dark themes; outside islands they fall back to the neutral
primary color. Use them instead of hard-coded colors so an island recolor
reaches every chart.

Apply `canvas-chart` to an SVG or its wrapper. Only the SVG gets the default
200px height; captions and controls remain outside that height. Set
`--canvas-chart-height` when a chart needs a different height. Authored CSS
follows the shared defaults and can override them without `!important`.
Existing custom HTML is retained as authored; other boards are not rewritten.

## CLI

Use `omnyo canvas` when a session does not yet have native tools. Read commands use
`--json` for explicit machine-readable output. Commands with an ID accept
`--chat THREAD` when targeting another chat. `on`, `off`, `show` and `sources`
use their existing optional positional chat argument. Only enable Canvas from
inside its own invoking chat.

```sh
omnyo canvas on
omnyo canvas move-from thr_previous_chat
omnyo canvas show --json
omnyo canvas inspect reach --json
omnyo canvas edit --input-stdin <<'JSON'
{"id":"reach","fields":{"title":"Where discovery grows"},"expectedVersions":{"title":7},"label":"Clarify acquisition heading"}
JSON
omnyo canvas verify --json
omnyo canvas verify reach --json
omnyo canvas verify --island discovery --json
omnyo canvas history 10 --json
omnyo canvas history --change-id 7 --field-offset 0 --json
omnyo canvas undo 7
omnyo canvas redo 7
omnyo canvas duplicate reach
omnyo canvas sources --json
omnyo canvas sources --source api-reach --json
omnyo canvas refresh api-reach --json
omnyo canvas dataset example-reach --offset 0 --limit 50 --columns week,browsers --expected-revision 1 --json
```

The example versions and change IDs must come from current inspection, history
or dataset output. `edit`, `source`, `data` and `source-credential` accept their
native tool shapes through `--input-stdin` with a quoted JSON heredoc. For a
single guarded edit, `fields` contains only intended changes. History limits and
paging match the native tool. Sources are paused through the Sources workbench
or by updating their definition with `paused:true`.

Existing commands remain available:

```sh
omnyo canvas add --input-stdin <<'JSON'
{"nodes":[{"id":"finding","kind":"note","section":"Result","title":"Search brings two thirds of new visitors"}]}
JSON
omnyo canvas update --input-stdin <<'JSON'
{"id":"finding","tone":"positive"}
JSON
omnyo canvas compose --input-stdin <<'JSON'
{"composition":{"width":1000,"root":{"id":"main","flow":"column","children":[{"node":"finding"},{"node":"trend"}]}}}
JSON
omnyo canvas compose --input-stdin <<'JSON'
{"island":{"id":"discovery","flow":"bento","columns":2,"island":{"title":"Discovery","question":"How do people find us?","accent":"blue"},"children":[{"node":"clicks"},{"node":"trend","span":2}]}}
JSON
omnyo canvas link trend finding --label supports
omnyo canvas archive old-plan
omnyo canvas image shots/chart.png --title "Chart verification" --section Result
omnyo canvas off
```

Use a workspace or absolute path for `canvas_image` or `omnyo canvas image`. Media
supports PNG, JPEG, GIF, WebP, MP4, MOV and WebM up to 20 MiB per asset. Never put
credentials in board content or CLI arguments. The credential input contains
references only. Source and history output is bounded; explicit dataset paging
provides complete rows without a large unrequested response.

When a summary, shortlist or table refers to detail modules, link the idea names
with `<a href="#canvas-node-ID">Idea name</a>` in HTML or
`[Idea name](#canvas-node-ID)` in Markdown, using real node IDs from the board.
Clicking focuses and selects the destination. Undo returns to the previous view;
Redo revisits it. Keep ordinary local anchors for sections inside one HTML module.

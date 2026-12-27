# Islands, bento layouts, and semantic detail

## Compose dashboards as islands

For dashboards, add independent modules, then call `canvas_compose`. Arrange
them as a map of **islands**: one island per question the reader asks, laid
out on the board like land on the dotted sea. An island is any flow group with
an `id` and an `island` object. Its surface, name, question and accent are
drawn for it; modules inside stay unframed. Read
[canvas-style](../../canvas-style/SKILL.md) for recipes and the design checklist.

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

Keep primary evidence and comparisons visible together. See
[interactive-modules.md](interactive-modules.md) for controls that help readers
explore a module.

Use custom HTML, SVG and CSS for expressive charts and flows. Connect independent
modules with `canvas_link` only when the relationship helps. Its shape is
`{from,to,label?,remove?,expectedRevision?}`. Changing or removing a human-owned
connection requires the current board `expectedRevision`. Use
[canvas-style](../../canvas-style/SKILL.md) for a focused composition and readability
pass while preserving manual edits and source meaning.

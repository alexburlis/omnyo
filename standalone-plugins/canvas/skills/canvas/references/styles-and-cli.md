# Shared visual styles and Canvas CLI

## Shared visual styles

Canvas supplies typography, spacing, table, control and SVG defaults to every
HTML node. Leave most modules transparent on the island. Use `canvas-surface`
when a group of controls, selected state or standalone prototype needs a
background. Use `canvas-popover` for a menu or other overlay that needs to
cover content beneath it. Use these theme surfaces and skip decorative fills,
gradients and stacks of nested cards. The node's `title` owns its primary
heading; use internal headings only for meaningful subsections. Metadata and
drag handles appear on hover, selection or keyboard focus. Touch surfaces keep
their handles visible.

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

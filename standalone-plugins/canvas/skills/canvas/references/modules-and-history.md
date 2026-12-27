# Canvas module fields, bindings, and history

## Edit ownership and render reports

Only actually changed fields require `expectedVersions`. A stale version fails
before any field changes. On conflict, inspect again and preserve the newer
values. Do not resubmit an old whole-node snapshot. Legacy `canvas_update`
remains useful for agent-owned status and content. It rejects changes to
human-owned fields until the agent inspects them and uses `canvas_edit`.

Desktop Canvas opens beside its own chat without switching chats or focusing
another pane. Compact screens use the header button and composition reading
order.

A current native render report matches the node, board and bound-source dataset
revisions and is less than two minutes old. It includes bounds, rendered text,
readiness and detected layout issues. Current does not mean issue-free. Missing
or stale reports are unverified. Open Canvas to obtain current measurements.
These reports are not screenshots and do not prove pixel appearance. Use browser
automation and inspect captures for typography, charts and visual acceptance.

## History and ownership

Authored mutations record an actor, label, timestamp and before/after field
diff. They include add, edit, update, duplicate, link, hide, move, pin and
composition. Undo preserves later changes to unrelated fields. A later writer to
the same field causes a visible conflict. Inspection versions also reject an old
edit after a value changes and returns through undo.

History retains 200 original operations per board. `canvas_history({})` returns
ten recent entries. `limit` accepts 1–20. Each summary shows at most ten
fields, with 250 characters for each before and after value. `fieldCount`
reports the full count. For full values, request
`{"changeId":"7","fieldOffset":0}` and continue with `nextFieldOffset` until it
is null. Full-detail pages contain at most 20 fields and have a bounded byte
budget.

`canvas_undo({})` selects the latest applied original change.
`canvas_redo({})` selects the most recently undone change. Either accepts an
explicit `changeId`. Neither overwrites a conflicting later writer. Dataset
refreshes are separate from authored history and survive undo of a heading,
width or interpretation.

## Module fields and kinds

Use `canvas_add({"nodes":[...]})` for new nodes. Give each a short, stable
`id` and `section`. IDs contain 1–40 lowercase letters, digits or hyphens and
start with a letter or digit. `after` orders a new node after an existing node.
`wide` controls legacy section width.

| Kind             | Content                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `html`           | Sandboxed HTML, SVG, CSS and JavaScript, with shared Canvas styles.                        |
| `note`           | Short Markdown in `body`.                                                                  |
| `status`         | `state` running, done, failed, blocked or waiting, and `progress` from 0 to 1.             |
| `code`           | `body` and `language`; `diff` highlights additions and removals.                           |
| `image`, `video` | Use `canvas_image` with a local path; do not add these through `canvas_add`.               |
| `file`, `link`   | An absolute or workspace-relative file path, or an HTTPS `href`.                           |
| `decision`       | A question in `title`, 1–4 `options`, and optional `recommended`. Clicking submits option. |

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

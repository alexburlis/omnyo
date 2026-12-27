---
name: canvas
description: Compose, inspect, edit, verify and undo modules in a Omnyo Canvas board, including island and bento layouts and connected data. Use when Canvas is on for the chat or working with a project canvas.
---

# Canvas boards

Prefer Canvas for evolving dashboards, comparisons and spatial explanations.
Build independent modules directly on the board. Use `canvas_compose` by default
for dashboards and arrange them as question-led islands. Small visuals stay
inline in chat. Explicit HTML-only, file, download and standalone-page requests
keep their requested output.

## Inspect, edit and verify first

Check current board state before opening references or editing:

1. Resume with `canvas_show` or `omnyo canvas show --json`. Reuse stable node IDs.
2. Inspect an existing module with `canvas_inspect({"id":"reach"})`. It returns
   the authored node, `boardRevision`, `fieldVersions`, source previews and a
   connected-render report.
3. Apply only intended fields with `canvas_edit`, copying `expectedVersions` from
   current inspection and adding a short `label`. A stale version fails before
   any change; on conflict, inspect again instead of resubmitting an old snapshot.
4. Run `canvas_verify({})` for board overlaps, then `canvas_verify({"id":"reach"})`
   (or `{"island":"discovery"}`). Check report currency, readiness and issues.
   Use browser automation for the final visual check.
5. Use `canvas_history`, `canvas_undo` or `canvas_redo` when revising a change.

```json
{
  "id": "reach",
  "fields": { "title": "Where discovery grows" },
  "expectedVersions": { "title": 7 },
  "label": "Clarify acquisition heading"
}
```

A current native render report matches the node, board and bound-source dataset
revisions and is less than two minutes old. It is not a screenshot: missing or
stale reports are unverified, so open Canvas to collect current measurements.

## Enable, adopt and present

Run `omnyo canvas on` inside the chat to receive the brief. A new chat starting
with `Continue from @thread:<chat>` receives that chat's board automatically
while its Canvas is on. For any other continuation of a chat with a board, run
`omnyo canvas move-from <that chat>` instead of rebuilding it (the old chat
keeps Canvas off; an adopted board inherits its project-section link). Users can
enable Canvas via the composer **+** menu; turning it off keeps the board.

Keep explanations in chat and artifacts on the board. Do not add goal, status
or progress notes. Name changed nodes in one short chat line, archive superseded
nodes and finish with a Result section containing proof and links. Never put
credentials in board content or CLI arguments.

## Read the relevant reference

- **Project canvas sections, views or chats:** run `omnyo canvas project show --json`
  and read [references/project-canvas.md](references/project-canvas.md).
- **Connected data sources or refreshes:** read
  [references/connected-sources.md](references/connected-sources.md).
- **History, undo/redo, module kinds, `binding`, `views`, `evidence` and `window.canvasData`:**
  read [references/modules-and-history.md](references/modules-and-history.md).
- **Islands, bento layout, zoom/semantic detail and `canvas_link`:** read
  [references/islands-and-detail.md](references/islands-and-detail.md) and
  [canvas-style](../canvas-style/SKILL.md).
- **Interactive HTML patterns (menus, tabs, filters, linked detail, tooltips, what-if):**
  read [references/interactive-modules.md](references/interactive-modules.md).
- **Shared CSS classes, `--canvas-accent`, CLI commands and node links:** read
  [references/styles-and-cli.md](references/styles-and-cli.md).

# Project canvas

Each project has one canvas with independent **sections**. A section is a complete
board: modules, islands, composition, versions, history, sources, datasets and
media. **Views** bookmark sections, islands, modules, chat cards or free rectangles;
they do not contain content. A **canvas chat** is a real visible chat shown as a
card on the project page. That page has no chat transcript pane. Existing chat
boards keep their side panels.

Read with `canvas_project({})` or `omnyo canvas project show --json`. List sections,
views and chats with the corresponding `project sections`, `project views` and
`project chats` commands. Read access does not grant writes. From a visible,
unarchived project chat, run `omnyo canvas project join --section SECTION` to
receive the brief and link a default section. Without `--section`, join the whole
canvas and create a section before adding modules. Canvas chats and adopted-board
chats receive their target and brief automatically. Never enable project writes
without delivering the brief.

- Work in the target section; create another section for a different topic.
- Save a view after creating a section or a significant island.
- Never move or archive owner-placed sections, views or cards unless asked.
- Locked sections reject agent writes. Preserve locks and report them.
- Inspect before editing and preserve human changes with field versions.
- Reply briefly and link every changed module as `[Title](#canvas-node-ID)`;
  link saved views as `[Title](#canvas-view-ID)`.

Existing tools and commands default to the linked section. Explicit tool/RPC
inputs use `board: {"sectionId":"SECTION"}` for a section or
`board: {"threadId":"CHAT"}` for a chat board. Board RPCs accept exactly one
of `board` or legacy `threadId`. Inspect the same target you will edit: node IDs
and field versions are local to each board. The node field `section` is a legacy
module group, not a project section selector.

`canvas_section` takes `action` (`list`, `create`, `update`, `move`, `archive`,
`restore`) and operation fields in `input`. For example:

```json
{ "action": "create", "input": { "title": "Discovery", "question": "Where do users arrive?" } }
```

Update takes `sectionId` and optional `title`, `question`, `x`, `y` or `order`.
Section locks are owner-controlled; agents cannot change them. Archive retains
content and pauses polling; restore makes the section available again. Protected structural changes require the inspected project
`expectedRevision` in `input`.

`canvas_view` takes `action` (`list`, `put`, `remove`) and operation fields in
`input`. Include an existing `id` to update a view:

```json
{
  "action": "put",
  "input": {
    "title": "Discovery",
    "anchorKind": "section",
    "regionId": "SECTION",
    "rect": { "x": 0, "y": 0, "width": 1200, "height": 800 }
  }
}
```

Anchor kinds are `section`, `island`, `node`, `chat` and `free`. `regionId`
identifies the section and `anchorId` the object. Free views use absolute world
rectangles. Section rectangles are relative to the section. Node and island views fit the current object. Chat rectangles are offsets from the card; they follow the card across sections or into free space. Views of surviving chat cards remain when a board is returned. The CLI also supports view
`reorder` (`ids`) and `home` (`id`).

```sh
omnyo canvas project section create --input '{"title":"Discovery"}'
omnyo canvas project section update --input '{"sectionId":"SECTION","title":"Discovery","expectedRevision":7}'
omnyo canvas project view home --input '{"id":"VIEW"}'
```

Replace uppercase placeholders with current returned IDs and example revision
`7` with the inspected project revision. CLI section actions
match the tool's mutations; view actions are `put`, `remove`, `reorder`, `home`.
They accept JSON through `--input` or `--input-stdin`, resolve the invoking chat's
project, and accept explicit `--project PROJECT`. Use registered command `--help`
for exact options.

Most board CLI commands accept `--section SECTION [--project PROJECT]` for an
explicit target; otherwise they use the linked section. Check command `--help`.
For `image`, `--section` remains the legacy module group; use `--board-section`
to choose the project section. For example:

```sh
omnyo canvas inspect reach --section SECTION --project PROJECT --json
omnyo canvas image chart.png --board-section SECTION --section Evidence --chat CHAT
omnyo canvas project chat --at SECTION --prompt "Add an error-rate chart"
```

Image paths resolve in the `--chat` workspace. Outside a chat, supply `--chat`
when a section has no origin chat. `project chat` uses the project's execution
defaults and creates a visible chat. Use `--at free` for a free-space anchor;
optional integer `--x` and `--y` default to zero and are section-relative for a
section anchor or absolute world coordinates for free space. `--prompt-stdin`
reads the prompt from stdin instead of `--prompt TEXT`. `--project PROJECT`
selects the project explicitly.

Inside a chat, section and view mutations remain agent actions with join,
revision and lock checks. The owner can change `locked` through section `update`
from a terminal outside a chat. Do not use that owner route to bypass an agent
lock or other agent guard.

Adopt a board only when requested, with `canvas_project_add({"threadId":"CHAT",
"title":"Dashboard"})` or `omnyo canvas project add CHAT --title "Dashboard"`.
Adoption moves one board into a section, creates a view and retains a live alias
from the original chat. Modules, versions, history and sources move together;
old references still resolve. Continuations inherit the link. Archiving or
deleting a chat never removes or returns a project section.
Return only when requested with
`omnyo canvas project return SECTION --expected-revision REVISION`: the original
chat must exist and have no other board, and views anchored to the section are
removed. Inspect the project revision first.

Project structure has a journal and `project.journal`, `project.undo` and
`project.redo` RPCs. The CLI provides `project journal --json`,
`project undo --change-id ID --expected-revision REVISION` and
`project redo --change-id ID --expected-revision REVISION`. Omit `--change-id`
to select the latest eligible change. Inside a chat, join, revision and lock
checks still apply. Ownership replay refuses changed content, deleted origins
and conflicting boards. Module history and undo remain per section. Limits are 200 sections, 300 views,
200 open chat cards and coordinates within ±1,000,000 pixels. Existing module,
source and composition limits apply independently to each section.

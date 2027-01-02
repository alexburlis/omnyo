# Chat Topics

New chats can gain a short title during their existing first response. The sidebar
sorts each project's chats by state, and its Inbox shows Omnyo's server-owned Inbox:
your moves, what waits, and your Shelf.

The title names the chat's subject in 2–5 words, such as "Sidebar inline rename",
rather than repeating the prompt. The selected provider, model and reasoning stay
the same. There is no separate naming request, helper chat, backfill or paid
fallback. Existing titles and manual renames stay intact. Providers may omit the
naming tool; those chats remain usable and keep Omnyo's normal title display. When
the first turn fails before it finishes, Continue or retry keeps first-turn naming;
a message from another chat ends it. Send-now bypasses first-turn naming.

First-turn eligibility lives in the plugin's local SQLite store. Starting a chat
makes no metadata HTTP request and never waits behind tag changes or sidebar
diagnostics. A locked or unavailable naming store disables automatic naming for
the affected chat and logs a warning; the chat still starts. Completed and deleted
chats retire their eligibility. Active eligibility survives plugin reloads.
Existing thread-metadata eligibility markers are no longer read or backfilled.

Double-click a chat title to edit it inline. Enter or clicking outside saves;
Escape discards the edit. The normal Rename menu action remains available.

The chevron to the left of a chat shows or hides its sub-chats. Branches
start folded. Projects and Inbox remember your choice when you switch chats
or when work starts or stops. Navigating directly to a child reveals its ancestors.

Required questions from agent-launched sub-chats go to their parent. Each
child shows “Waiting for parent” until the parent replies. The parent shows
how many children it is helping, even when folded. An idle parent with active
children shows “Waiting on 2 sub-chats” for two children and has no spinner.
In the Chats, Inbox and Bots sidebar, a ring spins around the leading icon
while a chat works. A thin bar under the title tracks completed plan steps.
If the agent has no step count, the bar shows activity. Working rows omit the
summary. Unread chats have a bold title and a soft green glow on the left.
Collapse an Inbox section to see its total and how many chats are unread.

In the older grouped list, the small spinner counts nested chats and live
subagents, including on Shelf.
A rise in background commands, agents or
workflows speeds up the round spinner from 90% to 105%. Another advance
within four seconds raises it to 120%. Four quiet seconds restore the normal
pace. Both shapes stop moving when hidden or offscreen. With Reduce Motion
on, both stay still while the counts and progress updates continue.

A chat started with "Continue from" groups with the chat it continues. The newest
chat in the chain keeps the row and marks how many earlier chats it continues;
opening it shows those earlier chats beneath it, each labeled "Source". Projects
and Inbox retain this grouping when an earlier chat receives messages, asks a
question or resumes work. Each earlier chat keeps its own status and explanation;
its activity does not replace the continuation's status. Child failures remain on their own rows: the parent owns recovery and reports
its own blocker or question when it needs the owner. Other sub-chat activity still
contributes to the parent's status. Expand the row to open earlier chats and use
their Inbox actions. Earlier chats do not count as subchats. A pinned earlier chat
or an unshelved earlier chat of a shelved continuation stays in its own place.

## Tags

Each chat can carry one tag that names its type of work. Tags never change a
chat's section; state still sorts the list. The default tags are:

| Id         | Icon       | Label    | Meaning                                   |
| ---------- | ---------- | -------- | ----------------------------------------- |
| `fix`      | `Bug`      | Fix      | defects, regressions                      |
| `build`    | `Code`     | Build    | features, refactors                       |
| `ship`     | `Sent`     | Ship     | releases, deploys, store submissions      |
| `ops`      | `Settings` | Ops      | infra, accounts, email, billing, machines |
| `research` | `Search`   | Research | questions, audits, investigations         |
| `design`   | `Palette`  | Design   | UI, copy, mockups                         |

- A tag's icon is an Omnyo icon name, such as `Bug`, drawn as a line icon in the
  text colour, or any emoji, drawn in colour. A capitalised ASCII word is an icon
  name; anything else is shown as typed. An unknown icon name shows Omnyo's generic
  icon.
- Rows do not show their tag. A chat's Tag menu marks the current tag.
- Change a chat's tag from Tag in the row's ⋯ menu or right-click menu. The
  change shows at once; if saving fails, the row shows an error and the old tag
  returns.
- Edit the list under Tools → Chat Topics → Tags: add, rename, change the icon
  or meaning, reorder, or delete. Removing a tag leaves its chats untagged;
  adding a tag with the same id later brings them back.

Who sets a tag, from strongest to weakest:

1. You, from the menu, the CLI or the RPC.
2. The chat's first response, through `chat_topics_set_name`. Its instruction
   lists the current tags as `id (meaning)`. An id outside the list is ignored,
   and the title still applies.
3. Omnyo's next-message prediction for older chats, through `tag.suggest`. It only
   fills an untagged chat or replaces its own earlier guess.

## Task Manager

Hover over the Task Manager icon in the sidebar footer, or focus it with the keyboard, to see the selected machine’s CPU, GPU and RAM. The small graphs show recent measurements. Each chat shows its CPU and RAM total. Expand a chat to inspect its processes, or search by chat title, executable or PID. The overview also includes a switch for sidebar readings. An unavailable counter has no plotted value.

On touchscreens, hold the icon to open the overview. Click or tap the icon to toggle CPU and RAM beneath chat titles in Projects and Inbox, including expanded sub-chats. This preference starts off and is remembered locally. Running chats show when a reading is pending or unavailable. Idle chats show CPU and RAM when Task Manager measures their processes. The sidebar and popover share samples from the Task Manager plugin (`leftover-processes`). Collection stops when both views are closed.

## The grouped list

The list follows Omnyo's project switcher. A project shows only its chats, without
repeating its name, because the switcher above the list names it. Each chat takes
one line: the title, a muted pencil when it has an unsent draft, and one mark at
the trailing edge. A long title fades out at its trailing edge instead of ending
in an ellipsis. The mark shows a chat that needs attention, works or waits; every
other row shows its age instead.

In this layout, a green dot and a bold title mark an unread reply, including
on the Shelf and in expanded sub-chats. The marker stays hidden while the chat
works. A Working chat shows one small bolt in the same spot for Fast mode or two
for Ultrafast. When work stops, the dot appears if the reply is still unread.

A small robot marks chats started by another agent. It sits on the upper-right
corner of the Inbox project icon or in the left margin on rows without an icon.
Hover over it to see “Started by an agent.” Chats with no recorded launcher
stay unmarked, including chats started through a plugin by the user.

The combined project list also shows each chat's status before the title.

- Failed has a red ring with a cross. Needs you has an amber dot. Blocked has an amber ring.
- Working has a spinning ring with the running subagent count, if any. Waiting has a dashed ring.
- Ready to archive has a grey check. External has a grey ring with a centre pip.
- Open and Unassessed have no status mark. The row gives a short reason when available. Unassessed means the current evidence could not establish an outcome.

A project groups chats under Needs you, Failed, Working, Pinned, Chats, Waiting
and Shelf. Ready to archive appears last in Chats. Waiting holds
waiting and external chats in a folded section that shows the next check.
Click a row to open the chat. The arrow beside it shows the wait details and
the available action, `It happened` or `Stop waiting`. External chats have only an outside
event left that nobody in the chat can speed up, such as App Store review. The
row reads "Awaiting" and names that event. Every view uses the server’s work
summary when available. While the summary is missing, the project sidebar keeps
an active chat in Working unless it is waiting for its machine to reconnect.
Ready to archive rows show just the title. Other subtitles show a short action,
question or reason without repeating the section name. Open the chat for the full
request. A running chat in Projects shows
its title and any enabled run context. A required answer can coexist with
independent work. Optional input does not force Needs you.
Family badges use the same shared priority and identify the sub-chat supplying
their reason. Each chat retains its own work summary.

Reading clears the unread marker and updates the count. Shelving only changes placement.
The Shelf keeps one order for all projects: a chat shelved a moment ago sits on
top until the server places it, which is also on top. Drag a top-level Shelf
chat up or down, in a project's Shelf or the Inbox's, to move it; its sub-chats
move with it. The new order shows at once and is saved through
`sdk.threads.experimental_reorderShelved`; if saving fails the chat returns to
its place and the list shows a notice. Dragging needs a mouse or trackpad.
Postponement needs an explicit recorded reason and resume trigger. A missing or
stale completion assessment cannot create Ready to archive.

Chat groups are Omnyo's named folders for chats from one project. The list shows
each group once, in the section of its most urgent member and where that member
would sort, with every visible member nested beneath it; each member keeps its
own dot and sub-chats. Pinned members stay in Pinned and shelved members on the
Shelf. Sub-chats and handoffs stay with their source chat whatever their own
group, and an unknown group or one from another project leaves the chat
ungrouped. Click a folder to collapse it; a collapsed folder shows its most
urgent member's dot, and the fold is saved with the other folds. Right-click a
folder to rename or ungroup it, or double-click its name to rename it inline.
Omnyo owns the group actions and Mod+G: the list publishes its multi-selection
through `experimental_setChatSelection` and clears its own selection when Omnyo
clears it, for example after grouping. Folder rows are not chats, so selection
gestures and Command+A skip them. The Inbox ignores groups.

The Inbox renders the server's cards and work views, one line per card. The
capsule reveals the Working group. Opening a chat that needs your answer shows
the question in the chat that asked it. Waiting is its own group after Results and
starts folded. Click the bar to see the waiting chats, then click a row to
open the chat. Waiting chats do not block Inbox Zero, count as
Inbox cards or enter Archive done chats.
Saved Glance prose does not create an approval or a required reply.
Rows move to their new section and position the moment a chat changes, with no
animation or delay, including while you hover the list or a menu is open.
The first layout waits for the core thread snapshot. Tidy is not a work-status
source, so disabling its sidebar marker does not change grouping.

Expanded sections show every chat. Project Shelves load additional pages automatically.
Working starts open in the global Inbox, and its heading counts the running
chats after you fold it. Shelf is the last section by default, and its titles use the same
color as other rows. Running chats form one list across projects, with a project icon on each row. Click the heading
to collapse or expand Working.

The live capsule lists Working chats with optional Glance phase text. On
desktop it sits in the middle of the app footer and also counts chats that need
you, listing them first with their question or reason; such a chat is not
counted as running there. Click the capsule to open the list above it; hovering
does not open it. Click outside the capsule and list, or press Escape, to close
it. On a phone, a compact capsule in the sidebar counts running chats and, with
the Inbox open, expands the Working group in place. Both show a short note when a chat
finishes. Glance card data comes from Glance's `cards.index`; it never
classifies work status.

## Reviewing decisions

Open **Inbox** next to Chats to triage one item at a time. While Inbox is open,
the left sidebar swaps to the Inbox queue (**Needs you**, **Failed**, **Unread**,
and **Ready to archive**), keeping your normal Chats sidebar untouched everywhere
else. Already-read finished chats with no ask, failure, wait, or archive
readiness stay out of Inbox.

Cards show a fresh Glance headline and supporting facts instead of raw turn
receipts. Use the arrows, swipe, **Snooze**, or the sidebar queue to move
between items. Select the project name to read the conversation without leaving
the deck, and choose **Back to inbox** to restore your draft. **Open chat**
jumps to the original chat. Actions run in one step (**Send answer**, **Mark
read**, **Archive**, **Retry turn**, **It happened**, **Approve** / **Deny**,
and **Snooze**) with inline **Undo** for reversible moves and read-state
changes. Unanswered optional questions stay open. When a chat changes a
question's revision, the deck asks you to review the updated version before
sending. If delivery is unconfirmed, check the chat before acting again.

## The sidebar Inbox

The Inbox renders the server's snapshot from `sdk.experimental_inbox`. The
server decides each chat's view, card, primary and order; the list shows them as
given and never works them out itself.

**Needs you lists every waiting chat.** Each row has the title and one line that
says why it waits. An amber dot marks the section count. Click a row to open the
chat.

Failed chats keep their red mark and individual Retry action. **Retry (N)** in
the Failed heading retries the chats in that section, even when it’s folded.

Coworkers (state machines and other bots) live in the Bots space, not here. Chats
they own stay out of the list in both views.

The Inbox groups chats under Needs you, Failed, Working, Results, Waiting and
Shelf. Results contains finished chats, including the Ready to archive section.
Waiting has a folded bar with the next check time. Inbox Zero appears above it
when no other group needs attention. This device remembers each
folding choice. Groups start expanded except for Waiting and Shelf, and empty groups
stay hidden by default. Ready to archive has an Archive all button. Like Shift+E,
it asks you to confirm in that heading. When every shown section is empty,
the list says so. Drag a heading above or below
another section to reorder them. Right-click empty space in the Inbox, or a
section heading, to choose which sections show, show empty sections, or reset to the
default; right-clicking a chat still opens its chat menu. The right-click menu is
for desktop; on a phone, use Settings.
**Inbox sections** on the Chat Topics page in Settings also reorders them, hides
any section except Needs you, can show empty sections, and resets to the
default. This device remembers these choices, and keyboard navigation follows
them. While Running is hidden, the footer capsule opens its own panel instead of
expanding Working in place. Ready to archive holds
exactly the chats the server marks finished and ready to archive. Failed operations
appear in Needs you with their recovery actions, after the chats asking for
required input. Finished results without archive readiness appear in Open. A shelved chat whose card is OK, Archive or a runs
card stays on the Shelf; it moves to Needs you only when it asks something of you. Each top-level chat appears once. Sub-chats appear only under
their parent; a chat continued in a newer chat appears within that chat's children,
labeled "Source", instead of appearing as a separate top-level row. A working chat
(its agent's turn, a queued turn, or a workflow or background command it started)
sits in Working until the work stops, then its card shows every earlier result.
Questions, failures and decisions still appear as cards while work runs. The
footer capsule expands Working in place; Esc collapses it.

- **Rows.** Working, Results, Waiting and Shelf use the same disclosure button,
  title column and right-aligned count. In minimalist mode the rows show the chat
  title and a remote platform icon, state, time or age when applicable. Waiting
  shows the next check in the folded heading and a countdown on a dated row.
  Hovering or focusing a row with the keyboard reveals its actions in place
  of the trailing label. On touch screens the actions remain visible.
  Open a question to answer it in the original chat or sub-chat.
  Reply also focuses that chat’s composer.
  Hovering a Needs you row shows its kind and every outstanding cause.
  The primary action, Wait and Reply sit at the top of
  the row's ⋯ menu, beside Archive and Shelve. Right-click shows the usual chat
  menu. A card whose chat is still running shows the spinner unless
  the chat needs you or is blocked. The keys
  below still act on the focused card.
- **Runs.** One card groups an automation's results. Its primary is "Archive N
  done runs", or "Keep latest · archive N older" when none is done; Undo restores
  the whole set. Its menu's Runs submenu lists each run with that run's own
  primary.
- **Waiting.** Starts folded as an autopilot bar with a breathing indicator
  (or spinning dashed watch ring while checking) and a live whisper showing
  the soonest check or wait type. Inside the recessed tray, a single chat or
  several chats in one category form a flat list; when several categories
  appear, each gets a heading. Each row puts the wait condition first with the
  chat title quieter beneath it, and the countdown at the right shows when it
  checks again or returns. Click the row or press Enter to open the chat.
  The arrow beside the row shows the full status, `It happened` (for On you
  waits) or `Stop waiting` (for autonomous waits), and `Open chat`. Chats appear soonest first within
  each category. The speech bubble counts replies since you last wrote to the
  chat or moved it in the Inbox.
- **Row chips.** A stack chip with a number shows and hides the chat's subchats;
  an arrow chip marks a chat that continues an earlier one, and "Earlier chat"
  marks the earlier one. Hover a chip to read what it means.
- **Working.** In Minimalist, chats running on another machine show its
  operating system logo beside the title. Hover over it to see the machine
  name. A laptop icon appears when the operating system is unknown.
  In Detailed, the provider, branch and remote machine share a line with the
  current step. You can hide the step and the run context independently.
  The step uses a fresh Glance summary when available and the server's running
  label otherwise. For chats with a todo list, a count beside the step and a
  thin bar below it show progress.
- **Shelf.** Shelved chats that no other section shows, in sidebar Shelf order.
  Drag a Shelf row in the sidebar or Inbox to move it. Each row
  ends in the same state mark as a card for its current view. The section
  starts folded; your choice is remembered.

With the list focused:

| Key          | Does                                                                                                                                           |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| J / K, ↓ / ↑ | Move between rows and show the chat                                                                                                            |
| Enter        | The card's primary. Reply only focuses the composer; Your call and a failed chat open a chooser; a question opens the chat that asked it       |
| 1–9          | Pick an item from the open menu                                                                                                                |
| R            | Open the chat and focus its composer                                                                                                           |
| E            | Archive. With running work or an open question, 1 Stop and archive confirms. Not on Runs                                                       |
| W            | Tomorrow 09:00, Monday 09:00, Pick a date, On you (When I report it). A Returned card keeps its wait armed instead. Not on Question or Problem |
| S            | Add to or remove from the Shelf. Not on Runs                                                                                                   |
| H            | It happened, on an On you row or its reminder                                                                                                  |
| O            | Open the chat                                                                                                                                  |
| Z            | Undo the last move while its 10-second toast shows                                                                                             |
| Shift+E      | Confirm inline in Ready to archive: every done card Archive would file, skipping Shelf chats and running work; Enter archives exactly those    |

Each action sends the receipts its card displayed and the card's latch. If the
card changed meanwhile, the server answers `inbox_updated`. The card then shows
Updated, and the next Enter only shows the new card. Cards always show their
current content and take the server's order the moment it changes, including
while you use the list. A new question takes its place after the other
questions in Needs you at once. When you have scrolled past that place, a
"1 new question ↑" pill counts it until you click the pill or scroll back to it.
Enter never sends words, grants a permission or archives a chat with running
work or an open question.

The Inbox refreshes after every action and as soon as the sidebar's chats
change. If it cannot load, it says so.

## CLI and RPC

```sh
omnyo chat-topics status --json
omnyo chat-topics diagnostics --json
omnyo chat-topics tag THREAD_ID --tag fix --json
omnyo chat-topics tag THREAD_ID --tag none
omnyo chat-topics tags list
omnyo chat-topics tags add docs --label Docs --icon 📝 --description "READMEs, guides"
omnyo chat-topics tags update docs --label Writing
omnyo chat-topics tags move docs --to 1
omnyo chat-topics tags remove docs
```

`tag` without a thread ID uses the calling chat. `--tag none` clears the tag; a
user's "none" also stops predictions from tagging the chat. `tags move --to`
takes a 1-based position. Every command accepts `--json`.

RPC methods, for the app, the CLI and other plugins:

| Method               | Input                                            | Output                                                                           |
| -------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------- |
| `diagnostics.list`   | `{}`                                             | `{ traces }`, the latest eight bounded captures                                  |
| `diagnostics.record` | `{ trace }`                                      | `{ stored: true }`; strict content-free layout schema                            |
| `tags.list`          | `{}`                                             | `{ tags: [{ id, label, icon, description }] }`                                   |
| `tag.set`            | `{ threadId, tagId: id or null }`                | the stored tag record (source `user`)                                            |
| `tag.suggest`        | `{ threadId, tagId }`                            | `{ applied }`; false for an unknown id or a chat tagged by you or its first turn |
| `tags.add`           | `{ id, label, icon, description? }`              | `{ tags }`                                                                       |
| `tags.update`        | `{ id, patch: { label?, icon?, description? } }` | `{ tags }`                                                                       |
| `tags.remove`        | `{ id }`                                         | `{ tags }`                                                                       |
| `tags.move`          | `{ id, index }` (0-based)                        | `{ tags }`                                                                       |

`tag.suggest` also accepts `tagId: null`, which clears only a tag that an earlier
prediction set. Each chat's tag lives in its plugin metadata as `tag: { v: 1, tagId, source,
updatedAt }`, with `source` one of `first-turn`, `user` or `prediction`. The
list lives in plugin storage. Changes publish on `chat-topics-changed`, so open
windows update at once. Older `topic` metadata is no longer read.

## Development and delivery

The plugin uses the workspace `@omnyo/plugin-sdk` package. Use the Node version
in the repository’s `.nvmrc` and the pnpm version in the root `package.json`.
Build the SDK runtime and bundled declarations before checking the plugin.

For Inbox changes, `pnpm check:merge <PR>` automatically runs
`pnpm check:inbox-order` in the same queue slot. To run just the ordering check
during development, use `pnpm check:inbox-order` from the repository root. It
builds the SDK and plugin, checks group ordering, and exercises drag cancellation,
delayed preferences, reloads and Settings controls in isolated headless Chrome.

The SDK test host and naming lock tests load native SQLite builds for Node 22.
If those tests report `Could not locate the bindings file`, run the existing
`pnpm ensure-native-modules` owner in Core and `pnpm rebuild better-sqlite3`
here, both on Node 22.

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm test:e2e
pnpm package:runtime
pnpm install:runtime -- --machine <host-id>
```

The release process binds the CLI and SDK from the same
verified cohort. `pnpm build` runs `omnyo plugin build`; the CLI's plugin
runtime manifest must include every `@omnyo/plugin-sdk/app` export imported
by this plugin.

`tests/tag-retry.e2e.mjs` fails tag loading on an installed Omnyo (`OMNYO_TEST_URL`)
for ten seconds and checks that the sidebar's tag notice clears afterwards. It
loads `dist/app.js` in place of the installed bundle; `--installed` tests that
bundle instead. It only reads.

`tests/inbox-feed.e2e.mjs` checks the server-owned Inbox on an installed Omnyo
(`OMNYO_TEST_URL`) with `dist/app.js` and `dist/app.css`; `--installed` tests the
installed bundle. It picks five idle, unrelated live chats and serves its own Inbox snapshot for
them, then checks group order and placement, every group open by default, the
right-click view menu, hover and menu stability, opening
a chat from its title or reason line, J and K, Enter archiving with Undo, and the
390px layout. It answers Inbox actions itself and blocks every other write, such
as read markers, so live data never changes. Pass a directory to keep its
evidence; it defaults to a temporary folder.

Before installation, verify the coordinator's conditional-title API and capture
the current sidebar provider and `thread-title` AI-service selection. The release
owner installs the verified package, selects title AI off, then selects
`chat-topics/topics`. Verify the running plugin source and version, then check the real first response
and desktop/narrow sidebar. The update activates the package; do not reload it again.
Rollback restores the captured settings before disabling this plugin. It keeps
chat titles, tag metadata and the tag list.

## Sidebar layout diagnostics

The sidebar retains recent mouse hover transitions, scroll offsets, row geometry,
transforms and animation state automatically. Each batch contains at most 40
samples and 12 rows per sample; sampling is limited to once per 250 ms and uploads
to once per five seconds. The server keeps the latest eight batches in a fixed
ring. The browser also keeps its latest batch across reloads at localStorage key
`chat-topics:layout-diagnostics:v1`, with the preceding mount retained at the
same key plus `:previous`. During continuous activity the server ring covers
roughly 40 seconds, so retrieve it soon after the glitch.

Run `omnyo chat-topics diagnostics --json` after a visual glitch, even after moving
the mouse. Captures contain session-local row numbers, renderer versions and an
asset hash, with no chat text, raw chat IDs, screenshots or full URLs. Geometry
cannot prove a defect confined to painted pixels. The capture is diagnostic only;
it does not repair the overlap.

Inbox categories and order always follow current work state the moment it changes, including while a row is open, the pointer is over the list or a menu is open. A chat appears once: active chats belong to Running unless a higher-priority category owns the row.

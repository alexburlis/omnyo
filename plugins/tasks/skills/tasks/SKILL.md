---
name: tasks
description: "Work on or manage records in Omnyo Tasks, including task keys such as ABC-12."
---

# Tasks

Read the assigned Work item and link the chat doing the work. The `omnyo tasks`
CLI is available to the workspace owner on the Omnyo server machine. Agents in
members' chats use the Work tools for reading items and linking their own chat.

For task dispatch and execution presets, read
[references/delegation.md](references/delegation.md).

## Link your chat to Work

- Call `work_get_item` with `taskKey` to read the item, its owner and stage,
  milestone, recent comments, and pull requests.
- Call `work_link_chat` with `taskKey` when this chat starts work on the item.
  Call it again with `branch` or `pullRequestUrl` when those exist. Repeated
  calls update the same link.
- Call `work_unlink_chat` with `taskKey` when this chat should stop appearing on
  the item, for example when handing off or switching to another item.

## Work a task using the owner CLI

1. Find and read the task before acting:

   ```sh
   omnyo tasks show ABC-12
   ```

   The detail includes the description, status, priority, labels, milestone, subtasks,
   comments, attachments, attached worker threads, and the GitHub pull
   requests those threads produced (from environment metadata, with state
   open/draft/merged/closed). Use
   `omnyo tasks show ABC-12 --json` when the result will drive commands or code.

   For project-wide discovery, `omnyo tasks list` returns at most 100 rows by
   default. Pass `--limit 1-500`; in JSON, continue with `nextCursor` via the
   same filters/sort and `--cursor <value>`. A task-list mutation makes an old
   cursor stale, so restart without it.

2. Fetch every relevant attachment before making assumptions about it:

   ```sh
   omnyo tasks attachment get <attachment-id> --out <path>
   ```

3. Do the work. Post one substantive comment at each meaningful milestone,
   such as a completed investigation, an implementation ready for validation,
   or a concrete blocker:

   ```sh
   omnyo tasks comment ABC-12 --body "Implemented the change; focused validation now passes."
   ```

   Add `--notify` only when the new comment should be delivered to the thread
   that authored the task's most recent agent reply. This resumes an idle
   recipient; with no prior agent reply, the comment is recorded without
   targeting an unrelated thread. In agent context, the new comment keeps the
   current thread identity and an explicit `--author`, while delivery still
   targets the prior latest responder rather than the new comment itself.

4. Attach result artifacts that belong with the task, such as reports,
   screenshots, patches, or generated files:

   ```sh
   omnyo tasks attachment add ABC-12 --file ./report.md
   omnyo tasks attachment add ABC-12 --file ./screenshot.png
   ```

   Read `references/attachments.md` for comment attachments, initial files,
   removal rules, and machine selection.

5. Set the status to match the completion criteria. Use `done` when they are
   met, or `in_review` when required review remains:

   ```sh
   omnyo tasks update ABC-12 --status in_review
   ```

   Change task hierarchy with `omnyo tasks update ABC-12 --parent ABC-10`, using
   either a task key or ID for the parent. Promote a subtask to the top level
   with `omnyo tasks update ABC-12 --no-parent`; the two parent flags cannot be
   combined.

   Set a task's milestone with `omnyo tasks update ABC-12 --milestone "Beta"`,
   using the milestone's exact name or id from the task's own project. Clear it
   with `--milestone none`. `omnyo tasks milestone list --project ABC` shows a
   project's milestones; only the workspace owner can create or change them.
   People see the same milestone in Work: in the item's detail, on the board
   when they group by milestone, and in the sidebar under its project.

   Move a task and its sub-tasks to another tracker project with
   `omnyo tasks move ABC-12 --project XYZ`. The task gets a new key in that
   project; the old key keeps resolving, so use the new key from then on.

   If the work cannot proceed, leave the status accurate and comment with the
   specific blocker, what you tried, and what would unblock it. Do not mark a
   blocked task complete.

6. Delegated threads are linked automatically. Use the Work tools inside a chat
   to keep that chat's link current. The owner can also attach the current
   thread with the CLI on the server machine.

   ```sh
   omnyo tasks attach ABC-12
   ```

   When a thread is done with a task (hand-off, respawned replacement, or a
   predecessor that died), detach it so `omnyo tasks threads ABC-12` stays
   accurate. Omit `--thread` to detach the current thread:

   ```sh
   omnyo tasks detach ABC-12 --thread thr_dead_predecessor
   ```

## Link tasks in responses

When your answer refers the user to a task — including a task you just
created — emit this leaf directive on its own line instead of writing the
key as plain text:

```md
::task{key="ABC-12"}
```

`key` is required. Optionally add `title="…"` as a display fallback shown
while the card loads and when the key no longer resolves. The rendered card
shows the live status, title, and priority, opens the task in the thread
side panel, and links to the full Tasks app. Emit one directive per line;
each renders its own card.

## CLI conventions

- `omnyo tasks --help` lists every command, and `omnyo tasks <command> --help` prints
  that command's arguments, accepted values, and limits. Both exit 0.
- `--project` takes a tracker project prefix or id such as `ABC`, never an Omnyo
  project id (`proj_...`). `omnyo tasks project list` shows both columns.
- `omnyo tasks status` reports the plugin's name and version. A task's workflow
  status is `omnyo tasks list --status <status>` and
  `omnyo tasks update ABC-12 --status <status>`.
- Repeatable options (`--label`, `--status`, `--priority`, `--add-label`,
  `--remove-label`) accept a repeated flag or one comma-separated list.
- Unknown options and stray arguments are errors, never ignored, and every
  missing required value is reported in one error. A failing command run with
  `--json` prints `{"ok":false,"error":{"code","message","hint"?}}` on stdout.

## Invariants

- Valid task statuses are `backlog`, `todo`, `in_progress`, `in_review`,
  `done`, and `canceled`.
- Use `in_review` when implementation is complete but still needs human or
  agent review. Use `done` only when the task's completion criteria are met.
- Write one comment per meaningful milestone. Combine related facts into a
  useful update; never spam progress pings, command-by-command narration, or
  repeated status messages.
- Comments should say what changed or was learned, what validation ran, and any
  remaining risk or blocker.
- Prefer stable task keys such as `ABC-12` for task commands. Use `--json` for
  machine-readable output and human output for quick inspection.

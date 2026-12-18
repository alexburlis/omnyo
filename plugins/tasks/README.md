# Tasks

The Tasks plugin opens **Work**, where the team can see running chats, pull
requests, recent merges, and releases on a board or a list. Use **Me** for your
items and **Everyone** for the whole team's work. The sidebar offers **Active
work**, **Needs my review** for GitHub review requests, **Backlog**, and **All
items**, which shows every stage with no time limit. **Manage** leads to the
tracker with projects, folders, priorities, labels, milestones, subtasks,
comments, and attachments.

## Availability

New Omnyo installations enable Tasks by default. You can turn it off under
**Plugins** during onboarding or in **Settings → Plugins**. Tasks adds the Work
panel, the owner-only `omnyo tasks` command, and a skill for agents working on
tracked items.

## Credits

Omnyo maintains Tasks, which is based on the original Tasks plugin from
[BB](https://github.com/get-bb/bb). The original copyright and MIT license
are included in [LICENSE](./LICENSE).

## How Work tracks progress

| Stage            | Evidence                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Backlog or To do | The task's stored status before active work.                                                                                     |
| In progress      | A running linked chat, a linked branch, or a draft pull request.                                                                 |
| In review        | An open pull request that is ready for review.                                                                                   |
| Merged           | A merged pull request or a task marked done. The board shows the last seven days unless you widen it.                            |
| Live             | A successful deployment after the merge that includes the merge commit. The board shows the last seven days unless you widen it. |

Changing status by hand takes precedence over evidence. Choose **Follow
evidence** in the Work detail to resume automatic status updates.

Work reads pull requests, checks, review requests, and deployments using `gh`
on the machine running the Omnyo server. Install GitHub CLI there and sign in
with `gh auth login`. The owner can approve repositories for Work and connect
a GitHub repository and environment as each project's deploy source. A project
without a deploy source stops at Merged. Work shows when a repository is
awaiting approval, GitHub CLI is missing or signed out, a status check is
unavailable, or a merge is waiting for a release. **Needs my review** matches
requests using your GitHub username when Omnyo knows it.

## Display

**Display** saves its settings for each view on this device. It chooses which
stages appear, groups items by milestone, project, or owner, sets the order and
density, and sets how far back Merged and Live reach: 7 days, 30 days, or all
time. At least one stage always stays on. A menu at the end of the stage rail
lists hidden stages so you can show one again. **Reset to defaults** restores
the view's own settings.

Whatever the order, items that wait on a person come first: review requests,
then failing checks, then repositories the owner has to connect. The board
shows work in hand as cards and finished work as plain lines. Point at a card
to see its owner, or at a finished item to see its key and age.

Filters, the layout, and the open item live in the page address, so a link or
the browser's Back button returns to the same board. Work also restores where
you had scrolled when you come back to a view.

## Team access

Team members can read Work items, comments, attachments, and linked chat titles.
They can create and update items, change owners, comment, link pull requests,
download attachments, and open their own linked chats. Deleting an item or
removing an attachment requires workspace ownership or authorship of that item
or attachment. Only the workspace owner can upload attachments, manage projects
and presets, delegate from Work, notify agents from comments, approve
repositories, and configure deploy sources.

## Quick start

As the workspace owner, run the `omnyo tasks` CLI on the Omnyo server machine
to create a tracker project and link it to the Omnyo project where delegated
agents will run.

```sh
omnyo tasks project create \
  --name "Product" \
  --prefix PROD \
  --link-omnyo-project proj_your_omnyo_project

omnyo tasks create \
  --project PROD \
  --title "Ship task delegation" \
  --description "Implement the flow and run focused validation." \
  --priority high

omnyo tasks list --project PROD
omnyo tasks show PROD-1
omnyo tasks preset list
omnyo tasks delegate PROD-1 --preset "GPT-5.6 · high"
```

When the CLI runs inside a linked Omnyo project, `create` and `list` infer the
tracker project, so `--project` can be omitted. Task keys are case-insensitive
at the CLI boundary. You can also delegate from a task's **Delegate** menu,
choose or create presets under **Manage → Presets**, and type `@` in the Omnyo
composer to send a task mention to an agent. Agents in members' chats link their
work through `work_link_chat`.

The owner's comment composer shows a **Notify last responding agent** switch.
When the task has an agent reply, leave it on to send the new comment to the thread that
authored the latest reply, resuming that thread when it is idle. Turn it off to
keep the comment in Tasks only. If no agent has replied, the disabled control
says so explicitly. Agents and scripts can use the same behavior with
`omnyo tasks comment PROD-1 --body "New context" --notify`.
The app and Tasks RPC return the saved comment before notification delivery,
with `notifiedCount` initially 0. Comment change events publish immediately and
again when delivery finishes. The CLI waits for delivery, so `--notify --json`
includes the final `notifiedCount`. Failed delivery leaves that count at 0.
When run from a thread, the CLI preserves that agent thread and any explicit
`--author`; notification still targets the prior latest responder rather than
the newly recorded agent comment itself.

## CLI reference

Run `omnyo tasks --help` or `omnyo tasks <command> --help` for exact options; help
works at every level, lists each option's accepted values and limits, and exits 0. Unknown commands and options are rejected with the nearest real name, every
missing required value is reported in one error, and a failing invocation that
carries `--json` prints `{ "ok": false, "error": { "code", "message", "hint"? } }`
on stdout while stderr keeps the readable text. Add `--json` to commands when
another command or agent will consume the output.

`--project` takes a tracker project prefix or id such as `PROD`, never an Omnyo
project id (`proj_...`); `omnyo tasks project list` shows both columns. Repeatable
options (`--label`, `--status`, `--priority`, `--add-label`, `--remove-label`)
also accept one comma-separated list. File paths (`--file`, `--attach`,
`--out`, `--description-file`, `--body-file`) resolve on the invoking machine:
inside an agent thread that is the thread's machine, otherwise the server's
machine; pass `--machine <id-or-name>` to target another enrolled machine.

| Command                                                       | Purpose                                                                                                                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `omnyo tasks status`                                          | Show the installed Tasks plugin name and version. Task workflow status lives on `omnyo tasks list --status` and `omnyo tasks update --status`.               |
| `omnyo tasks project create\|list\|show\|update`              | Manage tracker projects, folders, colors, prefixes, and Omnyo project links.                                                                                 |
| `omnyo tasks folder create\|list\|update\|delete`             | Organize tracker projects into nested folders. Deleting a folder moves its projects and subfolders to the top level; no tasks are deleted.                   |
| `omnyo tasks create`                                          | Create a task with description, priority, labels, due date, milestone (`--milestone`), optional parent, and file attachments (repeatable `--attach <path>`). |
| `omnyo tasks list`                                            | Page/filter tasks by project, status, priority, label, active agents, or search text; supports `--sort`, `--limit`, and `--cursor`.                          |
| `omnyo tasks show <key-or-id>`                                | Show the complete task record, including comments, attachments, subtasks, and attached threads.                                                              |
| `omnyo tasks update <key-or-id>`                              | Update status, priority, title, description, due date, labels, or milestone (`--milestone <name-or-id>`; `--milestone none` clears it).                      |
| `omnyo tasks move <key-or-id>`                                | Move a task and its sub-tasks to `--project`. Moved tasks get new keys; old keys keep resolving, labels are matched by name, and milestones are cleared.     |
| `omnyo tasks comment <key-or-id>`                             | Add a Markdown comment from inline text or a file; optionally notify the latest responding task agent.                                                       |
| `omnyo tasks attachment add\|get\|list\|remove`               | Add, fetch, list, or remove attachments. Referenced attachments require `remove --remove-references`.                                                        |
| `omnyo tasks preset list\|create\|update\|delete`             | Manage reusable agent execution presets.                                                                                                                     |
| `omnyo tasks delegate <key>`                                  | Start and attach a new agent thread using a preset.                                                                                                          |
| `omnyo tasks attach <key-or-id>`                              | Attach the current Omnyo thread to a task when it was not delegated from Tasks.                                                                              |
| `omnyo tasks detach <key-or-id>`                              | Detach the current Omnyo thread (or `--thread <id>`) from a task, for example a dead predecessor after a respawn.                                            |
| `omnyo tasks threads <key>`                                   | List the Omnyo threads attached to a task: live threads first, newest first.                                                                                 |
| `omnyo tasks label create\|list\|delete`                      | Manage project-scoped labels.                                                                                                                                |
| `omnyo tasks milestone create\|list\|update\|reorder\|delete` | Manage project milestones: name, description, target date (`--target YYYY-MM-DD`), and manual order. Deleting a milestone keeps its tasks.                   |
| `omnyo tasks seed-demo --yes`                                 | Create sample folders, projects, labels, tasks, and comments for evaluation.                                                                                 |

Statuses are `backlog`, `todo`, `in_progress`, `in_review`, `done`, and
`canceled`. Priorities are `urgent`, `high`, `medium`, `low`, and `none`.

Task lists default to 100 rows and accept `--limit 1-500`. JSON output is
`{ tasks, nextCursor, limit }`; human output prints the continuation option
when another page exists. The cursor is opaque and tied to the filters, sort,
and current task-list revision. If tasks are added, removed, reordered, or
updated between requests—or label links/names, milestone assignments, names, or
deletions, active task threads, or project prefixes change—the old cursor is rejected. Restart from the first page rather
than traversing an inconsistent snapshot.

## Milestones

A milestone belongs to one tracker project and has a name, an optional plain-text
description, an optional target date, and a manual order. A task has at most one
milestone, and it must come from the task's own project. Deleting a milestone
clears it from its tasks; deleting a project deletes its milestones; moving a task
to another project clears its milestone. The workspace owner creates, edits,
reorders, and deletes milestones; any team member can set a task's milestone.

Work shows a milestone's progress as done items out of all items. An item is done
when its Work stage is Merged or Live. Canceled tasks are not counted.

In Work, expand a project in the sidebar to see its milestones with progress and
target date; an unfinished milestone past its date is highlighted. Choosing a
milestone opens its items in every stage. The owner adds a milestone with **+**
on the project row and edits or deletes one from its row menu. Set an item's
milestone from the Work detail, filter by milestone in **Filters**, or group the
board by milestone in **Display**. **New item** in a milestone's view starts in
that milestone.

## Agents, delegation, and presets

Linking a Tasks project to an Omnyo project enables delegation. Open a task, choose
**Delegate**, select a preset, and optionally add instructions. A preset
defines the provider, model, reasoning level, optional service tier, permission
mode, and reusable instructions. Presets are user-defined, so create the worker profiles your team
uses repeatedly before dispatching work.

Delegation creates a worker thread in the linked Omnyo project, attaches that
thread to the task, and advances a `backlog` or `todo` task to `in_progress`.
The worker receives the task description, subtasks, attachments, recent
comments, preset instructions, and a report-back contract. Its installed Tasks
skill tells it to inspect the task, leave substantive milestone comments,
attach artifacts, and move completed work to `in_review`.

If work begins outside the Delegate action, the agent can link its current chat
with `work_link_chat`. Call `work_unlink_chat` when the chat stops working on
the item. The server owner can also use `omnyo tasks attach KEY` and `omnyo tasks
detach KEY`. The task page and `omnyo tasks threads` list live threads before
completed or failed ones, newest first.

## Task mentions

As the workspace owner, type `@` in the Omnyo composer and select **Tasks** to
search by task key or title.
Sending the mention gives the agent the task's description, status, priority,
labels, subtasks, attachments, recent comments, attached threads, and Work tool
instructions. Tasks linked to the current Omnyo project rank first.

Inside a task description or comment, `@` also inserts a task pill. These
references are stored in Markdown as `[PROD-1](bbtask://PROD-1)`, so they remain
portable in task content.

Mentioning a task key such as `PROD-1` in an agent request also activates the
Tasks skill, which directs the worker to read and update the tracked task.

## Known limitations

- The **Auto** delegation preset is deferred; choose an explicit preset.
- List filters are local UI state and are not persisted in the URL.

## Fast follow

- Batch task-list enrichment for comments and attached-thread state.
- Add notifications and an inbox for task activity.
- Add a command palette entry for Tasks to cmd-K.

Open **Work** to track team items through chats, pull requests, merges, and releases. Use **Manage** for the full tracker.

## What you get

- Board and list views with Me, Everyone, Active work, Needs my review, Backlog, and All items, plus a detail view with activity, chats, pull requests, and deployments.
- **Display** settings saved per view: visible stages, grouping by milestone, project, or owner, order, density, and a 7-day, 30-day, or all-time window for Merged and Live.
- Milestones in the Work sidebar with progress and target dates. Choose one to see its items in every stage.
- Projects with key prefixes such as `PROD-1`, nested folders, labels, milestones, priorities, due dates, subtasks, and file attachments.
- Markdown comments with an owner-only **Notify last responding agent** switch. The comment goes to the worker thread and resumes it when idle.
- An owner-only **Delegate** menu that starts a worker thread from a preset. A preset sets the provider, model, reasoning level, permission mode, and instructions.
- Live thread cards on each task and a **Task** panel action inside a thread.

## How Work tracks progress

| Stage            | Evidence                                                              |
| ---------------- | --------------------------------------------------------------------- |
| Backlog or To do | Stored task status before active work.                                |
| In progress      | Running chat, linked branch, or draft pull request.                   |
| In review        | Open pull request ready for review.                                   |
| Merged           | Merged pull request or task marked done.                              |
| Live             | Successful deployment after the merge that includes the merge commit. |

Manual status takes precedence until you choose **Follow evidence**. Work reads
GitHub evidence through `gh` on the Omnyo server machine. The owner approves
repositories and chooses a GitHub repository and environment for each deploy
source. Work shows missing sources, repositories awaiting approval, missing or
signed-out GitHub CLI, unavailable status, and merges waiting for release.

## Team access

Team members can read items, comments, attachments, and linked chat titles.
They can update work, change owners, and open their own chats. The workspace
owner or the creator can delete items and remove attachments. Only the owner
can upload attachments, manage projects and presets, delegate, notify agents,
and configure GitHub evidence sources.

## Delegation

Link a tracker project to an Omnyo project. Delegation then creates a worker thread there, attaches it to the task, and moves the task to `in_progress`. The worker receives the description, subtasks, attachments, recent comments, and a report-back contract.

The owner can type `@` in the composer and choose **Tasks** to send a task as context. Agents see a `::task{key="PROD-1"}` card when they reference a task.

## Credits

Omnyo maintains Tasks, which is based on the original MIT-licensed Tasks plugin from [BB](https://github.com/get-bb/bb).

## For agents

The bundled `tasks` skill shows agents how to read an item and link their
current chat with `work_get_item`, `work_link_chat`, and `work_unlink_chat`.
The workspace owner can use `omnyo tasks` on the server machine to manage the
tracker. Add `--json` for machine-readable output.

Presets are user-defined. Create at least one before you delegate.

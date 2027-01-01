---
name: temporary-copy
description: "Use a temporary Git copy on another machine, sync commits back and run authorized steps on the original machine."
---

# Temporary copies

Check the chat's instructions for the original machine and copy location.
If the agent started in an empty workspace for a project folder outside Git,
choose local work or use the supplied `omnyo run --no-request-access` command.
Reuse a verified checkout or clone an authorized repository under the user's
projects folder. Preserve local changes and install ordinary dependencies as
needed. No files sync automatically in this mode. The Git copy commands below
only apply to a temporary Git repository.

Group related origin-only reads when possible. Keep searches, hashing,
analysis and compatible tests on the worker with verified inputs. Honor
explicit machine choices, device requirements and build queues.

Keep work in the temporary copy. Check Git status before editing. The copy
may include the user's staged, unstaged and untracked files. Preserve them.
Commit only your own changes. Omnyo sends commits back after each turn.

On a worker, use these commands only for the current chat. They use existing
command access to the original machine. If access is missing or revoked, keep
the local commit and report the gap. Automatic commit return still runs.

If project setup left dependencies missing, prepare and verify them within
your permissions. For a step that needs the original machine, verify that
the required tools or device are available there and that the step is
authorized. Stop and report the gap if either check fails.

```sh
omnyo temporary-copy run "$OMNYO_THREAD_ID" -- xcodebuild -version
```

`run` sends the chat's commits and uncommitted changes, runs the command in
a separate checkout on the original machine, prints the output and brings
back commits the command made. One quoted argument runs as a shell command.
Multiple arguments are quoted for you. The command inherits `OMNYO_THREAD_ID`.

For a job longer than about ten minutes, start it detached, follow it, then
bring back its commits:

```sh
omnyo temporary-copy run "$OMNYO_THREAD_ID" --detach -- <command>
omnyo terminal output <terminal-id>
omnyo temporary-copy pull "$OMNYO_THREAD_ID"
```

When a pull cannot fast-forward, preserve the commits at
`refs/omnyo/from-origin` and inspect the divergence before integrating.
Recover any uncommitted files left on the original machine before another
run or cleanup. Follow an existing terminal through a timeout or reconnect
instead of starting the command again.

Commits that build on history this copy lacks, for example after a step
merged or rebased onto newer `main`, cannot come back. The output names the
ref that keeps them on the original machine. Preserve it until the work is
safely integrated.

To copy commits back without running anything, use
`omnyo temporary-copy sync "$OMNYO_THREAD_ID" --json`. It names the original machine,
checkout and branch. When `branchUpdated` is false, the branch was rewritten or
is checked out there, and the work is under
`refs/omnyo/temporary-copy/<thread-id>/` in that checkout instead.

To move this chat back to its original machine once your changes are committed,
run:

```sh
omnyo temporary-copy return "$OMNYO_THREAD_ID" --continue "<next step>"
```

Omit `--continue` if no follow-up turn is needed. When a turn is active, Omnyo
schedules the return as soon as the turn finishes; end your turn right away.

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

The temporary copy is already isolated. Save its root with
`copy=$(git rev-parse --show-toplevel)` at startup. Check Git status and
preserve existing edits. Commit only your work on the copy’s task branch.
Keep any required linked worktree in the same Git repository. The copy has
no push remote. If the project needs a fresh remote base, use the return
command below before editing. Run authorized GitHub steps on the original
machine. Never request write access for a worker account to finish a push.

On a worker, use these commands only for the current chat. Manual `sync`,
`run` and `pull` need existing command access to the original machine.
Automatic copy-back and `return` have separate checks. If command access
is unavailable, keep the commit and follow the return steps below.

If project setup left dependencies missing, prepare and verify them within
your permissions. For a step that needs the original machine, verify that
the required tools or device are available there and that the step is
authorized. If the remaining authorized work needs the original machine,
use `return --continue` with that work and the verified commit details.
Report any missing permission that still prevents the task there.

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

## Verify committed work before returning

Capture the full task tip in the checkout where you committed, before
removing a worktree. Check it against the reviewed change.

```sh
tip=$(git rev-parse HEAD)
omnyo temporary-copy sync "$OMNYO_THREAD_ID" --expect-commit "$tip" --json
```

Check that `verifiedRef.sha` matches the task tip. Pass the SHA and
`verifiedRef.name` to the next turn. The original checkout stays untouched.
A branch update alone can refer to the unchanged base.

If the commit is in a separate local repository, preserve it. Verify the
same project, base and full outgoing history first. Only for the reviewed
task commits, fetch the exact tip into a new branch of the managed copy from
the task checkout and repeat the checked sync.

```sh
git -C "$copy" fetch --no-tags --no-write-fetch-head "$PWD" "$tip:refs/heads/handoff-$tip"
```

If command access is unavailable, automatic copy-back still covers branches
in the managed copy. Verify the task tip is on a branch there. Include the
SHA in the return prompt and verify it under
`refs/omnyo/temporary-copy/<thread-id>/` on the original machine before
continuing. Keep unconfirmed work and report any missing commit.

Return before editing if required, or after preserving your work. For a PR,
ask the next turn to verify the commit, check current main and finish the
authorized GitHub steps. Include any outstanding checks.

```sh
omnyo temporary-copy return "$OMNYO_THREAD_ID" --continue "<next step>"
```

Omit `--continue` if no follow-up turn is needed. When a turn is active, Omnyo
schedules the return as soon as the turn finishes; end your turn right away.

Run a new chat on another machine without changing either machine's existing checkout. Omnyo builds a temporary Git repository for the chat and sends its commits back to the original repository.

## Project folders outside Git

Outside Git, the agent starts in an empty directory on a trusted machine. It can reuse or clone a checkout, install dependencies, or run authorized commands on the original machine. Files stay in place. There is no copy-back. Cleanup keeps nonempty directories.

## What gets copied

With [per-machine overflow](../concurrency-limit/PLUGIN_OVERVIEW.md), Omnyo uses a fresh copy even when the destination already has the project. Legacy overflow uses this provider when the destination lacks the project.

The original machine sends the selected base commit. **Include local edits** also sends staged and unstaged changes, deletions and eligible untracked files from the original checkout. It preserves staged and working versions separately. Ignored untracked files stay behind. The option applies to every destination selected for that origin.

Automatic copies stop if local edits belong to a different base, if edits change during capture or if Omnyo detects unsafe content such as a nested repository or a possible credential in local changes. Keep secrets out of the repository and trust each destination with the full project.

Omnyo relays checked chunks, verifies the copy and runs the project's setup script when available. Without one, the agent prepares missing dependencies within its permissions.

## Retrying a failed copy

Once capture finishes, the selected commit and any included edits are frozen. Continue reuses that snapshot for the same project, machines and copy settings. Later changes on the original machine stay there. Before resuming, Omnyo verifies the source pack and compares the destination's partial file with the same bytes on the source. A mismatch restarts the transfer from byte zero.

The retry window ends 24 hours after capture. Retrying never extends it. Omnyo requests cleanup on success, cancellation, archive or deletion. A machine that runs out of space can drop its oldest inactive retry first. Offline machines clean up stale files on subsequent copy operations.

To include newer changes, or if the snapshot expired, the owner can run `omnyo temporary-copy refresh <thread-id>` from the coordinator CLI for the paused chat, then choose **Continue**. This discards the old retry data and leaves the original checkout untouched.

## Getting work back

Omnyo sends commits back after each turn and on demand with `omnyo temporary-copy sync <thread-id>`. Copy-back leaves the original working trees alone. If a branch was rewritten, is checked out or is being rebased, Git refs under `refs/omnyo/temporary-copy/<thread-id>/` hold the work instead.

Archiving deletes the copy only after the original machine confirms every ref. If that machine is offline, or the copy contains a nested repository it cannot preserve, Omnyo keeps the copy and retries. If you see Needs recovery, resolve the issue before retrying with `omnyo environment cleanup`.

## Steps on the original machine

On a worker, `run`, `pull` and `sync` require the active owner chat’s Git copy and existing command access to its original machine. A saved rule for this chat is enough. Each `run` starts one command with the original account’s OS permissions. Check the tools and device first.

Omnyo prepares a separate checkout on that machine with the chat's current commits and edits. The command's commits come back to the copy. Recover any uncommitted changes left in that checkout before running another step or cleaning up. If a step is still running or reconnecting, follow its existing terminal and use `pull` when it finishes.

Commits a step made that cannot come back stay in the original repository at `refs/omnyo/temporary-copy/<thread-id>/origin-HEAD`, unless another ref already holds them. This covers commits that build on history the shallow copy lacks, such as a merge or rebase onto newer `main`, and commits nobody pulled before the next run or archive.

The preserved refs stay in the original repository. Remove a chat's refs once its work is merged with `git for-each-ref --format='delete %(refname)' refs/omnyo/temporary-copy/<thread-id>/ | git update-ref --stdin`.

## For agents and scripts

- `omnyo temporary-copy run <thread-id> -- <command>` runs a command on the original machine and prints its output. Add `--detach` before `--` for long jobs.
- `omnyo temporary-copy pull <thread-id>` brings back commits a detached run made.
- `omnyo temporary-copy sync <thread-id>` copies the commits back without running anything.

The copy has no push remote. Use the original machine for authorized pushes and deliveries.

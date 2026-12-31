Run a new chat on another machine without changing either machine's checkout. Omnyo creates a temporary Git repo and sends commits back to the origin repo.

## Project folders outside Git

Outside Git, the agent starts in an empty directory on a trusted machine, where it can reuse or clone a checkout, install dependencies, or run authorized commands on the origin. Files stay put with no copy-back; cleanup keeps nonempty directories.

## What gets copied

With [per-machine overflow](../concurrency-limit/PLUGIN_OVERVIEW.md), Omnyo makes a fresh copy even if the destination already has the project. Legacy overflow uses this provider when the destination lacks it.

The origin sends the base commit. **Include local edits** adds staged/unstaged changes, deletions, and eligible untracked files (keeping staged and working versions separate, skipping ignored files) for every destination.

Automatic copies stop if local edits target another base, change during capture, or contain unsafe content (nested repo or possible credential). Keep secrets out of the repo; trust each destination with the full project.

With locality on, a worker that has the exact commit can build its own isolated copy from Git objects. Otherwise Omnyo relays checked chunks. It verifies the copy and runs any setup script. Without one, the agent prepares missing dependencies within its permissions.

## Retrying a failed copy

After capture, the base commit and included edits are frozen. **Continue** reuses that snapshot for the same project, machines, and settings; later origin edits stay behind. Before resuming, Omnyo checks the source pack and compares partial destination bytes against the source, restarting from byte zero on mismatch.

The retry window ends 24 hours after capture (never extended). Cleanup runs on success, cancel, archive, or deletion; low-space machines drop their oldest inactive retry first, and offline machines prune stale files on the next copy.

To include newer changes or replace an expired snapshot, run `omnyo temporary-copy refresh <thread-id>` on the coordinator CLI for the paused chat, then choose **Continue**. This drops old retry data without touching the origin checkout.

## Getting work back

Omnyo copies commits back after each turn and via `omnyo temporary-copy sync <thread-id>`, leaving origin working trees untouched. If a branch was rewritten, checked out, or rebasing, refs under `refs/omnyo/temporary-copy/<thread-id>/` hold the work.

Archiving deletes the copy only after the origin confirms every ref. If offline or containing an unpreservable nested repo, Omnyo keeps the copy and retries. If you see Needs recovery, resolve it before running `omnyo environment cleanup`.

## Steps on the original machine

On a worker, `run`, `pull`, and `sync` require the active owner chat’s Git copy and command access to the origin (a saved rule suffices). Each `run` executes one command under the origin account’s OS permissions.

Omnyo creates a separate origin checkout with the chat's commits and edits, then copies command commits back. Recover uncommitted changes before another step or cleanup. If a step is running or reconnecting, follow its terminal and run `pull` when done.

Commits that cannot return (e.g., merges/rebases onto history the shallow copy lacks, or unpulled commits) stay at `refs/omnyo/temporary-copy/<thread-id>/origin-HEAD` unless another ref holds them. Once merged, delete chat refs with `git for-each-ref --format='delete %(refname)' refs/omnyo/temporary-copy/<thread-id>/ | git update-ref --stdin`.

## For agents and scripts

- `omnyo temporary-copy run <thread-id> -- <command>` runs on the origin (`--detach` before `--` for long jobs).
- `omnyo temporary-copy pull <thread-id>` fetches commits from a detached run.
- `omnyo temporary-copy sync <thread-id>` copies commits back without running anything.

The copy has no push remote. Use the original machine for authorized pushes and deliveries.

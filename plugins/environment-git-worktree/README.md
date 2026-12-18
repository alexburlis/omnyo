# Worktree

Creates an isolated Git worktree from the project checkout on an enrolled machine. The plugin supplies base-branch inputs, runs workspace setup, and removes owned worktrees after core retires them. Project sub-threads receive fresh worktrees by default.

Bundled and installed automatically. Select it through the environment picker or `omnyo thread spawn --environment-provider git-worktree`. Use `omnyo environment providers --json` for its inputs and availability.

For an edit that should start from a freshly fetched remote branch, select
**Worktree** and enter `origin/main` as the base, or run:

```bash
omnyo thread spawn --project <project-id> --machine <machine> \
  --new-environment worktree --base-branch origin/main \
  --title "Update editor" --prompt "<edit request>"
```

Omnyo creates a branch named from the title and chat ID. The first turn starts
in that worktree after setup succeeds. An explicit remote fetch or setup
failure stops the launch. If a local branch also has the name `origin/main`,
use `refs/heads/origin/main` to select the local branch.

Cancelled setup can leave a checkout while another Git operation holds the
metadata lock. Omnyo records the new checkout's identity separately from setup
completion so cleanup can retry. A changed checkout or an active process
prevents automatic removal.

New branches start at the selected base without an upstream. Publish with `git push -u origin HEAD` to track the task's remote branch. Existing branches keep their upstream configuration.

The Plugin Guide documents the experimental environment-provider contract. Core owns durable launches, retries, cancellation, retirement, and teardown; this plugin owns resource creation and removal.

Removal refuses worktrees with worktree-local refs under `refs/worktree/`,
`refs/bisect/`, or `refs/rewritten/`, or unfinished merge, cherry-pick, revert,
rebase, bisect, or sequencer state, even when Git status is clean. Preserve or
delete those refs, or finish or abort the operation, before retrying retirement.
These checks share Omnyo's checkout and worktree metadata locks; they do not
block unrelated external Git writers.

Existing-worktree inputs (`{"kind":"existing","path":"/absolute/worktree"}`)
reuse the project's recorded environment on the selected machine before running
provider creation. Its ownership and cleanup behavior stay intact. When the path
has no environment, the plugin validates it against Git and adopts it without
taking ownership; retiring that environment leaves the worktree on disk.

Default and named bases share one comparison: use the remote when local is
equal or behind, and preserve local commits when ahead, diverged or unknown.
Remote-only branches are usable too. Explicit remote names and fully qualified
refs are honored exactly. Selected remote bases are fetched before creation.
When the plugin chose `origin/<name>` itself and that fetch fails for any
reason other than cancellation, it creates the worktree from the last fetched
`origin/<name>` and reports the failure and the commit it used in the
provisioning progress. That ref already contains every local commit, because
it is only chosen when local is equal or behind. An explicit `origin/<name>`
still fails, and `refs/remotes/origin/<name>` uses the last fetched ref without
fetching. The resolved base is returned and stored with the environment; this
does not refresh existing worktrees before later agent turns.

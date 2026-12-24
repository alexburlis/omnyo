# GitHub

This standalone fork of the [upstream GitHub plugin](UPSTREAM.md) finds root checkouts, nested repositories and linked worktrees in Omnyo project sources.

- **Personal access** uses GitHub CLI on the server’s primary machine. The cache includes issues and pull requests the signed-in user opened, plus bot pull requests in repositories where that user has write access.
- **Workspace GitHub App access** includes all authors in authorized repositories. The App identity cannot tell which reviews a person owes. Omnyo does not switch accounts to recover from a denied read.

## Browse the cache

The panel opens on the newest open issues and pull requests unless you saved another selection. Switch between All, Pull requests and Issues, then use Open or Closed to browse the recent cache. Closed includes merged pull requests. Choose Newest or Oldest to reverse the order. The repository rail and the project scope narrow the list. With one tracked repository in scope, New pull request opens its comparison page on GitHub.

Search by title, `#number`, `repo:`, `author:`, `label:`, `assignee:` or `no:`. Try `is:pr state:open` or `is:issue is:closed`. Every specified label must match. Save this view remembers the query, type, view and repository selection in this browser.

Launchpad groups open work by next action. Use the left and right arrow keys to collapse and expand groups. In Ready to merge, Merge all opens a confirmation that checks each pull request on GitHub. You can deselect items before merging and stop between merges. Each merge uses the checked commit.

Select a row to inspect its details beside the list. On narrow screens, Back returns to the list. Use `j` and `k` or the arrow keys to move, Enter to inspect, `o` to open GitHub, `/` to search, Escape to close and `?` for shortcuts.

The navigation badge shows personal review requests when available and nonzero. Otherwise it shows the combined cached open count across included repositories. Panel filters do not affect it. A dashed badge indicates potentially stale counts.

## Sync health

Repository failures retain the previous rows. Access failures pause just the affected repositories. Refresh retries them immediately. If GitHub denies an optional pull request field, the App retries the list once without the extra fields and reports missing checks and review details. Rate limiting or consecutive GitHub App service failures stop further batches. Expand sync details for affected repositories, local retry times and offline machines. The refresh result counts only repositories that supplied fresh rows, including successful empty lists.

## Use

- `omnyo workspace-github repos --json` lists discovered repositories.
- `omnyo workspace-github sync --json` refreshes from GitHub.
- `omnyo workspace-github issues [owner/repo] --json` and `prs` list cached open items.
- `omnyo plugin rpc call workspace-github status --json` reports authentication, repositories, sync time, warnings and offline-machine notices. The `listItems` RPC and `prs --json` include `pullReview` and `pullMerge` when GitHub supplies those states for an open pull request. The panel calls `listItems` with `includeBody: false` to skip descriptions. The RPC includes descriptions by default.
- Configure explicit additional repositories through `omnyo plugin config workspace-github set extraRepos owner/repo`.
- In Settings → Plugins → GitHub, **Excluded repositories** lists the current project and extra repositories. Search by repo or project, filter All / Included / Excluded, and click a repository switch to include or exclude it immediately. Excluded repos remain available to turn back on. Refresh updates the list from current project sources without syncing GitHub. Exclusions override discovery and Extra repositories, match without case sensitivity, and recognize known renamed origins. Including a repo restores cached rows immediately. Saved exclusions from the old text setting migrate automatically.
- `printf '%s' '{}' | omnyo plugin rpc call workspace-github repositorySettings --input-file /dev/stdin --json` lists repository inclusion settings. Toggle through `printf '%s' '{"repo":"owner/repo","excluded":true}' | omnyo plugin rpc call workspace-github setRepoExcluded --input-file /dev/stdin --json` (`false` includes it).

Repository discovery scans at most three folder levels below each project source; it stops at Git checkouts and skips directory symlinks, dependencies and build outputs. A folder whose `.git` file points to a removed worktree is skipped, and a folder that cannot be read is reported without stopping the rest of the scan. When a machine is offline, the panel keeps the repositories it last found there and shows a notice with that date; an offline machine never scanned before shows a warning. Linked worktrees are deduplicated by origin; account-rename aliases use the canonical repository name returned by GitHub. Discovery refreshes on the settings Refresh button, Extra repositories changes, and every GitHub sync. Background sync runs every 15 minutes and fetches up to 100 open and 50 closed issues, and the 50 newest open and 30 newest closed/merged PRs per repo before the pull request filter. Counts describe that bounded recent cache, not all-time GitHub totals. The same GraphQL request also caches head and base branches, additions, deletions and changed files, the latest commit's check rollup, reviewers and review requests, comment counts, label colors, issues a pull request closes, and created, closed and merged times. Rows cached under a repository name that GitHub now reports as renamed move to the new name, or are dropped when the new name is already tracked. About four seconds after a sync, pull requests whose mergeability GitHub had not computed yet are checked again.

Pull-request details use a bounded in-memory cache. Reopening within 30 seconds
reuses the fresh model; older details remain visible while revalidating. Changes
and explicit refreshes invalidate the model immediately. Failed revalidation
shows an error beside the last known details. Header and panel status reads share
in-flight work, and repository syncs overlap at most two reads under the existing
VCS scheduler.

## Develop

`pnpm install --frozen-lockfile`, then `pnpm verify`. Commit the change, then install it on the coordinator with `pnpm package:runtime && pnpm install:runtime -- --machine <host-id>`. Do not install this checkout directly: the plugin would then run live from the working tree. Disable the official `github` plugin only after verifying this plugin. See UPSTREAM.md and LICENSE for fork provenance.

## Close and merge

Issue details and pull request details show Close or Reopen when the signed-in GitHub account has permission. Close, Reopen and Merge all confirm in the same kind of dialog, which checks GitHub permission first and stays on the current view. The merge dialog repeats the pull request's merge status, checks, review state, size and branches, and offers the repository's enabled merge methods. Read-only repositories explain why these actions are unavailable. GitHub reviews, checks, conflicts, and branch rules still apply; Omnyo does not request an administrator override, enable auto-merge, enqueue a merge, or delete a branch.

The same actions are available through the plugin RPC SDK and `omnyo plugin rpc call workspace-github METHOD --input-file FILE --json`:

| Method          | JSON input                                                                                |
| --------------- | ----------------------------------------------------------------------------------------- |
| `itemActions`   | `{"kind":"pr","repo":"owner/repo","number":7}` (`kind` can also be `issue`)               |
| `setIssueState` | `{"repo":"owner/repo","number":7,"state":"closed"}`                                       |
| `setPullState`  | `{"repo":"owner/repo","number":7,"state":"closed"}`                                       |
| `mergePull`     | `{"repo":"owner/repo","number":7,"method":"squash","headOid":"FULL_REVIEWED_COMMIT_SHA"}` |

Use `state: "open"` to reopen. Read `itemActions` before merging; use its `headOid` and an enabled `mergeMethods` value (`squash`, `merge`, or `rebase`). The server checks permissions and merge requirements again, and GitHub atomically rejects a changed head commit. A false or failed merge response never marks the cache as merged. These write methods require the user's action; providing a JSON file does not authorize an agent to close or merge an item.

## Review a pull request

Press `?` or choose Keyboard shortcuts in the review header to see shortcuts grouped by view. Press Space on a pull request to toggle its preview. Enter opens the conversation and `d` opens changed files. You can also choose Open full review in the preview. Escape returns to the preview, then the list. Keys 1 through 4 switch between Conversation, Files changed, Commits and Checks.

In Files changed, use `[` and `]` to step through files, `n` and `N` to jump between open threads, `/` to filter by path, code or comment, `s` for split or unified diffs, `w` to wrap and `x` to fold a file. Viewed marks last for the current review session and revision. Since my last review filters the current PR files to paths that changed since your last submitted review. Diverged or incomplete comparisons are reported. Commit and review metadata each cover the latest 100 entries. Historical comments stay separate from current lines.

Discussions appear below their complete diff hunk with the side and line number. Hide draft frees up space to inspect changes. Reload preserves the draft. After a revision change, confirm the new revision or choose a new line in Files changed. If sending failed, check GitHub for a duplicate before retrying.

Personal accounts can post a line comment, reply, submit a review, change draft status and request or remove an individual reviewer. To remove a reviewer, choose their Remove button and confirm the named action. Typing a login never selects removal. Check the account, pull request and commit before sending. Each write requires a user action. A changed head or base requires a reload. The GitHub App has read-only access to these review features.

Explain hunk, Address with agent and Fix with agent start linked chats for the selected revision. The first asks for an explanation. The other two request local fixes and verification. None authorizes publication.

Pausing over a row or focusing it for 180 ms can preload one PR at a time. The browser reuses complete file lists across detail refreshes while the head and base commits match.

# Storage & retention

A bundled, default-enabled plugin. If disabled, enable `omnyo--storage-retention`. Open Storage & retention in the sidebar.
Automatic archiving and deletion are off by default. Existing policies still apply.
If you enable deletion, the countdown starts when you archive a chat. Restoring
the chat cancels the countdown. Archiving it again starts a new one.
Pinned and shelved chats are excluded
from automatic archiving and deletion. Run the saved policy immediately with
`omnyo storage retention --run --yes`. The plugin owns policy, previews,
hourly scheduling, run summaries, UI, and CLI commands. It uses public SDK thread
rows to reconstruct archive/delete relationships and ordinary lifecycle actions.
The plugin also owns disk measurement in its host worker, scan caching in its own
SQLite database, report assembly, orphan classification, and file deletion.
Core supplies ordinary thread lifecycle actions, machine storage paths, and
environment cleanup retry. The existing core idle orphan sweep is unchanged.
Disabling the plugin stops scheduled expiry. Manual deletion still works.

Both manual deletion and expiry request cleanup immediately. The host stops the
runtime and checks retention receipts before removing chat storage. It can remove
a Codex session through the CLI or a Claude SDK transcript and its companion files
from the bound profile. That requires an exclusive identity on this host and
matching native history. Omnyo keeps imported originals, shared sessions, mixed
CLI histories and Antigravity conversations. A conversation ID alone cannot
establish exclusive use. An archived paginated Codex session can have no
transcript file. In that case the host also verifies the native owner, archive
location, unpinned state and unchanged revision, and checks for conflicting
history before calling Codex. The host checks both files and SQLite after deletion.

If the host is offline or native cleanup fails after storage removal, Omnyo
can drain deleted chat content in batches. It retains the identities and
deletion record for retries until the host acknowledges cleanup.

The Mac adapter skips the old mixed cold-cache stage because it included
archived chats and provider history. An administrator can adopt an adapter
that supports the separate `developer-cache` stage by adding the exact line
`# omnyo:developer-cache-v1` to its policy before preview and adoption.
Check that the stage appears in the preview. The helper must restrict this
stage to rebuildable developer caches. Existing receipts remain readable.

By default Omnyo starts new work when at least 3% of the disk is available.
See [disk space](#prevent-new-work-from-exhausting-disk-space) for details.

Managed scratch records the volume UUID and directory inode on macOS, so a device
number change after remount does not change its identity. Existing records without
a volume UUID retain their strict device/inode check. If those records are held
after a remount, run `omnyo storage managed namespace-preview --machine HOST_ID`,
then `omnyo storage managed namespace-reanchor --machine HOST_ID --preview-digest DIGEST --yes`.
The explicit repair requires unchanged directory inodes, the original marker,
idle owners and consumers, and a complete unchanged tree. It preserves payloads
and revokes previous cleanup permission and snapshots. In-flight or quarantined
allocations cannot be reanchored. A changed preview must be inspected again.

## Reading a machine scan

Use **Rescan with developer caches** on one machine or run
`omnyo storage usage --machine HOST_ID --rescan --caches`. Read the result
with `omnyo storage usage --machine HOST_ID` after the scan finishes. Regular
scans skip these caches. The optional scan measures default npm, pnpm and
Gradle cache locations and, on macOS, React Native and Xcode compiler caches.
Custom locations may be missing. Each reader has a four-second deadline and
a 100,000-entry limit. An incomplete result shows an error. Cache sizes
describe allocated space and never authorize cleanup. Shared blocks, links
and live consumers can reduce what you could recover.

Each successful scan updates a small history in the machine's existing scan
record. The next scan drops samples older than eight days. The report compares
the last scan with its predecessor and with readings taken 24–30 hours and
7 days to 7 days 6 hours earlier, when available. It shows the actual dates,
changes in available disk space, growth in project thread files and increases
in caches measured both times. It does not attribute unrelated disk writes
to a project. A change to the storage root or total volume size starts a new
history. No new timer runs. The report warns below the machine’s percentage
threshold (3% by default). The first scan with the new measure starts a new
comparison so reclaimable space never appears as a sudden cleanup.

For background cleanup of archived thread files and large files, compare
the bytes cleared with the observed change in available space. Concurrent
writes, delayed removal and snapshots can make these differ. A failed
capacity reading leaves the change unknown. Managed cleanup groups holds
by reason. A recorded snapshot can outlive its payload.

## Housekeeping

The Housekeeping section shows durable maintenance runs and their per-stage
results. Preview inspects eligible work. Run housekeeping starts the same
background runner used by scheduled maintenance. An uncertain destructive stage
keeps its original receipt and any actual reservation. Later runs skip that stage
and can continue independent work. Read-only failures remain visible without
reserving cleanup bytes. Missing measurement stays unknown rather than becoming zero.

Core host and provider workers record ownership for newly created private
temporary directories. Actual worker exit owns normal closeout. Provider input
closing only begins draining and does not release temporary files. Maintenance
recovers only marked allocations with a proven stopped generation and complete
native activity checks. Existing unmarked temporary directories are not adopted.
Windows crash recovery remains held. A process-private recovery stage that fails
or stops before its receipt is held without replay: its allocation journals keep
any interrupted removal held, the run ends held, and local policy stages still
run in the same run and later runs. This process-private class is separate
from thread-owned ManagedScratch and does not change its seven-day floor or
review and expiry settings.

Use `omnyo storage housekeeping health` to check the last finished cleanup
on each machine. The summary shows reported removals, the time of the last
reported removal and how many consecutive runs left a stage blocked or
deferred. Previews leave these counts unchanged. A partial total means some
stages could not report bytes. The managed scratch summary excludes missing
paths from held bytes. The remaining sizes come from recorded snapshots
and can differ from the space you could recover.

Use `omnyo storage housekeeping status`, `preview --machine HOST_ID`, or
`run --machine HOST_ID --yes`. Runs report current ownership, reservations,
completed stages and holds. `--max-items` and `--max-bytes` bound tracked
temporary/plugin entries and cold-file cleanup. Registered native utilities
retain their approved policy limits. `--budget-seconds` sets a soft admission
window of up to 900 seconds. The host continues working after the request returns.

Temp recovery, the registered local policy (when present), and plugin-cache
cleanup each receive a share of the item, byte, and time budgets. Later stages
can use capacity earlier stages leave unused. When a receipt leaves a count
unknown, housekeeping charges the stage's full allowance for that count.
Indivisible units rotate between runs on each host. Preview and apply maintain
separate turns. With a local policy registered, temp recovery and cache
admission each reserve up to 60 seconds so longer native jobs can still start.
Native utilities keep their own policy limits. Managed scratch reconciles after
cache admission under its own policy and deadline.

An optional local Mac policy can reuse the existing safe-mac-cleanup helpers.
It is not configured on a fresh installation. First run
`adapter-preview --machine HOST_ID --source-directory DIRECTORY --python PYTHON --policy POLICY`.
Inspect its exact source/runtime/policy bindings, then use
`adapter-adopt --machine HOST_ID --revision REVISION --preview-digest DIGEST --yes`.
Adoption preserves the policy's existing roots, disabled classes, ledgers and
transactions. Changed source or policy hashes hold apply until explicit renewed
adoption. Removing a registration uses `adapter-remove` with the same exact
preview confirmation and does not delete its source or native recovery state.
Native agent tools cannot register policies or change housekeeping settings.

All controls use the typed `housekeepingRpc` contract. The owning CLI, panel and
schedule call the same service. Bounded plugin-cache cleanup requires a matching
core capability in its dry-run response; older coordinators show a held stage
until their offered runtime update is installed.

The machine page offers Clear archived files for whole storage folders, including
small files, from archived, stopped, unpinned threads in the scan. Bulk clearing
keeps conversations and uploaded attachments and requires confirmation. A folder holding an
environment's workspace is cleared only once no unarchived or running thread
uses that environment and nothing holds it; the environment is deleted first. The
matching CLI command is `omnyo storage clear-archived-files --machine HOST_ID --yes`.

The Clean up section offers Remove instances for `~/.omnyo-dev` entries whose
source checkout no longer exists. The host re-verifies each checkout is missing,
stops processes whose working directory is inside it, then removes the entry. The
matching CLI command is `omnyo storage remove-dev-instances --machine HOST_ID --yes`.
Every development row's trash button removes that single entry immediately
(`--instance NAME`), like the thread rows' trash button clears a thread's files.
If the instance's dev server is running (fresh daemon lock), the row asks
"Stop and remove?" first; confirming stops that instance's launcher and
removes it. The CLI's `--yes` covers that confirmation.

## Prevent new work from exhausting disk space

Omnyo checks the volume where the work will run. New work can start with
**at least 3% available**. On macOS this includes space the system can reclaim
for user-requested work. Elsewhere Omnyo counts blocks available to the user.
The build queue, managed scratch, workspace creation and storage report use
the same measure. Mac capacity waits use it with the requested percentage.

To change the default, set `minimumFreePercent` to a whole number from 1 to 99
in `~/.omnyo/storage-guard.json`. An empty object selects 3%. If the home
and `OMNYO_DATA_DIR` files both set a percentage, the higher one applies.
Omnyo reads the settings at admission. A malformed guard stops new work.

The percentage applies to current available space. Old machine byte limits
and estimates do not raise it. Explicit scratch budgets and reserves, VM
staging space and the macOS memory check still apply. The guard never frees
space or stops running jobs.

### Existing byte policies

Hosts with only `storage-admission.json` or `storage-pressure.json` keep
their existing byte policy. Set `storage-guard.json` to `{}` to switch to
the percentage rule. A positive `reserveBytes` in the guard explicitly adds
reservations for concurrent jobs and requires `storage-pressure.json`.
Omit it for the percentage rule alone.

In byte mode, `storage-admission.json` sets `minimumFreeBytes` and
`buildExpectedBytes` for the local data volume. Both are positive whole
numbers. Custom builds use `--build` before the queue separator.

The optional per-user file `~/.omnyo/storage-pressure.json` enables reservations
for new managed scratch and jobs that use the Omnyo build queue. It applies to
processes that share a home directory. Enable it before starting jobs. Work
already running when you enable it has no reservation.

This example keeps 50 GB free on each affected device, estimates 10 GB of
writes per queue job, and budgets another 12 GB for each VM installation.

```json
{
  "minimumFreeBytes": 50000000000,
  "buildExpectedBytes": 10000000000,
  "vmInstallationBytes": 12000000000,
  "swapHeadroomBytes": 4000000000
}
```

All four fields are required. Use positive whole bytes. Set `swapHeadroomBytes`
to zero to disable the memory check and swap allowance. Otherwise jobs enforce
that headroom **once** on the home device (never multiplied per active job), and
on macOS new jobs also require a normal memory pressure reading.

At warning or critical pressure, a normal job keeps its ticket and retries
up to six times within its original wait limit and deadline. Run
`pnpm run queue:status` to see the last reading. A job waiting for memory
holds no build lock or reservation and cannot preempt running work.
Release jobs stop immediately on elevated pressure. All jobs stop before
launch if the probe fails or returns an unknown level.

Use the `vm-install` scratch role or pass `--vm-install` before the queue's
`--` separator. The VM allowance applies to the host temporary directory
even when the guest disk is elsewhere. Include guest writes in the destination
budget. Omnyo cannot intercept unrelated VM launches or OS writes.

Each admission checks available space against all active jobs on the same
device plus the largest applicable free-space floor. Non-build queue checks
(for example `vitest` or `tsc` without `--build`) reserve a bounded check
budget (`<= 256 MiB`), whereas build commands reserve `buildExpectedBytes`.
The queue releases its reservation on completion or error. Managed scratch
reserves the declared budget at creation. Reuse and extensions subtract
the last captured logical size. Writes between inspections can still count
toward both disk usage and the reservation. Keeping idle scratch releases
the reservation once consumers have finished. Estimates and reservations never grant
permission to delete files or stop processes.

The local SQLite ledger at `~/.omnyo/storage-reservations.sqlite` serializes
claims across processes. After a crash, admission reclaims a queue reservation
only when the runner and any recorded child and process group are gone.
An uncertain launch or managed allocation stays reserved for reconciliation.
When pressure checks are enabled, the strongest byte limits in the home
and configured data directories apply, including the legacy admission policy.
The queue reserves before requesting cancellation and checks again at launch.
Avoid disabling the policy during active jobs.

## Managed scratch recovery

If a verified managed folder is missing, its quarantine record stays visible
without charging the quarantine budget. A returning folder counts again on
the next inventory. An unavailable volume, a changed parent or an incomplete
transition keeps its reservation. Missing files never count as reclaimed bytes.

A shared quarantine budget requires an inventory from every participating
machine. When a machine is offline, review **Separate quarantine budget per
machine** in managed cleanup. Preview and confirm the policy change. Each
machine then has the full configured limit and checks its own inventory.
Total quarantine across machines can exceed the previous shared limit.

Housekeeping scans folders on the machine that triggered it. A chat event
checks only folders that the chat owns or still uses. Shared quarantine
budgets still require complete inventory from every participating machine.

Concurrent requests for the same scheduled pass share one result. Large trees
and timed-out scans wait behind queued work and get a separate five-minute
deadline. The host still checks progress and enforces its own scan limits.
After a timeout, the next automatic attempt waits at least 15 minutes, then
one hour, then six hours for each subsequent timeout. The delay survives a
restart. A new owner lifecycle or allocation revision clears the delay.
A retry must verify the files again. A timeout never approves cleanup.

Each pass gives up to eight early slots to due expiries and admissions that
fit the remaining capacity. A rotating cursor keeps the regular backlog moving.
Each move still requires fresh inventory, owner, consumer and filesystem checks.
If the budget is full, the hold reports the bytes needed and available.
Quarantine moves existing files and reserves their logical size. It frees no
disk space. Only an eligible purge after at least seven days removes files.
Automatic expiry requires explicit approval.

Use `omnyo storage managed list` to check failures by machine and allocation.
If the response exceeds the CLI size limit, use `omnyo storage managed list --limit 50`.
Pass `--offset` with the returned `nextOffset` until it is null. Each page
reads a fresh inventory and includes failures. Entries may shift between
reads. Inspect an exact allocation again before acting on it.

Large policy and namespace responses include a first page. Continue with
`omnyo storage managed list --limit 50 --offset <nextOffset>` so you do not
repeat a policy change or a namespace operation.

Reconciliation logs the operation, phase, revision and a safe error category.
A pass that skips a failed allocation keeps its diagnostic for the next retry.
The 256 KiB receipt prioritizes failures over ordinary holds and logs the count
of any omitted records. Stored diagnostics never grant permission to delete.
If a participant resumes during a transition, cleanup pauses for a fresh check.

A restart can invalidate a release when Omnyo cannot verify the owner's
history. For disposable scratch, Omnyo can record that the owning chat is
open and verify a later archive against the same machine, project, allocation
revision and file snapshot. A missing owner, a changed snapshot or an explicit
keep blocks this recovery. A settled deletion in the same archive generation
preserves an existing owner-end grant while review or quarantine is pending
and during quarantine. It cannot reinstate a revoked grant or shorten recovery.
The usual review policy still applies.

For a previously approved job that lacks output hashes, use the
[legacy receipt procedure](skills/storage-retention/SKILL.md#repair-a-missing-legacy-receipt).
The preview checks for a unique matching source for each retained output.
Repair requires confirmation and leaves the files in place. The job then
requires a new review, even with automatic owner approvals enabled.

## Worktrees & Branches

Use the Worktrees & Branches section of the Storage & retention dashboard to
inspect local branches, working folders, and diffs on the coordinator machine.
Project sidebar Git summaries use the same saved inventory. The scan runs every
three hours.
Use `omnyo storage worktrees status` to read it and
`omnyo storage worktrees rescan` to refresh it.

### Automatic cleanup after GitHub merges

Both automatic actions start off. During onboarding, the workspace owner can
choose **Enable cleanup** in the Plugins step to turn on both for all projects.
Skipping the offer leaves settings unchanged. In **Worktrees & Branches →
Automatic cleanup**, the owner can set separate defaults for local branches
and clean linked worktrees. Select a project to inherit, enable or disable
each action. Protected branch names are exact and add to global protections.
The default branch, `main`, `master`, `release/*`, `private-release/*` and
`storage-keepers/*` always stay.

Only scheduled scans run automatic cleanup, every three hours on the primary
host. A manual rescan refreshes inventory only. Cleanup uses Workspace GitHub
and a direct GitHub `origin`. It checks both ends of all open PRs and considers
the 100 most recently updated merged PRs. If more than 100 PRs are open,
the repository stays untouched. The local default branch must match GitHub.
The PR must come from the same repository and match the local branch tip.
Omnyo leaves ambiguous histories, new local activity, active chats, locked or
busy folders, unsaved files and ignored files for review. It never merges a
PR or deletes a remote branch or tag.

With the GitHub App, cleanup can only check repositories connected to this
workspace, even when the installation covers every repository on GitHub.
For each repository, Omnyo requests read access to metadata, contents and
pull requests. It checks live branch tips and protections against GitHub's
branch list. If access or verification fails, the checkout stays in place.
The review lists submodules and repositories excluded from Workspace GitHub
separately from failed checks. Cleanup also skips repositories shared by
multiple projects.

For a squash merge, Omnyo compares every changed path, file mode and Git
object ID with the squash commit and checks that the changes remain on the
default branch. When removing a squashed local branch, it keeps the original
commits under `refs/omnyo/merged/<original-head>`. To recover a branch, run
`git branch recovered/topic refs/omnyo/merged/<original-head>` with the full
original commit ID.

**Needs You** groups review items weekly, including branches with no open
PR and no local updates for seven days, and PRs inactive for fourteen days.
Age alone never triggers removal. Review details appear in Automatic cleanup.

### Manual cleanup

Storage machine reports use the same Git scanner for external working folders.
Folder removal requires a reviewed tip and a retained local branch. It
rechecks Omnyo ownership, open chats, Git operations, dirty and ignored
files, hidden index flags, and recovery history before removal. It keeps the
folder's branch. Existing machine reports without reviewed Git identity need
a fresh scan. Run
`omnyo storage remove-external-worktrees --machine HOST_ID [--path PATH] --yes`
for folder-only cleanup.

The Worktrees & Branches safe cleanup list can include local branch names.
Manual branch deletion requires confirmation and proof that a retained branch
preserves the commits. The batch checks each reviewed item again and removes
folders before branches. The matching command is
`omnyo storage worktrees clean SCAN_ID --yes`.

An unused managed worktree with failed teardown and a missing Git registration
can be reviewed individually. The preview compares the folder's file bytes and
modes to a retained local Git ref in the configured project repository. A folder
with extra files, unsupported entries, or a process using it stays protected.

```sh
omnyo storage worktrees preview-broken-folder --environment ENVIRONMENT_ID --repo REPOSITORY_PATH --ref refs/remotes/origin/backup/BRANCH
omnyo storage worktrees remove-broken-folder PREVIEW_TOKEN --hook-stopped --yes
```

Confirm only after verifying that the interrupted hook has stopped. The Worktree
provider rechecks the preview before removing the folder and leaves Git refs
intact. The token expires after five minutes. The confirmation requests teardown.
Check `omnyo environment show ENVIRONMENT_ID` for its outcome.

Large-file cleanup from the page starts a background job so slow folder walks
can finish after the remote HTTP request returns. Each machine reports queued, running,
completed, or failed status, including after navigation or reconnection. The
`startClearLargeFiles({hostId})` RPC starts the job; pass null for all scanned
online machines. `omnyo storage usage` exposes `largeFileCleanup` status. The
`clearLargeFiles` RPC and `omnyo storage clear-large-files` continue to wait for
completion and return deleted file/byte totals.

Cached reports are snapshots; rescan to see external filesystem changes. Cleanup requests run in FIFO order, one at a time per machine; different machines
run independently. Duplicate background requests share the pending job. Scans run
alongside cleanup; a finished scan leaves out entries cleared while it ran.
Each job rechecks safety when it starts. Targets already removed by an earlier
job are treated as handled, and force/stop permission never comes from queueing.
The queue lives in the server process and is canceled on shutdown or plugin reload.
The UI submits a clear immediately, shows a spinner on the affected control
while its job is queued or running, reports results and errors in toasts
(successes within five seconds combine into one), and keeps every other action available. Settings save immediately without
success toasts; failed saves restore the previous value. Concurrent core cleanup tolerates
missing entries. Disk measurement and deletion remain in the plugin host worker. Core emits an environment-removal notification; storage scans and cleanup stay
in the plugin.

The first version pages all nondeleted threads before acting. It intentionally
accepts changes between reading eligibility and applying an action. CLI previews count current candidates, not guaranteed future outcomes.

Two additional cleanup policies default to off. `deleteStorageOnArchive`
queues future archives and clears them at most once every 24 hours; an hourly
check catches up after downtime. Each run clears only threads archived at least 3
hours before it; younger archives and failed clears wait for the next daily run. Unarchiving cancels cleanup; pinned
threads are skipped. `deleteDevDataOnCheckoutRemoval` scans and removes development
folders whose checkout is missing, including existing folders, while keeping
existing and unidentified sources. Both are available through `omnyo storage retention`.

Development cleanup reconciles filesystem state on plugin startup, machine
reconnect (rescanning only the machine that reconnected), and hourly. `experimental_environment.removed` re-measures only the
removing machine's `~/.omnyo-dev`, queued behind any cleanup already
running there; missed events need no replay or removal-history tables.
Offline/busy machines and failed cleanup retry on subsequent scans. Provider
removal success does not prove the path was deleted; the host always checks
actual filesystem state.

Orphan, development, worktree, external-worktree, and archived-file bulk cleanup can also run as
background jobs. `startCleanup` and `startClearArchivedFiles` start them; `host`
and `hosts` report progress, with `maintenanceJobs` retaining a separate status per
maintenance kind. `maintenance` remains the latest maintenance status. Individual
thread/development cleanup uses `startEntryCleanup` and polls `entryCleanup` for
queued/running/result status so waiting never holds a remote HTTP request open. The CLI offers `omnyo storage cleanup` for maintenance
jobs and keeps synchronous cleanup commands for callers that need final totals.

## TODO

Define cross-plugin thread protection. Automation targets receive no special
exemption yet; pin threads that must be kept. No retention-hold API or Automations
integration ships with this plugin.

Consider general timestamp and lifecycle-owner filters if full enumeration
becomes expensive. No retention-specific query or mutation API is required.

Automatic archive storage cleanup persists retry deadlines across reloads. Failed
attempts back off from one minute to one hour, independently per thread. Detached
threads without a unique location in the saved machine scans remain queued and
recheck the inventory hourly without warning on every thread event. Scan the
relevant machine to make its storage discoverable; manual clearing still reports
an unresolved location rather than guessing a machine.

Manual scans, including developer cache scans, only measure storage. Scheduled
and checkout-triggered reconciliation own development cleanup. Growth reports
retain the latest successful measurement for each cache in each six-hour
window and show its actual timestamp.

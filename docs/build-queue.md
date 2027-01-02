# Development checks and build queue rules

## Queue entry points

Linked worktrees share `<gitCommonDir>/omnyo-cache/build-queue`.
This includes `pnpm install`, `turbo`, `xcodebuild`, `pod install` and `electron-builder`.
Use the root wrappers for `pnpm build`, `pnpm test`, `pnpm typecheck`,
`pnpm run test:integration` and `pnpm run queue:run -- <cmd>`.
If a custom test needs upstream `^build` or `build:types` (for example
`@omnyo/plugin-sdk` or `@omnyo/plugin-build`), run them in the same ticket.
Keep dependencies for lint, Vitest, generated inputs and builds.
See [Sharing the Mac](#sharing-the-mac) for priority and
[Measuring model round trips](#measuring-model-round-trips) for comparisons.

`pnpm run queue:status` shows the owner and the waiting list across worktrees.
For managed temporary Git copies, check `node scripts/build-queue.mjs --status --json`.
Copies of this project on the same host and user account should report
`queueScope` of `temporary-copy-project` and the same absolute `queueDir` under
`~/.omnyo/build-queues`. Each copy keeps its own dependencies, Git files and
build outputs. A new copy can still need its own install.

Automatic sharing requires the agent's project and thread IDs and a matching
copy under the daemon's temporary-copy directory. A shell without this context
uses the local Git queue. To join an existing queue from that shell, set
`OMNYO_BUILD_QUEUE_DIR` to the absolute `queueDir` from the trusted project's
agent on the same host. Verify the directory and owner before submitting.
Wait for jobs from older checkouts to finish before switching queues.

Submit related files from one checkout together. For example,

```sh
pnpm test -- apps/app/src/components/pickers/ModelFavoritesBar.test.tsx scripts/check-merge.test.mjs
node scripts/build-queue.mjs --dev-wait --label focused-check --execution-timeout-ms 300000 -- node --test scripts/build-queue.test.mjs
```

The first command takes one queue ticket. Each package with a `vitest run`
test script runs its selected TypeScript and JSX files together. JavaScript
files retain their Node test runner. Use `pnpm test --package <name> -- <files>`
for JavaScript Vitest files, name filters or a separate report. Every selected
file must have a passing result. Duplicate paths run once.

A Vitest package whose Turbo graph needs templates can reuse the local output
when its task hash, inputs and output digest still match. Checks run fresh.
For additional checks use `pnpm verify:change` with the same files.
Add `--templates` before `--` for Node tests that read the generated source.
Add `--overlays` to include
both renderer and native checks. `--typecheck` owns its prerequisite and overlay
selection, so use it without those two flags. Required merge and release checks
still run separately.

For dependent checks, use `pnpm verify:change --fail-fast --typecheck -- <files>`.
Each step requires the preceding step to pass. The report counts selected,
executed, blocked and skipped steps. A blocked or skipped check never counts
as a pass. Without `--fail-fast`, independent checks can still run after a
failure. Keep any necessary install under its own build admission and chain it
to verification only on success.

The second command gives a custom check five minutes to run after admission.
Use the queue’s execution timeout instead of wrapping a new command. The queue
recognizes direct installs and builds inside common `timeout`, `gtimeout` and
`env` invocations. Shell scripts and ambiguous wrappers require `--build`.
Run ordinary tests directly to retain their smaller storage reservation.

Normal jobs keep their ticket and release the build lock when a capacity
check blocks them before launch. The original wait limit and deadline still
apply. Cancellation and supersession remain active.

- **Disk space.** The queue retries every 60 seconds. Other eligible jobs can
  pass a blocked ticket. Each retry restores its original place in line and
  checks capacity again. `pnpm run queue:status` shows the next check if it
  falls within the wait limit.
- **macOS memory pressure.** The queue retries after 2, 5, 10, 20, 30 and 45
  seconds. Disk waits leave the memory retry budget intact.

The terminal report counts disk and memory retries separately. Unknown readings,
invalid settings and release-priority jobs fail immediately. A nested check
cannot wait while its parent holds the lock. The queue never replays work
that has already started.

For programmatic use, supply `waitPolicy: "development"` to `withBuildQueue`
and await each admitted ticket’s `runCommand` sequentially.

| Option                   | Effect                                                                                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dev-wait`             | Allow 120 minutes in line for development. Generic and release calls default to 30 minutes.                                                                                                          |
| `--timeout-ms`           | Override the wait limit for this request.                                                                                                                                                            |
| `--execution-timeout-ms` | Limit the command after admission.                                                                                                                                                                   |
| `--deadline-ms`          | Supply an overall Unix deadline in milliseconds. A command that cannot fit fails before launch.                                                                                                      |
| `--pr N`                 | Link the ticket to pull request `N` and fail fast (`pr_already_closed`) if it is `CLOSED` or `MERGED` before acquiring or while waiting (60s TTL cache; degrades gracefully if `gh` is unavailable). |

A changed source snapshot invalidates a waiting development request. Resubmit
the current inputs after the previous request exits. Use `--supersede auto`
only for an obsolete, interruptible rebuild with the same label and worktree.
Complementary checks need independent places in line.

`pnpm check:merge <PR>` checks the PR state before running git checks or
entering the queue, and passes `--pr <PR>` automatically to `withBuildQueue` so
merged or closed PRs never burn queue slots.

## Offloading heavy non-Mac work to idle remote workers

The Mac Pro owns macOS builds, signing, Xcode/iOS Simulator checks, and the
singular Omnyo build queue. Running heavy non-Mac workloads there drives queue
waits and memory retries up sharply (for example, live measurements showed
`p95 wait = 21.1 min` and `55` memory retries in ~3 hours while heavy dev
servers such as `gameslike` consumed ~2.7 GB alongside idle workers).

Route these workloads to idle enrolled remote workers instead of saturating the
Mac Pro:

- **Playwright / Next.js dev servers** and browser test suites (for example, `gameslike`)
- **`fleet` evaluations** and large parallel agent/benchmark sweeps
- **Long non-Mac Node/TypeScript/Linux test runs** that do not require macOS APIs, Keychain, or Xcode

Prefer idle workers first—check availability with `omnyo machine list` (for
example, `3090 Fedora`, `5080`, or `Shilu` when they have spare capacity)—and
keep Mac-only builds, Electron packaging, signing, and iOS Simulator runs on the
Mac Pro. See [Using Omnyo on multiple devices](multiple-devices.md#offloading-heavy-work-to-idle-workers)
for exact dispatch commands.

## Recovering an interrupted plugin SDK declaration build

If the developer runner times out preparing SDK declarations, check
`pnpm run queue:status` and the last Turbo summary first. Once the earlier
producer has exited, keep the same worktree and caches. For the three
declaration suites, run the prerequisite and tests under one ticket.

```sh
timeout -k 30 8220 node scripts/build-queue.mjs --dev-wait --build \
  --label sdk-declarations --execution-timeout-ms 960000 -- sh -ec '
    pnpm exec turbo run @omnyo/plugin-sdk#build:types --concurrency=2 --output-logs=hash-only
    pnpm --filter @omnyo/plugin-sdk exec vitest run scripts/build-bundled-dts.test.mjs scripts/shared-declaration-emit.test.mjs scripts/normalize-bundled-dts.test.mjs --maxWorkers=2
  '
```

Turbo can restore completed groups and build at most two groups at a time.
The lower limit reduces peak concurrency and can take longer on an idle
machine. The tests run fresh only after a successful build. This command
covers the declaration suites only. Use the normal runner for other selections.

## Sharing the Mac

One job owns the build lock. Each chat gets a turn in rotation. Standalone
commands share a turn by checkout. Within a turn, the oldest eligible command
runs first. Official release drivers can go next once before a waiting normal
job gets a turn. A new release never stops a running command. Only an explicit
replacement of the same interruptible task in the same checkout can do that.
The general CLI rejects `--priority release`, even with a release label.
Older worktrees still use filename order. While their tickets are present
the new runner respects that order and protects its own active command.
Update the checkout before submitting more work to use the new policy.

The active runner sizes workers from available CPUs, load and memory. It
estimates 2 GiB per worker, halves the CPU budget under load and keeps the
existing runner caps. Independent Node test files run in groups of up to
four. Every file needs its own passing result. Use `--fail-fast` for a chain
of checks that must run in order. Keep shared devices, ports and benchmarks
exclusive. Mac release preparation already gives up its slot during the
Apple notarization wait and checks the inputs again on return.

## Yielding a chat during a long check

From the worktree in an Omnyo chat, give each attempt a distinct key. Include
both waiting and execution in the outer timeout.

```sh
node scripts/queue-yield.mjs review-1 7800 -- pnpm test -- scripts/build-queue.test.mjs
```

Continue any independent work. When only the check remains, follow the
returned action.

- For `yieldUntil`, pass `input` to the provider's yield tool. End the turn
  on suspension. Read any result that is already ready.
- For `wait`, the terminal exit already has a registered wake. End the turn
  to release the chat slot. Do not register another wake.
- For `ready` or after a wake, inspect `omnyo terminal output <id>` and the
  terminal exit status before reporting success.

The same key and command recover the original terminal. If launch is
uncertain, inspect `omnyo terminal list --thread <id>` and
`omnyo wait list --self` before recovery. Never launch a replacement to
recover a missing wake. Running foreground commands stay attached.

## Measuring queue pressure

`pnpm run queue:status` reports up to 100 terminal outcomes from the last
week. Wait p95 includes cancelled and timed-out attempts. Discarded time
counts execution lost to cancellation or timeout. Completions per hour use
the observed interval and remain unknown for windows below one hour. Memory
and disk retries count admission failures. These samples exclude older
runners and processes that died before recording an outcome.

To compare one and two lightweight workers within the same queue ticket, run

```sh
timeout -k 30 7320 node scripts/build-queue.mjs --dev-wait --label queue-overlap --execution-timeout-ms 60000 -- node scripts/queue-overlap.mjs
```

The comparison alternates six runs per width on the same four syntax checks.
It reports worker dispatch delay, load and macOS memory pressure. Timer lag
measures the runner's responsiveness. Measuring desktop interaction requires
a separate desktop trace. These results apply only to the selected checks.

## Measuring typecheck time

Run `node scripts/typecheck-savings.mjs` for daily UTC totals. Add `--runs`
to inspect individual results. The local queue keeps today and 29 previous UTC
days in `typecheck-history-v1` under its cache. A read or write removes older
daily files. No service or account is required.

The development runner records one result even inside `verify:change`.
Timing covers selection, prerequisites, fresh checks and any required overlays.
The report excludes help and dry runs. It records selected package names,
worker limits and prerequisite cache hits when Turbo reports them. A missing
summary leaves the cache result unknown. The broad `pnpm typecheck` command
is tracked separately as `typecheck-full`. Custom Turbo commands, skipped
steps and killed processes may have no sample. History omits source paths,
commands, output and chat identifiers.

### Comparing the same work

Pass `--pairs /absolute/path/to/pairs.json` to apply local benchmark results.
Use a JSON array with one record per verified pair. Each needs the candidate
run's `profile`, positive integer `beforeMs` and `afterMs`, `first` set to
`"before"` or `"after"`, and `verified` set to `true`. Keep benchmark inputs
outside the repository. Alternate which version runs first for at least five
pairs. Use identical input files, host and cache conditions. Check the full
workspace against the same source, verify coverage of the changed files
and reject failed or incomplete pairs. Keep benchmark runs out of live counts.

A profile groups the same changed paths, checked packages, overlay selection,
worker limit, prerequisite cache counts, Node version, platform, architecture,
runner, Turbo configuration and lockfile. File contents and machine load can
still vary. For each matching successful scoped run, `estimatedSavedMs` adds
the median paired difference. Negative values indicate regressions. A null
estimate means no eligible comparison. Check `matched` alongside `runs`.

`otherJobsWaitingMs` sums recorded wait intervals overlapping these checks.
`modeledOtherWaitSavedMs` assumes each job still waiting when a matched check
finished and subsequently admitted would have waited the same extra time as
the check saved. A regression can cost each waiter at most its observed
overlap. This scenario assumes the same arrivals and queue order. Active
jobs have no terminal record yet. Neither measure establishes elapsed time
saved by a user. Keep both separate from direct savings.

## Reading a start estimate

`node scripts/build-queue.mjs --status --json` includes the remaining wait
budget when known. Position counts waiters. The number ahead also includes the
active owner. The rough range assumes current order. A warning means the high
end reaches the wait deadline.

The built-in build, typecheck, overlay, test, merge and verification commands
supply their own task classes. For an equivalent custom command, pass
`--task-class` with the matching class from `--help`. Leave unrelated work
unclassified so it cannot distort the estimates.

The queue keeps up to 100 successful occupancy samples in its local cache.
Each contains only the task class, elapsed milliseconds and completion time.
The range sums median and p90 scenarios from the past week. For the active job
it uses only samples longer than elapsed time and subtracts that time once.
The sample count is the smallest eligible set across jobs ahead. Fewer than
five samples, an unknown class or uncertain ownership leave the estimate
unavailable. The estimate has no effect on admission.

## Checks without an install

A fresh worktree can run the queue and Node-only tests with Git and Node.
For example, to check queue behavior from the repository root, run

```sh
node scripts/build-queue.mjs --status
timeout -k 30 7600 node scripts/verify-change.mjs -- scripts/build-queue.test.mjs
```

The status command runs the same script as `pnpm run queue:status`.
If the same check is already running on the same inputs, follow that job.
The verifier submits its own ticket, checks the source snapshot and requires
a passing result for each selected file. Pass related Node tests together.

Check imports and subprocesses before using this route for another suite.
A JavaScript extension alone says nothing about dependencies. For example,
`scripts/verify-change.test.mjs` imports TypeScript. If a check needs packages,
generated files or native modules, prepare them through the build queue and
run the affected checks. A missing dependency leaves the check incomplete.
Lint, merge and release requirements still apply.

## Windows native installs

For a direct root `pnpm install --frozen-lockfile` on Windows, the queue
checks the configured `npm_config_node_gyp` path or probes Visual Studio C++
tools with `vswhere`. The pinned pnpm 10.34.5 bundles node-gyp 11.5.0,
which recognizes Visual Studio 2019 and 2022 on Node 22. When only newer
tools are detected, the queue warns before attempting the install. A prebuilt
`better-sqlite3` binary can still work. Explicitly forced source builds stop
on a known mismatch. An unavailable probe leaves compatibility unverified.

Use an existing compatible `node-gyp.js` such as 12.4.0 by setting
`npm_config_node_gyp` to its absolute path for the queued command.
Keep that path independent of other temporary copies. The queue leaves
tool selection to the caller. Verify the native module after installation
with a queued `node scripts/ensure-native-modules.mjs --check`.

## Measuring model round trips

Use existing local Codex JSONL rollouts. Select inclusive, one-based turn
numbers for each complete task, including every automatic wake. For example,

```sh
node scripts/measure-round-trips.mjs --before "old.jsonl#2-4" --after "new.jsonl#1"
```

Omit `--after` for a baseline. No prompts, commands or tool outputs appear
in the report. Compare equivalent work with the same model, effort, service
tier, repository inputs, required checks and verified result. Count failures
and retries. Include user-visible elapsed time between turns. Active time sums
the turns, including tool waits. Usage events are a proxy for model activity.
They do not count provider requests directly. Empty waits count only recognized
Codex running-cell replies with no output. Script errors exclude command exit
codes, so verify the actual command results separately.

For each change, alternate the order across at least five pairs. Report the
median and range for wall time and tool calls. Check the ordered file contents
and omission counts, the verification report and the final exit status. For
capacity and terminal waits check the number of wake turns and confirm that
a failed probe or command was surfaced. Treat different coverage or results
as a failed comparison. A lower call count alone cannot show a speedup.

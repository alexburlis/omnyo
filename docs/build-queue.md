# Development checks and build queue rules

`pnpm run queue:status` shows the owner and the waiting list across worktrees.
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

| Option                   | Effect                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `--dev-wait`             | Allow 120 minutes in line for development. Generic and release calls default to 30 minutes.     |
| `--timeout-ms`           | Override the wait limit for this request.                                                       |
| `--execution-timeout-ms` | Limit the command after admission.                                                              |
| `--deadline-ms`          | Supply an overall Unix deadline in milliseconds. A command that cannot fit fails before launch. |

A changed source snapshot invalidates a waiting development request. Resubmit
the current inputs after the previous request exits. Use `--supersede auto`
only for an obsolete, interruptible rebuild with the same label and worktree.
Complementary checks need independent places in line.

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

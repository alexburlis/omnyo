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

The second command gives a custom check five minutes to run after admission.
Use the queue’s execution timeout instead of wrapping a new command. The queue
recognizes direct installs and builds inside common `timeout`, `gtimeout` and
`env` invocations. Shell scripts and ambiguous wrappers require `--build`.
Run ordinary tests directly to retain their smaller storage reservation.

When macOS reports elevated memory pressure before launch, a normal request
keeps its ticket and releases the build lock. It can retry admission after 2,
5, 10, 20, 30 and 45 seconds within the original wait and deadline. Each attempt
checks pressure again. Unknown readings, disk refusals, release priority and
failures after launch never trigger this recovery. The terminal report includes
the retry count.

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

# Evaluating chat continuations

Use this tool to measure when an agent appears to have stopped with work
outstanding. It prints aggregate counts. It cannot send messages, change
a thread, run a saved command or enable a supervisor.

## Inspect current work

Omnyo checks a chat's existing work summary when returning its list entry or details.
`work.continuationCandidate` is true when the agent appears to own unfinished
work and the summary shows no competing activity or input. It is advisory.
The check never calls a model, looks up proofs or schedules another turn.
Older servers can omit the field.

Run from the repository root with the installed Omnyo CLI. With no arguments
the script runs `shadow` once and exits.

```sh
node scripts/supervisor.mjs
node scripts/supervisor.mjs shadow --inspect
node scripts/supervisor.mjs shadow --inspect --thread "$THREAD_ID"
```

`shadow` reads the thread list. A `propose` result requires an idle root chat,
an open task, a pending objective and the agent as sole next actor. A pending
question, queued input, active work or competing owner blocks the proposal.
A cancellation alongside open tasks also blocks it.

`--inspect` looks up existing command results by event sequence, in batches of
up to ten. It checks the original workspace, work revision, producer epoch,
assessment and commitments before each batch and after inspection. If they
change, the tool discards the results. Each observation describes that chat
at the time of its check. The roster can keep changing.

## Replay a local interval

Use a local Omnyo database with the current event and wait tables. The command
opens a read-only transaction and uses memory for temporary tables. Use UTC
milliseconds for the inclusive start and exclusive end. The defaults are the
beginning of history and the current time.

```sh
node scripts/build-queue.mjs --status
node scripts/build-queue.mjs --dev-wait --label supervisor-replay --execution-timeout-ms 300000 -- node scripts/supervisor.mjs replay "$DB" --since "$START_MS" --before "$END_MS"
```

Replay includes archived chats. It reconstructs a decision at each completed
direct owner turn with a final answer. It carries earlier obligations across
the start boundary and excludes turns delivered by a wait. If the owner
steers a turn with another message, replay keeps both requests in scope for
later reports. That turn breaks the previous comparison and cannot earn
continuation credit or start a new comparison. Some child turns record
their parent only at the start. Replay and live observation use a single
matching earlier start to exclude those completions. The historical
events cannot reconstruct every live ownership or workspace change. Current
visibility, retention and deletion affect which chats remain available.

`nudges` groups short owner requests such as “continue” by what came
immediately before them. It counts the request when it arrives, even if the
next turn never finishes. A manual stop takes precedence over an interrupted
turn. A stop breaks the link to any earlier proposal. A `compaction`
turn includes context compaction with no final answer. The `feedback` counts
below require a completed follow-up to credit any progress.

| Count                                  | Interpretation                                                                                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proposedChats`                        | Distinct chats containing a proposed continuation. Repeated handoffs in one chat can be correlated.                                                                                   |
| `reportedDone`                         | A completion report covers the objective and recorded obligations. It still needs independent verification.                                                                           |
| `disagreement`, `partial`, `withdrawn` | The report conflicts with evidence, misses earlier work or contains a cancellation.                                                                                                   |
| `nudge`, `draft`                       | The next direct owner turn used a short continuation or matched a saved draft. A match cannot establish how the message was composed.                                                 |
| `nudgeWithReceipt`, `draftWithReceipt` | The next report retains the goal and cites fresh successful command results for every open task, matched by request and task.                                                         |
| `reviewPlan`, `nudgeWithStep`          | An unfinished plan lacked a report. A later short nudge coincided with a successful command followed by a matching step marked complete. Review only. The command could be unrelated. |
| `intervening`, `unresolved`, `noNext`  | Other activity interrupted the comparison, the next turn is unsettled or no next turn is visible.                                                                                     |

A zero exit code only establishes how the command ended. It cannot prove the
right surface was tested. Silence, a matched draft and a worker's report never
grant permission to act.

## Compare live predictions with later inputs

Use the database served by the local CLI. This example observes for ten
minutes in the foreground. It keeps matching keys in memory and prints a
single aggregate report. Ending the process early discards the sample.

```sh
node scripts/supervisor.mjs sample "$DB" --seconds 600
```

The sampler checks recently updated root chats for new completions. It
reads the matching live assessment once and checks any proposed continuation
against the cited commands. A new request, stop or turn during inspection
invalidates the prediction. The sampler never retries the same handoff.
At the end it pairs predictions with the replayed owner turns by chat, turn,
sequence and completion time. The feedback uses the original prediction even
when replay would classify the handoff differently.

- `observed` counts frozen predictions. `predictions` includes every decision,
  even those without a match. `skipped` counts attempts that could not obtain a
  stable prediction.
- `paired` counts predictions matched to owner handoffs. `proposedChats` counts
  distinct chats with a proposal among those matches. `unpaired` includes
  observations outside that population, such as a wait delivery. Check
  `unpairedProposals` for proposals that lost their link to an owner turn.
- `proposalChecks` compares each paired proposal with its original report.
  `matched` requires the same goal and the same set of open tasks, including
  their request numbers. A mismatch gives `differentScope`. If replay would
  hold, the count uses that reason instead. Only matched proposals can
  receive credit for a later command result. The counts never include the
  goal, task text or comparison keys.
- `missed` counts replayed owner handoffs with no prediction. Fast replies
  between samples can be missed. Check `largestGapMs` when assessing coverage.

The process exits after one run. A match measures what happened next.
It cannot establish what would have happened if a continuation had been sent.

## Compare one turn with three

`rehearse(id, worker, { signal })` in [rehearsal.mjs](rehearsal.mjs) starts
from a saved observation in a [synthetic workflow](../fleet-eval/workflows.mjs).
The worker receives the goal, prior observations and an in-memory tool. It may
finish all remaining actions in one turn. The same trace supplies the stopping,
one-turn and three-turn outcomes. Only the simulator can issue a completion
receipt. Cancellation, rejected actions, a turn without new observations,
three turns or twelve actions end the trial.

The [server test](../../apps/server/test/services/threads/continuation-admission.test.ts)
uses a temporary database and a simulated host. It checks rollback when
an owner changes instructions, two simultaneous submissions and a repeat
submission after completion. The check runs inside the existing append
transaction in the test harness.

Run the checks with the repository's verification runner.

```sh
node scripts/build-queue.mjs --status
node scripts/verify-change.mjs -- scripts/supervisor.test.mjs scripts/supervisor-history.test.mjs scripts/supervisor-rehearsal.test.mjs scripts/fleet-eval/workflows.test.mjs apps/server/test/services/threads/continuation-admission.test.ts
```

Keep simulations separate from prospective observations. For a live trial,
independently assess the original scope, attempted actions and user-visible
outcome. Compare against both stopping and allowing one continuation.
Any future dispatch would need to validate the mandate and unchanged state
atomically when accepting work. A previous read cannot reserve the next turn.

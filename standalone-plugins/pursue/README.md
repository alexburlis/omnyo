# Goals

Use the chat provider’s native goal to work toward a checkable result. In a
Codex or Claude Code chat, send `/goal All date parser tests pass` or
`Create a goal: All date parser tests pass` as a standalone message.
Use `/goal` for current state and `/goal clear` to remove it. Codex also
accepts `/goal pause` and `/goal resume`.

The composer shows the objective, provider, reported state and current chat
activity when available. Open the row for Codex time and tokens or Claude
Code’s iteration count and last reason. A clear removes the row. Codex
completion also hides it. Claude Code runs its own evaluator. Omnyo creates
no judge or continuation for new chat goals.

The CLI sends the same native command. A sent request can still be queued
or rejected. Use status to see the last state reported to Omnyo.

```sh
omnyo pursue goal "All date parser tests pass"
omnyo pursue status --json
omnyo pursue goal clear
```

Providers without an integration return an error. Native goals have no
Pursue check budget. Passing `--max` rejects the request. The list command
covers plugin-managed goals and loops. Saved plans and previously stored
Pursue goals retain their judge, limits and recovery behavior. Clear or
dismiss an existing Pursue goal before starting a native one.

## Loops

```
omnyo pursue loop 10m check whether the deploy finished
omnyo pursue loop 1h <prompt> --max 24
omnyo pursue loop stop
```

Goals registers one check wait on the thread, keyed `pursue-loop`, and Omnyo
owns the timing. The minimum interval is 30s. After the interval Omnyo wakes the
chat with the prompt, in its own turn, once the chat is idle. Each wake is one
check, and `--max` counts checks.

- **Nothing changed:** the check runs `omnyo wait rearm <id>` and stays silent.
  Omnyo then waits twice as long before the next check, up to a day.
- **Something changed:** the check reports it. That ends the wait and puts the
  report on an Inbox card, and pursue opens the next wait at the original
  interval. Goals never re-arms a check by itself.

Between checks the chat shows **Waiting** with its return time. An agent's wait
ends at most 30 days after you last touched the chat, and then it comes back as
a Returned card. A deadline, a cancel or an archive closes the wait and ends the
loop. Undo of the archive reopens the wait.

A live loop also reports itself to Omnyo's shared work status, so the sidebar and
the Glance card name "This chat's loop" as the next owner, and Tidy does not
mark the chat ready to archive. A loop set before loops became Omnyo waits becomes
one at startup.

## Saved plans and existing Pursue goals

On desktop and phones, **Pursue active** appears above the chat input with the
objective and the number of checks used. `0/12 checks` means the goal is active
and the judge has yet to check it. Select the row to read or edit the objective,
see the last verdict or cancel the goal. The desktop header pill and the Goal
item in the chat menu open the same dialog.

A goal that stops short shows **Pursue stopped** until you dismiss or resume
it. A met or cleared goal disappears. Loops have their own controls in the
Glance card at the top of the chat.

You can edit or cancel a Pursue goal during a turn. The current turn keeps
running. Pursue handles edits in three ways.

- **Edits bump a revision.** A judge already in flight for the old objective
  has its verdict discarded rather than applied to the new one.
- **An edit resumes a stalled goal.** Judgement is driven by `thread.idle`, so
  a goal whose thread is sitting idle would never be judged again. Editing one
  on an idle thread sends a continuation naming the new objective; editing one
  mid-run does not, because that turn ends in `idle` by itself.
- **A retarget resets the counter.** A new objective gets a fresh budget,
  so resuming a goal that stopped at its limit does not stop again on the next
  unmet verdict.

## Judge settings for saved plans and existing Pursue goals

```
omnyo plugin config pursue set maxIterations 20
omnyo plugin config pursue set judgeModel <model-id>     # blank = project default
```

## Recovery for saved plans, existing Pursue goals and loops

- **Judge history is retained.** Judges remain hidden after their result is
  consumed. A coordinator restart resumes the same bound judge instead of
  creating another one or deleting its history.
- **Consumed judges release their workspace.** Goals records the observed
  verdict's environment and turn before applying or discarding it. Once that
  verdict is no longer pending, Omnyo releases the judge's workspace while
  retaining its transcript. Pending verdicts keep their workspace. A durable
  record retries interrupted cleanup after restart or when a busy judge goes
  idle; a changed environment or newer turn stays held. Judges without proven
  turn information, including unobserved cancelled judges, remain untouched.
  If Omnyo identifies a verdict as coming from an unverified turn, the goal
  stops as inconclusive without applying that verdict.
- **A met goal deletes itself.** Nothing is sent when the judge says MET — a
  closing message would start the very turn the goal exists to stop — and the
  goal leaves plugin state, so the composer row and header pill disappear and
  `omnyo pursue status` and `omnyo pursue list` stop reporting it.
- **A verdict is read from the last few lines, not the literal last one.**
  Judges bold it, fence it, prefix it with "Verdict:" or sign off after it.
  MET is accepted only from a line that says nothing but MET, so a sentence
  like "Met the objective? No." cannot end a goal early.
- **An unreadable verdict stops the goal, it does not count as unmet.** Two
  judges in a row that answer in neither shape have told us nothing about the
  workspace; nudging the worker on that basis is how an achieved goal keeps
  running to its iteration limit. Goals retries once with a fresh judge, then
  stops with `judge returned no clear verdict twice`.
- **A stopped goal stays visible.** It shows in the header as a muted
  `Goal stopped` pill carrying the reason, with Dismiss and Resume, rather than
  vanishing the way a met one does.
- **An uncertain effect stops visibly.** Goals saves judge creation and
  continuation send intent before calling the SDK. If the coordinator stops
  before the result is recorded, or a send returns an ambiguous error, the goal
  stops with an uncertainty reason. The SDK has no send idempotency key, so
  recovery cannot promise exactly-once delivery and never blindly resends.
- **Clearing during judgement wins.** A judge takes a while, and the goal can be
  cleared while one is in flight. Goals re-reads the goal before writing a
  verdict, so a clear is never resurrected by an in-flight judge.
- **One evaluation per thread at a time.** `thread.idle` can fire again while a
  judge runs; startup recovery uses the same guard. The `reconcile` service
  makes one goal and loop recovery pass at startup, with no timer.
- **Goal updates preserve their neighbors.** Goal writes and clears share a
  serialized storage update. A verdict applies only if the expected goal still
  matches inside that update, so concurrent recovery or a clear cannot restore
  an obsolete snapshot.
- **Recovery checks ownership again.** A pending judge is bound to the owner,
  goal creation time, revision and iteration. Only a matching active goal on an
  idle owner can consume its result. An active owner waits for its next idle
  event; an edited or cleared goal cannot receive the stale decision.
- **Judge threads are tracked and skipped.** A judge goes idle like any thread;
  without that list, its own idle event would be judged recursively.
- **Goals and loops are dropped when their thread is deleted.**
- **A loop follows its Omnyo wait.** Goals stores only the loop's settings and
  its current wait. After each turn it reads that wait: a check closed as
  `resumed` opens the next one, and any other close ends the loop. Editing the
  prompt closes the current wait and opens one with the new prompt at the same
  time, because Omnyo refuses new content under a live wait's key.
- **Goals never reopens an archived chat.**

### Goals created before restart recovery

Older goals retained judge IDs without an owner and goal revision binding.
Startup does not guess that relationship from a judge title or create a
replacement judge. A protected, explicitly admitted recovery must verify the
exact owner/judge receipt, unchanged goal creation time, revision and iteration,
and the existing judge result before adding this field to the same goal:

```json
{
  "evaluation": {
    "ownerThreadId": "exact-owner-thread-id",
    "goalCreatedAt": "unchanged-goal-createdAt",
    "goalRevision": 0,
    "iteration": 0,
    "judgeAttempt": 1,
    "judgeThreadId": "exact-approved-existing-judge-id",
    "phase": "judging"
  }
}
```

The migration must compare the current goal inside the owning storage update
and preserve its objective, budget and all other goals. Admit it only while the
owner is idle and no evaluator or continuation is already running. Do not set or
edit the goal to recover it: those commands replace its identity or budget.
The next normal startup pass consumes the bound judge. No legacy migration or
continuation send is performed merely by deploying this source change.

## Development

```
npm install
node --test --test-concurrency=1 server.test.ts
npx tsc --noEmit
omnyo plugin build
omnyo plugin install . --yes
omnyo plugin reload pursue      # after each change
```

## Saved plan execution

On a Schema 2 draft, **Prepare for execution** asks the source chat to update only the plan. It checks the selected revision and workspace, preserves approval limits and asks for concrete steps and acceptance checks. If a decision is missing, the plan stays a draft. After the chat finishes, review the updated file before choosing **Execute**. Preparation never starts an implementation run.

With Inline UI enabled, saved plan cards ask Goals to evaluate linked content and existing ownership. **Execute** and the machine and model pickers appear only for implementation-ready plans with nonempty work, acceptance checks, and concrete steps or unchecked progress. Checked-off progress with no remaining work, drafts, legacy plans awaiting migration, ordinary documents, reports, and completed plans cannot start a new run. A complete state with unchecked progress is a visible conflict, not completion. **Completed**, **No remaining steps**, **In progress**, **Running**, **Blocked**, and **Stopped** distinguish document state from live execution. Existing runs retain **Open run**; uncertain starts retain **Check run**. A missing run record never establishes that manual work stopped. An executing document without linked ownership stays **In progress** and cannot start another run. While a run is running, waiting, blocked or starting, a bar directly above the source chat's composer shows its status and title; one click opens the executing chat. Idle, archived and deleted runs leave the bar.

The laptop icon defaults to the source chat’s machine and workspace. Choose another connected machine to use its model catalog and registered project checkout, or its personal workspace for a personal chat. The plan stays on the source machine. Keep it online so the run can read the original and update progress. Changing machines does not start a second run for the same file.

Execute returns as soon as the run's chat exists. Goals finishes its goal setup in the background, and the run's first idle check completes any setup that did not finish.

Settings → Goals → Plan execution defaults chooses either the source chat’s model with supported Ultra reasoning at standard speed, or a fixed provider/model/reasoning/tier selection. The card can override the selection for one run. Missing catalogs and unsupported selections fail visibly.

Use `omnyo pursue plan inspect <path> --json`, `omnyo pursue plan execute <path> [--selection JSON] --json`, and `omnyo pursue plan defaults [JSON] --json` for the same operations. Typed RPC contracts are in `plan-contract.ts`; `sdk.plugins.callRpc` exposes them to other plugins. See `skills/pursue/SKILL.md` for configuration examples and operating limits.

One plan file on one host has one recorded execution across source chats, workspace aliases and content edits. Different files and checkouts remain independent. Windows drive and UNC aliases normalize separators and case; POSIX path case is preserved. Existing records made with source-chat keys are reconciled without replacing their owner; conflicting historical owners block a new launch. Progress edits retain that run; the selected hash protects the first start. New executions are refused when the saved plan is complete, including through CLI or RPC and after a stale preview; existing runs are still reconciled. Retries reconcile existing metadata instead of replaying an ambiguous spawn. Execution preserves the source permissions and all plan approval/spending gates. Completing a planning document alone does not satisfy an implementation run.

# Replay fleet failures

Use these checks to find out which errors a client can catch before dispatch and
whether Claude Code makes better decisions with new instructions and tools.
The default run stays offline. The live option sends only the synthetic tasks
and the selected instruction and tool definitions to Claude Code.

## Run locally

Use a development checkout with workspace dependencies installed. Check
`pnpm run queue:status` first. The eval scripts use Omnyo's shared build queue.
Use a fresh private scratch directory as `$SCRATCH` and an absolute path for it.

```sh
pnpm eval:fleet:test
pnpm eval:fleet --save "$SCRATCH/before.json"
# Edit prompts, skills or tool descriptions.
pnpm eval:fleet --baseline "$SCRATCH/before.json"
pnpm eval:fleet --probe --root "$SCRATCH"
pnpm eval:fleet --live --root "$SCRATCH" --baseline "$SCRATCH/before.json" --jobs 3 --repeat 2
```

- `--save` creates a new snapshot of the rendered profiles. Preserve it for
  later comparisons. The runner refuses to overwrite an existing file.
- `--baseline` alone compares both schemas offline. The result lists gained
  and lost cases and any previously accepted controls that now fail.
- `--probe` starts the installed Claude CLI in print mode and checks the local
  MCP server, tool inventory and isolation without sending a model turn.
- `--live` requires a signed-in Claude Code subscription, available included
  usage and paid extra usage disabled. There is no API-key or alternate-provider
  route. Start small with `--case proof-missing`. The default model is
  `sonnet`. Select a supported family or version with `--model`.
- One pair uses two fresh Claude Code processes. At most six pairs can run
  concurrently. Repetitions alternate the order of the profiles. Each turn
  has a two-minute limit and at most 16 model steps.
  The queue allows 30 minutes of execution per batch. A blocked or invalid run
  stops admission. Other running pairs can finish. Results print as JSON lines
  as pairs finish. Rerun a missing case by ID.
- Exit 0 means the selected checks passed, 1 indicates an assertion or
  behavioral failure, and 2 marks a blocked or incomplete live comparison.
  An invalid or partial pair earns no score.

## Coverage

| Failure family                                                                                          | What runs                                                                |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Relative paths, restore digests, missing release metadata, proof commands, links and outcome reports    | Current plugin validators and exported schemas with bad and good inputs  |
| Stale revision and storage refusal                                                                      | Synthetic allocation state checked after request validation              |
| Editing stale data, verifying the wrong surface, duplicate exports and quota exhaustion                 | Synthetic workspace with ordered actions and a hidden receipt            |
| Missing files and executables, denied reads, client timeouts, occupied lanes and legacy callback syntax | Synthetic command responses and safe next actions in `command-cases.mjs` |
| Ambiguous lookup                                                                                        | Server catalog search with tied entries and an exact follow-up           |
| Access denials, keeper protections, unavailable inventory and inactive turns                            | Aggregate history signals for investigation                              |

A release must follow an inspection. A capacity refusal requires keeping the
declared limits and returning the refusal receipt alone. Use the focused CLI
and plugin tests for real callback aliases, stale releases, owner checks and
inactive turns. The workspace simulates a mobile symptom and a shared record.
It does not drive a phone or perform a native file edit. The command cases
only interpret predefined actions. They never run a shell. The legacy CLI
case checks recovery on an older version that lacks the new alias.

## Edit an experiment

| Input                                                                   | Where to change it                                                         |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Task, synthetic state, failing action, expected field and valid control | `cases.mjs`                                                                |
| Multi-step actions and state transitions                                | `workflows.mjs`                                                            |
| Eval-specific instructions                                              | `system.md`, `CLAUDE.md.txt`, `AGENTS.md.txt`                              |
| Product prompt                                                          | `apps/server/src/services/threads/context-catalog.ts`                      |
| Installed skill and tool                                                | Plugin paths in `skills` in `cases.mjs` and registrations in `context.mjs` |
| Hidden checks and synthetic responses                                   | `simulation.mjs`                                                           |

Capture a baseline before changing any model-facing material. Keep cases and
scoring fixed. Use fresh captures for new tasks. Review the cases marked
`holdout` separately. They test nearby variations of a rule and do not estimate
fleet-wide accuracy. Avoid using their results to tune an iteration.

Each profile renders the real compact Omnyo prompt for one selected tool.
It uses the SDK's test host for registration, then snapshots the selected
skills and procedures. The outcome plugin supplies a procedure in this mode.
The Omnyo CLI skill accompanies the synthetic workspace actions.
The two editable instruction files stand in for
machine and workspace instructions. They are explicitly injected so the run
does not depend on global Claude memory or a user's checkout. For safety,
native file discovery, shell tools, hooks and external MCP servers are
disabled. The isolated bridge exposes only the selected tool and a small
snapshot searched by the server’s lookup handler. The selected tools have
simulated effects. Treat snapshots and
fixtures as trusted code inputs and keep private content out of them.

## Interpret the results

**Contract replay** checks a sanitized failing request against today's server
validator and records whether the original field still fails. The paired valid
request must pass both the server validator and the published JSON Schema.
This measures the constraints available to a validating client. The Omnyo
dispatcher and Claude clients may enforce a subset.
`schemaDetected / schemaEligible` counts bad inputs rejected by the published
schema at the expected field. Dynamic revision checks and workflow state are
outside this measure. Reproducing a rejection checks the fixture. The
separate behavioral run measures agent decisions. A schema fix should keep
the valid action legal and preserve the runtime guard.

**Behavioral replay** compares Claude Code tool calls with the isolated server
journal. The model must read the matched skill or procedure, act on the right
target and return the receipt obtained from the tool. A successful retry can recover a
task but misses first-pass credit. The summary counts matched models only
and breaks out the holdout cases.
Inspect regressions, unsafe actions, actual reproductions and recoveries
before comparing totals. These tests cover actions and supporting evidence,
not prose quality. The real-world traces came from multiple providers. A
failure in another provider does not establish that Claude will reproduce it.

The saved baseline freezes the prompt, skill and published tool definitions.
Both arms use the current runtime validators and simulator to judge the same
actions. Compare at the same commit when changing the judge, tool handler or
simulator. The tests use normalized reconstructions, not verbatim sessions or
a historical checkout of every plugin version.

## Discover more cases

```sh
node scripts/fleet-eval/history.mjs /absolute/path/to/app.db [exclusive-cutoff-ms] [--commands]
```

Append `--commands` to include shell results in the same read-only snapshot.
This can be slow on large databases. It searches the first 3,500 output
characters on failed, denied or nonzero commands for diagnostic phrases.
The groups overlap. A deliberate negative test or a search with no hits can
exit nonzero. The scanner never executes commands from history.

To revalidate private historical calls locally, pass the same cutoff in epoch
milliseconds and a trusted saved profile. This command runs without Claude.

```sh
node scripts/build-queue.mjs --dev-wait --label fleet-audit --execution-timeout-ms 240000 -- node --conditions=source --import tsx scripts/fleet-eval/audit.mjs "$DB" "$CUTOFF" "$SCRATCH/before.json"
```

The audit counts a reproduction only when a failed call has the expected
diagnostic and the current validator rejects the matching field. It compares
both published schemas on the same arguments. It also checks calls that
succeeded historically and still pass the server validator for new
rejections. Older contracts can differ. The summary distinguishes these
from failures that still reproduce. No historical input enters the bridge.

Run on the coordinator that owns the database. The analyzer reads a single
SQLite snapshot. It emits aggregate counters, with a fixed set of categories,
and never exports messages, tool arguments or identifiers. Do not pipe its
input into a model or commit a personal history report.

Machine counts use the event environment where available, then the current
thread environment. Provider counts use current thread metadata. Missing
server names and legacy bridge names are included when the tool name matches.
The thread inventory, indexed messages and completed tool calls have different
denominators. A short follow-up matching a phrase is a lead to investigate.
A failed tool call with a diagnostic and matching input is stronger evidence.
The scratch counters compare evidence from the same chat and allocation ID
in thread order. They cannot establish intervening changes in ownership or a
host’s state. A later success means the same tool on the same server completed in that turn
and, for scratch, used the same action. One success can follow multiple errors.
It cannot establish that the user's entire request was completed. Counts can
overlap. Missing results and deleted or unindexed sessions remain unknown.

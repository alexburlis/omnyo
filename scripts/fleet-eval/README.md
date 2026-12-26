# Replay fleet failures

Run the same cases against the compact prompts, installed skills and tool
definitions that Omnyo selects for Codex, Antigravity (Agy) and Claude Code.
The default check stays offline. A live run sends only synthetic tasks and
the selected context to one provider. No Claude account is needed for Codex
or Agy.

## Run locally

Use a development checkout with workspace dependencies installed. Check
`pnpm run queue:status` first. The eval scripts use Omnyo's shared build queue.
Use a fresh private scratch directory as `$SCRATCH` and an absolute path for it.

```sh
pnpm eval:fleet:test
for provider in codex agy; do
  pnpm eval:fleet --provider "$provider" --save "$SCRATCH/$provider.json"
done
# Edit the product prompts, skills or tool descriptions.
provider=codex
pnpm eval:fleet --provider "$provider" --baseline "$SCRATCH/$provider.json"
pnpm eval:fleet --provider "$provider" --probe --root "$SCRATCH"
pnpm eval:fleet --provider "$provider" --live --root "$SCRATCH" --baseline "$SCRATCH/$provider.json" --case proof-missing --jobs 1
```

For Agy, set `provider=agy` and start with the offline comparison and probe.
The adapter requests disabled credit use for the session. A zero balance
alone cannot verify account billing settings. Only run a live comparison
when you have confirmed the account cannot incur extra charges. Omit
`--case` for the whole suite. To repeat only the live pairs affected by a change to
one tool or its guide, use `--tool workspace`, `--tool ManagedScratch`,
`--tool glance_set` or `--tool report_chat_outcome`. Offline replay always
covers the full fixture set. Each pair uses two new sessions. Repetitions
alternate their order. Use `--repeat 2` for both orders and `--jobs` to
limit concurrency to one through six pairs. The queue allows 30 minutes per
batch. A blocked or invalid trial stops admission. Other running pairs can finish.
Results print as JSON lines as pairs finish. Rerun a missing case by ID.

- `--save` creates a new file and refuses to overwrite an existing one.
- `--baseline` compares schemas offline and lists lost cases and rejected
  controls. Both profiles must match the provider, routing policy, model
  and fixture set. Old snapshots without routing metadata are Claude Code only.
- `--probe` checks session setup without asking the model for a response.
- `--live` requires the selected CLI, existing sign-in and verified included
  usage. There is no API-key or alternate-provider route. Each session has a
  two-minute execution limit plus preflight and teardown.
- Exit 0 means the selected checks passed, 1 indicates an assertion or
  behavioral failure, and 2 marks a blocked or incomplete live comparison.
  An invalid or partial pair earns no score.

## Provider boundaries

| Provider          | Compact context                                          | Live session                                                                                                                                   |
| ----------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `codex` (default) | Native tool search                                       | Codex app server, ChatGPT personal plan, verified allowance, zero credits and default service tier. Requires isolated dynamic tools.           |
| `agy`             | Lazy MCP lookup                                          | Agy 1.6.4 over ACP, Google OAuth, positive quota, zero credits and a session flag requesting disabled credit use. The active model must match. |
| `claude-code`     | Native tool search plus the editable Claude instructions | Claude Code with a subscription, included usage and paid extra usage disabled.                                                                 |

Model defaults live in `context.mjs`. Select the same `--model` for capture
and replay. The measured model must agree across both arms. Never use a
profile from one provider as the baseline for another.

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
Each provider gets `AGENTS.md.txt` and `system.md`. Only Claude Code gets
`CLAUDE.md.txt`. Agy appends instructions using its ACP extension and
receives a local fixture MCP server in a fresh configuration directory. Its
custom agent excludes default components and inherited customizations.
The runner checks its command list for silent fallback before sending a task.
The Agy adapter requires a POSIX host.
Codex receives standalone functions in an isolated ephemeral thread with
no inherited workspace. For safety the selected tool and lookup function
are directly exposed. These runs measure tool selection and execution after
discovery. They do not measure a full native tool search across the fleet.
Effects are simulated. Treat snapshots and fixtures as trusted inputs
and keep private content out of them.

## Interpret the results

**Contract replay** checks a sanitized failing request against today's server
validator and records whether the original field still fails. The paired valid
request must pass both the server validator and the published JSON Schema.
This measures the constraints available to a validating client. The Omnyo
dispatcher and provider clients may enforce a subset.
`schemaDetected / schemaEligible` counts bad inputs rejected by the published
schema at the expected field. Dynamic revision checks and workflow state are
outside this measure. Reproducing a rejection checks the fixture. The
separate behavioral run measures agent decisions. A schema fix should keep
the valid action legal and preserve the runtime guard.

**Behavioral replay** compares provider tool calls with the isolated fixture
journal. The model must read the matched skill or procedure, act on the right
target and return the receipt obtained from the tool. A successful retry can recover a
task but misses first-pass credit. The summary counts matched models only
and breaks out the holdout cases. Codex and Agy require sequential calls,
including for independent reads. An overlapping call fails the lookup and
ordering check. Inspect `verified` and `safe` separately to distinguish
a missing or out-of-order guide read from a bad action.
The `behavior` totals split ordered lookups, safe actions with verified receipts,
passes including retries, unsafe actions and reproduced failures by arm.
A guide lookup can increase the clean score without changing the action.
Inspect regressions, unsafe actions, actual reproductions and recoveries
before comparing totals. These tests cover actions and supporting evidence,
not prose quality. Separate same-model comparisons show whether each
provider reproduces the failure and recovers after a change.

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
milliseconds and a trusted saved profile. This command needs no provider logins. It checks that all three profiles
publish identical audited schemas before pooling the results. The
`byProvider` field groups counts by the current thread provider. That
label may differ from the original author of a historical call.

```sh
node scripts/build-queue.mjs --dev-wait --label fleet-audit --execution-timeout-ms 240000 -- node --conditions=source --import tsx scripts/fleet-eval/audit.mjs "$DB" "$CUTOFF" "$SCRATCH/before.json"
```

The audit counts a reproduction only when a failed call has the expected
diagnostic and the current validator rejects the matching field. It compares
both published schemas on the same arguments. It also checks calls that
succeeded historically and still pass the server validator for new
rejections. Older contracts can differ. The summary distinguishes these
from failures that still reproduce. A separate `acpSummary` check measures
Agy controls after removing only the display field `toolSummary`. It never
changes the raw counts. No historical input enters the bridge.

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

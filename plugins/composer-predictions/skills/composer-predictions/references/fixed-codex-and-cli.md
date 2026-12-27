# Fixed Codex mode, retries, CLI commands, and diagnostics

## Fixed Codex pool and configuration

**Fixed Codex** checks pooled Codex subscriptions in priority order for every
chat provider, including Claude Code. It skips known model mismatches and tries
the next account after a failed allowance check or HTTP 429. Each account needs
verified included usage and a confirmed zero credit balance. An account marked
ready for ordinary chats may still fail this check. Set the model to `auto` to
pick the best supported model from each eligible account.

Inspect or update the provider and Codex model from the CLI:

```sh
omnyo composer-predictions models --refresh --json
omnyo composer-predictions config --provider codex --model auto --json
```

For Fixed Codex, enable Codex routing in Account Pooler and keep an eligible
subscription connected. Use Composer Predictions settings, the Command Palette,
or `omnyo composer-predictions config` to choose the provider and model
(default `gpt-6.1-sol`, or `auto` for the best eligible pooled model).

## Background execution, retries, and composer UX

In Fixed Codex mode, the server predicts the next message and archive readiness
in the background after successful turns on every provider, including
already-read chats. Opening a chat shows the prepared state in the first paint
from the conversation bootstrap and never requests inference; the
source-validated cache keeps only the latest result per chat and survives
reloads and restarts, so unchanged chats are not regenerated. A prediction takes
several seconds after the turn ends, so the push-notifications plugin holds a
finished-turn notification while the prediction is checking, for at most 30
seconds, and opening the chat from that notification shows the ready suggestion.
Transient machine, transport, readiness and timeout failures retry automatically
after 1, 5 and 20 minutes, and an unavailable machine is retried again when it
reconnects; exhausted allowance retries after 30 and 90 minutes; configuration,
model and version failures wait for an explicit Retry. Typing preserves pending
results, ready suggestions and errors. The suggestion fills the empty prompt box
at its full width as muted text above a "Suggested reply" caption; Send sends it
in one click without focusing the box. After a click in the box it stays as a
lighter shadow with the same controls, Insert or Tab in the empty box inserts it
as an editable draft, Cmd+Z undoes the insert, and typing hides it. Running
turns, submission, dismissal and navigation suppress stale suggestions.

Suggestions display in full, with paragraph breaks and lists preserved. Tab
copies the exact complete text.

## Status and diagnostics CLI

Inspect the cached state without requesting model work:

```sh
omnyo composer-predictions status <thread-id> --json
```

Read the retained last failure without requesting inference:

```sh
omnyo composer-predictions diagnostics <thread-id> --json
```

The `diagnostics` RPC returns the same `{threadId, lastFailure, lastSkip}`
record. `lastFailure` includes failure time, stage, request ID, source sequence,
generation, machine, elapsed time, retry schedule, safe message and allowlisted
native error/HTTP codes. Its `cause` distinguishes SDK/operation timeouts with
their known duration, HTTP status, allowlisted transport codes, native RPC
codes, and fixed native process/output failures. Unknown errors retain only
`kind: "unknown"`; raw error text is never retained. Older records have
`cause: null`. New turns, successful retries and restarts preserve it; the next
failure replaces it and chat deletion removes it. A null record includes
failures before diagnostics were installed. Server logs use the
`Prediction failure:` prefix with this same content-free record.

`lastSkip` records the most recent time a prediction did not run for a chat:
`reason` (`busy`, `queued`, `awaiting-answer`, `closed`, `child`, `hidden`,
`no-environment`, `no-completed-turn` or `changed`), a fixed `message`, the
completed-turn `sourceSeq` and `skippedAt`. A repeated reason for the same turn
is recorded once. Server logs use the `Prediction skipped:` prefix with this
record. A `child` or `no-completed-turn` skip is also the chat's `skipped` work
assessment, with that message as its reason; the chat stays open. `closed` and
`hidden` skips are not published, because archive, visibility and parentage are
not part of the assessment basis and a published skip would outlive its
condition. Never infer the current state from a historical failure; inspect
`status` separately.

## Requesting suggestions (`request`, `--fresh`, `--force`)

Explicitly request a suggestion and wait for the result:

```sh
omnyo composer-predictions request <thread-id> --json
```

`request` reuses the stored prediction while the latest completed turn is
unchanged. Omnyo's automatic compaction of an idle chat before its prompt cache
expires is not a new turn and keeps the stored prediction. The work basis
identifies the conversation, so a verdict stays valid while jobs and other
obligations change; core vetoes the recommendation live while they are open. In
Fixed Codex mode, add `--fresh` to run inference again for that same turn, for
example to compare results after a prompt change. The RPC equivalent is
`request` with `fresh: true`. Each fresh request uses allowance.

In Fixed Codex mode, a finished chat, where no job, callback, loop or child chat
owns the next step, always gets a reply: completed work, a pending decision or
an approval the assistant awaits never leaves it empty. A finished chat's stored
result without a reply is predicted again; a dismissal is kept. Force a reply
while other work owns the next step:

```sh
omnyo composer-predictions request <thread-id> --force --json
```

In Fixed Codex mode, `--force` runs inference now and requires a reply, so a
loop, job or other chat owning the next step no longer causes an omission. The
model still will not repeat the latest request unchanged. Running, queued and
waiting chats refuse a forced request and report why. The RPC equivalent is
`request` with `force: true`; `--force` and `--fresh` cannot be combined. In the
app, the same action is Suggest another reply on a suggestion, Suggest anyway on
an omitted reply, the Suggest a reply button beside Send while nothing is
suggested, and the Suggest a reply command. Each forced request uses allowance.
It needs an Account Pooler that accepts `force`; an older one fails with
“Update Account Pooler to suggest a reply on demand.” while ordinary predictions
keep working.

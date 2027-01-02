# Composer Predictions

`omnyo composer-predictions diagnostics <thread-id> --json` reads the last failure
and last skip without requesting inference. The `diagnostics` RPC returns the same
`{threadId, lastFailure, lastSkip}` record. `lastFailure` retains the failure time, stage, request ID,
source sequence, generation, machine, elapsed time, retry schedule and safe public
message. Native failures include only allowlisted status/error codes and HTTP
status. Chat content, credentials and arbitrary provider diagnostics are excluded.
The record survives new turns, successful retries and restarts until the next
failure replaces it; deleting the chat removes it. The server also logs this safe
record under `Prediction failure:`. A null record means no retained failure,
including failures before this logging was installed.
`lastSkip` records the most recent time a prediction did not run for a chat:
`reason` (`busy`, `queued`, `awaiting-answer`, `closed`, `child`, `hidden`,
`no-environment`, `no-completed-turn` or `changed`), a fixed `message`, the
completed-turn `sourceSeq` and `skippedAt`. A repeated reason for the same turn
is recorded once. Server logs use the `Prediction skipped:` prefix with this record.

Bundled into Omnyo as `omnyo--composer-predictions`. In the plugin settings,
choose **Same chat** (the default), **Fixed Codex via Account Pooler**, or turn
Composer predictions off. Both modes ask for one useful reply by default.
When a question matters, the same draft tells the agent how to answer it and
what to do next. For example, “Which change caused the slowdown? Compare
the traces, fix the regression and rerun the benchmark.”
If you need to choose between options, the draft can ask the agent to recommend
one based on the tradeoff that matters to you. You still make the decision.
If work stalls, the draft should relate the last verified result to the original
goal and help identify the cause. Once the cause is known, it can ask for a fix
and a check that the original failure is gone. The composer can stay empty when
no message would help. A draft never starts work on its own.

Same chat asks the current agent for up to two drafts during its normal turn.
Omnyo shows the first available draft after completion. **Suggest another reply**
uses a distinct saved alternative without a new model call. If no unused agent draft
exists, clicking **Suggest anyway** or **Suggest another reply** runs an
on-demand **Fixed Codex** prediction using eligible pooled Codex allowance
without replacing the agent's completion verdict or Glance card, and fails
clearly if no eligible allowance is available (no canned fallback questions).
If `report_chat_outcome` is missing from a resumed Codex session's tool list,
agents can submit the report and drafts via
`omnyo composer-predictions report --report-stdin`. Existing sessions pick up
the updated instruction when they start or resume with the updated plugin. Fixed
Codex can prewarm a suggestion for an idle, completed chat before you open it. The
composer renders the prepared state in its first paint from the conversation
bootstrap and an app-wide realtime store, so opening a chat never requests or waits
for inference. The suggestion fills the empty prompt box at its full width as muted
text, with paragraphs and lists preserved, above a "Suggested reply" caption. Send
sends it in one click without focusing the box. After a click in the box it stays
as a lighter shadow with the same controls, so it can be read before Insert or Tab
puts it in the draft as editable text; Cmd+Z undoes the insert and brings the
shadow back. Typing hides it, and Escape or the dismiss control dismisses it.
Leaving an empty box restores the suggestion. Desktop auto-focus does not hide it.
Running turns, submission and new turns invalidate the suggestion.

Fixed Codex can suggest a decision or approval the assistant explicitly awaits.
It respects paused work and suggests reviewing unseen material before sending
it outside Omnyo. Ordinary predictions can omit a reply when another job owns
the next step or there is nothing useful to add. Omnyo saves the reason and
reuses that result for the same turn after restart. Dismissals stay in effect.

Both modes support manual suggestions. In Fixed Codex mode, the caption's
Suggest another reply, Suggest anyway on an omitted reply, the composer's Suggest a
reply button and the Suggest a reply command in the command palette all run
inference now and require a reply even while a loop, job or other chat owns the
next step. The model still will not repeat the latest request unchanged. Chats that
are running, queued or waiting for an answer refuse a forced request and say why. `omnyo composer-predictions request <thread-id> --force`
and the RPC `request` with `force: true` are the same action. Each forced Fixed Codex request
uses allowance. Forcing needs an Account Pooler that accepts `force`; an older one
fails with “Update Account Pooler to suggest a reply on demand.” and ordinary
predictions keep working.

In Fixed Codex mode, the server prewarms successful chats on every provider, including already-read chats, at startup, when chat state
changes and every three minutes. It runs one background prediction at a time, bounds each to four minutes and checks the Codex subscription’s included allowance. After a restart, stored predictions for unchanged chats are restored in parallel without waiting behind new inference, and the most recently active chats are predicted first. Pending questions, queued or scheduled messages, and active chat work exclude a chat. Archived chats are skipped, and unchanged idle state is never republished. Running or waiting work the chat owns, such as a job, child chat or callback, delays background inference until it clears. Core vetoes the archive recommendation live while it is open. Eligibility is checked again before accepting the result. Leaving or hiding the composer keeps the shared prediction;
explicit cancellation and dismissal still stop it. Transient machine, transport, readiness and timeout failures retry automatically after 1, 5 and 20 minutes and then every 20 minutes, ahead of the waiting queue. A failure caused by an unavailable machine never exhausts its retries: the three-minute sweep keeps checking it and the machine’s reconnection regenerates it immediately; exhausted allowance retries after 30 minutes and then every 90 minutes until it returns, unless a current assessment or an explicit blocker settles the turn; configuration, model and version failures wait for an explicit Retry.

## Account and allowance

**Fixed Codex** sends chat context from any provider, including Claude Code,
to OpenAI. Enable Codex routing in Account Pooler. It checks subscriptions in
priority order and skips accounts known to lack the selected model. Before
sending chat text, it verifies both included usage and a zero credit balance.
An account with credits or an unknown balance can still run ordinary chats.

If verification fails or Codex returns a rate limit, Account Pooler tries the
next eligible subscription with the same model. If none qualifies, Omnyo shows
the reason and retries on the allowance schedule. Choose **Same chat** to use
suggestions from the current agent without a separate prediction request.

The prediction uses a bounded transcript of accepted inputs and completed
assistant messages. It excludes attachment contents and tool output, and marks
earlier omissions when the history exceeds the budget. The request disables
tools and returns a structured reply and assessment. The prediction uses the
model in Composer Predictions settings, which defaults to `gpt-6.1-sol`. Set
the model to `auto` to automatically pick the best supported model on each
eligible pooled Codex account. Switch providers or models from the **Provider &
Codex models** settings section, the Command Palette, or
`omnyo composer-predictions models` / `omnyo composer-predictions config`.
Cached suggestions and dismissals for unchanged chats remain available.

Fixed Codex returns an advisory archive-readiness verdict. Same chat uses the matching agent outcome report for archive readiness. Answers, investigations, reviews, recommendations, plans and drafts are informational. Either informational work or an action can be ready to archive when the user has received everything requested.
Ready also requires that the whole requested outcome is delivered with proportionate
evidence and no material obligation remains. Earlier commitments and later
corrections still count. A finished plan, audit, draft, preparation step or bounded
handoff does not wait for unrequested implementation or a possible next project.
A missing screenshot, timed-out test or disclosed limit matters only when it
leaves the requested result unestablished. Verified offered updates do not wait
for owner installation unless installation was explicitly requested.

Complete and open reports include `objective` with a short `goal` and a
`status` of `ongoing`, `uncertain` or `fulfilled`. Reuse an outstanding goal
verbatim. Only claim fulfillment with evidence covering all commitments and
any scope changes the user approved. A progress update or a side question can
be answered while the conversation goal remains ongoing. Missing goal evidence
leaves suggestions off. Fixed Codex supplies the same fields in its existing call.

Both assessment paths carry `objective.commitments`. Use a separate task for
each part of each request. Preserve its request sequence and task wording.
Use zero for the latest user request if its sequence is unknown. A verified
task needs distinct evidence. Quote the full sentence of a later, explicit
cancellation naming the task. Local checks use the full redacted requests,
including corrections and compound requests. They bind actions to recent
successful events in this chat, using a citation when provided. A build or
edit cannot prove external delivery. Unsupported operations and ambiguous
evidence withhold suggestions. These conservative English checks can miss
paraphrases and other languages. Missing coverage, older reports without
tasks and more than 64 tasks also leave suggestions off.

No extra prediction runs. Saved tasks use compact triples without evidence
text. Same-chat context skips the current input and packs whole earlier
messages, opening request first, within 2,048 serialized characters of text.
Manual archive
remains available.

The chat’s archive control uses this assessment. External acceptance blocks only when it is
part of the requested finish line; a requested submission is complete after
verified submission. Decisions, approvals, access or work still owed by the user
or agent are not external waits. This advice never authorizes implementation or
archives a chat.

For a completed request, use `kind: "action"` for a verified change or operation and `kind: "informational"` for a delivered answer. An older completion without a kind cannot recommend archiving.

In **Same chat** mode, agents can use `report_chat_outcome` before their reply text to send a CTO-glanceable outcome phrase
and brief verification reason (aim <= 80 characters each, without SHAs, paths,
URLs, commands, HTTP codes, or logs), or a blocker and next step, outside the
visible reply. In **Fixed Codex** mode, `report_chat_outcome` is omitted so the agent does not run end-of-turn bookkeeping tools; the post-turn prediction evaluates archive readiness (and, when Glance is enabled, populates the Glance card) in the same call. Reports apply only to the input and successful turn they came
from. A reported blocker overrides a positive prediction. Reply wording alone cannot set or override a verdict.
For open work, include the next `owner` (agent, user, external or unknown).
If the evidence cannot establish delivery, use `status: "unassessed"` with a
`reason`. For completed work, set `keepOpenReason` only when the user explicitly
wants to keep the conversation open.

When prediction allowance runs out, a current report can supply the
assessment. A previously checked prediction can be reused for the same turn,
conversation basis and assessment version. Without usable evidence, readiness
stays unassessed. Forced suggestions show the allowance failure.

When a completed prediction has no suggested reply, the composer shows
“No suggested reply”, its recorded `noSuggestionReason` and Suggest anyway, except
when waiting on an external event or ready to archive. In those cases, only the
chat status appears, unless the user requested the reply; a requested reply that
the model declines always shows its reason. This reason explains
the omission separately from archive readiness; it does not establish a live
background job or external wait. The `status` and `request` CLI commands and RPCs
include `noSuggestionReason` as a string or null. Null means no omission reason
was recorded, including results cached before this field existed. Those results
show “This prediction did not record why it omitted a reply.” without requesting
new inference. A suggestion, new turn or dismissal clears the omission reason.

The `status` and `request` CLI commands and RPCs expose `archiveReadiness`
(`ready`, optional `kind`, `reason` and `waitingOn`, the external event or null); it is null before a successful prediction. A new turn or queued work clears both assessments. Open work withholds the recommendation in core without touching the stored verdict or suggestion. Background inference remains serial and checks the same allowance as manual predictions. A chat that just finished is admitted at once and shows as checking while it waits for the inference slot, ahead of background sweeps, with the latest finished chat first; the four-minute deadline starts when its inference starts. `request` reuses the stored prediction for an unchanged completed turn; `omnyo composer-predictions request <thread-id> --fresh` (RPC `fresh: true`) runs inference again for that turn, and `--force` (RPC `force: true`) also requires a reply while other work owns the next step.

When Chat Topics is enabled, the same prediction call also picks the one
type-of-work tag from its list that best fits the chat, or none. A pick is sent
once to Chat Topics as a suggestion, which applies only to an untagged chat or
over an earlier predicted tag. There is no extra model call, the composer does not
show the tag, and a reused cached prediction does not suggest again. If the tag
list cannot be read, the prediction runs without tags and logs a warning.

Completed predictions and dismissals persist per chat and exact completed source sequence through plugin reloads and server restarts. Storage keeps only the latest result per chat; failures, queued work and readiness changes never overwrite it, so a chat whose messages are unchanged reuses it instead of regenerating. Deleting a chat removes its row, and startup removes rows for chats deleted earlier. The conversation bootstrap reads that validated cache, and the first read of a chat the server has not checked queues background inference; draft edits never trigger inference. Each readiness operation has its own timeout. Background admission runs once before
inference; final admission still rejects a result for a conversation that moved on.
The result is stored before that recheck, so a failed read cannot discard it, and a
failed background read never replaces a finished verdict or a published skip.

The plugin renders no card of its own. Its bare composer banner publishes the
current state through `useComposer().experimental_setSuggestion`, and Omnyo's
composer draws it: a ready suggestion, "Suggesting a reply…" with a moving shimmer
while inference runs, "Couldn’t suggest a reply" with its message and Retry after a
failure, or "No suggested reply" with its reason. The plugin adds only the Suggest
a reply button, shown beside Send only while it can be used: the draft is empty and
no suggestion is showing in any state, so it never repeats the loading card with a
spinner of its own. Tab copies the exact complete text.

The server-owned `thread.work` summary supplies the composer status and archive
recommendation. Composer Predictions publishes its existing result with the
work `basis` captured before inference through
`sdk.threads.experimental_publishWork`. The basis identifies the conversation: it
moves only on new input, a started turn or a completed turn. Telemetry and restarts preserve a verdict. Job, queue,
interaction, callback and wait transitions can invalidate archive readiness
through the last completed turn without changing the prediction basis. Only
a later normal turn can restore it. Core also checks live obligations at every
read. One completed turn needs one inference. When Omnyo compacts an idle
chat on its own before its prompt cache expires, the stored suggestion and verdict
stay current, and the compaction starts no inference.

Cached predictions require the same completed turn and conversation basis.
Version 3 combined completion with the older archive policy. On upgrade we
keep its drafts, dismissed drafts and explicit requests or waits. Other old
verdicts become Unassessed until a fresh assessment. Reading the cache never
starts a model call. Earlier cache formats require reassessment. Bump `ASSESSMENT_VERSION` in `contract.ts` when assessment rules
change. A failed attempt may reuse a still-current verdict. Reading prediction
state does not start inference. A skipped running chat publishes nothing, and core
reports its live work instead. A chat that background predictions will not assess,
because it is a child or its last turn did not complete, publishes a
`skipped` assessment with the current basis and that reason, once per basis and
reason. It never replaces an available assessment for the current basis, and it
leaves the chat open. The three-minute sweep also visits idle child chats whose
assessment is not yet that skip; it only publishes the skip and never infers.
Failed and disabled states read the current basis when they have none, so their
reason stays visible. A failure names the read that failed: the chat, its turns,
its work status, its machine or the stored prediction.

The composer shows only a current suggestion, inference in progress, a failed
prediction or a recorded omission. Chat status, its reason and next actors belong
to the chat's status strip (Glance), so they appear once. Disabled and skipped
predictions show nothing in the composer; `omnyo composer-predictions status` still
reports their recorded reason. Only a suggestion whose basis matches current work can be inserted or sent.
Archive eligibility comes from the common server projection. Independent
callback, Resources and decision RPC checks have been removed from this plugin.

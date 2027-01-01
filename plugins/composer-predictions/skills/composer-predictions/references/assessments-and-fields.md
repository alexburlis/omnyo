# Archive readiness, Same chat reports, fields, and boundaries

## Archive readiness semantics

The same prediction call returns an advisory archive-readiness verdict and a
short reason. Answers, investigations, reviews, recommendations, plans and
drafts are informational. Either informational work or an action can be ready to
archive when the user has received everything requested. Ready also requires
that the whole requested outcome is delivered with proportionate evidence and no
material obligation remains. Earlier commitments and later corrections still
count. A finished plan, audit, draft, preparation step or bounded handoff does
not wait for unrequested implementation or a possible next project. A missing
screenshot, timed-out test or disclosed limit matters only when it leaves the
requested result unestablished. Verified offered updates do not wait for owner
installation unless installation was explicitly requested.

Complete and open reports include `objective` with a short `goal` and a
`status` of `ongoing`, `uncertain` or `fulfilled`. Reuse an outstanding goal
verbatim. Only claim fulfillment with evidence covering all commitments and
any scope changes the user approved. In objective.commitments include every user message and split compound requests into separate tasks. Reuse each saved requestSeq and task verbatim. Use requestSeq 0 for the latest user request if its number is unavailable. Use verified with specific evidence per task, open for gaps, or cancelled only with an exact quote in evidence and referenceSeq of the later user message dropping it. For command proof cite its completed event in referenceSeq when available. Otherwise use null. Never treat a side answer as finishing other tasks. A progress update or a side question can
be answered while the conversation goal remains ongoing. Missing goal evidence
leaves suggestions off. Fixed Codex supplies the same fields in its existing call.

The chat’s archive control uses this assessment. External acceptance blocks only
when it is part of the requested finish line; a requested submission is complete
after verified submission. Decisions, approvals, access or work still owed by
the user or agent are not external waits. This advice never authorizes
implementation or archives a chat.

For a completed request, use `kind: "action"` for a verified change or operation
and `kind: "informational"` for a delivered answer. An older completion without
a kind cannot recommend archiving.

## Same chat reporting contract

In **Same chat** mode, agents use `report_chat_outcome` before writing their
final reply text to record a CTO-glanceable outcome phrase and brief
verification reason (aim <= 80 characters each, without commit SHAs, file paths,
URLs, commands, HTTP codes, or raw logs), or a blocker and next step, outside
the visible reply. Include `suggestedReply` for the best next action and
`alternateReply` only for a useful distinct alternative. Set each unused field
to null. An empty pair leaves the completion assessment intact.
If `report_chat_outcome` is unavailable in the tool list, run
`omnyo composer-predictions report --report-stdin` with one JSON line
(`{report, suggestedReply, alternateReply}`) in a quoted heredoc. Omnyo stores
the drafts and reads them after the turn. In **Fixed Codex** mode,
`report_chat_outcome` is omitted and readiness/Glance updates run out of band
after the turn. Answer the user normally. Reports apply only to the matching
input and successful turn. A reported blocker overrides a positive prediction.
Reply wording alone cannot set or override a verdict. For open work, include
the next `owner` (agent, user, external or unknown). If the evidence cannot
establish delivery, use `status: "unassessed"` with a `reason`. For completed
work, set `keepOpenReason` only when the user explicitly wants to keep the
conversation open.

When prediction allowance runs out, a current report can supply the assessment.
A previously checked prediction can be reused for the same turn, conversation
basis and assessment version. Without usable evidence, readiness stays
unassessed. Forced suggestions show the allowance failure.

## Omission reasons, `archiveReadiness`, `ask`, and `recap`

When a completed prediction has no suggested reply, the composer shows “No
suggested reply”, its recorded `noSuggestionReason` and Suggest anyway, except
when waiting on an external event or ready to archive. In those cases, only the
chat status appears, unless the user requested the reply; a requested reply that
the model declines always shows its reason. This reason explains the omission
separately from archive readiness; it does not establish a live background job
or external wait. The `status` and `request` CLI commands and RPCs include
`noSuggestionReason` as a string or null. Null means no omission reason was
recorded, including results cached before this field existed. Those results show
“This prediction did not record why it omitted a reply.” without requesting new
inference. A suggestion, new turn or dismissal clears the omission reason.

The `status` and `request` CLI commands and RPCs expose `archiveReadiness`
(`ready`, optional `kind`, `reason` and `waitingOn`, the external event or
null); it is null before a successful prediction. A new turn or queued work
clears both assessments. Open work withholds the recommendation in core without
touching the stored verdict or suggestion. Background inference remains serial
and checks the same allowance as manual predictions. A chat that just finished
is admitted at once and shows as checking while it waits for the inference slot,
ahead of background sweeps, with the latest finished chat first; the
four-minute deadline starts when its inference starts.

Archive assessments also expose `ask` and `recap`. `ask` names the single user
decision, approval, access or information required to continue, or is null when
the user owes nothing. A ready assessment always has a null ask. `recap`
summarizes what the chat accomplished in one terse CTO-glanceable phrase (aim
<= 80 characters, at most 140), omitting SHAs, paths, URLs, commands, and HTTP
codes. Older assessments default both fields to null. Composer Predictions
publishes these fields with the assessment for the server-owned Inbox state and
reason. A private report supplies the outcome or next action as the recap.

## Chat Topics tagging

When Chat Topics is enabled, the same prediction call also picks the one
type-of-work tag from its list that best fits the chat, or none. A pick is sent
once to Chat Topics as a suggestion, which applies only to an untagged chat or
over an earlier predicted tag. There is no extra model call, the composer does
not show the tag, and a reused cached prediction does not suggest again. If the
tag list cannot be read, the prediction runs without tags and logs a warning.

## Timeouts, admission, and transcript boundaries

Each readiness operation has its own timeout. Background admission runs once
before inference and waits for owned running or waiting work to clear; final
admission still rejects a result for a conversation that moved on.

Predictions use accepted inputs and completed assistant messages in source
order. Each input is labelled by sender so the suggestion reflects what the user
writes. Tool outputs, attachments and provider diagnostics stay out of the
transcript. The context is bounded, and earlier omissions are marked. Account
Pooler disables tools and validates the structured response. The conversation
and the prediction are never logged by this plugin.

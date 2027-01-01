# Composer predictions

The protected `experimental_composer-predictions.v1.predict` and `.cancel`
RPCs accept requests from the bundled Composer Predictions plugin. The coordinator
binds the request to a completed chat and checks the work basis before and after
inference.

In **Fixed Codex** mode, Account Pooler checks subscriptions in priority order,
skipping known model mismatches. It requires included usage and a confirmed zero
credit balance even when an account is ready for ordinary chats. A failed
allowance check or HTTP 429 advances to the next eligible account. Cancellation,
source changes and ambiguous failures stop the attempt. **Same chat** reads the
current agent’s suggestion without making a separate prediction request.

Fixed Codex disables tools and validates the streamed response.
The request contains bounded chat text, excluding tool outputs
and attachment contents. It returns an archive assessment and either a suggested
reply or a reason to omit it. Ordinary requests can skip a reply when other work
owns the next step or no useful action remains. Forced requests require a reply.

The composer and its read-only diagnostics show when Codex routing or eligible
allowance is unavailable.

**Experimental. We’re unaware of bans from using this plugin. Provider terms are unclear. Use at your own risk.**

Account Pooler routes new Claude chats to signed-in profiles with quota and routes Codex requests through accounts you own.

## What you get

- Under **Add account**, choose a Mac or Linux worker for Claude Code, or use a ChatGPT device code for Codex. Both support API keys.
- Codex uses priority order, then date added. Chats stay on their selected account while available.
- Reorder accounts in settings with drag handles or Space and arrow keys, or `omnyo pool account reorder <claude|codex> <id>...`.
- Choose a connected machine under Antigravity to check the local CLI quota. Google sign-ins stay on each machine.
- Live account and model-family limits in settings and `omnyo pool status`.
- A routing switch per provider and a per-thread bypass to the thread's own credentials.
- Provider Retry recovery times, Composer Predictions, and selected-account Codex reset credits in the private distribution.

## Routing and cost

Anthropic and OpenAI bill requests served by their API keys. The Codex pool uses available subscription quota before paid API keys.

The default 98% threshold favors accounts below it. Available subscription quota still takes priority over paid fallback. Existing conversations keep their included-quota pin while the provider permits it. Usable subscription allowance takes precedence over reported Claude extra usage or Codex credits. Exhausted accounts are checked before fallback. Codex spending caps allow plan windows and block credits; workspace hard stops block both. The pool never enables extra usage, buys credits, alters limits, or treats reported credit balances as current billing activity.

Pooled requests wait through short rate limits once. Longer limits return Retry-After to pinned conversations while new ones advance. Server, overload and connection errors retry a pinned account twice, then fail over. Model-family limits detour without moving the main pin. A new account is kept after it succeeds. Pins expire after 30 idle minutes; at most 4,096 stay.

Claude sign-ins stay on each machine. The server holds pooled credentials and issues machine-scoped hub tokens. Connection diagnostics exclude credentials and request contents.

## Prompt cache measurements

Stats can show an owner-only summary of reuse drops for routed Codex requests. The pool compares measured requests with the same native session identifier. It keeps at most 512 session entries in memory, using digests to compare the session identifier, instructions and tool definitions. It skips unidentifiable requests and bodies larger than 8 MiB for this comparison. The existing 30-day usage records store only change flags for these comparisons. The report indicates which changes coincided with drops. It does not change routing or send extra requests.

## Predictions and reset credits

Composer Predictions uses a pooled Codex subscription.
The coordinator verifies included allowance and a zero credit balance before
submitting the transcript. Cancellation and source changes stop the request.

Account Usage can inspect reset credits for a selected enabled Codex OAuth account. Redemption requires the user's explicit confirmation and consumes an existing credit. An uncertain manual retry keeps the same account, credit and request ID. There is no purchase flow.

## Nested servers

Nested servers use their own accounts or proxy supported providers through the parent pool with machine tokens. Nested agents never receive the parent token.

## For agents

Run `omnyo pool --help` for commands and `omnyo pool account login <id>` to renew an account. Commands support `--json`.

## Automatic retries

Provider Retry uses pool recovery times. Run `omnyo provider-retry status` or `omnyo provider-retry explain <thread-id>`. See [accounts and routing](skills/account-pool/references/accounts-and-routing.md) and [composer predictions](skills/account-pool/references/composer-predictions.md).

## Credits

Maintained and extended by Omnyo, based on the [account-pool plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/account-pool). Thank you to Michael Yong and the bb contributors for the original work. The upstream code is [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.

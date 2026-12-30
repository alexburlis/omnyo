**Experimental. We’re unaware of bans from using this plugin. Provider terms are unclear. Use at your own risk.**

Account Pooler routes new Claude chats to signed-in profiles with quota and routes Codex requests through accounts you own.

## What you get

- Under **Add account**, choose a Mac or Linux worker for Claude Code, or use a ChatGPT device code for Codex. Both support API keys.
- Codex uses priority order, then date added. Chats stay on their selected account while available.
- Reorder accounts in settings with drag handles or Space and arrow keys, or `omnyo pool account reorder <claude|codex> <id>...`.
- Under Antigravity, see all machines, sign in remotely, and check remaining quota and reset times. Google credentials stay in each machine’s CLI.
- Live account and model-family limits in settings and `omnyo pool status`.
- A routing switch per provider and a per-thread bypass to the thread's own credentials.
- Provider Retry recovery times, Composer Predictions, and selected-account Codex reset credits in the private distribution.
- Owners can open **Request traces** to check Codex interruptions and approval reviews.

## Routing and cost

Anthropic and OpenAI bill requests served by their API keys. The Codex pool uses available subscription quota before paid API keys.

The pool favors accounts below 98% by default. It checks exhausted accounts before fallback and keeps existing pins while allowed. Included quota takes priority over Claude extra usage or Codex credits. Codex spending caps allow plan windows and block credits; workspace hard stops block both. The pool never enables extra usage, buys credits, alters limits, or treats reported credit balances as current billing activity.

Pooled requests wait through short rate limits once. Longer limits return Retry-After to pinned conversations while new ones advance. Server, overload and connection errors retry a pinned account twice, then fail over. Model-family limits detour without moving the main pin. A new account is kept after it succeeds. Pins expire after 30 idle minutes; at most 4,096 stay.

Claude sign-ins stay on each machine. The server holds pooled credentials and issues machine-scoped hub tokens. Connection diagnostics exclude credentials and request contents.

## Prompt cache measurements

Owners can see which changes coincided with lower Codex cache reuse in Stats. The pool compares session, instruction and tool digests in memory for up to 512 sessions. It skips unidentified requests and bodies over 8 MiB. Only change flags enter the 30-day usage records. Measurement leaves routing unchanged and sends no extra requests.

## Predictions and reset credits

Composer Predictions uses a pooled Codex subscription.
The coordinator verifies included allowance and a zero credit balance before
submitting the transcript. Cancellation and source changes stop the request.

In Account Usage, select an enabled Codex OAuth account to inspect reset credits. Confirm to redeem one existing credit. Manual retries after an uncertain result keep the same account, credit and request ID.

## Nested servers

Nested servers use their own accounts or proxy supported providers through the parent pool with machine tokens. Nested agents never receive the parent token.

## For agents

Run `omnyo pool --help` for commands and `omnyo pool account login <id>` to renew an account. Commands support `--json`.

## Automatic retries

Provider Retry uses pool recovery times. Run `omnyo provider-retry status` or `omnyo provider-retry explain <thread-id>`. See [accounts and routing](skills/account-pool/references/accounts-and-routing.md) and [composer predictions](skills/account-pool/references/composer-predictions.md).

## Credits

Omnyo extends the [account-pool plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/account-pool). The original by Michael Yong and the bb contributors is [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.

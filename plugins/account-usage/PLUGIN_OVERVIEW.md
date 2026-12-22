**Experimental. We’re unaware of account bans from using this plugin. Provider terms do not clearly address every use of these features. Use at your own risk.**

The sidebar shows one ring each for Claude and Codex. Each percentage
covers the provider’s combined weekly allowance. Larger plans count more,
even when idle or spent. Hover or tap to see the amount left in standard
plan weeks and the breakdown by account.

One **Pro week** means the weekly allowance on Claude Pro. [Claude](https://claude.com/pricing)
gives Max five times that allowance and Ultra ten times, including former
Max 20x subscriptions. One **Plus week** means the weekly allowance on
ChatGPT Plus. Codex estimates use 10, 20 and 50 Plus weeks for Pro 100,
200 and 500. These are [October estimates](https://arte.itlibra.com/en/articles/chatgpt-pro-plans-comparison)
based on [OpenAI’s allowance changes](https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers).
The new shared limits may differ. The ≈ symbol marks an estimate.

Each subscription counts once, using its freshest current weekly reading.
An amber dot marks a partial total. Details show how many plans counted.
Disabled accounts and accounts without access do not count. Missing, stale,
failed and nonweekly readings stay out of the total. If plan sizes are
missing, the ring uses known sizes where available. If none are known,
details label the equal-weight average. Five-hour limits affect availability
without reducing the amount left for the week.

The ring turns amber at 20% left and red at 5%. A clock marks a
waiting account and shows when it returns, a `5h` tag marks a nearly spent
five-hour window, a refresh arrow marks a stale reading, `–` means no current
reading and `off` a disabled account. The accessible label includes
each provider total and each account. Hover, click or tap to see the details.
On phones, the details open in a bottom sheet. A click keeps hover-opened details open. Each account gets one
line: its plan, a weekly bar with a tick for
the time left in the week, the percentage left, and the next change that
matters, such as when a spent account returns. An amber stretch on the bar
marks an account using its week faster than the week passes. There is no
separate Usage page.
The pending reset-attempt storage key remains stable.

**Sign in again** uses native Claude Code on the profile’s machine or Account
Pooler’s device flow for Codex. Claude subscription denials remain visible
even when quota is available. A successful turn on the same machine and
profile clears the block.

Opening the details checks each enabled Codex OAuth account's reset credits
through Account Pooler and shows a line only for an account that has some, with
the soonest expiry. **Use reset** redeems
the credit that expires first, only after the user confirms. The provider credit ID and
request ID remain stable across an uncertain response and manual retry. Usage
refreshes only after the reset is acknowledged. Automatic retry, paid Fast mode,
new accounts and billing changes are absent.

The server accepts only this built-in caller for the protected reset RPCs and
keeps credentials inside Account Pooler. Startup preserves enabled intent from
the old `account-usage` ID before plugin loading and disables that old registration.
Existing downstream choices take precedence. Normal operation needs no Terminal
or custom launcher.

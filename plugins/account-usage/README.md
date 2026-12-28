# Account Usage

The sidebar shows one ring each for Claude and Codex. Each percentage
covers the provider’s combined weekly allowance. Larger plans count more,
even when idle or spent. Hover or tap to see the amount left in standard
plan weeks and the breakdown by account.

Claude usage comes from native profiles on the coordinator Mac and enrolled
Linux workers. Each row names the machine. Disconnected machines show their
last known reading until they reconnect.
Account Usage reads limits through each profile's Claude Code session, shares
readings for five minutes, and reads them again when you select **Refresh**.
**Sign in again** opens Claude Code’s sign-in for that profile on its machine.
On Linux, run the command in a private terminal there and select **Check sign-in**.
A failed usage check still offers sign-in. When Claude rejects subscription access
on a chat, the affected profile shows **Subscription blocked**. Its quota stays
visible in details but is excluded from capacity until a later chat turn succeeds
on that profile. Check billing or organization access if the block continues.
The first profile check also looks for an existing denial in up to eight
unresolved Inbox failures. Only the profile identifier, machine and denial
time are saved for this check.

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
matters. That is when a spent account returns, a reached or nearly spent
five-hour limit, a model or longer window tighter than the week, or otherwise
the weekly reset. An amber stretch on the bar marks an account using its week
faster than the week passes. Bars sit on a neutral track; an account that is
resting until a reset, or signed out, shows a greyed bar and percentage, and
the account serving a request has a soft glow in its status color. The time
tick is hidden at the very start and end of the week. When every account
shares one email domain, the
names drop it; hovering a name shows the full address and when it was last
used. A refresh control sits in the header. There is no separate Usage page.
The pending reset-attempt storage key remains stable.

Temporary read failures keep the last successful usage snapshot and its original
timestamp visible, labeled Stale or Offline. Account Usage shares concurrent
pool reads and gives each internal read thirty seconds, so a slow answer on a
busy machine is not reported as a failure; a read with no answer by then reports
"no answer within 30 seconds". The display retries snapshot reads after one,
two and four seconds, then returns to its normal 30-second polling. Recovery
cancels pending retries. A confirmed missing or disabled pool clears cached
readings. Provider refreshes and credit resets are never repeated by these
retries.

Failed reads log their operation, method, elapsed time and bounded socket error
causes, including native error codes and connection addresses. Credentials,
headers and request or response bodies are excluded.

**Needs attention** groups accounts with errors or missing access by provider.
Expand it to see each account’s last reading, when available, and repair options.
Hover over a reason for the original provider message. A dead subscription login, such as
an OAuth refresh rejected with `invalid_grant` or `refresh_token_expired`, reads
**Signed out** with **Sign in again**. That starts Account Pooler's re-login
for the same Codex account inside the details. It shows the device code with
**Copy & open** and waits for approval. The sign-in survives closing the details. After it
completes, Account Usage refreshes that account's usage once and shows
**Signed in again**; a failed usage refresh stays visible. Other account errors
read **Unavailable** with **Retry**, which refreshes that account's usage
once. Reset credits stay hidden while an account is signed out. Account Usage
relays these Codex requests to Account Pooler's existing login and refresh RPCs;
it never sees credentials, and only the client may call them.

Opening the details checks each enabled Codex OAuth account's reset credits
through Account Pooler. An account with credits gets a line with their count,
the soonest expiry and **Use reset**; an account without any shows nothing
extra, and screen readers hear that none are available. Listings load
asynchronously and stay cached in memory for three hours across closing and
reopening the details. Reopening shares an unfinished check. The provider refresh
control, an acknowledged reset, or a browser hard reload requests a fresh listing.
A check that exceeds 80 seconds shows a retryable error. Cached credits remain
visible during a refresh.

**Use reset** redeems the credit that expires first, only after the user confirms.
The provider credit ID and
request ID remain stable across an uncertain response and manual retry. Usage
refreshes only after the reset is acknowledged. Automatic retry, paid Fast mode,
new accounts and billing changes are absent.

Account Pooler accepts only this built-in plugin's identity for its protected
reset RPCs and keeps credentials inside Pooler. Startup preserves enabled intent from
the old `account-usage` ID before plugin loading and disables that old registration.
Existing downstream choices take precedence. Normal operation needs no Terminal
or custom launcher.

The Account Usage client RPC `codexRedeemReset` requires `accountId`, a selected
`creditId`, a stable UUID `redeemRequestId`, and `confirmed: true`. App, CLI and
SDK clients must obtain explicit confirmation before calling it. Calls through
other plugins' SDK identities are rejected before forwarding to Pooler. The confirmation field
expresses request intent; it does not prove human presence. Saved attempts from
the previous UI remain manually retryable with their original identifiers because
that UI saved them only after confirmation. No saved attempt retries automatically.

When an account has spent its included allowance and Account Pooler reports
credits, its ring and detail line show the credits left instead of the reset
time, with no warning color while credits remain and red at zero. The provider ring
shows the provider's total credits when no account has included allowance left. Accounts
without a credit reading keep the reset countdown.

Account details show reported credit balances in points or the provider's currency,
including a reported zero, as a compact amount beside the account name, muted
while the account draws from credits and red at zero. Hovering it, or a screen
reader, gives the exact balance. Unlimited credits and available credits with an
unknown balance are labeled separately. Credit readings use their own observation
time and are marked stale after eleven minutes. Missing balances are not inferred
from plan quotas, reset credits, or monthly spending limits. Codex balance amounts
require the matching Account Pooler credit-balance update.

## Speed and allowance measurements

The account details keep **Codex speed** collapsed by default. Expand it
to see median estimated output tokens per second and the number of measured
turns over the last 30 days. Each model appears once, with Standard, Fast and
Ultrafast columns. The **Thinking** selector compares the same effort across
tiers. Above the table, Fast and Ultrafast speeds are shown as multiples of
Standard for the named model. Counts include only turns used in each median.
Stats supplies the measurements across all Codex chats.
Output includes reasoning; recorded tool time is excluded. These are turn-based
estimates, not decoder timings. Missing speed measurements show a plain empty
state instead of zero-completion rows.

Open **Allowance details** to filter allowance observations by account. Stats
does not provide exact usage-to-account attribution, so the panel does not label
its generation speeds as belonging to a particular account.

Allowance readings are observed account-window changes, not exact per-request
charges. Mixed-tier activity, unfinished requests, reset transitions and readings
below the provider's percentage resolution are excluded from comparisons.
Direct usage outside the pool and delayed provider accounting can still affect
an otherwise homogeneous interval. The allowance details flag incomplete
collection. The panel never starts a benchmark or requests extra provider quota
refreshes.

Account Usage's `telemetry` RPC reads Stats `report` and Account Pooler's
`experimental_telemetry.v1.report` concurrently. Its `speedRows` come from Stats;
allowance data comes from Pooler. An unavailable speed source fails visibly
without substituting Pooler's request measurements. The same speed measurements
are available through `omnyo stats report --range month --group model --filter provider=codex --json`.
`omnyo pool telemetry --json` remains the read-only interface for Pooler's
metadata-only request and allowance collector. These reads start no model calls
or provider quota refreshes. No prompts, generated text, response headers or
credentials are retained in Pooler measurement rows.

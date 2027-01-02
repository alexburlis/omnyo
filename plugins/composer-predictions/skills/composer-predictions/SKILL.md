---
name: composer-predictions
description: Inspect or request the next-message suggestion in a completed Codex, Claude Code or other provider thread.
---

# Composer Predictions

## Inspect state first (no inference)

Before requesting model work or opening references, inspect cached state:

- `omnyo composer-predictions status <thread-id> --json` — cached suggestion,
  `noSuggestionReason`, and `archiveReadiness` (no inference).
- `omnyo composer-predictions diagnostics <thread-id> --json` — retained
  `lastFailure` and `lastSkip` (never infer current state from history; check
  `status` separately).

## Same chat vs Fixed Codex

- **Same chat** reads up to two drafts from the current agent's normal turn via
  `report_chat_outcome` before the final reply text (or
  `omnyo composer-predictions report --report-stdin` when unavailable on resumed
  Codex sessions). Send `{report, suggestedReply, alternateReply}` together with
  both draft fields **outside** `report`. Draft one useful next step by default.
  Keep a question that affects the next decision. In that same draft, say how
  to answer it and what to do with the result within the user's scope.
  For a pending choice, help the user decide without assuming consent. For
  stalled work, compare the last verified result with the goal and trace the
  cause before proposing retries. Use null for an unnecessary alternative.
  Leave both drafts null only when no message would help.
  - Completed work: `status`, `kind` (`"action"` for a verified change/operation,
    `"informational"` for a delivered answer/review), `outcome` (≤ 140 chars),
    `evidence` (≤ 140 chars). Aim ≤ 80 chars, no SHAs/paths/URLs/commands/HTTP
    codes/raw logs.
  - Unfinished work: `status: "open"`, `blocker` (≤ 160 chars), next step
    (≤ 140 chars), and `owner` (`agent`, `user`, `external`, or `unknown`).
  - Unestablished delivery: `status: "unassessed"` with `reason`.
  - Keep `keepOpenReason` only when the user explicitly asked to stay open.
  - `--force` switches to an unused saved draft first; otherwise runs on-demand
    **Fixed Codex** without replacing the completion verdict or Glance card, and
    errors clearly if no eligible allowance exists.
- **Fixed Codex** checks pooled Codex subscriptions in priority order for every
  provider (`omnyo composer-predictions models --refresh --json`,
  `omnyo composer-predictions config --provider codex --model auto --json`).
  `report_chat_outcome` is omitted and readiness/Glance run out of band.

## Read the relevant reference

- **Fixed Codex mode, retries, composer UX, CLI `request`/`--force`/`--fresh`,
  Account Pooler requirements, and `lastFailure`/`lastSkip` schemas:** read
  [references/fixed-codex-and-cli.md](references/fixed-codex-and-cli.md).
- **Archive readiness rules, `kind`, `noSuggestionReason`, `archiveReadiness`,
  `ask`, `recap`, Chat Topics tagging, and transcript/timeout boundaries:** read
  [references/assessments-and-fields.md](references/assessments-and-fields.md).

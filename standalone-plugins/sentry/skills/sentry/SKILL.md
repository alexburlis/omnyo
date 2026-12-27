---
name: sentry
description: Inspect Omnyo Sentry routes and runs, or complete the one Sentry investigation owned by this chat.
---

# Omnyo Sentry

## Inspect status first

Before opening references or acting, inspect live readiness and scope:

- `omnyo sentry status --json` and `omnyo sentry doctor --json` for readiness.
- `omnyo sentry routes list --json` and `omnyo sentry runs list --json` for
  bounded execution state.
- For an owned investigation, call `sentry_run_context` first.
- For State Machines maintenance, run `omnyo sentry workflow status --json`.

Routes are explicit project, host, repository, base ref and delivery contracts.
Never infer a different target. Use protected plugin settings for an existing
Sentry credential; never put credentials in command arguments, chat, logs, or
route files.

## Shared solver policy

Solve issue, Solve all and their package workers receive both this adapter and
[solve-sentry-issues](../solve-sentry-issues/SKILL.md). The shared skill owns
investigation, intended development targets, diagnostics, verification and
Sentry dispositions. This adapter owns tool usage, route scope, worker
ownership, review, publication permissions and continuation. Narrower execution
permissions never authorize a production effect forbidden by the policy.

## Core execution rules

- **Single execution slot:** only one Sentry run holds the slot at a time. A
  step refused before its worker starts stops with nothing to reconcile.
  "Outcome unknown" means inspect that step's worker and receipts before
  cancelling or retrying.
- **No independent push/PR:** submit through `sentry_finish_run` (not
  `git push` or manual PR creation). Review locally for at most two rounds.
- **Merge/triage/production gates:** merge only when plugin settings enable it,
  the completion tool verified the exact reviewed commit, reviewer approved, and
  required CI passed. Never deploy production without explicit user request.
  Change Sentry state only when triage is enabled, after result submission, and
  only for assigned issues.
- **State Machines workers:** follow the finite stage prompt and use only
  `sentry_workflow_result`. Do not start a goal, another solver, push, merge,
  publish, or change issue state from that worker.
- **Worker reporting:** finish with accepted result, review verdict, commit or
  PR and merge state, per-issue disposition, development target, deployment
  state, and limits.

## Read the relevant reference

- **Owned investigation (`sentry_run_context`, `sentry_finish_run`, findings,
  merge/triage gates) and diagnostics awaiting a release
  (`sentry_wait_for_diagnostics_release`):** read
  [references/investigation-and-diagnostics-hold.md](references/investigation-and-diagnostics-hold.md).
- **State Machines maintenance, webhook, route CLI operations, and project-wide
  Solve all investigations:** read
  [references/workflows-and-routes.md](references/workflows-and-routes.md).

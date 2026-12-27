---
name: solve-sentry-issues
description: Audit and clear Sentry issues across an app's projects by reusing existing fixes, repairing the active development version, adding missing diagnostics, and reconciling issue states without automatic production deployment.
disable-model-invocation: true
---

# Solve Sentry Issues

Bring the requested app's Sentry queue to zero unresolved issues through
verified repairs and defensible dispositions. Every issue needs a treatment; a
clean count must not conceal a current actionable failure. A read-only audit
stops at findings. A request to fix or clear the queue includes local
implementation, verification, and scoped issue updates unless restricted by the
user. Do not expand to unrelated projects or settings.

Follow the repository's diagnostic and access standards for the affected
boundaries. Use existing authenticated Sentry tools and accounts. Never expose
credentials or raw user payloads. If access is missing, report the precise
limitation without treating it as an empty queue. Verified repairs may be
resolved in their intended future version before deployment; this is distinct
from claiming the exposed product is already repaired.

## 1. Establish the development target before editing

Identify the app, its related Sentry projects, and the local version actually
being developed. Record the repository/worktree, branch, version or milestone,
and decision source. Keep the affected shipped version separate from the
intended repair version.

Do not assume `main`, the newest release tag, or the deployed version is the
development target (e.g., if established work is an app's 2.0 development
version, all fixes belong in 2.0; a 1.x event does not authorize a 1.x patch,
backport, or hotfix). Inspect local changes, Git history, regression tests, and
checked-out branches/worktrees before implementing so verified fixes are reused
rather than duplicated. Preserve foreign uncommitted work. Ask one concise
question if the target remains ambiguous while continuing independent inventory.

## 2. Production deployment requires a specific request

This workflow does **not** automatically deploy, publish, release, submit,
install, restart, or activate a production artifact — even if the repository
normally grants standing automatic-delivery authority. Requests to fix issues,
finish cleanup, or reach zero unresolved are not production-deployment requests.
Do not push a branch that automatically deploys production without that
authority. Production deployment is not required to mark a verified
future-version repair resolved. Provider settings, new release records, paid
analysis, alert recipients, and infrastructure keep their own authority rules.

## Read the relevant reference

- **Full-app inventory, causal grouping, evidence labels, treatment table, and
  bounded diagnostics/privacy rules:** read
  [references/investigation-and-diagnostics.md](references/investigation-and-diagnostics.md).
- **Verification checks, version-aware Sentry reconciliation dispositions, and
  completion report format:** read
  [references/verification-and-reconciliation.md](references/verification-and-reconciliation.md).

# Inventory, causal investigation, and bounded diagnostics

## Inventory the whole requested app

Map each in-scope Sentry project to its repository, runtime and reporting
entrypoint. Include the app's relevant browser, server, worker, mobile,
desktop, CLI and plugin surfaces. Use existing accounts, SDKs and integrations.

Retrieve all unresolved issues in every identified project. Follow pagination
and verify query, environment and time-range limits; do not silently substitute
a recent window for the full queue. Review relevant resolved/archived groups for
recurrence, duplicates and unfinished prior fixes. Record starting counts and
inaccessible scope. Missing access, a capped response or no matching search
result does not prove zero.

For each causal group, retain a compact row: project/issue IDs, affected
runtime and release, representative safe evidence, current relevance, intended
repair target, existing-fix location, cause/confidence, treatment, verification
and final disposition. Preserve important low-volume failures even when no user
identity is available.

## Investigate and implement by causal group

Group related issues by demonstrated or plausible common cause, not title alone.
Use parallel agents for independent groups when available. Give each an
explicit development target, allowed files, evidence, verification requirement
and side-effect limits. One owner integrates shared changes and reconciles
Sentry.

Use precise evidence labels:

- **Reproduced:** a harmless test or actual local path demonstrated the failure.
- **Proven by inspection:** an exact source, artifact or deterministic data-flow
  path establishes the defect and intended behavior.
- **Hypothesis:** plausible but not established; state the missing proof.

Trace representative failures through the original release, safe stack/symbols,
logs and source. Inspect the strongest contrary explanation before dismissing a
failure. A quiet observation window, old last-seen date, green health endpoint
or unrelated passing test does not prove a fix. An unsupported old release may
still have active users; record exposure separately from the chosen development
target.

Before implementing each group, verify existing fixes in local changes, Git
history, regression tests, and checked-out branches/worktrees. A commit title
or agent's completion claim is insufficient. Reuse a verified repair already in
the target. If it exists only elsewhere, integrate it into the established
target with the project's normal ownership rules and reverify it there. Do not
duplicate it or overwrite foreign work. Preserve another agent's uncommitted
repair; do not silently commit or replace it. A fix on another branch is not a
completed repair of this target.

Give every group one concrete treatment:

| Finding                                                             | Required work                                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A matching repair is already in the target                          | Verify the causal change and focused coverage; reconcile Sentry without another implementation.                                      |
| A matching repair exists only in another development branch         | Integrate safely into the target and verify the combined source before resolving.                                                    |
| The defect is proven                                                | Fix the first broken ownership, state or data-flow boundary; add meaningful regression coverage.                                     |
| The event is expected or harmless                                   | Narrow or remove incorrect capture at the outcome owner while retaining genuine failures.                                            |
| A transient failure can recover safely                              | Use bounded recovery without duplicating user actions; report terminal failure rather than each retry.                               |
| The cause remains unknown                                           | Exhaust bounded safe investigation, identify evidence that separates plausible causes, and repair that diagnostic gap in the target. |
| The report is obsolete or an exact duplicate                        | Establish the evidence and canonical owner; archive/link without deleting history.                                                   |
| The correct behavior needs a product decision or unavailable access | Name the exact blocker and continue independent groups.                                                                              |

A current consequential, reproducible failure remains actionable when its cause
is unknown. Instrumentation is a completed diagnostic repair, not proof that the
underlying product defect has been fixed. Avoid speculative behavior changes.

## Keep diagnostics useful and bounded

Prefer one report at the terminal outcome owner. Preserve useful original safe
frames and exact release/runtime identity. Add fields only when they distinguish
plausible causes or choose the next repair: operation, stage, failure category,
status/transport code, attempts, recovery outcome and bounded counts/timings.

Exclude actual cancellations, expected rejection, recovered retries and routine
activity from error incidents. Preserve unexpected exceptions, fatal failures,
persistent outages, data-integrity failures and important low-volume failures.
Do not blanket-filter network errors, timeouts, 5xx responses or unknown
exceptions. Check grouping, deduplication, symbols and alert transitions when
they affect the changed path. Do not add verbose Logs, tracing, replay or
another pipeline by default.

Respect existing consent and withdrawal behavior. Keep credentials, user
content, request bodies, private paths, sensitive identifiers and unrestricted
objects out of the final serialized payload. Validate the outbound envelope,
not just caller inputs. Use the existing local diagnostic/support path for
evidence that cannot go to Sentry.

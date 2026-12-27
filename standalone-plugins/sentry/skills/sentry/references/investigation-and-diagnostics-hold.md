# Owned investigation and diagnostics awaiting a release

## Owned investigation

Call `sentry_run_context` first.
Read the route's repository and parent instructions. Establish the intended
version before editing; if it differs from the route's base, report the mismatch
without changing the route or editing a different target. Preserve other agents'
work and existing owners.

Commit owned changes locally and obtain the independent review in the launch
prompt before `sentry_finish_run`. Fix valid findings for at most two review
rounds; leave unresolved findings visible. A report without code needs no review.

Submit the structured result through `sentry_finish_run`; do not push or open a
PR independently. The tool reruns the route's checks and can publish only its
enabled exact draft-PR target. Before submission, inspect push and PR
automation. A route permission does not authorize a production deployment
triggered by that push. Keep the local repair and report the deployment gate
when production permission is absent.

Use `fix-ready` for a proven source repair with its original proof and owned
commit. A proven diagnostic-gap repair may also use `fix-ready`, while the
original incident's cause stays explicitly unknown in `rootCause` and
`limitations`. For grouped work, keep that incident's finding `blocked` unless
the incident itself was proved fixed. Use `no-fix`, `needs-evidence` or
`blocked` for report-only results. Never equate accepted code or a diagnostic
improvement with a repaired incident.

A refused submission records nothing; report its reason. A fix-ready result
requires the execution slot; after release, Retry selects the retained owner.
A stopped turn pauses the run. Do not duplicate a worker or replay publication.

Merge only when the plugin settings enable it, the completion tool verified the
exact reviewed commit, the reviewer approved it and required CI passed. Do not
merge if that would deploy production without the user's explicit request.
Never bypass branch protection or merge a PR this run did not create.

Change Sentry state only when the run enables triage, after its result is
recorded, and only for assigned issues. Follow the shared skill's version-aware
dispositions, including verified repairs in the intended development version
that are not merged or deployed. Verify the actual future-release condition and
read back every change. When triage is disabled or the API cannot safely express
the condition, report the intended disposition and limitation. Do not replace it
with unconditional resolution.

## Diagnostics awaiting a release

For eligible diagnostics-only work, record a blocked finding with the exact
Sentry release in `diagnosticsRelease`. Cite a committed regression shared by
the finding and the reproduction, and run the exact configured route check that
exercises it. After `sentry_finish_run` verifies the commit, call
`sentry_wait_for_diagnostics_release`. Use the tool's returned state as proof.
The original incident stays unresolved.

The plugin verifies a version-named release's source commit and finished
deployment in the route's exact project and environment. A release named by the
full verified commit or repository name plus that commit uses matching project
and environment telemetry. The plugin keeps an owned temporary archive while
waiting and restores notifications when that build ships. The archive expires if
verification or renewal becomes unavailable. Preserve alerts for active
consequential failures and keep notifications active if the exact build cannot
be identified. Report any pending or interrupted hold with its reason.

## Worker reporting

Finish with the actual accepted result, review verdict, commit or PR and merge
state, per-issue disposition, development target, deployment state and limits.

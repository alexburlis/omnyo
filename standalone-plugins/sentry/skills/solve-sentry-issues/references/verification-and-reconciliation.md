# Verification, version-aware reconciliation, and completion

## Verify the repair in the intended version

For each change, rerun its original reproduction or causal check and the focused
tests covering failure, recovery and material negative cases. Exercise real
initialization/serialization boundaries where mocks cannot prove the behavior.
Verify that added diagnostics actually separate the relevant causes. Include
privacy, duplicate suppression and consent controls for changed reporting paths.

Use the repository's required formatter, lint, typecheck and appropriate build
checks. One integration owner verifies the combined target. Reuse valid evidence;
do not launch broad suites per agent or repeat unchanged failed checks
indefinitely. Separate product regressions from test/tool limitations. Preserve
source, user data, foreign changes and existing recovery inputs; clean up owned
disposable output.

Perform local builds, focused tests, permitted integration and commits. Prepare
the exact reviewed version, source and affected surfaces before requesting any
missing production permission. Deploy only when the user specifically requests
that production effect or confirms that concrete proposal. Honor narrower
limits.

## Reconcile Sentry against the correct version

Use supported issue APIs and read back each status and condition. Every worked
issue needs an explicit disposition, including issues earlier agents already
fixed.

- **Verified fix already exposed:** resolve against the actual fixed release
  using its matching artifact and behavior evidence. Continued matching failures
  on that release require renewed investigation.
- **Verified fix in the intended development version, not deployed:** mark it
  **resolved in the intended next version**, using Sentry's supported
  future-release resolution. Record the exact target version/milestone, branch,
  commit (or explicitly uncommitted source state), tests and “not deployed” in
  the issue note. This includes an earlier agent's verified fix. Do not
  describe production as fixed or deploy it to obtain a resolved status.
- **Future-release identity:** prefer a condition tied to the intended release.
  Use generic “next release” only if the app's release/project/channel ordering
  reliably makes that the intended version. Another branch's hotfix, internal
  build or unrelated component must not accidentally satisfy it. Verify the
  actual condition on readback. If the available API cannot represent it safely,
  state the precise limitation and intended disposition; do not substitute
  unconditional resolution or invent a released artifact.
- **Expected, obsolete or duplicate:** archive/link with the evidence-backed
  reason and canonical issue where relevant. Do not delete historical events.
- **Historical unknown with diagnostics repaired:** for an explicit
  zero-unresolved request, conditionally archive only when further current
  investigation has no justified next step. Record the unknown cause, missing
  evidence, verified new diagnostics, their target version and whether they are
  deployed, plus the return condition. Prefer reopening on the next relevant
  occurrence when supported. Verify that same-group recurrence and newly grouped
  failures remain actionable. This route excludes current recurring or
  reproducible consequential failures; undeployed diagnostics alone do not
  justify pausing those production incidents.
- **Current unresolved defect or real blocker:** keep an honest nonterminal
  state. State what remains and why. An empty queue does not override evidence
  or authority.

A future-version resolution is a verified source disposition, not a claim that
old installed versions cannot recur. Preserve actionable recurrence and alert
behavior. Do not mutate alerts or project settings merely to support a
preferred queue count; prepare a precise proposal if an essential change lacks
authority.

## Completion

Rerun the full unresolved query for every in-scope project with pagination and
range checks. Read back issue conditions, not only aggregate counts. Do not
claim zero if inventory, access or status synchronization is incomplete.

Report concisely:

- Starting and ending counts per project, including future-version resolutions.
- A group table with cause/uncertainty, reused or implemented repair, target
  branch and version, proof, exposure state and final Sentry disposition.
- Exact blockers, unsafe/unsupported status conditions and any production decision
  still needed. A withheld deployment alone does not make local repair
  incomplete.
- Links to the verified changes and retained evidence, and cleanup status.

Distinguish inventory complete, source repair verified, diagnostics added,
Sentry synchronized, diagnosis paused awaiting evidence, and production
deployed. Finish all authorized independent work. Never claim a historical cause
is proved because diagnostics were added, or hide a current failure solely to
reach zero unresolved.

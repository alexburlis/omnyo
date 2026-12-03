import type { WorkflowPreview } from "./weekly-content-feed-preview";

export const sentryAutoSolvePreview: WorkflowPreview = {
  company: "Sentry Auto-Solve",
  sheetTitle: "Auto-Solve pipeline",
  sheetCountLabel: "7 stages",
  context:
    "An illustrative run that polls Sentry every 10 minutes or wakes on a signed Sentry issue webhook, replicates the failure in an isolated worktree, fixes and reviews it, opens or auto-merges a PR, and updates Sentry.",
  evidence: [
    "Reproduction test ran and failed on base commit before any production code edits.",
    "Fix diff kept minimal inside an isolated git worktree branch sentry/auto-api-418.",
    "Full unit suite and typecheck passed after the final edit; independent reviewer approved.",
    "Sentry comment recorded with PR #142 link and issue marked resolved in next release.",
  ],
  days: [
    {
      day: "01 Poll",
      topic: "Check Sentry issues & route filter",
      format: "Webhook / 10m",
      angle:
        "Match unresolved issues against severityFilter, dailyLimit, and routeId without blocking manual chats.",
    },
    {
      day: "02 Repro",
      topic: "Replicate bug before fixing",
      format: "Isolated agent",
      angle:
        "Run a failing test or reproduction command inside a fresh git worktree (configurable via requireReproduction).",
    },
    {
      day: "03 Solve",
      topic: "Patch root cause & pass checks",
      format: "Isolated agent",
      angle:
        "Implement the smallest fix, run repo verification commands, and commit to the issue branch.",
    },
    {
      day: "04 Review",
      topic: "Independent read-only review",
      format: "Separate agent",
      angle:
        "Inspect the exact diff, reproduction proof, and edge cases; request fixes once if rejected.",
    },
    {
      day: "05 Deliver",
      topic: "Local commit, PR, or auto-merge",
      format: "Configurable",
      angle:
        "Keep local commit only, open a draft or ready PR against targetBranch, or auto-merge with squash/merge/rebase.",
    },
    {
      day: "06 Triage",
      topic: "Update Sentry issue state",
      format: "Comment / Resolve",
      angle:
        "Leave an idempotent note, resolve immediately, resolve in next release, or skip Sentry mutation.",
    },
    {
      day: "07 Clean",
      topic: "Clean worktree & continue queue",
      format: "Auto-cleanup",
      angle:
        "Remove the temporary worktree cleanly and either loop cleanly (skip-and-continue) or pause for human review.",
    },
  ],
  draft: {
    title: "fix(API-418): guard null session cursor on paginated replay",
    paragraphs: [
      "Reproduced via `vitest run tests/session-pagination.test.ts` on base commit 9a14e2c: passing `cursor: null` threw TypeError inside `decodeCursor` before reaching the empty-page branch.",
      "Updated `decodeCursor` to treat missing or nullish cursors as an initial page request and added a regression test covering explicit `null` cursors from mobile clients.",
      "Delivery mode `pr-auto-merge` pushed branch `sentry/auto-api-418`, opened PR #142 against `release`, confirmed CI green without bypassing branch protection, and squash-merged commit `c48d901`.",
    ],
  },
  review: {
    originalClaim:
      "Swallowing invalid base64 cursors avoids all pagination 500s.",
    evidence:
      "Returning an empty cursor silently on malformed strings masks client bugs instead of rejecting invalid tokens.",
    decision:
      "Revise: narrow the nullish guard in decodeCursor and keep malformed tokens returning 400.",
    revision:
      "Handle null | undefined explicitly before base64 decoding while keeping validation strict on malformed strings.",
  },
};

# Sentry investigations inside Omnyo

Inspect open Sentry issues inside Omnyo and spin up a brand-new investigation chat on every click, or delegate scheduled auto-solving to State Machines.

## What Sentry owns

- **Live issue inbox**: Open errors per watched project with culprit, event count, affected users, severity filter, and search/sort (`Latest` / `Most events`).
- **Instant fresh chats**: Clicking **Solve**, **Solve all**, or **Start from a Sentry issue link** always launches a new visible Omnyo chat immediately with scrubbed stack traces and route metadata — never blocked behind background queues or stale runs.
- **Project routing & credentials**: Sentry token, region, project discovery, local repo + branch mapping, and signed webhook receiver (`/webhook`).
- **Execution primitives**: Host git worktree setup, PR creation, optional auto-merge without bypassing branch protection, and idempotent Sentry comments/triage used by State Machines.

## Background auto-solving via State Machines

Connect Sentry to the configurable **Sentry Auto-Solve** template in State Machines for hands-off remediation:

- Checks for new issues every 15 minutes by default and wakes immediately when a signed Sentry webhook arrives. Existing configured intervals stay unchanged.
- Replicates the issue before patching, runs repo verification checks, and performs an independent read-only code review.
- Fully configurable in State Machines: delivery mode (`local`, `draft-pr`, `pr`, or `pr-auto-merge`), target branch, merge method (`squash`, `merge`, `rebase`), reproduction/review toggles, Sentry triage policy, severity filter, failure behavior, and daily limit.

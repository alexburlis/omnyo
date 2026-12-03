# State Machines

Build finite-step, repeatable workflows stored in local SQLite with explicit state transitions, timers, webhook signals, inline configuration, and recovery receipts.

- Author and customize workflow state graphs visually in the State Machines editor or via `omnyo state-machines` CLI and RPC tools.
- Start quickly from built-in configurable templates — including **Sentry Auto-Solve** (10-minute polling + signed Sentry webhook wake, replicate-first debugging, independent review, and configurable local commit / draft PR / PR / auto-merge delivery) — or import a shared `.state-machine.json` workflow.
- Publish immutable versions tied to a persistent project checkout while running instances keep their pinned version across draft edits.
- Track every run in a dedicated home chat with nested agent steps, editable config parameters, structured stop gates, pause/resume controls, and zero LLM idle wait cost.

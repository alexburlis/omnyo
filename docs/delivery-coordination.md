# Delivery, Restart, and Release Coordination

Omnyo separates **runtime delivery** (`omnyo-app` + server + daemon + bundled plugins), **web-only hot-swaps**, and **plugin updates** while coordinating active agent turns cleanly.

## Runtime Updates, Soft-Drain, and Auto-Retarget

- **Packaged commit visibility:** Packaged/private server runtimes read `app/dist/web-build.json` (`sourceCommit`) at startup and expose `current.commit` via `/api/v1/system/app-update` and `getCurrentCommit()`.
- **Explicit and automatic soft-drain:** Passing `drainNewTurns: true` (`omnyo updates app apply --drain` or `Drain after current turns` in Settings -> Updates) immediately pauses new agent turns (`draining` step `"Draining for restart"`) without interrupting running turns. Normal `"Update when idle"` private updates automatically escalate to soft-drain after 5 minutes if running chats remain active, and `private-idle-updates` escalates via `omnyo updates app apply --drain --no-wait` after 15 minutes (`OMNYO_IDLE_SOFT_DRAIN_AFTER_MS`). Running turns are never stopped unless forced (`--force` / `confirmInterruptingThreads: true`).
- **Auto-retarget during wait:** If a strictly newer approved private manifest arrives while a private update is waiting for idle (or fails preflight because the old manifest was superseded), `AppUpdateService` automatically cancels the stale staged update and stages the newer approved release while preserving `drainNewTurns`.

## Hot-Swap Conflict Guards

Web and plugin hot-swaps are blocked once the runtime begins draining or restarting for an update so active sessions do not drift off the approved delivery snapshot:

- `WebUpdateService.begin`, `apply`, and `rollback` reject with `409 app_update_in_progress` when `publicationBlocked()` (`isServerRestartDraining(db)`) is true.
- `scripts/private-web.mjs` checks `omnyo updates app status --json` before building/uploading and stops if coordinator status is unavailable or a restart is in progress. Retry after restart or verify that a newer approved runtime offer contains the change.
- `POST /api/v1/plugins/:id/update`, `POST /api/v1/plugins/install`, and `POST /api/v1/plugins/reload` reject up front with `409 app_update_in_progress` when `isServerRestartDraining(deps.db)` is true, while `plugin-updates.ts`, `plugin-service.ts` (`reload`), and `plugin-activation.ts` also enforce the drain guard at the service boundary.

## Outcome Waits and Question Auto-Retirement

Instead of guessing from timers or `main` commit hashes, agents can wait directly on delivered state or auto-retire stale questions:

- **`coordinator-commit:<40-char-sha>`** (`approval: "none"`): satisfied once the running coordinator commit equals or descends from `<sha>` (`git merge-base --is-ancestor`). Checked immediately on `omnyo wait` registration and on sweeps.
- **`web-commit:<40-char-sha>`** (`approval: "none"`): satisfied once the active web generation (or packaged baseline `sourceCommit`) contains `<sha>`. Checked immediately on `registerWait`, on `webUpdate` generation changes, and on sweeps.
- **`git-contains:<hostId>:<40-char-sha>@<ref>:<absolute-repo-path>`** (`approval: "owner"`, `plugins/wait-sources`): polls `git merge-base --is-ancestor` on a target machine ref.
- **Question `obsoleteWhen`:** Native questions (`omnyo question` / `AskUserQuestion`) accept `obsoleteWhen?: string[]` of up to 5 approval-free (`approval: "none"`) event keys. Satisfied keys suppress initial opening (inserting directly as `withdrawn`) or auto-withdraw open questions when the corresponding event fires or sweeps complete.

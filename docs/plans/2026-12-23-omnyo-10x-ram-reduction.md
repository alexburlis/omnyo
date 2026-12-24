# Omnyo 10x RAM Reduction Plan (Omnyo-Only, ToS-Compliant)

## Plan Metadata

Schema: 2
Kind: refactor
State: executing
Risk: high
Boundary: external-or-stateful
Mutation: local

## Purpose / Big Picture

Reduce Omnyo's steady-state and per-agent RAM footprint by roughly 10x on macOS, Linux, and Windows hosts (~33.2 GB measured -> ~3.1 GB target; core Omnyo + provider stack ~18.9 GB -> ~2.0 GB) so 16-36+ concurrent agent threads run comfortably inside 48 GB RAM with minimal swap and zero orphaned background processes, while strictly honoring OpenAI, Anthropic, and Google Antigravity Terms of Service.

Success is observable through `top -l 1 -stats pid,mem,cmprs`, `vmmap -summary`, `omnyo leftover-processes usage --json`, zero PPID=1 bridge or `agy acp` orphans after host-daemon restarts, and passing Omnyo build-queue test, typecheck, overlay, and user-action performance checks (< 300 ms).

## Scope Contract

Requested outcome: Independently shippable, verified Omnyo pull requests cutting Omnyo-controlled and Omnyo-managed provider/task RAM footprint toward a 10x reduction (~33.2 GB -> ~3.1 GB total; ~18.9 GB -> ~2.0 GB core stack).
In scope: `/Users/alex/projects/omnyo` only (`packages/db`, `packages/process-utils`, `packages/omnyo-app`, `packages/agent-runtime`, `packages/provider-bridge-acp-next`, `apps/server`, `apps/host-daemon`, `apps/desktop`, `apps/app`, `plugins/account-pool`, `plugins/provider-codex`, `plugins/provider-claude-code`, `plugins/team-chat`, `plugins/concurrency-limit`, `standalone-plugins/canvas`, `standalone-plugins/leftover-processes`).
Out of scope: Non-Omnyo desktop apps (`CleanMyMac X`, `Dia`, macOS daemons), machine-local dotfiles and brokers outside Omnyo (`~/.codex/config.toml`, manual `~/.codex/thread_history_1.sqlite` pruning, `~/.codex/mcp-brokers/alex-tools-broker`, the RunShelf app itself), `agy acp` multi-session sharing (Track 5b permanently dropped for maximum Antigravity conservatism), Claude CLI process pooling, private overrides, version bumps, and releases.
Authority: User authorized saving and validating this `rev-2026-12-23-v2` ExecPlan after both high-risk review lanes closed, then implementing, verifying via Omnyo's singular build queue, and opening PRs against `main` for Tracks 1, 2, and 3 only. Tracks 4, 5, and 6 remain documented future milestones requiring separate execution turns. Merging and releasing remain out of scope.
Acceptance signal: ExecPlan passes `validate_execplan.py --schema v2`; Tracks 1, 2, and 3 pass lint/format, `pnpm verify:change --fail-fast --typecheck` (plus `--overlays` for Track 3), and open clean PRs against `main` with zero unresolved blockers; subsequent Tracks 4-6 plus soak benchmark confirm >= 8x core stack reduction with zero cross-user or cross-account daemon sharing.

## Current Facts and Sources

Measured live baseline on `Mac Pro` (Apple M4 Pro, 14 cores, 48 GB RAM, 2026-12-23):

- System RAM: 47.38 / 48.00 GB used (98.7%), 10.18 GB swap used, 44.31 GB compressed, Load Avg 145, 16 active threads. Idle fleet capacity: `3090 Fedora` (1.62 / 15.53 GB used) and `5080` (8.88 / 31.73 GB used) at 0 threads.
- Omnyo Server (`omnyo-app/server/dist/index.js`, uptime 16h): 3,128 MB footprint (5.3 GB peak). Causes: `packages/db/src/connection.ts` defaults (`SQLITE_CACHE_SIZE_KIB = 262_144`, `SQLITE_MMAP_SIZE_BYTES = 1_073_741_824`); `apps/server/src/services/threads/timeline-worker.ts` (up to 4 read + 1 write `worker_threads`, 10m `IDLE_MS`, 64 MiB SQLite cache + 256 MiB mmap + 48 MB JS memos each); `apps/server/src/services/system/idle-memory-maintenance.ts` starved by 5s HTTP `POST /internal/machine-health` (`apps/server/src/server.ts`) and 25s client WS `{ type: "ping" }` (`apps/server/src/ws/client-protocol.ts`); `plugins/account-pool/src/history.ts` (`CACHE_BYTES = 256 MiB`, `MAX_HISTORY_BYTES = 128 MiB`, `MAX_HISTORY_PATCH_BYTES = 32 MiB`) instantiated in both server and `apps/host-daemon/src/machine-auth-proxy.ts`; eager `sharp` load in `standalone-plugins/canvas/lib/media.ts`; uncapped `sharp` in `apps/server/src/services/threads/timeline-image-dimensions.ts`; no V8 `--max-old-space-size` flags in `packages/omnyo-app/src/launcher.ts`.
- Host Daemon and Workers (~2.12 GB across ~40 Node processes): `apps/host-daemon/src/runtime-manager.ts` (1 `AgentRuntime` + bridge per `environmentId`); `apps/host-daemon/src/workspace-read-client.ts` (4 unshared pools, eager standby at `apps/host-daemon/src/app.ts`, non-expiring `mutator.reader`); `apps/host-daemon/src/plugin-host-manager.ts` (1 Node process per plugin); nested launchd supervisors.
- Providers (9.16 GB Codex + 1.68 GB AGY ACP): `plugins/provider-codex/src/bridge/bridge.ts` spawns 1 `codex app-server` per thread (15-16 live; PID `42565` at 1.52 GB footprint / 2.0 GB peak) bound to per-thread `CODEX_POOL_AUTH_TOKEN` from `plugins/account-pool/src/server.ts`; `plugins/provider-codex/src/bridge/subagent-unload.ts` checks global `thread/loaded/list` post-turn only; `packages/provider-bridge-protocol/src/bridge-kit/bridge-runtime.ts` sets `shuttingDown = true` on `SIGTERM` while `packages/provider-bridge-acp-next/src/bridge/bridge.ts` ignores `reason !== "close"`, creating 11-day PPID=1 zombies when `packages/omnyo-app/src/launcher.ts` sends `SIGKILL` at 5s before sequential `runtimeManager.shutdownAll()`; `packages/provider-bridge-acp-next/src/bridge/dynamic-tool-bridge.ts` spawns 1 `node host.mjs --mcp-stdio` per session even though live `agy acp` v1.6.3 reports `mcpCapabilities: { http: true }`.
- Desktop Electron (2.78 GB: Renderer 1.87 GB, GPU 710 MB, Main ~200 MB): `apps/app/src/hooks/useActiveThreadPreloading.ts` preloads all unarchived desktop threads (723) and passes all `eligible` IDs to `seedThreadOpenSnapshots`; `apps/app/src/hooks/cache-owners/thread-timeline-retention-policy.ts` sets `TIMELINE_CACHE_MAX_BYTES = 512 MiB` with 1x UTF-16 string accounting in `thread-open-cache-owner.ts`; `apps/app/src/lib/kept-thread-views.ts` (`6` desktop, `6` coarse-pointer); `apps/app/src/components/plugin/RetainedPluginPanels.tsx` (`panelLimit = 8`); `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx` (`items.length >= 96`); `apps/app/src/lib/diff-worker-pool.ts` (`DIFF_WORKER_POOL_MAX_SIZE = 4`); `apps/app/src/lib/terminal-runtime-cache.ts` (`MAX_PARKED_TERMINAL_RUNTIMES = 8`) + `apps/app/src/components/thread/terminal/ThreadTerminalView.tsx` (`scrollback: 10_000`, `WebglAddon` kept live on park); `apps/desktop/src/desktop-browser-view.ts` (unbounded hidden `WebContentsView`s).
- Concurrency and Leftovers (14.28 GB): `plugins/concurrency-limit/server.ts` is CPU-only with `override: 36` and all 23 projects pinned with `needs: null`; `apps/server/src/services/machines/health.ts` gates only `thread-create` at 95% pressure; `standalone-plugins/leftover-processes/server.ts` defaults `deviceAutoStop: false`, `deviceApple: false`, `deviceAndroid: false`, `deviceIdleMinutes: 30` (with `min(30)` and hardcoded `1800000` floor in `device-policy.ts`), `idleHours: 24`.

### ToS Compliance Matrix and Option A vs Option B Decision

| Provider / Component | Official Policy Basis | Plan Decision | Hard Guardrail |
|---|---|---|---|
| OpenAI Codex (`plugins/provider-codex`) | Open-source `codex-rs/app-server` natively supports multi-thread JSON-RPC, `codex app-server daemon`, `--listen unix://`, `--code-mode-host`, and `thread/unsubscribe`. OpenAI Terms prohibit credential sharing across users and multi-account rate-limit circumvention. | **Option A (Track 5):** Multiplex single-owner non-bot, non-`team:`, non-bypassed, non-stamped Codex threads onto 1 `codex app-server` + 1 `--code-mode-host` using a dedicated actor+host+provider `actor-codex-pool` token (direct-auth threads share by `(actorUserId, authIdentity="direct", codexHome, nonOmnyoEnvHash, executionConfinement)`). Kill-switch: `OMNYO_CODEX_SHARED_APP_SERVER=0`. | Never share across different users or accounts; `codex-adapter.ts` already strips `x-omnyo-account-pool-token` and forwards identical per-thread headers (`session-id`, `thread-id`, `user-agent`, `originator`, `x-codex-*`, `authorization`, `chatgpt-account-id`). ToS caveat: account rotation across consumer ChatGPT subscriptions is a separate `account-pool` policy risk, not caused by local `codex app-server` pooling. |
| Anthropic Claude Code (`plugins/provider-claude-code`) | Consumer OAuth tokens restricted to unmodified first-party CLI/SDK; third-party OAuth proxies blocked. | Keep 1 unmodified `@anthropic-ai/claude-agent-sdk` `query()` per active thread (`CLAUDE_POOL_THREAD_RETIRED` already blocks consumer OAuth pooling). No CLI pooling. | Never multiplex threads in one `claude` process or harvest `.credentials.json`. |
| Google Antigravity (`packages/provider-bridge-acp-next`) | Additional Terms permit unmodified `agy acp` in interactive user-driven IDE panels; prohibit OAuth extraction and unsupervised autonomous worker wrapping. | **Maximally conservative:** Track 5b (`agy acp` multi-session sharing) permanently dropped. Track 2 only fixes Omnyo's zombie `SIGTERM` shutdown bug, parallelizes daemon shutdown, and switches Omnyo's own `omnyo-bridge` to loopback Streamable HTTP MCP (verified live on `agy acp` v1.6.3). | Keep 1 `agy acp` per active session and `detached: true` PGID isolation; never share `agy acp` across sessions or users. |
| Omnyo-Owned Stack | First-party codebase with no external ToS surface. | Optimize SQLite, V8 heap limits, idle maintenance, Electron preload/WebGL/WebContentsView, worker consolidation, concurrency admission, and leftover defaults. | Preserve multi-user isolation, `DESIGN.md`, and overlay registries. |

## Plan of Work

Subtraction note: Rather than introducing a new memory coordinator daemon or third-party process supervisor, every track lowers existing cache/preload ceilings, fixes broken shutdown/idle-shrink paths, and reuses existing Omnyo/provider primitives (`background-checkpoint.ts`, `idle-memory-maintenance.ts`, `mcpCapabilities.http`, `codex app-server` multiplexing, `concurrency-limit`, `leftover-processes`).

### Track 1 (Executing now) — Server, SQLite, Idle Maintenance, `account-pool`, Lazy `sharp`, & V8 Limits

1. `packages/db/src/connection.ts`: `SQLITE_CACHE_SIZE_KIB` `262_144` -> `16_384` (16 MiB); `SQLITE_MMAP_SIZE_BYTES` `1_073_741_824` -> `134_217_728` (128 MiB).
2. `packages/db/src/background-checkpoint.ts`: add optional `truncateThresholdBytes` (default 64 MiB), pass `resourceLimits: { maxOldGenerationSizeMb: 128 }` to the checkpoint `Worker` (never `--max-old-space-size` via `execArgv`), and run `PRAGMA wal_checkpoint(TRUNCATE)` strictly inside the worker immediately after `PASSIVE` reports `busy === 0 && uncheckpointedPages === 0` and `postStat.size >= truncateThresholdBytes`.
3. `plugins/team-chat/server/db.ts`: `cache_size = -4096` (4 MiB), `mmap_size = 33554432` (32 MiB).
4. `apps/server/src/server.ts`, `apps/server/src/ws/client-protocol.ts`, `apps/server/src/services/system/idle-memory-maintenance.ts`: exclude `"/internal/machine-health"` alongside `"/health"` at `server.ts:1123`; move WS `onActivity()` into `onClientSocketMessage` for non-`"ping"` parsed messages only; add periodic 5m soft shrink (`softShrinkMs = 5 * 60_000`) covering main DB + plugin DBs (no live `timeline-worker` IPC shrink because 45s idle retirement handles workers).
5. `apps/server/src/services/threads/{timeline-page-builder,timeline-worker,history-cache-writer,timeline-selection-memo,conversation-outline-cache}.ts` & `packages/process-utils/src/source-worker.ts`: keep `foreground: lane("foreground", 2)` (preserving overtake test `timeline-page-builder.test.ts:598`), keep `background: 1` and `search: 1`, lower `IDLE_MS` `10m -> 45_000`, worker `cacheSizeKiB: 4096`, `mmapSizeBytes: 33_554_432`, `TIMELINE_SELECTION_MEMO_MAX_DATA_CHARS: 4_000_000`, `MAX_CHARS: 2_000_000`, and forward `resourceLimits: { maxOldGenerationSizeMb: 128 }`.
6. `plugins/account-pool/src/history.ts`: `CACHE_BYTES` `256 -> 24 MiB`, `CACHE_ENTRIES` `32 -> 12`, `MAX_HISTORY_PATCH_BYTES` `32 -> 16 MiB`, `MAX_HISTORY_BYTES` `128 -> 64 MiB` (preserving multi-image delta compression and automatically shrinking `apps/host-daemon/src/machine-auth-proxy.ts`).
7. `standalone-plugins/canvas/lib/media.ts` & `apps/server/src/services/threads/timeline-image-dimensions.ts`: keep Canvas's portable `dist/media-codec/loader.cjs` packaging but lazy-load `sharp` on first image call (configuring `concurrency(1)` and `cache({ memory: 16, files: 0, items: 8 })`); apply the same `sharp` caps in `timeline-image-dimensions.ts`.
8. `packages/omnyo-app/src/launcher.ts`, `apps/host-daemon/src/lib/managed-child-ipc.ts`, `apps/host-daemon/src/workspace-read-client.ts`, `apps/host-daemon/src/plugin-host-manager.ts`: inject `--max-old-space-size=640` (server) and `256` (daemon) via `withNodeHeapLimitArgs` in both `spawnNamedManagedProcess` and `runServerOnly`; pass `--max-old-space-size=160` on forked workspace-read and plugin-host workers while preserving source `.ts` / tsx `execArgv`.

### Track 2 (Executing now) — Fix ACP Zombie Shutdown, Parallelize Daemon Shutdown, & Streamable HTTP `omnyo-bridge` MCP

1. `packages/provider-bridge-acp-next/src/bridge/bridge.ts`: handle `"sigterm"`, `"sigint"`, and `"close"` in `onShutdown` with bounded grace (`Promise.race([stopAllSessions(), delay(3_000)])`) before `finishShutdown(0)`. Keep `spawnManagedProcess` (`detached: true`) in `agent-connection.ts` so single-session `stopProcessGroupLeaderFirst` kills `-child.pid` cleanly.
2. `apps/host-daemon/src/runtime-manager.ts` & `apps/host-daemon/src/app.ts`: run `runtimeManager.shutdownAll()` and independent `shutdownRuntimes` teardown steps concurrently via `Promise.allSettled` before final `terminalManager.dispose()`, `agentProcessContainment?.dispose()`, `eventSink.flush()`, `eventSink.dispose()`, `connection.shutdown()`, and `machineEnvironment.replace([])`.
3. `packages/provider-bridge-acp-next/src/bridge/dynamic-tool-bridge.ts` & `bridge.ts`: when `capabilities.mcp.http === true` and `dialect.id !== "cursor"`, serve `omnyo-bridge` over loopback `http://127.0.0.1:PORT/mcp` with per-session `randomBytes(32)` bearer token bound strictly to `(threadId, dynamicTools)`, `timingSafeEqual`, exact `Host` check (`127.0.0.1:PORT` or `localhost:PORT`), rejection of any `Origin` or `Sec-Fetch-Site` header, `POST /mcp` JSON-RPC (`initialize`, `notifications/initialized`, `tools/list`, `tools/call` with optional SSE progress heartbeats, `notifications/cancelled`), `405` on `GET`/`DELETE`, and token cleanup on session close. Keep stdio fallback when `mcp.http` is false or dialect is `cursor`, and guard `approveCursorSessionMcpServer` to stdio entries only. Do NOT set `skills.reconfigure: true` in Track 2.

### Track 3 (Executing now) — Electron Desktop Renderer & GPU Diet

1. `apps/app/src/hooks/useActiveThreadPreloading.ts`, `apps/app/src/hooks/cache-owners/thread-timeline-retention-policy.ts`, `apps/app/src/hooks/cache-owners/thread-open-cache-owner.ts`: cap desktop preload to `DESKTOP_BACKGROUND_PRELOAD_LIMIT = 16` (`DESKTOP_OLDER_PAGE_PRELOAD_LIMIT = 4`), pass `[...targets]` (not all `eligible`) to `seedThreadOpenSnapshots` and `snapshotWriter.setTargets`, stop `visibilitychange` mass cold-thread re-hydration, trigger `refreshDetail = true` on cold-wake when `threadDetailBootstrapQueryKey` is absent, lower `TIMELINE_CACHE_MAX_BYTES` to `96 MiB` (exported), multiply string length by `2` in `estimateJsonValueBytes`, and evict inactive `threadDetailBootstrapQueryKey` alongside timelines.
2. `apps/app/src/lib/kept-thread-views.ts`: set both `KEPT_THREAD_VIEW_LIMIT` and `COARSE_POINTER_KEPT_THREAD_VIEW_LIMIT` to `2`. `apps/app/src/components/plugin/RetainedPluginPanels.tsx`: `panelLimit = 2`. `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx:3456`: `items.length >= 24` (leave line `939` untouched). `apps/app/src/lib/diff-worker-pool.ts`: `DIFF_WORKER_POOL_MAX_SIZE = 2`. Preserve `environment-diff-patch-cache-owner.ts` `retainDiffPatchQueries`, preserve all 4 `backdrop-filter` declarations in `apps/app/src/app.css`, and do NOT add global Electron `js-flags`.
3. `apps/app/src/lib/terminal-runtime-cache.ts` & `apps/app/src/components/thread/terminal/ThreadTerminalView.tsx`: `MAX_PARKED_TERMINAL_RUNTIMES = 2`, `scrollback: 2_500`, store `webglAddon` / `webglContextLossDisposable` / `webglAddonModule` on `TerminalRuntime`, dispose `WebglAddon` **before** `runtime.element.remove()` (grabbing the live `webgl2`/`webgl` canvas, disposing listener + addon, then calling `WEBGL_lose_context.loseContext()`), re-attach idempotently inside `attachRuntime` after DOM append, and handle rapid unmount before `pendingAttachFrame`.
4. `apps/desktop/src/desktop-browser-view.ts`: track `lastHiddenAtMs` and maintain `suspendedEntries` metadata map preserving exact `generation` when LRU-evicting hidden eligible user tabs (`!visible && !agentOwned && !leasedPages && !automationControlled`) beyond `MAX_HIDDEN_LIVE_BROWSER_VIEWS = 3` or after `HIDDEN_VIEW_SUSPEND_DELAY_MS = 5 * 60_000`; transparently restore on `setVisible`, `setVisibleWithoutFocus`, `attach` (including `existingOnly: true`), `navigate`, `reload`, and `captureTab`; clear on `detach`, `closeTab`, thread cleanup, and host window destroy.

### Track 4 (Deferred milestone) — Host-Daemon Worker Consolidation

1. Lift `RuntimeProviderProcessManager` (`packages/agent-runtime/src/runtime-provider-process.ts`) to a host-level pool keyed by `(providerId, bridgeLaunchKey, envHash, shellEnvGeneration, confinementKey, skillCatalogHash)`, hard-excluding `shared-agent-execution.ts` and contained/sandboxed runs, passing `additionalWorkspaceWriteRoots` per thread, and refcounting bridge teardown on `forgetEnvironment` / env reloads.
2. Add per-open-session `sessionSkillCatalogHashes` retention in `RuntimeManager` before enabling `skills.reconfigure: true` for ACP/Claude.
3. Unify `apps/host-daemon/src/workspace-read-client.ts` pools carefully (preserving `mutating: true` isolation), audit co-hosting trusted `builtin:*` host plugins, and collapse nested launchd supervisor wrappers.

### Track 5 (Deferred milestone) — ToS-Safe Single-Owner Codex Multiplexing (Option A) & Reaper Hardening

1. Hard-exclude `botRoute`, `team:`, pool-bypassed, and stamped/sandboxed runs from Codex multiplexing. Multiplex remaining single-owner direct-auth threads by `(actorUserId, authIdentity="direct", codexHome, nonOmnyoEnvHash, executionConfinement)`; for single-owner `account-pool` threads add explicit `purpose: "actor-codex-pool"` token (`sessionId: null`, `isActorAuthorized(actor, null)`, updated `store.ts`, `hub.ts:479-485` and `hub.ts:2810-2840`, `actor-isolation.test.ts`, `bot-route.test.ts`) with `OMNYO_CODEX_SHARED_APP_SERVER=0` kill-switch. Demux by `codexThreadId`, scope `SubAgentUnloader` to root descendants and unload mid-turn, share 1 `--code-mode-host`.
2. Fix reaper holes: clear `pendingTurnStarts` on 120s watchdog, expire stale `backgroundWorkState`, sweep `sharedExecution.activeManagers()`, and recycle idle pooled `codex app-server` when footprint > 512 MiB. Update `leftover-processes` / `fake-codex-app-server.mjs` tests that assume root `OMNYO_THREAD_ID` on shared `codex app-server`.
3. Track 5b (`agy acp` multi-session sharing) is permanently removed.

### Track 6 (Deferred milestone) — RAM-Aware Concurrency, Overflow & Leftover Defaults

1. Add live host memory-pressure facts to `plugins/concurrency-limit` (soft-throttle/overflow at 75% / `warning`, queue at 88% / `critical`, gating both `thread-create` and follow-up dispatches) plus OS-agnostic project `needs` preset.
2. Update `standalone-plugins/leftover-processes/server.ts` (`deviceAutoStop: true`, `deviceApple: true`, `deviceAndroid: true`, `deviceIdleMinutes: 10` with `min(5)`, `idleHours: 1`) AND lower the hardcoded `1800000` floor in `device-policy.ts:18` to `300_000` (5 min), updating `tests/device-policy.test.ts` and `tests/device-service.test.ts`.

## Validation and Acceptance

### Behavioral baseline

Proof ID: omnyo-ram-baseline-v1
Artifact: Live process snapshot captured in session (`top -l 1 -stats pid,mem,cmprs`, `vmmap -summary`, `omnyo leftover-processes usage --json`, SQLite table checks) plus Track 1 `pnpm verify:change` baseline/verification logs.
Command: `pnpm verify:change --fail-fast --typecheck -- packages/db/src/connection.ts packages/db/src/background-checkpoint.ts apps/server/src/server.ts apps/server/src/ws/client-protocol.ts apps/server/src/services/system/idle-memory-maintenance.ts apps/server/src/services/threads/timeline-page-builder.ts apps/server/src/services/threads/timeline-worker.ts apps/server/src/services/threads/history-cache-writer.ts apps/server/src/services/threads/timeline-selection-memo.ts apps/server/src/services/threads/conversation-outline-cache.ts apps/server/src/services/threads/timeline-image-dimensions.ts plugins/account-pool/src/history.ts plugins/team-chat/server/db.ts standalone-plugins/canvas/lib/media.ts packages/omnyo-app/src/launcher.ts apps/host-daemon/src/lib/managed-child-ipc.ts apps/host-daemon/src/workspace-read-client.ts apps/host-daemon/src/plugin-host-manager.ts packages/process-utils/src/source-worker.ts`
Expected signal: Baseline records 47.38 / 48.00 GB used, server 3,128 MB, Electron 2,780 MB (Renderer 1,869 MB, GPU 710 MB), 15 `codex app-server` (8,737 MB), and 11-day PPID=1 ACP bridge orphans; existing `user-actions` diagnostic stays under 300 ms per action.

### Equivalence proof

Proof ID: omnyo-ram-baseline-v1
Artifact: Per-track `pnpm verify:change` logs on PRs for Tracks 1, 2, and 3, followed by post-release live soak snapshot `.turbo/actions-ram-after.json` comparing equal multi-thread workloads.
Command: `pnpm verify:change --fail-fast --typecheck -- packages/db/src/connection.ts packages/db/src/background-checkpoint.ts apps/server/src/server.ts apps/server/src/ws/client-protocol.ts apps/server/src/services/system/idle-memory-maintenance.ts apps/server/src/services/threads/timeline-page-builder.ts apps/server/src/services/threads/timeline-worker.ts apps/server/src/services/threads/history-cache-writer.ts apps/server/src/services/threads/timeline-selection-memo.ts apps/server/src/services/threads/conversation-outline-cache.ts apps/server/src/services/threads/timeline-image-dimensions.ts plugins/account-pool/src/history.ts plugins/team-chat/server/db.ts standalone-plugins/canvas/lib/media.ts packages/omnyo-app/src/launcher.ts apps/host-daemon/src/lib/managed-child-ipc.ts apps/host-daemon/src/workspace-read-client.ts apps/host-daemon/src/plugin-host-manager.ts packages/process-utils/src/source-worker.ts`
Expected signal: Track 1, Track 2, and Track 3 unit tests, typechecks, `oxlint --deny-warnings`, `oxfmt`, and (for Track 3) `check:overlays` + `check:overlays:native` exit 0 with zero blocked/skipped/failed steps; post-release soak demonstrates >= 8x core stack footprint reduction with under 300 ms user-action latency and 0 PPID=1 bridge/ACP orphans.

## Concrete Steps

1. Working directory `/Users/alex/projects/omnyo`: run `git fetch origin` and create warm linked worktree `/Users/alex/worktrees/omnyo/thr_pdw92brn2c--ram-reduction` on branch `perf/ram-track1-server-sqlite` from `origin/main`.
2. Working directory `/Users/alex/worktrees/omnyo/thr_pdw92brn2c--ram-reduction`: validate this ExecPlan with `python3 /Users/alex/.agents/skill-modules/execplan-validator/scripts/validate_execplan.py docs/plans/2026-12-23-omnyo-10x-ram-reduction.md --repo-root . --schema v2` (expect exit 0).
3. Run one dependency install via build queue: `node scripts/build-queue.mjs --dev-wait --build --label ram-worktree-install -- pnpm install --frozen-lockfile`.
4. Implement Track 1, run `oxlint --fix`, `oxfmt`, `oxlint --deny-warnings --format=agent`, verify via `pnpm verify:change --fail-fast --typecheck -- ...`, commit, push `perf/ram-track1-server-sqlite`, open PR against `main`.
5. Confirm clean worktree, run `git checkout -B perf/ram-track2-acp-http-mcp origin/main`, implement Track 2, lint/format, verify via `pnpm verify:change --fail-fast --typecheck -- ...`, commit, push, open PR against `main`.
6. Confirm clean worktree, run `git checkout -B perf/ram-track3-desktop-memory origin/main`, implement Track 3, lint/format, verify via `pnpm verify:change --fail-fast --typecheck --overlays -- ...`, commit, push, open PR against `main`.
7. Confirm clean worktree and retire it without `--force` when possible.

## Interfaces and Dependencies

- `@omnyo/db`: `SQLITE_CACHE_SIZE_KIB`, `SQLITE_MMAP_SIZE_BYTES`, `BackgroundCheckpointOptions.truncateThresholdBytes`.
- `@omnyo/process-utils`: optional `resourceLimits` forwarding in `createSourceWorker`.
- `apps/server`: `createIdleMemoryMaintenance` (`softShrinkMs`), `onClientSocketMessage` (`onActivity` callback).
- `apps/host-daemon`: optional `execArgv` in `forkManagedIpcChild`, concurrent `runtimeManager.shutdownAll()` and `shutdownRuntimes`.
- `packages/provider-bridge-acp-next`: `onShutdown` signal coverage (`sigterm`/`sigint`/`close`), loopback Streamable HTTP `omnyo-bridge` MCP server behind `capabilities.mcp.http && dialect.id !== "cursor"`.
- `apps/app` & `apps/desktop`: `DESKTOP_BACKGROUND_PRELOAD_LIMIT`, exported `TIMELINE_CACHE_MAX_BYTES`, `TerminalRuntime` WebGL handles, `desktop-browser-view.ts` `suspendedEntries` generation-preserving restore.
- Deferred contracts: Track 4 (`RuntimeProviderProcessManager` host pooling + `sessionSkillCatalogHashes`), Track 5 (`actor-codex-pool` token in `account-pool/src/{store,hub}.ts`), Track 6 (host memory-pressure facts in `@omnyo/host-daemon-contract` / `concurrency-limit`).

## Review Record

### Lane 1 — ToS, Auth, Isolation & Concurrency Safety

Reviewer: Independent Plan Review Lane 1 (research subagent `5b71da34-b2a4-4db1-93b1-aeae95aa1569`)
Scope: ToS, Auth, Isolation & Concurrency Safety across Tracks 1 (`HistoryCache`), 2 (ACP shutdown, `detached: true`, Streamable HTTP MCP, `skills.reconfigure`), 4 (cross-environment bridge pooling), 5 (Option A Codex multiplexing x `account-pool` & `leftover-processes`), and 6 (`leftover-processes` device auto-stop safety)
Plan revision: rev-2026-12-23-v2
Evidence inputs: `/Users/alex/.codex/PLANS.md`; Lane 1 initial source evidence (`rev-2026-12-23-v1`) plus targeted verification of `plugins/account-pool/src/{hub,store}.ts`, `packages/provider-bridge-acp-next/src/bridge/{bridge,agent-connection,dynamic-tool-bridge}.ts`, `packages/provider-bridge-acp-next/src/acp/{tool-proxy-mcp,cursor-mcp-approval}.ts`, `packages/process-utils/src/{managed-process,process-group}.ts`, `apps/host-daemon/src/{runtime-manager,machine-auth-proxy,agent-process-containment}.ts`, and `standalone-plugins/leftover-processes/{server,device-policy,device-service}.ts`
Disposition: Accepted (all 6 blocking findings B1-B6 resolved; 0 unresolved blockers; Lane 1 closed for `rev-2026-12-23-v2`).

### Lane 2 — SQLite, Electron UI, Overlays & Performance Regression

Reviewer: Independent Plan Review Lane 2 (research subagent `6c38572f-a623-4fb2-b2d1-55449ca22159`)
Scope: Track 1 (SQLite pragmas, WAL checkpointing, idle maintenance, timeline workers, sharp packaging, V8 limits), Track 3 (Electron preload/cache retention, xterm WebglAddon park/unpark, WebContentsView LRU eviction, Electron `js-flags`, UI/overlay/CSS regressions), Track 4 (`workspace-read-child` pools)
Plan revision: rev-2026-12-23-v2
Evidence inputs: `packages/db/src/{connection,background-checkpoint}.ts`, `apps/server/src/{server,start-server}.ts`, `apps/server/src/ws/client-protocol.ts`, `apps/server/src/services/system/idle-memory-maintenance.ts`, `apps/server/src/services/threads/{timeline-worker,timeline-page-builder,history-cache-writer,timeline-selection-memo,conversation-outline-cache}.ts`, `standalone-plugins/canvas/lib/media.ts`, `packages/omnyo-app/src/launcher.ts`, `packages/process-utils/src/source-worker.ts`, `apps/host-daemon/src/lib/managed-child-ipc.ts`, `apps/host-daemon/src/plugin-host-manager.ts`, `apps/app/src/hooks/{useActiveThreadPreloading.ts,cache-owners/thread-open-cache-owner.ts,cache-owners/thread-timeline-retention-policy.ts}`, `apps/app/src/components/thread/terminal/ThreadTerminalView.tsx`, `apps/desktop/src/{desktop-browser-view,main}.ts`
Disposition: Approved (all 9 blocking findings 1-9 closed; 3 minor implementation notes folded into plan; 0 unresolved blockers; Lane 2 closed for `rev-2026-12-23-v2`).

## Context / Tool Boundary

Runtime state touched: local SQLite cache/WAL PRAGMAs on `~/.omnyo/app.db` (no destructive schema changes), local provider child process lifecycle (`agy acp`, `codex app-server`), Electron renderer/GPU caches, and local loopback HTTP MCP endpoints bound strictly to `127.0.0.1` with per-session bearer authentication and browser header rejection.

Silent-failure surfaces guarded:
- Main-thread `wal_checkpoint(TRUNCATE)` event-loop stalls prevented by executing truncation solely in `background-checkpoint.ts` (`timeout: 0`) after clean `PASSIVE`.
- Stale `cursor` MCP approvals prevented by retaining stdio for `dialect.id === "cursor"` and guarding `approveCursorSessionMcpServer`.
- Blank/dead suspended browser tabs prevented by retaining `suspendedEntries` metadata with original `generation` and transparently restoring on access.
- Premature `skillCatalogHash` deletion prevented by excluding `skills.reconfigure: true` from Track 2.
- Chromium `WebContentsView` OOM crashes prevented by omitting global Electron `js-flags`.

## Idempotence and Recovery

- Every track lands as a standalone, revertible PR against `main` behind clean defaults (no irreversible DB migrations, no private/local coordinator overrides).
- `wal_checkpoint(TRUNCATE)` and `PRAGMA shrink_memory` are non-destructive and safe across crashes and restarts.
- Reverting any track's PR restores prior limits and behavior cleanly without data migration.
- Track 5 includes `OMNYO_CODEX_SHARED_APP_SERVER=0` kill-switch for immediate rollback to 1:1 `codex app-server` processes.

## Progress

- [x] High-risk plan review closed: Lane 1 (ToS, Auth, Isolation & Concurrency) and Lane 2 (SQLite, Electron UI, Overlays & Perf) approved `rev-2026-12-23-v2` with zero unresolved blockers.
- [x] Track 1 (`perf/ram-track1-server-sqlite`): Server, SQLite, idle maintenance, `account-pool`, lazy `sharp`, V8 heap limits, and validated ExecPlan.
- [x] Track 2 (`perf/ram-track2-acp-http-mcp`): ACP zombie `SIGTERM` fix, parallel host-daemon shutdown, loopback Streamable HTTP `omnyo-bridge` MCP (merged via PR #414).
- [x] Track 3 (`perf/ram-track3-desktop-memory`): Desktop preload cap, UTF-16 budget & bootstrap eviction, React `Activity`/virtualization/diff-worker trim, xterm `WebglAddon` dispose-on-park, hidden `WebContentsView` LRU suspension (merged via PR #416).
- [x] Track 4 (`perf/ram-track4-host-worker-consolidation`, PR #427): Host-level provider bridge pooling, `sessionSkillCatalogHashes` retention, 45s idle workspace-read/plugin-host worker retirement, collapsed launchd supervisor wrapper.
- [x] Track 5 (`perf/ram-track5-codex-pool-reaper`, PR #430): ToS-safe single-owner Option A Codex multiplexing (`actor-codex-pool`), mid-turn subagent unload, reaper fixes, idle >512 MiB footprint recycle.
- [x] Track 6 (`perf/ram-track6-ram-admission-leftovers`, current PR): RAM-aware `concurrency-limit`, `any-os` overflow & conservative source-marker detection, `leftover-processes` tightened device/idle defaults with pressure overrides.

## Decision Log

- 2026-12-23 (`rev-2026-12-23-v2`): Chose **Option A** over Option B for deferred Track 5 because 15/15 live Codex threads on `Mac Pro` use `account-pool` (Option A saves ~7.5-8 GB vs ~2.5 GB) and `codex-adapter.ts` already strips `x-omnyo-account-pool-token` while forwarding identical per-thread headers to OpenAI. Hard-excluded `botRoute`, `team:`, bypassed, and stamped/sandboxed runs and required a dedicated `actor-codex-pool` token. Recorded separate caveat that rotating consumer ChatGPT subscriptions across accounts is an `account-pool` ToS risk independent of local `codex app-server` multiplexing.
- 2026-12-23 (`rev-2026-12-23-v2`): Permanently dropped Track 5b (`agy acp` multi-session sharing) to keep Google Antigravity maximally conservative.
- 2026-12-23 (`rev-2026-12-23-v2`): Resolved all 6 Lane 1 findings (B1-B6) and all 9 Lane 2 findings (1-9) before execution: worker-side WAL truncate, `/internal/machine-health` and WS `"ping"` exclusions, `foreground: 2` preservation, `Worker` `resourceLimits` instead of `execArgv`, lazy `sharp` keeping Canvas portable packaging, bounded `seedThreadOpenSnapshots` + cold-wake bootstrap reload, `suspendedEntries` generation-preserving browser view restore, no global Electron `js-flags`, and `WebglAddon` dispose-before-remove with `loseContext()` after dispose.
- 2026-12-24 (Track 4, PR #427): Replaced shared-`process.env` plugin co-hosting with 45s idle `plugin-host` worker retirement to preserve per-plugin environment and crash isolation while still shedding idle worker RAM.
- 2026-12-24 (Track 5, PR #430): Verified live `codex-cli 0.179.0` exposes no standalone `--code-mode-host` subcommand; multiplexing eligible single-owner threads onto one untagged `codex app-server` naturally shares one local code-mode host.
- 2026-12-24 (Track 6): Deliberately omitted injecting `NODE_OPTIONS=--max-old-space-size=1536` into agent shells because `BLOCKED_BRIDGE_CHILD_ENV_PREFIXES` strips `NODE_*`, dynamic `shellEnv` edits bump `shellEnvGeneration` and churn live sessions, `launcher.ts` would widen tighter 256/640 MB limits up to 1536 MB, and a 1.5 GB cap OOMs `tsc`/`vite`/`vitest`.

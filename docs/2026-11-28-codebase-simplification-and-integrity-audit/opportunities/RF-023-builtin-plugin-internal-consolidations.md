# RF-023: Built-in Plugin Internal Consolidations & Historical Migration Shim Retirement Plan

## 1. Rank & Disposition

- **Rank**: `#23` (clean, high-ROI internal deduplication across 8 built-in plugins + fixes 2 verified bugs along the way)
- **Disposition**:
  - **Phase 1 — `verified removable` (zero decision gates, ~1,350+ prod/script LOC)**:
    1. **`plugins/workflows`**: Unify **4 overlapping plain-JSON walkers** + **2 drifted schema-limit tables** (`MAX_SCHEMA_DEPTH = 32` vs `SCHEMA_LIMITS.depth = 64`) + hoist/cache `new Ajv(...)` (`service.ts:305-327`, currently instantiated per validation!) + enforce `__proto__`/`constructor`/`prototype` forbidden-key checks consistently (`~200L`).
    2. **`plugins/account-pool`**: Deduplicate inline Codex `app-server` JSON-RPC client (`native-workflow-eligibility.ts:104-213`) onto `prediction-native.ts`'s hardened `NativeSession` (`experimental_spawnPortableProcess` + sanitized env — also fixes [`ISS-035`](../incidental-findings.md#iss-035--remaining-verified-p2-functional-portability-and-performance-bugs) Windows `.cmd` shim breakage, `~80L`), AND delete dead retired Claude OAuth RPC stubs (`account-pool/src/rpc.ts:183-188`, `contracts.ts:378-390`, `account-usage/server.ts:413-420`). **CRITICAL RETAIN**: Keep `isLegacyClaudeAccount` / `RETIRED_CLAUDE_PATH` billing-regression guard (`account-pool/src/server.ts:367-443`, `hub.ts:1578-1610`)!
    3. **Non-forkable `plugins/omnyo-account` & `plugins/connect`**: Deduplicate **byte-for-byte identical** `kv-secret.ts` and verbatim `base-url.ts` into shared workspace dependency `@omnyo/connect-client` (`~130L + duplicate tests`; verified neither plugin is in `scripts/forkable-plugins.json`).
    4. **`plugins/agent-annotations`**: Delete leftover 447L one-off verification script `plugins/agent-annotations/smoke-design.mjs` (imports `../../apps/desktop/...` inside a forkable plugin!) + remove line 405 from `scripts/omnyo-renderer-map.mjs` if still present.
    5. **`plugins/tasks`**: Consolidate **3× drifted `StatusIcon`/`PriorityIcon`** copies (`views/list/icons.tsx`, `views/board/icons.tsx`, `views/detail/meta.tsx`) into `plugins/tasks/shared/icons.tsx` (`~325L`).
    6. **`plugins/storage-retention`**: Deduplicate identical `atomicWrite` / `syncDirectory` helpers between `src/managed-host.ts` and `src/housekeeping-host.ts` into `src/fs-atomic.ts` (and consolidate `plugins/ask-user-question/src/translate.ts` 222L dormant translator if confirmed unused).
    7. **`plugins/docs` & `plugins/tasks` Tiptap Markdown Extensions**: Publish duplicated `TightTaskList`, `MarkdownTable`, and `MarkdownTaskInput` (`docs/editor-extensions.ts` vs `tasks/editor/extensions.ts`) via `packages/plugin-registry` (`@/lib/tiptap-markdown-extensions`) to preserve forkability while eliminating duplicate maintenance.
  - **Phase 2 — `conditional` (gated on minimum upgrade-schema floor, ~2,200+ LOC)**:
    - Historical server & plugin one-time migration shims: `apps/server/src/legacy-automations-export.ts` (310L) + `plugins/automations/src/legacy-import.ts` (264L), `apps/server/src/services/threads/legacy-deferred-messages.ts` (150L), `apps/server/src/services/plugins/classic-acp-retirement.ts` (136L), `plugins/thread-list/server.ts:141-193` (`migrateFromUiPreferences` + 7 dead host `sidebar.*` keys in `packages/domain/src/ui-preferences.ts`), `plugins/docs/server.ts:28` (`.bb-docs-state.json`), `plugins/tasks/editor/extensions.ts:37-42` (`bbtask://`, `bbthread://`), and pre-migration-0120 repair shims in `packages/db/src/migrate.ts` (1,541L).
- **Evidence Confidence**: **High** (verified across all 36 built-in plugins in Lane 6 & Lane 1).

## 2. Context & Evidence

- **`plugins/workflows` (4 JSON walkers)**: `json-value.ts:3-80` (`assertJsonValue`), `cache.ts:70-199` (`canonicalizeValue`), `validation.ts:171-300` (`assertValidJsonSchema`, `MAX_SCHEMA_DEPTH = 32`), and `service.ts:205-303` (`assertBoundedJson`, `SCHEMA_LIMITS.depth = 64`, missing `__proto__`/`constructor`/`prototype` check!). `service.ts:305-327` also allocates a fresh `new Ajv(...)` on every validation call (`ISS-030`).
- **`plugins/account-pool` Codex Client**: `prediction-native.ts` (`NativeSession`, 374L) uses `experimental_spawnPortableProcess` + isolated env; `native-workflow-eligibility.ts:104-213` uses bare `spawn("codex", ["app-server"])` inheriting raw `process.env` and breaking Windows `.cmd` shims.
- **Retired Claude OAuth RPC Stubs**: `account-pool/src/rpc.ts:183-188` (`login.start`, `login.complete`) unconditionally throw `CLAUDE_POOL_LOGIN_RETIRED`; `account-usage/server.ts:413-420` (`signInFinish`) unconditionally returns an error string — zero UI/CLI/plugin callers exist anywhere.
- **`plugins/omnyo-account` & `plugins/connect`**: Neither is forkable (`scripts/forkable-plugins.json`), and both already depend on `@omnyo/connect-client`. Moving verbatim `kv-secret.ts` and `base-url.ts` into `@omnyo/connect-client` respects all workspace boundaries.
- **`plugins/agent-annotations/smoke-design.mjs` (447L)**: Leftover historical dev script (`installedSdk: "unchanged black-frame before-state"`) sitting inside a forkable plugin directory (`scripts/forkable-plugins.json:6`), completely unreferenced by `package.json` or CI.
- **Duplicated `codex-reset-contract.ts` (`account-pool` vs `account-usage`)**: Because `account-pool` IS forkable (`scripts/forkable-plugins.json`), do NOT cross-import directly; instead add a contract-parity test in `account-usage` verifying exact schema alignment (or promote to `@omnyo/plugin-sdk`).

## 3. Proposed End State & Preservation Argument

- Each affected built-in plugin collapses its internal duplicates into single cohesive helpers while strictly honoring `scripts/forkable-plugins.json` (zero internal workspace imports in forkable plugins).
- **Preservation Argument**: Zero feature removals, zero breaking RPC removals (only dead unconditional-error stubs removed), and strict retention of the `account-pool` legacy Claude OAuth billing-protection guard.

## 4. Expected Gain & Cost

- **Code Reduction**:
  - Phase 1: **−1,350+ prod/script LOC**, fixes `workflows` `Ajv`/forbidden-key/limit drift (`ISS-030`), fixes `account-pool` Windows `spawn("codex")` (`ISS-035`), and removes `tasks` icon color drift.
  - Phase 2 (conditional): **−2,200+ LOC** of historical pre-v1 migration shims once minimum supported upgrade baseline advances.
- **Effort**: **Medium** (1–2 days across small per-plugin PRs).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **PR 1 (`plugins/workflows`)**: Unify the 4 plain-JSON walkers and single `SCHEMA_LIMITS` constant in `src/json-value.ts`, enforce forbidden keys uniformly, and hoist a shared `Ajv` instance with bounded compiled-validator cache in `src/service.ts`.
2. **PR 2 (`plugins/account-pool` & `plugins/account-usage`)**: Extract portable `CodexAppServerTransport` from `prediction-native.ts` and reuse in `native-workflow-eligibility.ts` (eliminating raw `spawn("codex")`); delete dead `login.start`/`login.complete`/`signInFinish` stubs (**retain** `RETIRED_CLAUDE_PATH` billing guard!); add schema-parity test for `codex-reset-contract.ts`.
3. **PR 3 (`plugins/omnyo-account`, `plugins/connect`, `plugins/agent-annotations`, `plugins/tasks`, `plugins/storage-retention`)**:
   - Move verbatim `kv-secret.ts` & `base-url.ts` into `@omnyo/connect-client`.
   - Delete `plugins/agent-annotations/smoke-design.mjs`.
   - Consolidate 3× `StatusIcon`/`PriorityIcon` into `plugins/tasks/shared/icons.tsx` and `atomicWrite`/`syncDirectory` into `plugins/storage-retention/src/fs-atomic.ts`.
4. **PR 4 (`plugins/docs` & `plugins/tasks` Tiptap Extensions)**: Publish `TightTaskList`, `MarkdownTable`, and `MarkdownTaskInput` via `packages/plugin-registry` and consume from both forkable plugins.
5. **Phase 2 (Conditional — Future Release)**: Retire pre-v1 migration shims once minimum supported upgrade version exceeds migration `0120` and legacy `automations`/`sidebar.*` upgrades complete.

## 6. Verification & Acceptance Criteria

- `pnpm --filter omnyo-plugin-workflows lint && pnpm --filter omnyo-plugin-workflows typecheck && pnpm --filter omnyo-plugin-workflows test`
- `pnpm --filter omnyo-plugin-account-pool lint && pnpm --filter omnyo-plugin-account-pool typecheck && pnpm --filter omnyo-plugin-account-pool test`
- `pnpm --filter omnyo-plugin-omnyo--account-usage lint && pnpm --filter omnyo-plugin-omnyo--account-usage typecheck && pnpm --filter omnyo-plugin-omnyo--account-usage test`
- `pnpm --filter @omnyo/connect-client test && pnpm --filter omnyo-plugin-connect test && pnpm --filter omnyo-plugin-omnyo-account test`
- `pnpm --filter omnyo-plugin-agent-annotations test && pnpm --filter omnyo-plugin-tasks test && pnpm --filter omnyo-plugin-simple-notes test && pnpm --filter omnyo-plugin-omnyo--storage-retention test`
- `pnpm check:plugin-forks`

## 7. Rollback & Stop Conditions

- **Rollback**: Each plugin PR is completely isolated and cleanly revertible.
- **Stop Conditions**:
  - Do NOT delete `isLegacyClaudeAccount` / `RETIRED_CLAUDE_PATH` in `plugins/account-pool` — active safety guard against silent Anthropic billing regressions.
  - Stop PR 1 if unifying `MAX_SCHEMA_DEPTH = 32` vs `64` rejects any existing legitimate workflow fixture — verify existing workflow tests and pick the documented canonical depth limit.

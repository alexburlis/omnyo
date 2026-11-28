# RF-017: Consolidate Provider-Bridge JSON-RPC Kit, Git Checkout/Worktree/Lock Helpers & Path Containment

## 1. Rank & Disposition

- **Rank**: `#17` (eliminates ~900–1,100 LOC of duplicated host/provider plumbing AND prevents structural drift bugs like [`ISS-014`](../incidental-findings.md#iss-014--broken-live-worktree-guard-in-environment-git-worktree-missing-registration-cleanup) and the `..foo` path bug)
- **Disposition**: **`verified removable`** (behavior-preserving deduplication strictly preserving `scripts/forkable-plugins.json` by re-exporting via `@omnyo/plugin-sdk/{provider-bridge,environment-host}`).
- **Evidence Confidence**: **High** (verified across `packages/provider-bridge-protocol`, `packages/provider-bridge-acp-next`, `packages/environment-provider-host`, `packages/host-workspace`, `packages/process-utils`, 4 provider plugins, and 3 environment plugins in Lane 2).

## 2. Context & Evidence

1. **4× Duplicated JSON-RPC Request Decoders & Runtime-Request Brokers (~450–600 LOC)**:
   - `packages/provider-bridge-acp-next/src/bridge/bridge.ts:255-355,3914-3965,4422-4470`
   - `plugins/provider-codex/src/bridge/bridge.ts:136-324,3800-3843`
   - `plugins/provider-claude-code/src/bridge/commands.ts:113-253` & `bridge.ts`
   - `plugins/provider-pi/src/bridge/bridge.ts:79-183,1330-1370`
   - Drift already crept in: `claude-code` emits `"not_a_request"` / `"unknown_method"` / `"invalid_params"`, while `pi` and `acp-next` emit `"ignored"` / `"unknown-method"` / `"invalid-params"`. All 4 already import `bridgeRequestEnvelopeSchema` / `createBridgeIo` / `createBridgeLineHandler` from `@omnyo/plugin-sdk/provider-bridge` (which re-exports `@omnyo/provider-bridge-protocol/bridge-kit`).
2. **Duplicated Git Checkout Inspection, 3× Worktree Porcelain Parsers & Checkout Mutation Locks (~300+ LOC)**:
   - `plugins/environment-project-checkout/host/git.ts` (154L) verbatim-duplicates `getCheckoutRef`, `hasUncommittedChanges`, `getWorkspaceGitOperation`, `CONFLICT_PORCELAIN_STATUSES`, and `GIT_OPERATION_MARKERS` from `packages/host-workspace/src/git.ts`.
   - **3 separate worktree porcelain parsers**: `packages/environment-provider-host/src/git.ts:338-364`, `plugins/environment-git-worktree/host/worktree-list.ts:14-65` (miscalled WITHOUT `"-z"` at `missing-registration.ts:199` -> [`ISS-014`](../incidental-findings.md#iss-014--broken-live-worktree-guard-in-environment-git-worktree-missing-registration-cleanup)!), and `plugins/environment-temporary-copy/host/copy.ts:962-991`.
   - `packages/host-workspace/src/checkout-mutation-lock.ts` (55L) duplicates the per-path async serialization queue in `packages/environment-provider-host/src/locks.ts:47-110`.
   - Also consolidates `readDefaultBranchRefs` (`packages/environment-provider-host/src/git-queries.ts:344-375`, which spawns 8–10 serial `git` calls) onto `packages/host-workspace/src/git.ts:1132-1167`'s single `git for-each-ref` call ([`ISS-029`](../incidental-findings.md#iss-029--operational-and-portability-drag-125-gib-tmp-gate-serial-fan-outs-unstable-claude-sdk-api-and-mega-plugin-sprawl)).
3. **6× Duplicated `isPathWithinDirectory` & Subprocess `which`/`where` Lookup (~150 LOC)**:
   - `packages/provider-bridge-protocol/src/bridge-kit/provider-maintenance-kit.ts:50-78` spawns `which`/`where` subprocesses even though `@omnyo/provider-bridge-protocol` already depends on `@omnyo/process-utils` (`resolveExecutable`).
   - 6 path-containment copies exist across `provider-maintenance-kit.ts:219-226`, `provider-bridge-acp-next/src/bridge/bridge.ts:2207-2218`, `provider-codex/src/session-params.ts:440-452`, `provider-acp-next/src/native-roots/shared.ts:105-115`, `provider-pi/src/bridge/provider-maintenance.ts:60-67`, and `packages/process-utils` — 4 of which share the `!relative.startsWith("..")` bug that falsely rejects valid filenames like `..foo`.
4. **Verified Wasted Subprocess / Dead Local Plumbing (~60 LOC)**:
   - `packages/host-workspace/src/workspace.ts:1917-2096` (`readDiffStatArtifacts`): called ONLY by `readTrackedPatchByPathPerFile` (`L2227`), which immediately discards 3 of its 4 git subprocess outputs (`numstat`, `shortstat`, `untrackedPaths`), keeping only tracked file paths — replace with one `git diff --name-only` call!
   - `apps/host-daemon/src/previews/managed-preview-manager.ts:75-76`: injects `OMNYO_SERVER_URL` into `previewBaseEnvironment()`, and its sole caller at L604 immediately deletes `OMNYO_SERVER_URL`.
   - `packages/agent-runtime/src/runtime.ts:204-228` (`resolveProviderCommandEnvVars`): duplicates `serverPath` resolution from `thread-shell-environment.ts:67-90`.
   - `plugins/provider-claude-code/src/session-params.ts:198`: computes unused `const config = buildClaudeCodeConfig(args.options.envVars);` (`buildInternalSessionParams` recomputes it at L108).

## 3. Proposed End State & Preservation Argument

1. Add `createBridgeCommandDecoder`, `createBridgeRuntimeRequestBroker`, and canonical `isPathWithinDirectory` (handling `relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))`) to `packages/provider-bridge-protocol/src/bridge-kit/` (and re-export via `@omnyo/plugin-sdk/provider-bridge`), and replace `provider-maintenance-kit.ts`'s `which`/`where` spawn with `resolveExecutable` from `@omnyo/process-utils`.
2. Promote canonical checkout-status inspection, a single NUL-safe `listGitWorktrees(cwd)` (always passing `["worktree", "list", "--porcelain", "-z"]` internally so callers can never mismatch flags with the parser), single-call `git for-each-ref` default-branch resolution, and unified per-path checkout mutation locking into `packages/environment-provider-host` (re-exported via `@omnyo/plugin-sdk/environment-host`), consumed by `host-workspace` and all 3 environment plugins.
3. Replace `readDiffStatArtifacts` with targeted `git diff --name-only` and remove the 3 dead local assignments.

**Preservation Argument**: Every provider bridge wire message, environment plugin contract, and forkable-plugin boundary (`scripts/forkable-plugins.json`) remains 100% preserved while strictly reducing git/which subprocesses and eliminating parser/path drift.

## 4. Expected Gain & Cost

- **Code & Runtime Reduction**: **−900 to −1,100 prod LOC**, eliminates 3 wasted `git` spawns per `readTrackedPatchByPathPerFile`, cuts 8–10 serial `git` calls in `readDefaultBranchRefs` to 1, stops spawning `which`/`where`, and structurally prevents flag-mismatch bugs like `ISS-014`.
- **Effort**: **Medium** (1–2 days across 3 focused PRs).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **PR 1 (`bridge-kit` JSON-RPC, `isPathWithinDirectory` & `resolveExecutable`)**:
   - Add `createBridgeCommandDecoder` and `createBridgeRuntimeRequestBroker` to `packages/provider-bridge-protocol/src/bridge-kit/runtime-json-rpc.ts`, export canonical `isPathWithinDirectory`, swap `which`/`where` in `provider-maintenance-kit.ts` to `@omnyo/process-utils`'s `resolveExecutable`, and re-export via `@omnyo/plugin-sdk/provider-bridge`.
   - Migrate `provider-bridge-acp-next`, `provider-codex`, `provider-claude-code`, `provider-acp-next`, and `provider-pi`.
2. **PR 2 (Git Checkout, `listGitWorktrees`, `for-each-ref` & Locks)**:
   - Add canonical checkout-status helpers and NUL-safe `listGitWorktrees(cwd)` to `packages/environment-provider-host`, optimize `readDefaultBranchRefs` onto `git for-each-ref`, re-export via `@omnyo/plugin-sdk/environment-host`, and migrate `packages/host-workspace` + `plugins/environment-{git-worktree,project-checkout,temporary-copy}` (updating `missing-registration.ts:199` onto `listGitWorktrees`).
3. **PR 3 (Dead Local/Subprocess Trims)**:
   - Simplify `readDiffStatArtifacts` -> `git diff --name-only`, drop dead `OMNYO_SERVER_URL` injection/deletion pair in `managed-preview-manager.ts`, deduplicate `serverPath` in `agent-runtime`, and remove dead `config` line at `provider-claude-code/src/session-params.ts:198`.
4. **Checkpoint**: Run `pnpm check:plugin-forks` and full bridge/host/environment test suites + `pnpm parity`.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/provider-bridge-protocol lint && pnpm --filter @omnyo/provider-bridge-protocol typecheck && pnpm --filter @omnyo/provider-bridge-protocol test`
- `pnpm --filter @omnyo/provider-bridge-acp-next lint && pnpm --filter @omnyo/provider-bridge-acp-next typecheck && pnpm --filter @omnyo/provider-bridge-acp-next test`
- `pnpm --filter @omnyo/plugin-sdk build && pnpm --filter @omnyo/plugin-sdk test`
- `pnpm --filter omnyo-environment-provider-host typecheck`
- `pnpm --filter @omnyo/host-workspace lint && pnpm --filter @omnyo/host-workspace typecheck && pnpm --filter @omnyo/host-workspace test`
- `pnpm --filter @omnyo/agent-runtime typecheck && pnpm --filter @omnyo/agent-runtime test`
- `pnpm --filter @omnyo/host-daemon typecheck && pnpm --filter @omnyo/host-daemon test`
- `pnpm --filter omnyo-plugin-provider-codex test && pnpm --filter omnyo-plugin-provider-claude-code test && pnpm --filter omnyo-plugin-provider-pi test && pnpm --filter omnyo-plugin-omnyo--provider-acp-next test`
- `pnpm --filter omnyo-plugin-environment-git-worktree test && pnpm --filter omnyo-plugin-environment-project-checkout test && pnpm --filter omnyo-plugin-environment-temporary-copy test`
- `pnpm check:plugin-forks && pnpm parity`

## 7. Rollback & Stop Conditions

- **Rollback**: All 3 PRs are independent and cleanly revertible.
- **Stop Conditions**:
  - Stop PR 1 if any provider plugin's error-code contract tests assert `"not_a_request"` vs `"ignored"` strings — preserve per-bridge error-kind labels via an option or update only internal decoders without changing wire error codes.
  - Stop PR 2 if any forkable-plugin check (`pnpm check:plugin-forks`) fails — all plugin imports MUST go through `@omnyo/plugin-sdk/*`, never directly to `@omnyo/host-workspace` or `@omnyo/process-utils`.

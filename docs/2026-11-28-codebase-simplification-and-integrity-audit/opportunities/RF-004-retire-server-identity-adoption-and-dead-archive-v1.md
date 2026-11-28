# RF-004: Delete Dead `server-archive` V1 Readers & Retire Stopped-State BB Identity Adoption

## 1. Rank & Disposition

- **Rank**: `#4`
- **Disposition** (exact boundary verified by Red-Team Verifier V4):
  - **Phase 1 — `verified removable` (zero decision gates)**: **835L production source** (+ 120L+ dead unit tests) of zero-production-caller legacy V1 archive/identity/fence helpers inside `packages/server-archive/src/`.
  - **Phase 2 — `conditional` (gated on operator confirming zero remaining `bb-app` servers require stopped-state identity adoption)**: Stopped-state BB-to-Omnyo identity adoption controller (`omnyo-identity-controller-v1.ts`, `omnyo-state-root.ts`, `omnyo-plugin-artifacts-v1.ts`, `omnyo-plugin-state-v1.ts`, `mac-state-acl-v1.mjs`, `omnyo-state-tree-v1.mjs`, etc. — **~5.1K–9.5K prod LOC** + 20+ tests).
- **Evidence Confidence**: **High** (full caller trace across `apps/cli`, `apps/server`, `apps/desktop`, `apps/host-daemon`, `packages/omnyo-app`, `packages/server-archive`).
- **Coupling & Downstream Unlock**: Retiring `omnyo-plugin-state-v1.ts` in Phase 2 unblocks dropping the orphaned `app_settings` table in [`RF-015`](RF-015-retire-dead-db-tables-callbacks-and-rewrite-map.md) (because `omnyo-plugin-state-v1.ts:413,433` queries `app_settings` without a `tableExists` guard).

## 2. Context & Evidence

### Phase 1 Exact `verified removable` Boundary (835L prod src + tests)

Red-team verification established the exact transitive dead closure vs must-retain internal helpers in `packages/server-archive/src/`:

1. **`packages/server-archive/src/legacy-runtime-archive-v1.ts` (165L + 120L test)**: Zero production callers anywhere in the repo (only re-exported in `src/index.ts:24-26` and tested in `test/legacy-runtime-archive-v1.test.ts`).
2. **`packages/server-archive/src/legacy-runtime-identity-v1.ts` (49L)** + **dead legacy V1 functions in `packages/server-archive/src/runtime-identity.ts` (115L)**:
   - `legacy-runtime-identity-v1.ts` is imported ONLY by dead functions in `runtime-identity.ts` (`installedLegacyRuntimeRootsV1` L154–210, `legacyInputV1` branches L328–352, `verifyInstalledLegacyRuntimeIdentityV1` L434–459, `readInstalledLegacyRuntimeIdentityV1` L460–490 — **zero production callers anywhere**) and dead fence helpers in `omnyo-state-root.ts:399,586`. Must delete all of them together.
3. **5 zero-caller dead helpers in `packages/server-archive/src/omnyo-state-root.ts` (506L)**:
   - `assertOmnyoStateRootRollbackSelected` (L155–205, 51L)
   - `assertHeldIdentitySourceFenceV1` (L322–364, 43L)
   - `assertDisconnectedStopAcquisitionV1` (L365–469, 105L)
   - `prepareHeldIdentitySourceFenceV1` (L470–769, 300L)
   - `stageOmnyoStateRoot` wrapper (L1885–1891, 7L — test-only in `apps/server/test/services/plugins/omnyo-plugin-state.test.ts:439` and `server-archive/test/*`).
4. **MUST RETAIN during Phase 1 (called internally by live controller paths!)**:
   - `heldFenceSchema`, `heldFenceInput`, `readHeldFence` (`omnyo-state-root.ts:206-321`) — called by `writeFence` (L1345), `stageOmnyoStateRootImpl` (L1956), `restoreUnstagedOmnyoSourceFenceV1` (L3015, L3028).
   - `inspectOmnyoStateRootForAdoptionV2` (L1083–1151) and `inspectOmnyoStateRoot` (L1180–1267) — called internally by `stageOmnyoStateRootFromOwnerV2` and staged-root checks.

### Phase 2 Conditional Controller Stack (~5.1K–9.5K prod LOC)

- Entry wiring: `apps/cli/src/commands/server-local.ts:72` launches `server/dist/omnyo-identity-adoption.js` (built in `apps/server/package.json:12`), pulling in:
  - `apps/server/src/omnyo-identity-adoption.ts` (83L), `services/maintenance/omnyo-identity-controller-v1.ts` (893L), `services/plugins/omnyo-plugin-artifacts-v1.ts` (859L — hardcodes personal path `/Users/developer/projects/omnyo-plugins/desktop-helper` at L72–90), `services/plugins/omnyo-plugin-state-v1.ts` (746L), `services/plugins/legacy-bundled-marketplace-v1.ts` (210L), `services/plugins/legacy-npm-plugin-engines-v1.ts` (46L), `services/skills/legacy-plugin-skill-identity-v1.ts` (29L), `plugin-runtime.ts:1575-1648` (`identity_v1_` guard).
  - `packages/server-archive/`: `omnyo-state-root.ts` (remaining ~2,543L), `omnyo-state-tree-v1.mjs` (1,041L — hardcodes personal MCP sockets `alexosMemory`, `coolify`, `cops`, `docuseal`, `openseo`), `mac-state-acl-v1.mjs` (609L), `legacy-app-update-files-v1.ts` (481L), `held-runtime-repair.ts` (285L), `omnyo-state-database-v2.ts` (230L), `legacy-state-marker-path-v1.ts` (26L), `windows-state-process.ts` (44L), plus V1 branches in `maintenance-hold.ts`.
- **Active-Server Coupling Caught by V4**: `assertOmnyoStagedStateRoot` and `type OmnyoStagedStateRoot` from `omnyo-state-root.ts` are also imported by live server plugin modules (`builtin-plugin-artifacts.ts:28-30,293,303`, `omnyo-plugin-state-v1.ts:30-32`, `legacy-bundled-marketplace-v1.ts:8`). Phase 2 must unwind those optional staged-root parameters cleanly.

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Delete the 835L dead V1 readers/helpers and their tests; all live `runtime-identity.ts` callers (`start-server.ts`, `private-update-artifact.ts`, `private-windows-update-artifact.ts`, `server-move/service.ts`, `server-local.ts`) and the stopped-state controller continue functioning identically.
- **Phase 2 (post-cutover confirmation)**: Remove the entire stopped-state `bb-app` -> Omnyo adoption controller, personal MCP/path leaks (`ISS-022`), and optional `OmnyoStagedStateRoot` parameters from live server plugin services, leaving `packages/server-archive` focused strictly on backup/restore/server-move tar archives and current runtime identity.

## 4. Expected Gain & Cost

- **Phase 1**: **−835L prod src + ~250L+ tests**; **Low effort / Low risk**.
- **Phase 2**: **−5,100 to −9,500 prod LOC** + 20+ test files, shrinks 3,049L god module `omnyo-state-root.ts` to zero, removes personal infrastructure/path leaks (`ISS-022`), and unblocks `app_settings` drop in `RF-015`; **Medium–High effort / Medium risk**.

## 5. Ordered Execution Steps

1. **Phase 1A**: Delete `packages/server-archive/src/legacy-runtime-archive-v1.ts`, `test/legacy-runtime-archive-v1.test.ts`, and its re-exports in `src/index.ts:24-26`.
2. **Phase 1B**: Delete `packages/server-archive/src/legacy-runtime-identity-v1.ts`, the 115L dead legacy V1 functions in `runtime-identity.ts`, and the 5 dead helpers (506L) in `omnyo-state-root.ts` (**do not touch** `readHeldFence`/`heldFenceInput`/`inspectOmnyoStateRoot*`). Update `src/index.ts` and corresponding dead test cases in `runtime-identity.test.ts`, `identity-hold-v1.test.ts`, and `apps/server/test/services/plugins/omnyo-plugin-state.test.ts:439`.
3. **Checkpoint 1**: Run `@omnyo/server-archive`, `@omnyo/server`, and `@omnyo/desktop` typecheck and tests.
4. **Decision Checkpoint (Phase 2)**: Confirm zero live `bb-app` servers still need stopped-state identity adoption.
5. **Phase 2A**: Remove optional `stagedStateRoot` / `assertOmnyoStagedStateRoot` plumbing from `apps/server/src/services/plugins/builtin-plugin-artifacts.ts` and `plugin-catalog-service.ts`.
6. **Phase 2B**: Remove `apps/cli/src/commands/server-local.ts:72` adoption launch hook, `apps/server/package.json:12` `omnyo-identity-adoption` build entry, `apps/server/src/omnyo-identity-adoption.ts`, `omnyo-identity-controller-v1.ts`, `omnyo-plugin-artifacts-v1.ts`, `omnyo-plugin-state-v1.ts`, `legacy-bundled-marketplace-v1.ts`, `legacy-npm-plugin-engines-v1.ts`, `legacy-plugin-skill-identity-v1.ts`, and the Phase 2 `packages/server-archive` cutover files + tests.
7. **Checkpoint 2**: Verify full server, server-archive, CLI, and desktop builds & tests pass.

## 6. Verification & Acceptance Criteria

- **Phase 1**:
  - `pnpm --filter @omnyo/server-archive typecheck && pnpm --filter @omnyo/server-archive test`
  - `pnpm --filter @omnyo/server typecheck && pnpm --filter @omnyo/server test`
  - `pnpm --filter @omnyo/desktop typecheck`
- **Phase 2 (add)**:
  - `pnpm --filter @omnyo/cli typecheck && pnpm --filter @omnyo/cli test`
  - `pnpm --filter @omnyo/server build`
  - `rg "alexosMemory|/Users/developer/projects/omnyo-plugins" packages/server-archive apps/server` returns 0 hits.

## 7. Rollback & Stop Conditions

- **Rollback**: Phase 1 deletes only unreferenced code (`git revert` is risk-free). Phase 2 should land in a dedicated revertible PR after verifying no production upgrade script invokes `omnyo-identity-adoption.js`.
- **Stop Conditions**:
  - Stop Phase 1 immediately if any typecheck error references `readHeldFence`, `heldFenceInput`, or `inspectOmnyoStateRoot*` — those belong strictly to Phase 2.
  - Stop Phase 2 if any active production server still runs `bb-app` and requires automated stopped-state conversion to Omnyo.

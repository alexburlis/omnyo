# RF-012: Reconcile `inline-vis`/`inline-ui`, `prompt-library`/`skill-discovery`, ~9.5K Duplicated Standalone UI & `desktop-helper`

## 1. Rank & Disposition

- **Rank**: `#12` (cross-boundary plugin consolidation newly unlocked by bringing `standalone-plugins/` into the monorepo)
- **Disposition**: **`conditional`** — architectural deduplication requiring SDK/registry promotion and product-ownership decisions (NOT blind deletion — all surviving user features must remain intact while preserving forkable-plugin isolation!).
- **Evidence Confidence**: **High** (diffed line-by-line across built-in `plugins/*` and `standalone-plugins/*` by Lanes 6, 7, and 10).

## 2. Context & Evidence

Commit `82821e6826` brought `standalone-plugins/` into the same repository right next to `plugins/`, turning previously cross-repo duplicates into in-repo maintenance debt:

1. **`plugins/inline-vis` (1,626L src) vs `standalone-plugins/inline-ui` (5,335L src)**:
   - Consolidated in `apps/server/src/services/plugins/plugin-consolidations.ts:16`, yet `inline-ui` embeds forked copies of `frame.ts` (288L vs 305L — virtually identical aside from formatting and an `eslint-disable` header), `theme.ts` (182L vs 187L — only 59 diff lines), `preview-server.ts`, and `visualizations.tsx`.
   - Security or sandbox fixes to the iframe host bridge must currently be ported manually to both copies.
2. **`plugins/prompt-library` (2,278L src) vs `standalone-plugins/skill-discovery` (15,007L src)**:
   - Consolidated in `plugin-consolidations.ts:17`. `plugins/prompt-library/server.ts:49-154,301-393` implements a complete SQLite + search index + CLI prompt library, yet dynamically delegates every operation (`search`, `star`, `unstar`, `markUsed`, `listStarred`) via RPC to `skill-discovery` whenever installed — duplicating prompt-search/storage code across both plugins and causing [`ISS-031`](../incidental-findings.md#iss-031--plugin-event--rpc-storms-prompt-library-full-table-re-export-and-state-machines-44-event-global-wake) (re-exporting all SQLite prompts on every call!).
3. **~9,500+ LOC of Copy-Pasted Standalone UI Primitives & 9 Stale `get-bb/bb` `components.json` Files**:
   - Identical or drifted shadcn/UI primitives copied across 4–13 standalone plugins:
     - `components/ui/dialog.tsx` (6 plugins, 5 variants, 2,580L)
     - `components/ui/icon.tsx` (8 plugins, 5 variants, 1,041L) & `icon-extended.tsx` (3 plugins, 945L) & `icon-registry.ts` (3 plugins, 482L)
     - `components/ui/responsive-overlay.tsx` (6 plugins, 5 variants, 1,007L) & `overlay-trigger.ts` (6 plugins, 454L)
     - `components/ui/button.tsx` (13 plugins, 9 variants, 735L), `use-media-query.ts` (6 plugins, 434L), `coarse-pointer-sizing.ts` (5 plugins, 306L), `card.tsx` (4 plugins, 288L), `use-compact-viewport.tsx` (6 plugins, 218L), `useBrowserDimmingModal.ts` (6 plugins, 200L), `input.tsx` (5 plugins, 153L), `lib/utils.ts` (11 plugins, 136L), `checkbox.tsx` (4 plugins, 114L), `motion.ts` (12 plugins, 104L), `portal-scope.ts` (6 plugins, 96L).
   - All **9 `components.json`** files (`chime`, `decisions`, `leftover-processes`, `pursue`, `self-improvement`, `skill-discovery`, `tidy`, `workdesk`, `workspace-github`) point to obsolete `https://raw.githubusercontent.com/get-bb/bb/desktop-v0.38.0`..`desktop-v0.46.148+private.1` URLs.
4. **Incomplete Prototype `standalone-plugins/desktop-helper` (57 files / 1,224L src / 40L tests)**:
   - No UI (`app`), no `README.md`, no `PLUGIN_OVERVIEW.md`, and hardcodes `process.getuid?.() !== 501` (`host.ts:312` — [`ISS-038`](../incidental-findings.md#iss-038--latent-config-and-internal-probe-brittleness-unexpanded-datadir-desktop-helper-uid-501-electron-pin-unreachable-sweepdeps-tdz)). Either graduate it (remove UID 501 hardcoding, add UI/docs/tests) or archive/remove it.

## 3. Proposed End State & Preservation Argument

1. **Inline Frame Shared Primitive**: Promote the hardened sandboxed iframe bridge (`frame.ts`) and frame-theme sync (`theme.ts`) into `@omnyo/plugin-sdk/app` (or `packages/plugin-registry` `@/lib/inline-frame`) so both forkable `plugins/inline-vis` and `standalone-plugins/inline-ui` share one single source of truth without violating forkability.
2. **Single Prompt-Library Owner**: Decide one canonical owner — either keep core prompt storage/search in default-enabled `plugins/prompt-library` and have `skill-discovery` query it via RPC (eliminating `prompt-*.ts` duplication in `skill-discovery`), OR slim `prompt-library` cleanly once `ISS-031` memoization lands.
3. **Unified Plugin Registry & Shared UI**: Update the 9 `components.json` registry URLs from `get-bb/bb` to Omnyo's current `packages/plugin-registry` output (or publish `@omnyo/plugin-ui` / registry sync script) so standalone plugins stop diverging across 5–9 hand-copied variants of `dialog.tsx`, `button.tsx`, and `icon.tsx`.
4. **Graduate or Archive `desktop-helper`**: Confirm status with owner; archive/remove if Milestone 1 prototype is complete, or remove the UID 501 gate and document it properly.

**Preservation Argument**: Every built-in and standalone plugin retains 100% of its user-facing features, visual styling, and forkability (`scripts/forkable-plugins.json` rules remain strictly satisfied).

## 4. Expected Gain & Cost

- **Code Reduction**: **~480L** (`frame.ts`/`theme.ts` deduplication) + **~1,500–2,000L** (single prompt-library owner) + up to **~9,500L** duplicated standalone UI primitives (if shared via SDK/package instead of vendored copies) + **1,264L** (if `desktop-helper` is archived).
- **Effort**: **Medium–High** (staged across 4 independent PRs).
- **Risk**: **Low–Medium** (visual parity check required when consolidating 5–9 variants of `dialog.tsx`/`button.tsx` across standalone plugins).

## 5. Ordered Execution Steps

1. **Decision Checkpoint**: Confirm (a) inline-frame promotion target (`@omnyo/plugin-sdk/app` vs `packages/plugin-registry`), (b) single owner for prompt library (`prompt-library` vs `skill-discovery`), (c) whether standalone UI primitives should stay registry-synced or move to a shared UI package, and (d) graduate vs archive `desktop-helper`.
2. **PR 1 (`inline-vis` & `inline-ui`)**: Extract canonical `frame.ts` + `theme.ts` into the chosen shared surface, update both plugins, and run both plugins' test suites.
3. **PR 2 (`prompt-library` & `skill-discovery`)**: Land `ISS-031` migration memoization first, then collapse duplicate prompt storage/search onto the chosen canonical owner.
4. **PR 3 (Standalone `components.json` & UI Primitives)**: Update the 9 obsolete `get-bb/bb` `components.json` URLs and standardize/deduplicate shared UI primitives plugin-by-plugin with visual smoke checks.
5. **PR 4 (`desktop-helper`)**: Archive/delete `standalone-plugins/desktop-helper/` (or remove `uid !== 501` and add README/tests if graduating).

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/plugin-sdk build && pnpm --filter @omnyo/plugin-sdk test`
- `pnpm --filter @omnyo/plugin-registry typecheck && pnpm --filter @omnyo/plugin-registry test`
- `pnpm --filter omnyo-plugin-inline-vis typecheck && pnpm --filter omnyo-plugin-inline-vis test`
- `pnpm --filter omnyo-plugin-omnyo--prompt-library typecheck && pnpm --filter omnyo-plugin-omnyo--prompt-library test`
- `pnpm check:plugin-forks`
- Per-plugin checks in `standalone-plugins/{inline-ui,skill-discovery,...}`: `pnpm typecheck && pnpm test`
- `rg "raw\.githubusercontent\.com/get-bb/bb" standalone-plugins/` returns 0 hits after PR 3.

## 7. Rollback & Stop Conditions

- **Rollback**: Each of the 4 PRs is independent and cleanly revertible.
- **Stop Conditions**:
  - Stop PR 3 on any standalone plugin whose local `dialog.tsx`/`button.tsx` variant carries intentional plugin-specific CSS tweaks until those tweaks are preserved via props/class overrides.
  - Do NOT import internal workspace packages (`@omnyo/shared-ui`) directly inside forkable plugins (`plugins/inline-vis`, `plugins/prompt-library`) — always route via `@omnyo/plugin-sdk` or `packages/plugin-registry`.

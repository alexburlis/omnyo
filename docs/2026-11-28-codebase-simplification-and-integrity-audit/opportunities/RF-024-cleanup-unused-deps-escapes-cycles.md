# RF-024: Prune Verified Unused Dependencies, Cross-Package Path Escapes, App Runtime Cycle & Examples Cleanup

## 1. Rank & Disposition

- **Rank**: `#24` (fast, zero-risk hygiene cleanup eliminating broken boundaries, unused packages, and the sole `apps/app` runtime cycle)
- **Disposition**:
  - **Phase 1 — `verified removable` (zero decision gates)**:
    1. **6 verified unused non-font dependencies** across 5 core manifests (excluding 5 web `@fontsource*` packages already counted in [`RF-002`](RF-002-retire-web-lab-variants-and-dead-css.md), and **EXPLICITLY RETAINING `@opentelemetry/api` in `apps/server/package.json`**!):
       - `apps/server/package.json`: `jose` (0 refs repo-wide).
       - `apps/app/package.json`: `@fontsource-variable/inter`, `@tiptap/suggestion` (0 refs repo-wide), `@radix-ui/react-checkbox` (0 refs in `apps/app`; only in `packages/plugin-registry/r/checkbox.json`).
       - `apps/mobile/package.json`: `@omnyo/desktop-contract` (0 refs in `apps/mobile`; also check `expo-linking` against `app.config.*` plugins before dropping).
       - `apps/relay/package.json`: `@omnyo/connect-client` devDep (0 refs in `apps/relay`).
       - `packages/omnyo-app/package.json`: `@omnyo/domain` devDep (0 refs in `packages/omnyo-app`).
    2. **Eliminate 3 cross-package relative path escapes & fix 1 broken dangling Ladle import**:
       - Fix `apps/app/.ladle/settings-story-fixtures.tsx:65` importing deleted `../../../plugins/provider-acp/icons/cursor.svg` -> repoint to `plugins/provider-acp-next/icons/cursor.svg` ([`ISS-040`](../incidental-findings.md#iss-040--minor-correctness-memory-and-hygiene-defects)).
       - `apps/app/src/components/ui/native-question-draft.ts:1` (5-hop escape `../../../../../packages/shared-ui/...` — deleted in [`RF-007`](RF-007-retire-polish-review-and-dead-app-client-core.md), or import via `@omnyo/shared-ui` subpath).
       - `apps/relay/src/account/catalog-workflow.ts:2` (3-hop escape `../../../web/src/workflow-catalog/weekly-content-feed.release.json`) -> move shared workflow catalog release JSON into a tiny workspace package (or `@omnyo/domain` / `@omnyo/config`) so `apps/relay` stops importing `apps/web/src/`.
       - `apps/web/src/plugin-guide/{plugin-guide.tsx,plugin-surface-index.tsx}` (4-hop escape `../../../../plugins/plugin-api-docs/src/{product-map,surface-copy,surfaces}`) -> export `plugin-api-docs` static data via a clean workspace package export instead of 4 `../` hops.
    3. **Break sole runtime circular dependency in `apps/app`**:
       - `apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx:14` <-> `ThreadTitleMentions.tsx:32` -> extract shared `PromptMentionPill` / `useThreadRoutePath` leaf, bringing all 9 frontend/core packages to **0 runtime cycles**!
    4. **Clean up `examples/plugins/*` metadata & phantom deps**:
       - Update `examples/plugins/thread-chat-demo/package.json` `typescript` from `^5.7.0` to `npm:@typescript/typescript6@^6.0.2`.
       - Declare missing `@omnyo/plugin-sdk` & `typescript` in `examples/plugins/agent-enrichment/package.json`.
       - Fix stale `https://github.com/get-bb/bb/tree/main/examples/plugins/...` URLs in `examples/plugins/thread-chat-demo/app.tsx:70` and `echo-provider/server.ts:40`, and normalize redundant double-lower-bound `engines.omnyoPluginSdk` ranges (`">=0.4.3 >=0.6.44"` -> `">=0.6.44"`) across all 8 examples.
  - **Phase 2 — `conditional`**:
    - **`packages/process-utils/src/publication-retention.mjs` (~400L unexported writer pipeline)**: Only `acquirePublicationReader` is exported by `packages/process-utils/src/index.ts:45` (used by `apps/server/src/routes/private-update-feed.ts:160`); `planDesktopPublicationRetention`, `applyDesktopPublicationRetention`, `assertPublicationStorageBudget`, and `verifyDesktopPublication` have 0 in-repo callers (`runtimePublicationTreeDigest` has 1 test caller). Confirm no external/private release publisher imports `publication-retention.mjs` directly by path before pruning (if it does, expose it formally in `package.json#exports`).
- **Evidence Confidence**: **High** (counterevidence-filtered across Lanes 2, 3, 5, 7, and 10).

## 2. Context & Evidence

- **CRITICAL Counterevidence Refutation Applied (`@opentelemetry/api`)**: Lane 10 initially flagged `@opentelemetry/api` in `apps/server/package.json` as unused, but [`docs/repository-overview.md`](../../repository-overview.md) (L33) explicitly documents it as a **required direct pin** preventing dual `@opentelemetry/api` type identities between Pi AI and Drizzle! **DO NOT REMOVE `@opentelemetry/api` from `apps/server/package.json`.**
- **Other Cleared Build/Turbo Deps (DO NOT REMOVE)**: `apps/app` `@omnyo/plugin-registry` (Turbo `dependsOn`), `apps/cli` `fs-native-extensions`, `apps/host-daemon` `pino`/`pino-pretty`/`pino-roll`, `packages/omnyo-app` `better-sqlite3`/`sharp` (`scripts/build-utils.mjs:18-30`), `typescript-7` (TSGo native `tsc`).
- **Cross-Package Escapes**: `apps/relay/src/account/catalog-workflow.ts:2` reaching into `apps/web/src/` forces `apps/relay/Dockerfile:11` (`COPY . .`) to couple relay rebuilds to unrelated web edits; `apps/web` reaching 4 hops into `plugins/plugin-api-docs/src/` creates fragile Vite `@` shim coupling.
- **Sole Frontend Runtime Cycle**: Tarjan SCC over all 1,244 production files in `apps/app/src` + all 8 core frontend packages found **only 1 runtime cycle**: `ConversationMessageMentions.tsx:14` <-> `ThreadTitleMentions.tsx:32`.

## 3. Proposed End State & Preservation Argument

- Clean manifests with zero verified unused dependencies (keeping `@opentelemetry/api` pinned in `apps/server`), zero cross-package relative `../../..` escapes across apps, **0 runtime circular dependencies across all 9 frontend/core packages**, clean `examples/plugins/*` manifests, and working Ladle settings story fixtures.
- **Preservation Argument**: Zero runtime behavior, UI, or build-external native dependency changes; every external/build dependency in `scripts/build-utils.mjs` and `docs/repository-overview.md` stays untouched.

## 4. Expected Gain & Cost

- **Code & Hygiene Gain**: Removes **6 unused core deps** (plus 5 web fonts in `RF-002`), eliminates **3 cross-package relative path escapes**, fixes **1 broken Ladle import**, brings frontend/core runtime cycles to **0**, and optionally trims **~400L** from `publication-retention.mjs`.
- **Effort**: **Low** (half-day across small clean PRs).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **PR 1 (Unused Deps, Ladle Fix, App Cycle & Examples)**:
   - Remove `jose` (`apps/server`), `@fontsource-variable/inter` + `@tiptap/suggestion` + `@radix-ui/react-checkbox` (`apps/app`), `@omnyo/desktop-contract` (`apps/mobile`, verify `expo-linking` via `expo config` before touching it), `@omnyo/connect-client` devDep (`apps/relay`), and `@omnyo/domain` devDep (`packages/omnyo-app`); run `pnpm install` (**verify `@opentelemetry/api` remains in `apps/server/package.json`!**).
   - Repoint `apps/app/.ladle/settings-story-fixtures.tsx:65` to `plugins/provider-acp-next/icons/cursor.svg`.
   - Extract shared `PromptMentionPill` / `useThreadRoutePath` leaf to break `ConversationMessageMentions.tsx` <-> `ThreadTitleMentions.tsx`.
   - Fix `examples/plugins/*` `package.json` deps/engine ranges and stale `get-bb/bb` links.
2. **PR 2 (Eliminate Cross-Package Relative Path Escapes)**:
   - Move `weekly-content-feed.release.json` to a tiny shared workspace export (consumed by both `apps/web` and `apps/relay`), and export `plugin-api-docs` static metadata via workspace package exports rather than 4-hop relative paths.
3. **Checkpoint**: Run typecheck, tests, and builds across `apps/{server,app,mobile,relay,web}`, `packages/omnyo-app`, and `apps/app` `storybook:build`.
4. **Decision Checkpoint (Phase 2)**: Confirm with private release automation whether `packages/process-utils/src/publication-retention.mjs` writer functions are imported externally; delete unused writer code or formally export in `package.json#exports`.

## 6. Verification & Acceptance Criteria

- `pnpm install` completes cleanly and `rg '"@opentelemetry/api"' apps/server/package.json` still matches!
- `pnpm --filter @omnyo/server typecheck && pnpm --filter @omnyo/server build`
- `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app lint && pnpm --filter @omnyo/app test && pnpm --filter @omnyo/app build && pnpm --filter @omnyo/app storybook:build`
- `pnpm --filter @omnyo/mobile typecheck && pnpm --filter @omnyo/mobile test`
- `pnpm --filter @omnyo/relay typecheck && pnpm --filter @omnyo/relay build && pnpm --filter @omnyo/relay test`
- `pnpm --filter @omnyo/web typecheck && pnpm --filter @omnyo/web build && pnpm --filter @omnyo/web test`
- `pnpm --filter omnyo-app build && pnpm --filter omnyo-app test`
- `pnpm --filter @omnyo/process-utils lint && pnpm --filter @omnyo/process-utils typecheck && pnpm --filter @omnyo/process-utils test` (if Phase 2 runs).

## 7. Rollback & Stop Conditions

- **Rollback**: Both PRs are minimal, scoped hygiene edits and trivially revertible.
- **Stop Conditions**:
  - **NEVER remove `@opentelemetry/api` from `apps/server/package.json`** (`docs/repository-overview.md:33`).
  - Stop removing `expo-linking` from `apps/mobile/package.json` if Expo Router / `expo prebuild` resolves it implicitly via config plugins.
  - Stop Phase 2 (`publication-retention.mjs`) if any private release script outside this repository imports `packages/process-utils/src/publication-retention.mjs` directly.

# RF-011: Retire `quiet-notifications`, Reconcile `needs-you` & Orphaned `plugins/github`, and Replace `markdown-lite.tsx`

## 1. Rank & Disposition

- **Rank**: `#11`
- **Disposition** (strictly split into 3 verified dispositions by Red-Team Verifier V4):
  1. **`standalone-plugins/quiet-notifications` (3,557L excl. anti-slop/lockfile/tgz; 67 files total)**: **`verified removable`** — hard-capped to `engines.omnyo: ">=0.46.246 <0.47.0"`, permanently un-loadable on current Omnyo `1.0.195`, and superseded by built-in `plugins/push-notifications/sender.ts`. Deleting it also immediately eliminates [`ISS-022`](../incidental-findings.md#iss-022--standalone-plugin-isolation-escapes-quickjs-stall-and-public-repo-opsec-leaks)'s SQLite `ATTACH DATABASE app.db` isolation bypass and `upstream-pristine.tar.gz`!
  2. **`standalone-plugins/needs-you` (334L excl. anti-slop; 55 files total)**: **`conditional`** (refuted as `verified removable` by V4!) — declares `engines.omnyo: ">=0.46.83"` with **no `<0.47.0` upper cap**, intentionally serving as an upgrade-compatibility stub preventing sidebar double-decoration on legacy `needs-you` installs while calling `adopt({ pluginId: "needs-you" })`. Retire ONLY after confirming legacy standalone `needs-you` installs have migrated/uninstalled (and fix [`ISS-032`](../incidental-findings.md#iss-032--standalone-pluginschime-breaks-completion-chimes-when-needs-you-is-enabled) in `chime` alongside).
  3. **`plugins/github` (7,531L)** & **2× `markdown-lite.tsx` (1,149L)**:
     - `plugins/github`: **`conditional`** on confirming it is superseded by `standalone-plugins/workspace-github` and will not be re-added to `OFFICIAL_PLUGINS`. Currently absent from `builtin-registry.ts`, `bundled-plugins`, and `omnyo-official.json` — its `pnpm build` **unconditionally throws** `unknown official plugin "github"` (`scripts/build-official-plugins.mjs:25-29`) — **yet** it remains wired in `pnpm-workspace.yaml`, `scripts/forkable-plugins.json:16`, and `turbo.json:1301,1308`.
     - `markdown-lite.tsx`: **`verified removable`** (replace `standalone-plugins/workspace-github/components/markdown-lite.tsx` [765L] — and `plugins/github/components/markdown-lite.tsx` [384L] if `plugins/github` is kept — with host SDK `Markdown` from `@omnyo/plugin-sdk/app`).
- **Evidence Confidence**: **High** (verified across `builtin-registry.ts`, `build-official-plugins.mjs`, `forkable-plugins.json`, `turbo.json`, and `standalone-plugins/*` by Lanes 6, 7, 10, and V4).
- **Overlap Warning**: `quiet-notifications` and `needs-you` contain **2 of the 24 `anti-slop` copies (~8,950 LOC / 82 files)** counted in [`RF-001`](RF-001-deduplicate-standalone-anti-slop.md) and **2 of the 26 `.tgz` tarballs (~2.04 MiB)** counted in [`RF-006`](RF-006-standalone-sdk-tarballs-and-packager.md). Subtract overlaps when summing totals.

## 2. Context & Evidence

- **`standalone-plugins/quiet-notifications`**:
  - `package.json:53-56`: `"engines": { "omnyo": ">=0.46.246 <0.47.0", "omnyoPluginSdk": ">=0.6.45 <0.7.0" }` vs current runtime `1.0.195` (`packages/omnyo-app/package.json` & `apps/desktop/package.json`).
  - Zero repository callers; its work-completion push suppression now lives natively in `plugins/push-notifications/sender.ts` (`hasOpenWork`, `isWorkFinished`, `chat-notice-model.ts`).
  - Contains `subscriptions.ts:58-81` (`ATTACH DATABASE app.db` reading `push-notifications` KV directly) and `tools/oxlint/anti-slop/upstream-pristine.tar.gz` (33.8 KB).
- **`standalone-plugins/needs-you`**:
  - `README.md:3-11` documents its intentional upgrade-compat role; `server.ts:12` calls `api.sdk.experimental_attention.adopt({ pluginId: "needs-you" })`, and `apps/server/src/services/plugins/plugin-consolidations.ts:15` retains the `needs-you` -> `ask-user-question` consolidation rule.
  - Because `app.tsx` is a 3-line empty shell and `server.ts` is 81 lines, yet it carries 55 files / 4,472L anti-slop / 2,454L lockfile / 1.02 MiB SDK tarball, retiring it once legacy installs finish upgrading yields major hygiene wins.
- **`plugins/github` (7,531L)**:
  - Absent from `BUILTIN_PLUGINS` & `OFFICIAL_PLUGINS` (`apps/server/src/services/plugins/builtin-registry.ts:27-267`), `packages/bundled-plugins/package.json`, and `plugins/omnyo-official.json`.
  - Carries malformed `engines.omnyoPluginSdk: ">=0.4.102 >=0.6.44"`, an unused `@omnyo/shared-ui: workspace:*` dependency violating forkable-plugin rules, and [`ISS-012`](../incidental-findings.md#iss-012--reponameschema-allows--rest-api-path-traversal-in-pluginsgithub-and-standalone-pluginsworkspace-github)'s `repoNameSchema` traversal bug.
  - `apps/app` test matches for `/plugins/github` are strictly synthetic mock URL strings (zero imports from `plugins/github/*`).
- **`markdown-lite.tsx` (1,149L across 2 copies)**:
  - `plugins/github/components/markdown-lite.tsx` (384L) and `standalone-plugins/workspace-github/components/markdown-lite.tsx` (765L) hand-roll regex Markdown renderers even though `@omnyo/plugin-sdk/app` (`packages/plugin-sdk/src/app.ts:145`) already exports host `Markdown` (used by `plugins/inline-vis` and `plugins/side-chat`) supporting GFM tables, alignment, escaped pipes, and safe external links.

## 3. Proposed End State & Preservation Argument

- **Phase 1 (Immediate)**: Delete `standalone-plugins/quiet-notifications/` completely; replace `standalone-plugins/workspace-github/components/markdown-lite.tsx` (and `plugins/github/components/markdown-lite.tsx` if kept) with `import { Markdown } from "@omnyo/plugin-sdk/app"` (verifying `markdown-lite.test.tsx` GFM table & external link expectations).
- **Phase 2 (Owner-Approved)**:
  - Retire `plugins/github/` (removing `"plugins/github"` from `scripts/forkable-plugins.json:16` and `omnyo-plugin-github#{typecheck,test}` from `turbo.json:1301-1315`) OR explicitly reinstate it into `OFFICIAL_PLUGINS`, fix `@omnyo/shared-ui`, and add a consolidation rule with `workspace-github`.
  - Retire `standalone-plugins/needs-you/` once legacy pre-`ask-user-question@0.2.0` upgrades are complete.

**Preservation Argument**: Zero live `1.0.195` user capabilities are removed; GitHub PR/Issue Markdown rendering strictly improves (gains blockquotes, ordered lists, strikethrough, task lists) while preserving GFM tables and safe `target="_blank"` links.

## 4. Expected Gain & Cost

- **Code & Bloat Reduction**:
  - Phase 1: **−3,557 src/test LOC** (plus 4,458L anti-slop, 2,107L lockfile, 1.02 MiB `.tgz`, 33.8 KB `.tar.gz`) + **−765L** (`workspace-github/components/markdown-lite.tsx`).
  - Phase 2: **−7,531 LOC** (`plugins/github`) + **−334 src/test LOC** (`needs-you` + 4,472L anti-slop, 2,454L lockfile, 1.02 MiB `.tgz`).
- **Effort**: **Low–Medium** (1–3 hours across Phases 1 & 2).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **Phase 1A (`quiet-notifications`)**: Delete `standalone-plugins/quiet-notifications/` and verify zero repo references remain (`rg "quiet-notifications"`).
2. **Phase 1B (`markdown-lite.tsx`)**: In `standalone-plugins/workspace-github/`, replace `markdown-lite` usages with `Markdown` from `@omnyo/plugin-sdk/app`, verify GFM table + external-link rendering tests pass, and delete `components/markdown-lite.tsx`.
3. **Checkpoint 1**: Run `cd standalone-plugins/workspace-github && pnpm typecheck && pnpm test` and root `pnpm check:plugin-forks`.
4. **Decision Checkpoint (Phase 2)**:
   - Confirm whether `plugins/github` is retired in favor of `standalone-plugins/workspace-github` (or reinstated). If retiring: delete `plugins/github/`, remove `"plugins/github"` from `scripts/forkable-plugins.json:16`, remove `omnyo-plugin-github#typecheck` & `omnyo-plugin-github#test` from `turbo.json:1301-1315`, and run `pnpm install`.
   - Confirm whether legacy `needs-you` standalone upgrades are complete (and `chime` no longer calls `needs-you` RPCs per `ISS-032`). If confirmed: delete `standalone-plugins/needs-you/`.
5. **Checkpoint 2**: Verify `pnpm check:plugin-forks`, `pnpm typecheck`, and `omnyo-plugin-ask-user-question` tests pass.

## 6. Verification & Acceptance Criteria

- `pnpm check:plugin-forks`
- `pnpm --filter omnyo-plugin-ask-user-question typecheck && pnpm --filter omnyo-plugin-ask-user-question test`
- `cd standalone-plugins/workspace-github && pnpm typecheck && pnpm test`
- If `plugins/github` is retired: `pnpm typecheck` passes cleanly and `rg "omnyo-plugin-github" turbo.json scripts/forkable-plugins.json` returns 0 hits.

## 7. Rollback & Stop Conditions

- **Rollback**: Pure directory/config deletions; `git revert` restores cleanly.
- **Stop Conditions**:
  - Stop retiring `needs-you` until `standalone-plugins/chime/server.ts:149-173` (`ISS-032`) is fixed and legacy users have upgraded to `ask-user-question >= 0.2.0`.
  - Stop replacing `markdown-lite.tsx` if any custom GitHub-issue link rewriting (`#123` -> PR/issue navigation) requires a small remark/prop wrapper around SDK `Markdown` — wrap SDK `Markdown` rather than keeping a 765L regex parser.

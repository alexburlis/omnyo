# RF-022: Clean Up Relay Dead Auth & Duplicates, `connect-db` Cloudflare Leftovers, SDK Explore Validator & CLI `callPlugins()`

## 1. Rank & Disposition

- **Rank**: `#22` (clean, high-confidence security & maintainability sweep across Connect Relay, Connect DB/Client, SDK, and CLI)
- **Disposition**:
  - **Phase 1 — `verified removable` (zero decision gates, ~550+ prod LOC)**:
    1. `apps/relay/src/auth/typed-token.ts` (68L) & unused `keys.gate` / `keys.desktop` HKDF derivations in `apps/relay/src/auth/keys.ts` (48L) — **CRITICAL**: keep `keys.betterAuthSecret` HKDF parameters (`salt: "omnyo-relay"`) byte-for-byte identical so existing Better Auth sessions remain valid!
    2. Dead Cloudflare Workers / D1 / AI-proxy / legacy-`bb` TS code in `packages/connect-db`: `src/testing.ts` (49L), `src/app-links.ts` (hardcodes upstream `bb` Apple Team ID `9QCU24SXK5.app.getbb.mobile`!), 5 dead DO stubs in `src/tunnel-status.ts` (retain ONLY `isLive` and `TunnelConnectedLookup`), dead Drizzle defs `aiUsageDay`/`aiRequestLog`/`aiRequestOutcomes` in `src/schema.ts`. **CRITICAL RETAIN**: NEVER modify or delete `packages/connect-db/migrations/0000..0008` (SHA-256 verified by `apps/relay/src/migrations.ts`)!
    3. Deduplicate 6 security/routing primitives inside `apps/relay` (also fixing diverging `HOP_HEADERS` between `gate/protocol-headers.ts` and `tunnel/protocol-headers.ts` and hardening `safeAppPath` onto `validateReturn`!).
    4. Replace 230L hand-written Explore catalog validator in `packages/sdk/src/explore.ts:389-618` with Zod (already imported at line 11!).
    5. Route CLI `apps/cli/src/commands/plugin.ts:418-450` `callPlugins()` subcommands (`reload`, `enable`, `disable`, `token`, `logs`, `remove`) through `@omnyo/sdk` (adding `plugins.logs()` to `@omnyo/sdk`).
    6. Delete dead `migrateLegacyRelayApexUrl` in `packages/connect-client/src/relay-migration.ts` (retain `migrateLegacyRelayServerUrl` & `migrateLegacyPrivateServerUrl` for `apps/desktop`), relocate 4 test-only fixtures out of `apps/relay/src/` (`auth/github-oauth-stub.ts`, `acme.fixture.ts`, `tunnel/harness.ts`, `tunnel/load-smoke-relay.ts`), and fix stale `docs/repository-overview.md:14` (still says `apps/web` runs Connect on Cloudflare Workers).
  - **Phase 2 — `conditional`**:
    - `GET /api/connect/machine-code` & `CONNECT_CODE_HEADER` (`apps/relay/src/account/routes.ts:83,825-835`, 0 repo callers): verify production relay access logs show zero traffic from older deployed servers before removing.
    - `/app/apps/landing/.next/cache` in `apps/landing/Containerfile`: verify Chibistack host bind-mount spec no longer mounts `.next/cache`.
- **Evidence Confidence**: **High** (100% file-by-file inspection of `apps/relay`, `packages/connect-db`, `packages/connect-client`, `packages/sdk/src/explore.ts`, and `apps/cli/src/commands/plugin.ts` in Lanes 4 & 5).

## 2. Context & Evidence

- **Dead Relay Crypto & Incompatible HKDF (`apps/relay/src/auth/`)**: `typed-token.ts` has 0 production callers; `auth/keys.ts` derives `keys.gate` and `keys.desktop` with salt `"omnyo-relay"` that nothing ever reads (live gate uses `gate/signed-token.ts` with empty salt `Buffer.alloc(0)`). Keeping unused incompatible key derivations creates a dangerous footgun during security work.
- **Diverging `HOP_HEADERS` & Duplicate Primitives in `apps/relay`**:
  - `gate/protocol-headers.ts` strips `proxy-connection`, `te`, `trailer`, and `sec-websocket-accept`, whereas `tunnel/protocol-headers.ts` omits them!
  - Duplicated `sameOriginViolation` (`account/same-origin.ts` vs `gate/same-origin.ts`), `escapeHtml` (`account/html.ts` vs `gate/pages.ts`), `listAccountServers` (`account/servers.ts` vs `gate/account-routes.ts`), `sha256HexOf` (`gate/signed-token.ts` vs `@omnyo/connect-db`'s `sha256Hex`), and weaker `safeAppPath` (`auth/auth-service.ts:79-109`, 1 decode round & no 4,096-char cap) vs hardened `validateReturn` (`gate/return-url.ts`, 3 decode rounds + Unicode whitespace checks + cap).
- **Dead `packages/connect-db` Cloudflare Leftovers**: Zero callers repo-wide for `testing.ts`, `app-links.ts`, 5 of 6 exports in `tunnel-status.ts`, and `aiUsageDay`/`aiRequestLog`/`aiRequestOutcomes` in `schema.ts`. `packages/connect-db` is private (`workspace:*`).
- **Relocating Test Fixtures Out of `apps/relay/src/`**: `apps/relay/package.json:13` only bundles `src/main.ts` and `src/usage/main.ts`, so test fixtures don't enter prod `dist/`, but moving them to `apps/relay/test/` (updating `apps/web/src/workflow-http.test.ts:14` and `apps/relay/scripts/load-smoke.mjs:111`) keeps `src/` strictly production code.
- **Manual Explore Validator & CLI HTTP Bypass**: `packages/sdk/src/explore.ts` imports `zod` on line 11 for `exploreSkillsSchema` & `marketplaceSchema`, then writes 230 lines of manual `readObject`/`readString`/`readSlug` validation (L389–618). `apps/cli/src/commands/plugin.ts:418-450` still bypasses `@omnyo/sdk` for 6 plugin subcommands even after AoR `RF-002` migrated `plugin config`.

## 3. Proposed End State & Preservation Argument

- Relay `src/` holds strictly production code with one `protocol-headers.ts` (superset `HOP_HEADERS`), one `same-origin.ts`, one `escapeHtml`, one `listAccountServers`, `sha256Hex` from `@omnyo/connect-db`, hardened `safeAppPath`, and zero dead token/key derivations (with `betterAuthSecret` derivation unchanged byte-for-byte).
- `packages/connect-db` drops dead Cloudflare TS files while keeping `migrations/0000..0008` byte-for-byte untouched.
- `packages/sdk/src/explore.ts` validates Explore catalogs via Zod preserving exact error/slug/path invariants, and `apps/cli` routes all plugin subcommands through `@omnyo/sdk`.

**Preservation Argument**: Active Better Auth sessions, gate cookies, desktop sessions, relay DB migration SHA-256 hashes, Explore catalog validation rules, and all CLI plugin commands behave identically.

## 4. Expected Gain & Cost

- **Code Reduction**: **−550+ prod LOC** across 5 core packages + closes diverging `HOP_HEADERS` and weaker `safeAppPath` normalization + removes stale `getbb` Apple Team ID from `connect-db`.
- **Effort**: **Low–Medium** (half-day to 1 day across 3 small PRs).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **PR 1 (`apps/relay` & `packages/connect-db` & `packages/connect-client`)**:
   - Delete `apps/relay/src/auth/typed-token.ts` and unused `keys.gate`/`keys.desktop` (verify `betterAuthSecret` test vector stays byte-for-byte identical in `keys.test.ts`).
   - Consolidate `protocol-headers.ts` (using superset `HOP_HEADERS`), `same-origin.ts`, `escapeHtml`, `listAccountServers`, `@omnyo/connect-db`'s `sha256Hex`, and align `safeAppPath` with `validateReturn`.
   - Relocate `github-oauth-stub.ts`, `acme.fixture.ts`, `tunnel/harness.ts`, `tunnel/load-smoke-relay.ts` out of `apps/relay/src/` (updating `apps/web/src/workflow-http.test.ts:14` and `apps/relay/scripts/load-smoke.mjs:111`).
   - Delete `packages/connect-db/src/{testing.ts,app-links.ts}`, trim `tunnel-status.ts` to `isLive` + `TunnelConnectedLookup`, drop dead `ai*` Drizzle defs from `schema.ts` (**do not touch `migrations/0000..0008`**!), delete `migrateLegacyRelayApexUrl` from `packages/connect-client/src/relay-migration.ts`, and update `docs/repository-overview.md:14`.
2. **PR 2 (`packages/sdk` Explore Zod Validator & `apps/cli` `callPlugins()`)**:
   - Replace `packages/sdk/src/explore.ts:389-618` with a concise Zod schema; verify all existing `explore.test.ts` edge cases pass.
   - Add `plugins.logs()` to `packages/sdk/src/areas/plugins.ts` and replace `callPlugins()` in `apps/cli/src/commands/plugin.ts` with `@omnyo/sdk`.
3. **Checkpoint**: Run full test/typecheck/build checks across `@omnyo/connect-db`, `@omnyo/connect-client`, `@omnyo/relay`, `@omnyo/sdk`, `@omnyo/cli`, and `@omnyo/web` (`workflow-http.test.ts`).
4. **Phase 2 (Conditional)**: Check production relay metrics for `GET /api/connect/machine-code` and Chibistack deploy spec for `.next/cache` before deleting either.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/connect-db typecheck && pnpm --filter @omnyo/connect-db test`
- `pnpm --filter @omnyo/connect-client typecheck && pnpm --filter @omnyo/connect-client test`
- `pnpm --filter @omnyo/relay lint && pnpm --filter @omnyo/relay typecheck && pnpm --filter @omnyo/relay test && pnpm --filter @omnyo/relay build`
- `pnpm --filter @omnyo/sdk build && pnpm --filter @omnyo/sdk typecheck && pnpm --filter @omnyo/sdk test`
- `pnpm --filter @omnyo/cli build && pnpm --filter @omnyo/cli typecheck && pnpm --filter @omnyo/cli test`
- `pnpm --filter @omnyo/web test -- src/workflow-http.test.ts`
- `git diff packages/connect-db/migrations/` is completely empty!

## 7. Rollback & Stop Conditions

- **Rollback**: Both PRs are self-contained and cleanly revertible.
- **Stop Conditions**:
  - Stop IMMEDIATELY if `betterAuthSecret` HKDF derivation test vectors change — altering salt or info would invalidate every active relay user session!
  - Stop IMMEDIATELY if `packages/connect-db/migrations/` is touched — `apps/relay/src/migrations.ts` verifies historical migration SHA-256 digests at boot.

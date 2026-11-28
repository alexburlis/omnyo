# RF-003: Lazy-Load `apps/app/src/main.tsx` Origin Restore & Retire BB Private Desktop/Origin Adoption

## 1. Rank & Disposition

- **Rank**: `#3` (immediate cold-start bundle win + major cross-app complexity & OPSEC reduction)
- **Disposition** (split per Red-Team Verifier V4):
  - **Phase 1 — `verified removable` (zero decision gates, immediate performance win)**: Dynamically import `restoreNativeOriginSessionV1` inside `apps/app/src/main.tsx:28-36` instead of statically importing a **2,493 LOC** closure at line 1 on every normal boot.
  - **Phase 2 — `conditional` (gated on operator confirming all `BB Private` / `bb.alexburlis.com` installations have completed migration or retired)**: Full BB Private -> Omnyo Private desktop profile, macOS Keychain closed protected-store, and web origin-adoption stack (**~11.3K–14.7K LOC**).
  - **`RETAIN` (`apps/desktop/src/desktop-profile-v1.ts`, 193L)**: Active startup profile directory initializer for both public `"Omnyo"` and private channels — **must stay** (decoupled from `desktop-profile-adoption-v1.ts` while continuing to recognize already-adopted profile directories on disk).
- **Evidence Confidence**: **High** (verified across `apps/app`, `apps/desktop`, `apps/server`, `packages/desktop-contract`, `packages/server-archive`).
- **Overlap Warning**: Does **not** include already-dead `apps/desktop/src/desktop-origin-first-entry-v1.ts` (522L + 229L test = 751L), which is counted separately in [`RF-010`](RF-010-retire-desktop-mobile-dead-code.md).

## 2. Context & Evidence

- **Phase 1 Eager Cold-Start Closure (Verified exact LOC)**:
  - `apps/app/src/main.tsx:1` statically imports `restoreNativeOriginSessionV1`, even though lines `28-36` only call it when `Reflect.get(window, "__omnyoOriginSessionRestoreV1") !== undefined` (always `undefined` on normal boots).
  - Exact static import closure pulled into the initial entry bundle:
    - `apps/app/src/lib/origin-native-session-restore-v1.ts` (864L)
    - `apps/app/src/lib/origin-window-state-v1.ts` (588L)
    - `apps/app/src/lib/origin-storage-transfer-v1.ts` (421L)
    - `apps/app/src/lib/prompt-draft-recovery-v1.ts` (418L)
    - `packages/desktop-contract/src/internal/origin-adoption-v1.ts` (202L)
    - **Total = 2,493 LOC** parsed on every single app launch.
- **Phase 2 Single-Operator BB Private Cutover Stack (`conditional`)**:
  - Hardcodes single-operator infrastructure (`https://bb.alexburlis.com`, `/Applications/BB Private*.app`, `dev.bb.private`, Apple Team ID `Z7T4C33A35`) across:
    - `apps/desktop/src/`: `desktop-profile-adoption-v1.ts` (1,495L), `desktop-profile-continuity-v2.ts` (751L), `desktop-profile-continuity-entry-v2.ts` (187L), `desktop-profile-catalog-v2.mjs` (181L), `desktop-profile-storage-v1.ts` (22L), `desktop-protected-store-closed-v2.{ts,m}` (816L), `desktop-keychain-query-guard-v1.{m,h}` (181L+), `desktop-keychain-ui-fence-v1.c` (80L), `scripts/prepare-protected-store-consumers.mjs` (1,181L), plus hooks in `main.ts:4182-4284`, `startup.ts:8-31`, `server-target.ts:78`, `scripts/build.mjs:111-150`, `scripts/run-electron-builder.mjs:351-503`.
    - `apps/app/`: `index.html:69-186` (inline `navigator.locks` storage admission barrier — also causes [`ISS-033`](../incidental-findings.md#iss-033--unconditional-navigatorlocks-requirement-aborts-app-boot-and-push-init-on-non-secure-http-lan-origins) on non-secure HTTP LAN origins!), `origin-adoption-v1.html`, `src/origin-adoption-v1.ts`, and the 4 `src/lib/origin-*-v1.ts` / `prompt-draft-recovery-v1.ts` files.
    - `apps/server/src/`: `services/maintenance/origin-adoption-v1.ts` (377L), `browser-request-guard.ts:238-259` (explicitly grants origin trust to `bb.alexburlis.com`!), `server.ts:388-529,1404,1481-1499`, `scripts/build-origin-adoption-v1.mjs` (85L).
    - `packages/server-archive/src/origin-adoption-metadata-v1.ts` (187L) & `packages/desktop-contract/src/internal/origin-adoption-v1.ts` (202L).
  - **Architectural Bonus**: Deleting `desktop-profile-adoption-v1.ts` and `desktop-profile-continuity-v2.ts` eliminates **`apps/desktop/src`'s ONLY runtime value-import cycle** (`desktop-profile-adoption-v1.ts:45` <-> `desktop-profile-continuity-v2.ts:11-20`).
- **Coupling Counterevidence**: `apps/desktop/src/desktop-profile-v1.ts:1-10,152-162` currently imports `readAdoptedDesktopProfileV1Sync` and `assertDesktopProfileSourceNotFencedV1` from `desktop-profile-adoption-v1.ts`. When retiring `desktop-profile-adoption-v1.ts`, inline minimal adopted-profile marker recognition inside `desktop-profile-v1.ts` so already-migrated `"Omnyo Private"` directories continue booting cleanly.

## 3. Proposed End State & Preservation Argument

- **Phase 1 End State**: `apps/app/src/main.tsx` checks `const nativeRestore = Reflect.get(window, "__omnyoOriginSessionRestoreV1");` and only runs `const { restoreNativeOriginSessionV1 } = await import("./lib/origin-native-session-restore-v1");` when defined. Behavior during origin adoption is 100% preserved; normal boots never load or parse those 2,493 LOC.
- **Phase 2 End State (after operator cutover sign-off)**: All BB Private profile/Keychain/origin adoption machinery, Objective-C/C Keychain interposition shims, `origin-adoption-v1.html`, and hardcoded `bb.alexburlis.com` trust rules are removed, while `desktop-profile-v1.ts` continues managing fresh and previously-adopted `"Omnyo"` / `"Omnyo Private"` profile directories seamlessly.

## 4. Expected Gain & Cost

- **Phase 1**: **−2,493 LOC** removed from `apps/app` initial JS entry chunk immediately; **Low effort / Low risk**.
- **Phase 2**: **−11,300 to −14,700 LOC** (including ObjC/C Keychain helpers, protected-store build scripts, and fixtures), eliminates `apps/desktop`'s sole runtime cycle, eliminates `index.html`'s `navigator.locks` boot blocker (`ISS-033`), and removes `bb.alexburlis.com` OPSEC/origin-trust baggage (`ISS-022`); **Medium–High effort / Medium risk**.

## 5. Ordered Execution Steps

1. **Phase 1 (Immediate)**: Edit `apps/app/src/main.tsx` to replace the line-1 static import of `restoreNativeOriginSessionV1` with a dynamic `await import("./lib/origin-native-session-restore-v1")` strictly inside the `if (nativeRestore !== undefined)` branch.
2. **Checkpoint 1**: Run `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app test && pnpm --filter @omnyo/app build` and verify Vite splits `origin-native-session-restore-v1` out of the main entry chunk.
3. **Decision Checkpoint (Phase 2)**: Obtain explicit operator confirmation that zero active `BB Private` / `bb.alexburlis.com` clients still require live desktop profile, Keychain, or browser-origin adoption.
4. **Phase 2A (Decouple `desktop-profile-v1.ts`)**: Inline minimal adopted-profile metadata recognition in `apps/desktop/src/desktop-profile-v1.ts` so existing adopted `"Omnyo Private"` directories remain valid without importing `desktop-profile-adoption-v1.ts`. Verify `desktop-profile-v1` tests pass.
5. **Phase 2B (Remove Desktop Adoption & Keychain Helpers)**: Remove `desktop-profile-{adoption-v1,continuity-v2,continuity-entry-v2,catalog-v2,storage-v1}.*`, `desktop-protected-store-closed-v2.*`, `desktop-keychain-*`, `prepare-protected-store-consumers.mjs`, and their build/startup wiring in `apps/desktop`.
6. **Phase 2C (Remove App & Server Origin Adoption)**: Remove `origin-adoption-v1.html`, `apps/app/index.html:69-186` storage-admission gate (verify no other boot code reads `__omnyoBrowserStorageAdmission`), `apps/app/src/{origin-adoption-v1.ts,lib/origin-*-v1.ts}`, `apps/server/src/services/maintenance/origin-adoption-v1.ts`, `apps/server/scripts/build-origin-adoption-v1.mjs`, `browser-request-guard.ts:238-259`, `packages/server-archive/src/origin-adoption-metadata-v1.ts`, and `packages/desktop-contract/src/internal/origin-adoption-v1.ts`.
7. **Checkpoint 2**: Verify desktop, app, server, and contract builds/tests pass and fresh + previously-adopted desktop profiles launch cleanly.

## 6. Verification & Acceptance Criteria

- **Phase 1**:
  - `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app test && pnpm --filter @omnyo/app build`
  - Inspect Vite build output confirming `origin-native-session-restore-v1` is emitted as a separate lazy chunk not preloaded by `index.html`.
- **Phase 2**:
  - `pnpm --filter @omnyo/desktop-contract typecheck && pnpm --filter @omnyo/desktop-contract test`
  - `pnpm --filter @omnyo/desktop typecheck && pnpm --filter @omnyo/desktop test && pnpm --filter @omnyo/desktop build`
  - `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app test && pnpm --filter @omnyo/app build`
  - `pnpm --filter @omnyo/server typecheck && pnpm --filter @omnyo/server test`
  - `pnpm --filter @omnyo/server-archive typecheck && pnpm --filter @omnyo/server-archive test`
  - `rg "bb\.alexburlis\.com" apps/ packages/` returns 0 hits.

## 7. Rollback & Stop Conditions

- **Rollback**: Phase 1 is a 3-line reversible edit. Phase 2 should land on a dedicated branch/PR so it can be reverted atomically if any legacy private macOS install turns up un-migrated.
- **Stop Conditions**:
  - Stop Phase 2 if any active user still runs `BB Private.app` or accesses `https://bb.alexburlis.com`.
  - Stop Phase 2A if removing `desktop-profile-adoption-v1.ts` causes an already-adopted `"Omnyo Private"` profile directory to be treated as invalid or wiped; preserve backward-compatible profile-marker reading in `desktop-profile-v1.ts` before deleting anything.

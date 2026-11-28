# RF-020: Consolidate Client Cache Helpers, Legacy `HttpError` & Desktop/Mobile Realtime WS Clients

## 1. Rank & Disposition

- **Rank**: `#20` (eliminates ~1,300+ LOC of duplicated realtime WebSocket loops, O(N²) optimistic cache lookups, invalidation drift, and parallel HTTP error hierarchies)
- **Disposition**: **`verified removable`** (behavior-preserving consolidation onto `@omnyo/sdk`'s `OmnyoRealtimeClient` and `OmnyoHttpError` plus unified `apps/app` cache-owner helpers).
- **Evidence Confidence**: **High** (verified across `apps/app/src/hooks/cache-owners/`, `apps/app/src/lib/api.ts`, `packages/sdk/src/realtime-client.ts`, `apps/mobile/src/lib/realtime/mobile-realtime.ts`, and `apps/desktop/src/{desktop-notifications.ts,main.ts}` in Lanes 3 & 4).

## 2. Context & Evidence

1. **3× Custom Desktop & Mobile WebSocket Realtime Loops Duplicating `OmnyoRealtimeClient` (~1,050 LOC)**:
   - `packages/sdk/src/realtime-client.ts` (707L) already provides `OmnyoRealtimeClient` with an injectable `OmnyoRealtimeSocketFactory`, `RealtimeTargetRetention`, jittered reconnect backoff, and `serverMessageLenientSchema`.
   - Yet 3 custom WS reconnect + subscribe/unsubscribe + JSON-framing loops duplicate it:
     - `apps/mobile/src/lib/realtime/mobile-realtime.ts` (506L)
     - `apps/desktop/src/desktop-notifications.ts` (457L)
     - `apps/desktop/src/main.ts:1210-1294` (`createSystemConfigSync`, ~85L)
2. **Duplicate Optimistic Thread-List Projection & O(N²) Lookup (`thread-list-optimism.ts`, 76L)**:
   - `apps/app/src/hooks/cache-owners/thread-list-optimism.ts:13-76` duplicates `projectCachedThreadListEntries` / `restoreCachedThreadListEntries` in `thread-answer-cache-owner.ts:196-268`.
   - Worse, `thread-list-optimism.ts:38-52` calls `getCachedThreadLists(queryClient, { queryKey: snapshot.queryKey })` **inside a `for` loop** matching via reference identity (`entry.queryKey === snapshot.queryKey`) — O(N²) over cached queries and brittle if TanStack Query clones keys.
3. **Duplicate `composer-thread-status` Begin/Settle Helpers with Active Drift (~80 LOC)**:
   - `apps/app/src/hooks/cache-owners/thread-runtime-cache-owner.ts:552-623` and `thread-continuation-cache-owner.ts:66-73,115-190` cancel the same 4 query keys and repeat the exact 14-line `settlePendingComposerThreadState` rollback block.
   - **Active Drift**: `thread-runtime-cache-owner.ts:616-622` omits `threadDetailBootstrapQueryKey` from its settle invalidation whereas `thread-continuation-cache-owner.ts:188-189` invalidates all 4, and `settleComposerToken` skips `cancelQueries` on `"sent"`.
4. **Parallel `HttpError` & `request<T>` Wrapper in `apps/app/src/lib/api.ts` (~110+ LOC)**:
   - `apps/app/src/lib/api.ts` (316L) defines a private `HttpError` alongside `@omnyo/sdk`'s `OmnyoHttpError`, forcing dual-checks (`instanceof HttpError || instanceof OmnyoHttpError`) across `http-error.ts`, `query-helpers.ts`, and `lifecycle-errors.ts`. Only ~6 call sites still use `api.ts`'s raw `request`/`requestOptions` (primarily binary file-preview & voice upload).

## 3. Proposed End State & Preservation Argument

1. **Client Cache Owners (`apps/app`)**:
   - Delete `thread-list-optimism.ts` and expose one single-pass optimistic thread-list transaction helper shared with `thread-answer-cache-owner.ts`.
   - Centralize `beginPendingComposerStatus` / `settlePendingComposerStatus` inside `pending-composer-cache-owner.ts` (closing the `threadDetailBootstrapQueryKey` invalidation gap).
2. **Unified `OmnyoHttpError` (`apps/app`)**:
   - Migrate remaining ~6 `api.ts` callers onto `@omnyo/sdk` (adding typed binary/file-preview helpers to `@omnyo/sdk` where missing, or throwing `OmnyoHttpError` directly in thin transport wrappers) and collapse dual `HttpError` / `OmnyoHttpError` checks in `http-error.ts`, `query-helpers.ts`, and `lifecycle-errors.ts`.
3. **Unified `OmnyoRealtimeClient` (`apps/desktop`, `apps/mobile`)**:
   - Implement thin `OmnyoRealtimeSocketFactory` adapters for Electron session-cookie auth (`desktop-notifications.ts` & `createSystemConfigSync` in `main.ts`) and React Native `WebSocket` + Connect bearer headers (`mobile-realtime.ts`), delegating reconnect backoff, target retention, subscribe/unsubscribe framing, and lenient message parsing to `OmnyoRealtimeClient`.

**Preservation Argument**: Exact auth headers/cookies, reconnect jitter/backoff ceilings, mobile background/foreground reconnect triggers, desktop notification delivery, and optimistic UI rollbacks remain 100% preserved.

## 4. Expected Gain & Cost

- **Code Reduction**: **−1,300+ prod LOC** (~1,050L across Desktop/Mobile WS loops, ~156L across `cache-owners/`, ~110L across `api.ts`/`http-error.ts`), eliminates O(N²) cache scan and `threadDetailBootstrapQueryKey` invalidation drift.
- **Effort**: **Medium** (1–2 days across 3 clean PRs: `cache-owners`, `HttpError`, `OmnyoRealtimeClient`).
- **Risk**: **Low–Medium** (Desktop/Mobile WS reconnect edge cases — offline/wake, auth-header refresh on reconnect, Electron session cookie jar — must be covered by existing + adapter unit tests).

## 5. Ordered Execution Steps

1. **PR 1 (`apps/app` Cache Owners)**: Merge `thread-list-optimism.ts` into shared single-pass helper; extract `beginPendingComposerStatus` / `settlePendingComposerStatus` into `pending-composer-cache-owner.ts`. Run `@omnyo/app` cache-owner unit tests.
2. **PR 2 (`HttpError` -> `OmnyoHttpError`)**: Migrate remaining `apps/app/src/lib/api.ts` callers onto `@omnyo/sdk` (or `OmnyoHttpError`), delete `HttpError` class and dual `instanceof` branches across `http-error.ts`, `query-helpers.ts`, and `lifecycle-errors.ts`.
3. **PR 3 (`OmnyoRealtimeClient` Adapters)**:
   - First migrate `apps/desktop/src/main.ts` (`createSystemConfigSync`) & `desktop-notifications.ts` onto `OmnyoRealtimeClient` with an Electron session-cookie `OmnyoRealtimeSocketFactory`.
   - Then migrate `apps/mobile/src/lib/realtime/mobile-realtime.ts` onto `OmnyoRealtimeClient` with a React Native `OmnyoRealtimeSocketFactory` preserving AppState foreground reconnect hooks.
4. **Checkpoint**: Run `@omnyo/sdk`, `@omnyo/app`, `@omnyo/desktop`, and `@omnyo/mobile` typecheck, lint, and test suites.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/sdk build && pnpm --filter @omnyo/sdk typecheck && pnpm --filter @omnyo/sdk test`
- `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app lint && pnpm --filter @omnyo/app test`
- `pnpm --filter @omnyo/desktop typecheck && pnpm --filter @omnyo/desktop test` (specifically desktop notification & system-config WS sync tests)
- `pnpm --filter @omnyo/mobile typecheck && pnpm --filter @omnyo/mobile lint && pnpm --filter @omnyo/mobile test` (specifically `mobile-realtime` reconnect/auth tests)

## 7. Rollback & Stop Conditions

- **Rollback**: Each of the 3 PRs is independent and cleanly revertible.
- **Stop Conditions**:
  - Stop PR 3 on mobile if React Native's `WebSocket` constructor headers signature or iOS/Android background-resume behavior requires lifecycle hooks absent from `OmnyoRealtimeClient` — add clean injectable lifecycle hooks to `OmnyoRealtimeClient` rather than working around them awkwardly.

# RF-002: Retire Unselected `apps/web/src/lab/*` Variants, `three`, Unused Fonts, 3D Assets & Dead CSS

## 1. Rank & Disposition

- **Rank**: `#2` (largest production app/bundle simplification opportunity)
- **Disposition** (strictly split after Red-Team Verifier V4 refutation of naive deletion):
  - **Phase 1 — `verified removable` (zero decision gates)**:
    - **5 truly zero-reference `@fontsource*` packages** in `apps/web/package.json`: `@fontsource-variable/jost`, `@fontsource-variable/playfair-display`, `@fontsource-variable/space-grotesk`, `@fontsource/ibm-plex-mono`, `@fontsource/syne`.
    - **Dead legacy CSS rules** in `apps/web/src/landing/landing.css` (**85.1% unused**: 217/255 classes; 3,143 LOC) and `apps/web/src/blog/blog.css` (**66.7% unused**: 24/36 classes; 462 LOC), retaining active tokens, resets, `.wrap`, `.btn`, `.page-head`, and rules validated by `src/lib/theme.test.ts`.
  - **Phase 2 — `conditional` (owner confirmation that `/lab` previews are retired, WITH mandatory primitive extraction first)**:
    - **7 strictly unimported lab variants** (`open-1` 3,243L, `open-2` 6,626L, `open-3` 4,557L, `open-4` 3,800L, `o-2` 3,759L, `o-3` 3,844L, `combined-b` 7,226L = **33,192 LOC**) + `three` & `@types/three` + **4 lab-only `@fontsource*` packages** (`fraunces`, `inter-tight`, `jetbrains-mono`, `instrument-serif`) + `apps/web/src/lab/o-2/{lens-o-mesh.bin (823 KB), lens-o.webp (124 KB)}`.
    - **`open-5` (5,850L) & `combined-a` (1,241L)** — ONLY after hoisting the shared primitives actively imported by live `/` (`combined-a-v2`)!
    - **`apps/web/public/model.glb` (779 KB)** — ONLY together with updating `apps/landing/scripts/chibistack-test.mjs:810,820-823` (container test explicitly asserts `GET /model.glb`!).
- **Evidence Confidence**: **High** (verified across `apps/web` routes, Vite bundle behavior, CSS selector graph, and `apps/landing/scripts/chibistack-test.mjs`).
- **Overlap Warning**: The 5 zero-reference `@fontsource*` packages are counted here and excluded from [`RF-024`](RF-024-cleanup-unused-deps-escapes-cycles.md).

## 2. Context & Evidence

- Even after commit `085bdb0578` retired 6/13 lab variants (`o-1`, `eclipse-1..5`, −24.3K LOC), `apps/web/src/lab/` still totals **49,932 LOC** (~40% of `apps/web/src/`).
- **Production Bundle Leakage Confirmed**: `apps/web/src/routes/lab.$design.tsx:4,31` statically imports `LAB_DESIGNS` (`apps/web/src/lab/designs.ts`), which contains 11 static-string dynamic `import("./.../page")` entries. Because `requireLabPreview()` (`lab-access.ts:3-5`) is only a runtime `beforeLoad` guard (`import.meta.env.PROD` -> `notFound()`), Vite/Rolldown compiles and emits **all 11 lab designs, `three`, and 4 lab-only font packs into production `dist/` and the container image**.
- **CRITICAL Live Homepage Coupling Caught by Red-Team Review**:
  - Live `/` (`apps/web/src/routes/index.tsx:5-6`) renders `lab/combined-a-v2/page.tsx` (7,768 LOC), which directly imports:
    1. `../combined-a/styles.css` (761L CSS, `combined-a-v2/page.tsx:1`)
    2. `../open-5/content` (`PLATFORM_LINE`, `combined-a-v2/page.tsx:18`)
    3. `../open-5/page` (`KineticShell`, `Mark`, `Terminal`, `at` at `page.tsx:19`, `yours.tsx:5`, `switch.tsx:14`, `devices.tsx:11` — pulling in `open-5/{story.ts,disc-frames.ts,particles.ts,tones.ts,styles.css,chrome-extras.css}`)
    4. `../open-5/particles` (`STREAM_REACH_SPAN`, `yours.tsx:6`)
    5. `../app-mock/app-mock` (`AppMock`, `PhoneMock`, `MockView` — ALSO imported by **6 production feature-visual files** `apps/web/src/features/visuals/{index,app-review,app-split,app-preview,app-overview,app-schedule}.visual.tsx:1`!).
- **CRITICAL Container Test Coupling**: `apps/landing/scripts/chibistack-test.mjs:808-824` (shipped as `/app/test` in `apps/landing/Containerfile:30`) fetches `"/model.glb"` and asserts `content-type` matches `/^model\/gltf-binary/` and `byteLength > 0`.
- **Exact Font Split (`apps/web/package.json` — 13 `@fontsource*` packages)**:
  - **5 zero-ref (`verified removable`)**: `jost`, `playfair-display`, `space-grotesk`, `ibm-plex-mono`, `syne`.
  - **4 lab-only (`conditional`)**: `fraunces` (`open-4`), `inter-tight` (`open-1..3`, `o-2`, `o-3`), `jetbrains-mono` (`open-2`), `instrument-serif` (`open-1`, `o-2`, `o-3`).
  - **4 active production (`RETAIN`)**: `bricolage-grotesque`, `geist`, `geist-mono`, and **`@fontsource-variable/inter`** (imported in `apps/web/src/compare/compare.css:1` and `scripts/generate-og-card.mjs:138`).
- **Dead CSS (`verified removable`)**: `landing.css` (3,143L / 61 KB) has 217/255 (85.1%) unused classes (legacy pre-redesign homepage mockups) and is still loaded on nearly every non-home route (`__root.tsx:13`, `page-head.ts:5`); `blog.css` (462L / 7.9 KB) has 24/36 (66.7%) unused classes. `apps/web/src/lib/theme.test.ts:15` reads `landing.css` for `:root`/`.dark` tokens.

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Remove the 5 zero-ref `@fontsource*` packages and prune only verified-unreferenced rulesets from `landing.css` and `blog.css` while keeping all `:root`/`.dark` theme tokens, base resets, and active layout/prose classes intact.
- **Phase 2 (once owner approves retiring `/lab`)**:
  1. Promote live homepage modules (`combined-a-v2/*`, `app-mock/*`, `combined-a/styles.css`, and only the used `open-5` primitives) into `apps/web/src/home/` (and `apps/web/src/components/app-mock/` for the 6 `features/visuals/` consumers).
  2. Delete the 9 retired lab variants (`open-1..5`, `o-2`, `o-3`, `combined-a`, `combined-b`, `visuals`), `routes/lab.index.tsx`, `routes/lab.$design.tsx`, `three`, `@types/three`, the 4 lab-only `@fontsource*` packages, `lens-o-mesh.bin`, `lens-o.webp`, and `public/model.glb` (updating `apps/landing/scripts/chibistack-test.mjs:808-824` in the same PR).
  3. Regenerate `apps/web/src/routeTree.gen.ts`.

**Preservation Argument**: Production `/` homepage, `/features/*`, `/guides/*`, `/compare/*`, `/explore`, `/plugin-guide`, `/privacy`, `/terms`, `/cookies`, `/imprint`, `/abuse`, and `/w/$shareId` render pixel-identically. Production `/lab*` already returns 404 (`requireLabPreview`).

## 4. Expected Gain & Cost

- **Code & Asset Reduction**:
  - Phase 1: **−2,500+ CSS LOC** (~55 KB uncompressed CSS off non-home page loads) + **−5 npm dependencies**.
  - Phase 2: **−35,000–36,500 net TS/TSX/CSS LOC** (after keeping ~3K–4K hoisted `open-5`/`combined-a` primitives + `combined-a-v2` + `app-mock`), **−6 npm dependencies** (`three`, `@types/three`, 4 font packages), **−1.73 MB** binary assets (`model.glb` + `lens-o-mesh.bin` + `lens-o.webp`), and eliminates 11 dead Vite production chunks from `dist/` and Docker builds.
- **Effort**: **Low** (Phase 1) / **Medium** (Phase 2 — clean extraction of `open-5`/`combined-a` imports + visual diff verification).
- **Risk**: **Low** (Phase 1) / **Low–Medium** (Phase 2 — CSS cascade order when hoisting `combined-a/styles.css` & `open-5/styles.css` must stay identical).

## 5. Ordered Execution Steps

1. **Phase 1A (5 Zero-Ref Fonts)**: Remove `@fontsource-variable/jost`, `@fontsource-variable/playfair-display`, `@fontsource-variable/space-grotesk`, `@fontsource/ibm-plex-mono`, `@fontsource/syne` from `apps/web/package.json`; run `pnpm install`.
2. **Phase 1B (Dead CSS Pruning)**: Remove the 217 unreferenced legacy homepage mockup classes from `apps/web/src/landing/landing.css` (retaining all `:root`/`.dark` tokens, resets, `.wrap`, `.btn`, `.hero`, `.sub`, `.page-head`, and any class matched across `apps/web/src`) and the 24 unreferenced blog classes from `apps/web/src/blog/blog.css`.
3. **Checkpoint 1**: Run `pnpm --filter @omnyo/web typecheck && pnpm --filter @omnyo/web test && pnpm --filter @omnyo/web build`, verifying `src/lib/theme.test.ts` passes and spot-checking `/`, `/features/*`, `/guides/*`, `/compare/*`, `/explore`, `/privacy`.
4. **Decision Checkpoint (Phase 2)**: Confirm owner approves retiring `/lab` design previews and `/model.glb`.
5. **Phase 2A (Hoist Live Primitives)**: Move `app-mock/*`, `combined-a-v2/*`, `combined-a/styles.css`, and the exact `open-5` modules transitively imported by `combined-a-v2` (`KineticShell`, `Mark`, `Terminal`, `at`, `PLATFORM_LINE`, `story.ts`, `disc-frames.ts`, `particles.ts`, `tones.ts`, `styles.css`, `chrome-extras.css`) into `apps/web/src/home/` (preserving CSS import order!). Update `routes/index.tsx` and the 6 `features/visuals/*.visual.tsx` imports.
6. **Checkpoint 2**: Build and visually diff `/` and `/features/*` against the baseline commit before deleting `src/lab/`.
7. **Phase 2B (Delete Lab & 3D Stack)**: Delete `apps/web/src/lab/`, `apps/web/src/routes/lab.index.tsx`, `apps/web/src/routes/lab.$design.tsx`, `apps/web/public/model.glb`; update `apps/landing/scripts/chibistack-test.mjs:808-824` to drop the `/model.glb` assertion; remove `three`, `@types/three`, and the 4 lab-only `@fontsource*` packages from `apps/web/package.json`; regenerate `routeTree.gen.ts`.
8. **Checkpoint 3**: Run full `@omnyo/web` verification + `chibistack-test.mjs` and inspect `apps/web/dist/` to confirm zero Three.js or lab chunks remain.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/web typecheck`
- `pnpm --filter @omnyo/web test` (includes `src/lib/theme.test.ts`)
- `pnpm --filter @omnyo/web build`
- `rg "three|open-1|combined-b" apps/web/dist` returns empty (confirms lab/Three.js chunk emission eliminated).
- Visual screenshot comparison of `/` (light + dark, desktop + mobile), `/features/*`, `/compare/*`, `/guides/*`, `/explore`, `/plugin-guide`, `/privacy` shows zero visual regressions.
- Container/offline smoke check: run `apps/landing/scripts/chibistack-test.mjs` against the built `apps/web` server (passes without `/model.glb`).

## 7. Rollback & Stop Conditions

- **Rollback**: Git revert of Phase 1 or Phase 2 cleanly restores all CSS, lab modules, `model.glb`, and `package.json` entries (pure static frontend assets; zero DB/state impact).
- **Stop Conditions**:
  - Stop Phase 2 if any active design review still uses `/lab/$design` in local dev, or if an external monitor/script outside this repo probes `https://omnyohq.com/model.glb`.
  - Stop Phase 1B immediately if visual diff detects any class generated dynamically via template string that escaped static selector matching; restore that selector before proceeding.

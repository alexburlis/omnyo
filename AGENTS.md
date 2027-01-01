# Shared Checkout & Worktree Rules

- **Never edit or commit directly in the shared `main` checkout.** Read-only inspection is fine; before any edit, run `git fetch origin` and work in a fresh worktree from `origin/main`:
  `git worktree add -b <branch> ~/worktrees/omnyo/<owner>--<task> origin/main`
- **Never edit in the shared checkout and copy files into a worktree.** That leaves stale duplicates behind and inflates local diff counts.
- **Always submit new changes through a pull request.** After verification, push only your task branch to `origin`, open or update its PR against `main`, and share the PR link. This authorizes the branch push and PR for requested changes unless the user asks to keep them local. Never push directly to `main`. Merging and releasing require separate authority.
- **Fast-forward the shared `main` checkout after an authorized merge only if clean.** If `git status --porcelain` in the shared checkout is empty, run `git pull --ff-only` there. If dirty, leave foreign work untouched and warn the user.
- **Never run destructive Git (`reset --hard`, `checkout --`, `clean`, `stash`) in the shared checkout** without explicit user approval.
- **Retire your worktree at closeout** once clean (`git worktree remove <path>`, never `--force`); keep commits on a named branch.
- **Checkpoint multi-batch worktrees with a draft PR before ending.** Never leave large refactors uncommitted in a local worktree across days while `main` moves; commit each verified batch and open/update a draft PR, or retire the worktree.

## Product decisions

For a consequential tradeoff, consult [PRINCIPLES.md](PRINCIPLES.md) and the relevant [goal](GOALS.md). Follow [DESIGN.md](DESIGN.md) for UI changes. Before review, use the [decision evaluation](evals/README.md) for eligible cases. Keep briefs private. Turn repeatable failure cases into behavior tests and report the observed result. These documents grant no additional permissions.

# UI continuity

- Follow [UI continuity](DESIGN.md#ui-continuity) for changes to asynchronous views. Exercise the transition with a held response and a distinct final value. Check intermediate commits and add frame coverage for critical views.
- Run `pnpm run check:stability` for the focused hidden Chromium check. The native overlay run includes the same fixture, so one full run covers both.

# Window and overlay changes

- Follow [Windows, popovers and clipping](DESIGN.md#windows-popovers-and-clipping) across the app, shared UI, plugins and native hosts. Preserve layout clips, portal escaping content, and verify stacking, reachable controls and topmost dismissal together.
- Register every new overlay in [the test registry](apps/app/tests/overlay-registry.mjs). Run `pnpm run check:overlays` to get its exact source key. Follow the `Picker` example in [the renderer fixtures](apps/app/tests/overlay-fixtures.jsx) or add a [native fixture](apps/desktop/test/overlay-native-fixtures.mjs). Never add legacy exemptions. Extend discovery and add a failing example for a new overlay API.
- Run the affected behavior tests and both overlay checks through the build queue. Root `pnpm lint` and `pnpm test:scripts` each run both checks automatically. When working on overlays alone, run `pnpm run check:overlays` and `pnpm run check:overlays:native`. Review changes to `scripts/lib/overlay-layers.mjs` and `scripts/overlay-layers.test.mjs` against the ownership and collision rules in `DESIGN.md`.
- **Before any authorized merge**, run `pnpm check:merge <PR number>` in a clean checkout of the published PR head (it always runs `check:overlays` and runs `check:overlays:native` whenever UI, desktop, overlay, or dependency inputs change). Stop if it fails. Match the reported head and main commits to GitHub immediately before merging. Repeat the check if either changes. This read-only check neither grants merge permission nor enforces GitHub branch protection.

## GitHub checks

Run local checks before merging. Inspect required and reported PR checks.
Only ready, non-owner fork PRs into `main` run Node CI when enabled. Owner
and same-repository PRs may show a skipped job or no checks. Keep automatic
checks off feature branch pushes. Never wait for PR CodeQL or dispatch it to merge.

CodeQL runs daily on `main` at 04:17 Europe/Berlin. Automatic releases check
the latest green `main` baseline (`<=36h`) without dispatching scans. Manual
release preparation reuses a scan for the same commit or starts a missing
one asynchronously. Readiness and publication accept a fresh green baseline
while an exact scan is missing or in progress. Pass `--require-exact-codeql`
when exact-SHA completion is explicitly required.
Keep the local `pnpm check:merge` and head/base verification above.

For a reviewed multi-PR release, follow [batch intake and candidate reuse](apps/desktop/README.md#batch-prs-and-reuse-a-candidate). Check `pnpm release:candidate status` first. Use `pnpm release:batch preview` to review the combined tree. Opening the integration PR, merging, preparing and publishing have separate approval boundaries unless Alex explicitly requests an end-to-end merge and release/ship, in which case that single request authorizes running the full sequence (batch open, merge with `check:merge`, prepare, ready, publish) in one pass without stopping for a second version/SHA/digest sign-off. Preserve source PRs and coverage records.

# Singular Build Queue

- **Never run concurrent Omnyo builds, installs, typechecks, or test suites** across worktrees on this Mac. All heavy Omnyo commands (`pnpm install`, `turbo`, `xcodebuild`, `pod install`, `electron-builder`, benchmarks, tests) MUST run through `node scripts/build-queue.mjs --label <task> -- <cmd>` (or the wrapped `pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm run test:integration`, and `pnpm run queue:run -- <cmd>` scripts).
- **Check the queue once before submitting.** Use `node scripts/build-queue.mjs --status` (also available as `pnpm run queue:status`). Reuse an existing job for the same work and follow its completion signal.
- **Check prerequisites before installing.** In a fresh worktree, Node tests that use only built-ins and checked-in source can run through `node scripts/verify-change.mjs -- scripts/build-queue.test.mjs` without a workspace install. Select the affected files. Keep the usual dependencies for lint, Vitest, generated inputs and builds. See [checks without an install](docs/build-queue.md#checks-without-an-install).
- **Run zero-build checks before queuing.** Run `oxlint`, `oxfmt --check`, `git diff --check`, and workspace package-name checks outside the queue first so syntax or filter typos never burn queue slots.
- **Prefer wrapped dev runners over cold package `vitest`.** Use `pnpm verify:change` or `pnpm test -- <files>` (or run required upstream `^build`/`build:types` such as `@omnyo/plugin-sdk` and `@omnyo/plugin-build` in one queue ticket) instead of invoking `pnpm --filter <pkg> vitest` cold in a fresh worktree.
- **Bound ad-hoc Vite/Electron probes.** Wrap custom Node/Vite/Electron diagnostic scripts in OS `timeout -k 30 <sec>`, call `httpServer?.closeAllConnections?.()` before `server.close()`, and call `process.exit()` explicitly; do not combine `node --input-type=module -e` with Vite configs that spawn `worker_threads`.
- For development, pass related workspace files together to `pnpm test -- <files>`. It groups TypeScript and JSX Vitest files by package and runs JavaScript Node tests separately under one ticket. Use `pnpm test --package <name> -- <files>` for explicit Vitest selections or filters. For custom checks use `--dev-wait` and set `--execution-timeout-ms` on the queue itself. Mark any wrapped install or build with `--build`. This allows 120 minutes in line. Explicit wait limits still win. Keep release and generic waits at 30 minutes by default. See [development checks and queue estimates](docs/build-queue.md).
- For dependent development checks, use `pnpm verify:change --fail-fast --typecheck -- <files>` when typechecking is required. Inspect blocked steps and rerun after fixing a failure. See [measuring model round trips](docs/build-queue.md#measuring-model-round-trips) for a local before/after comparison.
- **Scheduling** rotates between chats, FIFO within each chat. Only official release scripts can request priority. A release can take one turn before a waiting normal check. Let running work finish. Use `--supersede auto` only for an obsolete, interruptible rebuild in the same worktree. Keep publication protected.
- **Free an idle agent slot** for long checks in Omnyo with `node scripts/queue-yield.mjs <unique-job-key> <timeout-seconds> -- <already-queued argv...>`. Include queue time in the timeout. Finish independent work first. On `yieldUntil`, call the provider tool with the returned input and end the turn when it yields. On a confirmed legacy `wait`, end the turn. On `ready` or wake, inspect the terminal output and exit. Reuse the same key to recover the existing command. Never duplicate a launch or wake. See [the queue guide](docs/build-queue.md).
- **Omnyo-only scope**: This queue coordinates `<gitCommonDir>/omnyo-cache/build-queue` strictly for the Omnyo repository and never blocks other projects.

# Local App Delivery & Plugin Overrides

- **Public releases only — no private updates or split state.** Keep the entire local Omnyo stack on clean released public versions from GitHub `public-beta-mac.yml` so local usage matches what users receive:
  - Desktop app: `/Applications/Omnyo.app` (`dev.omnyo.beta`, public auto-updater). Never replace it with `dev.omnyo.private` unless explicitly requested.
  - Standalone coordinator: `~/.omnyo` running in `mode: "public"` via `~/.omnyo/public-server-update.json`, listening **only** to `public-beta-mac.yml` for compiled releases. Never re-enable `~/.omnyo/private-server-update/` or target this coordinator with `private-ship.mjs` / private offers unless explicitly requested in that turn.
  - Web UI & bundled plugins: use packaged bytes or verified [signed public updates](docs/configuration.md#signed-public-ui-and-plugin-updates) for the installed build. Keep all official bundled plugins on `builtin:<name>` (no `path:` overrides).
- **Do not apply local overrides or hot-swaps unless explicitly requested in that task.** Avoid running `private-ship.mjs`, `pnpm private:web`, `install-runtime.mjs`, `omnyo plugin install path:...` for bundled plugins, `omnyo plugin update --directory ...`, or private-only local builds against the running Omnyo instance unless Alex specifically asks for a private/local override in that request.
- **Normal dev/fix/release flow:** Implement and verify changes in a linked worktree, submit via PR into `main`, fast-forward the clean `main` checkout after merge, retire the worktree, and ship changes to the local Omnyo install through approved public releases. Run `pnpm release:plan --summary` before bumping versions. A required `public-hot` row uses `pnpm release:hot` (when Alex explicitly asks to ship/release, run `--prepare` → `--publish --approve "$DIGEST"` in one pass without a second digest pause) and leaves compiled versions unchanged.
  - Use [independent releases](apps/desktop/README.md#independent-releases). This replaces older lockstep instructions. Mac, iOS, server and web can ship separately. Select only changed inputs against each live baseline. A version gap between platforms never triggers a build.
  - Build the website and demo on the release Mac. Use the hosted publisher to sign and verify each approved bundle before advancing its release branch.
  - Route Windows, Linux and Android release builds through `scripts/daily-native.mjs` on the designated release Mac. Batch pending changes at most once per platform per Europe/Berlin day. Keep both desktop architectures in one batch. Never wait for these batches on the normal release path.
  - Keep all existing per-channel technical checks mandatory for native and manual releases. Never infer `release:publish` from dev work, tests or PR merges alone — but when Alex explicitly asks to cut, ship or publish a release end-to-end, proceed directly from `release:prepare` → `release:ready` → `release:publish` in one pass without stopping for a second version, commit SHA or digest sign-off (report the shipped version/SHA/digests/channels at closeout, and stop only if a gate fails or scope/targets change).
  - Standing Mac Pro auto-release scope (`pnpm release:auto`): once enabled via `pnpm release:auto install-launchd` on a clean checkout of `main`, the LaunchAgent (`app.omnyo.auto-release`) watches `origin/main` with a 60s debounce, checks reported commit statuses and requires fresh `main` CodeQL (`<=36h`), prepares changed non-native channels (`public-hot`, `omnyo-landing`, `omnyo-demo`, `omnyo-relay`) in dedicated `auto-release-lane` (aborting in-flight prepares immediately if a newer `main` commit lands), and publishes/verifies them headlessly through `/Users/alex/bin/op` Connect overlays without interrupting an active publish. All native Mac/Windows/Linux/Android and TestFlight/App Store builds remain excluded and require explicit approval. Inspect with `pnpm release:auto status` or `dry-run`; halt with `pnpm release:auto pause` / `resume`.
  - For strictly read-only release visibility use `pnpm release:coordinator status --json` (`tick` records local observation state in coordinator SQLite without mutating Git/GitHub/release services). Feature agents open PRs and execute Alex-authorized merges via `pnpm check:merge <PR>` normally; do not run release preparation, publication, hosted deploys, or version bumps unless explicitly requested. Optional `pnpm release:coordinator hint --pr <N> --note "<1 line>"` records untrusted display context only.

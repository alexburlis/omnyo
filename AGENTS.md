# Shared Checkout & Worktree Rules

- **Never edit or commit directly in the shared `main` checkout.** Read-only inspection is fine. For a regular checkout, before any edit, run `git fetch origin` and work in a fresh worktree from `origin/main`:
  `git worktree add -b <branch> ~/worktrees/omnyo/<owner>--<task> origin/main`
- **In an Omnyo temporary Git copy**, use its isolated task branch. The copy has no push remote. Do not switch to a separate repository on the worker. If you need a fresh `origin/main` before editing, return to the original machine with `omnyo temporary-copy return "$OMNYO_THREAD_ID" --continue "<remaining work>"` and end the turn. Otherwise use the temporary-copy skill to verify the exact commit on the origin before handing off. For remaining authorized GitHub work, return with `--continue` and include the commit ID and its origin ref. If manual sync is unavailable, keep the commit on the managed branch and verify automatic copy-back by ID on the original machine.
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

For checks and releases read the relevant linked section and prerequisites.
Pause affected actions on missing or conflicting guidance.

Run local checks and inspect required and reported PR checks. Only ready
non-owner forks into main get Node CI when enabled. Skipped or absent CI
never waives the merge gate above. Keep automatic checks off feature pushes.
Never wait for or dispatch CodeQL to merge.

Follow [release CodeQL](apps/desktop/README.md#codeql-for-release-candidates).
Automation requires green main within 36h and never dispatches. Manual preparation
reuses or starts the exact scan asynchronously. Readiness and publication accept
a qualifying fresh baseline while it is missing or pending. Use
`--require-exact-codeql` when exact completion is requested.

# Singular Build Queue

Serialize all heavy Omnyo work across worktrees on this Mac, including installs,
builds, typechecks, tests, native tooling and benchmarks. Use queued scripts or
`node scripts/build-queue.mjs --label <task> -- <cmd>`. This queue is Omnyo-only.

Check [prerequisites](docs/build-queue.md#checks-without-an-install) before installing.
Before submitting run `oxlint`, `oxfmt --check`, `git diff --check` and package-name
checks outside the queue. Check `node scripts/build-queue.mjs --status` once.
Reuse matching jobs and completion signals.

Group related files in `pnpm test -- <files>`. For dependent typechecks use
`pnpm verify:change --fail-fast --typecheck -- <files>`. Inspect blocked steps, fix and rerun.
Avoid cold Vitest. For custom or filtered checks follow [queue entry points](docs/build-queue.md#queue-entry-points).
Set `--dev-wait` and `--execution-timeout-ms` on custom dev tickets. Mark wrapped
installs and builds `--build`. Explicit waits override defaults (dev 120 min, others 30).
Only official release scripts get priority. Let active jobs finish.
Use `--supersede auto` only for obsolete interruptible rebuilds in the same worktree.

For long checks follow [queue-yield](docs/build-queue.md#yielding-a-chat-during-a-long-check).
Include queue time. Finish independent work before yielding. Recover by the same
key. Never duplicate a launch or wake. Verify output and exit.

For Node/Vite/Electron probes use OS `timeout -k 30 <sec>`,
call `httpServer?.closeAllConnections?.()` before `server.close()`, then `process.exit()`.
Never combine `node --input-type=module -e` with Vite configs spawning workers.

# Local App Delivery & Plugin Overrides

Keep `/Applications/Omnyo.app` (`dev.omnyo.beta`) and `~/.omnyo` (public mode,
`~/.omnyo/public-server-update.json`) on clean `public-beta-mac.yml` releases only.
Use packaged or verified signed public UI and plugins for that build.
Keep bundled plugins on `builtin:<name>`. Private offers, overrides, hot-swaps
and local replacements require an explicit request for this task, in this turn
for private coordinator changes. Before live changes follow
[installation rules](apps/desktop/README.md#public-installation-and-local-exceptions).
Read-only status uses `pnpm release:coordinator status --json`. Both `tick` and `hint` write.

Development, testing and merging grant no release authority. Batch opening,
merging, version bumps, preparation, hosted deployment and publication each
need explicit authorization. An explicit merge-and-ship request covers all required
steps for the requested changes and channels only. For [batches](apps/desktop/README.md#batch-prs-and-reuse-a-candidate)
check `pnpm release:candidate status` first, review the combined tree with
`pnpm release:batch preview` and preserve source PRs and coverage records.
Pin reviewed base and PR head through the merge gate. Verify merged parent
and tree before preparing the resulting main SHA.

Follow [independent releases](apps/desktop/README.md#independent-releases).
Run `pnpm release:plan --summary` before version changes. Ship only approved
changes against each live baseline. Version gaps never trigger builds.
Explicit end-to-end shipping covers `release:prepare`, `release:ready` and
`release:publish` without repeat approval. For required [public-hot](docs/configuration.md#signed-public-ui-and-plugin-updates)
use `pnpm release:hot --prepare` then `--publish --approve "$DIGEST"` without a compiled bump.
Match the prepared digest before publication and on readback. Keep every channel
check. Stop on failure or drift in base, head, main, candidate, digest, scope
or targets. Rechecking a merge cannot extend ship approval.
Report shipped versions, SHAs, digests and channels.

Build site and demo on the release Mac. Have the [hosted publisher](apps/desktop/README.md#verify-companions-and-hosted-deployments)
sign and verify before advancing branches. For Windows, Linux and Android use
[daily native builds](apps/desktop/README.md#daily-native-builds) via `scripts/daily-native.mjs`
on that Mac at most once per platform per Europe/Berlin day. Batch both desktop
architectures. Never block other releases.
[Enabled Mac Pro automation](apps/desktop/README.md#automatic-non-native-releases-on-mac-pro)
covers only `public-hot`, `omnyo-landing`, `omnyo-demo` and `omnyo-relay`.
New main immediately preempts only stale automatic prepares. Never interrupt
publication. Native and store releases require explicit approval.

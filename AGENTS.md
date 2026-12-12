# Shared Checkout & Worktree Rules

- **Never edit or commit directly in the shared `main` checkout.** Read-only inspection is fine; before any edit, run `git fetch origin` and work in a fresh worktree from `origin/main`:
  `git worktree add -b <branch> ~/worktrees/omnyo/<owner>--<task> origin/main`
- **Never edit in the shared checkout and copy files into a worktree.** That leaves stale duplicates behind and inflates local diff counts.
- **Always submit new changes through a pull request.** After verification, push only your task branch to `origin`, open or update its PR against `main`, and share the PR link. This authorizes the branch push and PR for requested changes unless the user asks to keep them local. Never push directly to `main`. Merging and releasing require separate authority.
- **Fast-forward the shared `main` checkout after an authorized merge only if clean.** If `git status --porcelain` in the shared checkout is empty, run `git pull --ff-only` there. If dirty, leave foreign work untouched and warn the user.
- **Never run destructive Git (`reset --hard`, `checkout --`, `clean`, `stash`) in the shared checkout** without explicit user approval.
- **Retire your worktree at closeout** once clean (`git worktree remove <path>`, never `--force`); keep commits on a named branch.

# Singular Build Queue

- **Never run concurrent Omnyo builds, installs, typechecks, or test suites** across worktrees on this Mac. All heavy Omnyo commands (`pnpm install`, `turbo`, `xcodebuild`, `pod install`, `electron-builder`, benchmarks, tests) MUST run through `node scripts/build-queue.mjs --label <task> -- <cmd>` (or the wrapped `pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm run test:integration`, and `pnpm run queue:run -- <cmd>` scripts).
- **Check queue state first**: Run `pnpm run queue:status` to see the active holder and queued jobs instead of launching duplicate builds.
- **Supersede & preemption policy**: Same-worktree/same-task dev rebuilds (`--supersede auto`) abort older stale runs and collapse queued duplicates; different worktrees queue FIFO; `--priority release` preempts running normal dev work while point-of-no-return publish/upload phases use `--no-preempt` so external mutations are never aborted mid-flight.
- **Omnyo-only scope**: This queue coordinates `<gitCommonDir>/omnyo-cache/build-queue` strictly for the Omnyo repository and never blocks other projects.

# Local App Delivery & Plugin Overrides

- **Follow public releases by default.** Keep the local Omnyo desktop app (`/Applications/Omnyo.app` on `dev.omnyo.beta` using the public `public-beta-mac.yml` updater), server, web UI, and bundled plugins on clean released public versions so local usage matches what users receive. Do not replace `/Applications/Omnyo.app` with `dev.omnyo.private` unless explicitly requested.
- **Do not apply local overrides or hot-swaps unless explicitly requested in that task.** Avoid running `install-runtime.mjs`, `omnyo plugin install path:...` for bundled plugins, `omnyo plugin update --directory ...`, `pnpm private:web`, or private-only local builds against a running Omnyo instance unless the user specifically asks for a local hot-swap or override.
- **Normal dev/fix flow:** Implement and verify changes in a linked worktree, submit via PR into `main`, fast-forward the clean `main` checkout after merge, retire the worktree, and let changes reach the local Omnyo install through regular releases (keep official bundled plugins on `builtin:<name>`, not `path:` overrides).

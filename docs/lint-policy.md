# Omnyo lint policy

`pnpm lint` runs the [overlay checks](../DESIGN.md#windows-popovers-and-clipping),
repository-wide Oxlint (`oxlint --config .oxlintrc.json .`) and per-package
`turbo run lint` checks. Use `xvfb-run -a pnpm lint` on headless Linux.
Before landing repository-wide changes, also run `pnpm format:check` from the root.

The static overlay check compares production sites with the
[fixture registry](../apps/app/tests/overlay-registry.mjs). New overlays
need a fixture. The guard rejects duplicate, stale and missing registrations.
The hidden Electron check runs those fixtures and verifies that they reach
the registered sites. Both checks run in `pnpm test:scripts` as well.

Before an authorized merge, run `pnpm check:merge <PR number>` with GitHub CLI
read access and a clean checkout of the published PR head. The command checks
that the PR is open, ready and includes the current `main`. It always runs the
static overlay check. UI, desktop, overlay and dependency changes also trigger
the native overlay check.

Inbox source changes and the Chat Topics files that control ordering, persistence
and drag tests trigger `pnpm check:inbox-order` in the same queue slot. This
requires Chrome for the headless tests.

Changes to the Tasks board, its Work view or board fixtures run both
`drop-position.test.ts` and `board-drag.test.tsx` before the native overlay
check. A logic-only edit such as `drop-position.ts` still requires both suites.
Each file must report a passing test. The result includes `tasksBoardChecked`,
`inboxOrderChecked` and `nativeOverlayChecked` so reviewers can see which
checks ran.

The command reads both revisions and the checkout again after verification.
A failure or a change to either revision invalidates the result. The command
does not merge or restrict the GitHub merge button.

Required lint checks enforce Oxlint `correctness` rules, the comment policy,
React hook ordering and dependencies, unsafe production assertion chains,
production module mocking, accumulator copies, readable spacing, asynchronous
subprocesses, workspace ownership, plugin imports, and accessible button labels.

`pnpm lint:advisory` also reports type-style, collection-pipeline and React
Compiler recommendations. These checks remain available for review, but they do
not decide whether existing boundary adapters or compiler exclusions are valid.
For example, a parser must accept unknown input, a Proxy may need Reflect, a
partial wire payload may deliberately omit a property, and native DOM integrations
and virtualizers can require React Compiler to skip optimization. Typechecking
and the compiler's own safety checks remain unchanged.

The `omnyo/no-comments` rule forbids casual narration comments while explicitly
allowing `// SAFETY:`, `// INVARIANT:`, JSDoc `/** ... */` blocks, and tool or
compiler directives (see `scripts/lib/semantic-comment.mjs`). The
`anti-slop/require-safety-comment-for-type-assertion` rule remains disabled
until existing type assertions are annotated with `// SAFETY:` justifications,
and `anti-slop/no-shape-in-symbol-names` remains disabled because it conflicts
with public protocol and SDK names such as `DeltaItemShape`. Necessary casts
and unknown values still belong at validated, genuinely unknown boundaries.

Pre-existing correctness findings in untouched modules (`no-unsafe-finally`,
`no-unsafe-optional-chaining`, `no-unused-vars`, `no-useless-escape`,
`no-useless-rename`, `require-yield`, `no-constant-condition`,
`no-self-assign`, `no-unused-expressions`, `no-useless-catch`) are tracked as
warnings in `.oxlintrc.json` while all other `correctness` rules fail as errors.
`no-control-regex` is disabled because input validators intentionally match
ASCII control characters.

Test files and testing entry points can mock external dependencies and construct
deliberately invalid inputs. The prohibition on mocking the database still
applies. Production code retains the assertion-chain and module-mocking checks.
Explicit assertion-chain exceptions remain at the browser-import SQLite
queries, newer browser-permission APIs, native-shell globals, the validated
plugin-host entry point and the SDK's generic runtime component forwarder.
These adapters bridge runtime contracts that their upstream declarations cannot
express; internal assertion chains remain errors.
The SDK composer test harness retains one explicit dependency-rule exception:
its external-store revision invalidates a memoized view of imperative getters,
even though the revision is not part of the public view.

The server may access its own installation, data directory and artifact caches.
The filesystem exceptions in `.oxlintrc.json` cover plugin installation and
catalogs, skills staged on the server, coordinator moves, encrypted machine
environment storage, bootstrap and distribution artifacts, server themes,
server data-directory retention housekeeping,
primary-host identity, data-directory agent instructions and startup. These
exceptions retain the ban on importing host-daemon workspace and watcher modules.
The macOS coordinator checks its installed executable, LaunchAgent plist and
launch targets before replacing a running service. Only
`services/hosts/macos-service-replacement.ts` gets this installation exception.
The stopped identity controller and its entry read only bound server profile and
artifact inputs through the existing maintenance and archive owners.
The finite worker bridge artifact owner reads its protected selection and verified
release archives; it keeps the approved worker offer separate from control bytes.
The content-addressed legacy worker archive route reads only staged original
worker archives from its own install cache.
Workspace filesystem access continues through daemon commands. Other server
modules retain the direct-filesystem import ban.

The CLI's initial OMNYO_CLI re-execution is the single production synchronous-child
exception. It transfers the process's terminal and exit status before command
dispatch. Other production subprocesses remain asynchronous.

The vendored anti-slop source and its original source manifest are unchanged.
Local policy is selected in `.oxlintrc.json` and `.oxlintrc-advisory.json`.

# Migration

Old code still builds much of the UI by hand: its own buttons, rows, spinners,
colours and focus rings. Each kind of hand-written UI is a **family**. Each
family has a page with the component or token that replaces it, how to spot
the old code, a recipe per variant, what to leave alone, how to check your
work, and every place left, by file and line.

## How to migrate a family

1. **Pick a family** from [the status table](#status). Take the
   [order](#order) below unless a screen you are already changing needs
   another one.
2. **Refresh the inventory.** Run
   `node scripts/design-system-inventory.mjs --page <family>.md`, which
   rewrites only that page. Line numbers move as code changes, so do this
   before you start, not from memory. To look without writing, add
   `--preview` (prints the generated section) or `--json` (prints each
   rule's matches). A run without `--page` rewrites every migration page, the
   status table and the index; keep that for step 7.
3. **Read two pages:** the family page and the page of its target component or
   token. Between them they hold every prop, size, state, key and token you
   need.
4. **Size the change.** One family per pull request. Split a family with more
   than about 40 sites by area (app, plugins, standalone plugins) or by folder.
   Never mix a migration with a feature or a redesign.
5. **Move each site** with the recipe for its variant. Keep behaviour the same:
   same labels, same keys, same focus order. When the recipe does not fit a
   site, it belongs in "Leave alone" with a reason, or the target needs a new
   variant first (see below).
6. **Check your work** with the family page's list: the focused tests, the
   catalog page, light and dark, a coarse pointer and forced colours.
7. **Regenerate and commit** in the same pull request: run
   `node scripts/design-system-inventory.mjs` with no flags, which also
   refreshes the status table below, then
   `node scripts/design-system-inventory.mjs --check`. The family's count goes
   down. Other families' counts can change too when you touched their lines;
   commit those as well.

## Imports

| Where the code is | Import |
| --- | --- |
| `apps/app` and `packages/*` | `import { Button } from "@omnyo/shared-ui/button";` A package needs `"@omnyo/shared-ui": "workspace:*"` in its `package.json`. |
| `plugins/*` (bundled), forkable (listed in `scripts/forkable-plugins.json`; "yes" in the [package table](#packages)) | `import { Button } from "@/components/ui/button";` The plugin's `tsconfig.json` maps `@/*` onto `../../packages/shared-ui/src/*`. The `omnyo/forkable-plugin-imports` lint rule rejects `@omnyo/shared-ui` imports and any `@/` import that no registry item provides. |
| `plugins/*` (bundled), not forkable | Use the route in the [package table](#packages)'s "Import from" column, which follows the imports each plugin already has. `account-usage`, `connect`, `composer-predictions`, `omnyo-account`, `environment-git-worktree` and `environment-project-checkout` import `@omnyo/shared-ui/<module>`; `git`, `chat-importer`, `team-chat` and `storage-retention` mostly import `@/components/ui/<module>`. `connect` and `omnyo-account` map `@/*` onto their own folders, so `@/components/ui/…` does not reach shared-ui there. |
| `standalone-plugins/*` in this repository | `import { Button } from "@omnyo/shared-ui/button";` through a `"@omnyo/shared-ui": "workspace:*"` dependency. None uses `@/components/ui`. `inline-ui` and `local-voice` lack the dependency ("Add `@omnyo/shared-ui` first" in the package table); add it as [below](#when-a-package-cannot-import-shared-ui-yet). |
| A plugin built outside this repository | Copy the component first: `npx shadcn add ./vendor/omnyo-ui/button.json`, then import it from `@/components/ui/button`. |

Component pages also give the registry item (`packages/plugin-registry/r/<module>.json`)
and what it pulls in. Inside this repository that matters only for forkable
plugins: a fork copies those items. A page says when a module has no registry
item. Such a module cannot be used from a plugin until it gets one
(`packages/plugin-registry/registry.json`, regenerated with
`pnpm --filter @omnyo/plugin-registry generate`).

### When a package cannot import shared-ui yet

The [package table](#packages) says "Set up `@/` first" or "Add
`@omnyo/shared-ui` first" for these. Do the setup in its own commit before the
first migrated site.

- **Bundled plugin without `@/`.** Copy the `paths` block from a plugin that
  has one, such as [`plugins/tasks/tsconfig.json`](../../../plugins/tasks/tsconfig.json):
  `"@/*": ["../../packages/shared-ui/src/*"]`, plus
  `"@/components/ui/icon": ["../../packages/plugin-registry/flavors/components/ui/icon.tsx"]`
  when the plugin draws icons (30 of the plugins that have `@/` map it; the
  flavor is the plugin build of [Icon](../components/icon.md)). If the plugin
  has a `vitest.config.ts`, add `resolve: { tsconfigPaths: true }` so tests
  resolve `@/`. A forkable plugin also needs every npm package the registry
  item lists in its own `package.json`; [forkable plugins](../../forkable-plugins.md)
  explains the rules and `pnpm check:plugin-forks plugins/<name>` proves the
  copy still builds.
- **Standalone plugin or package without the dependency.** Add
  `"@omnyo/shared-ui": "workspace:*"` to `dependencies` in its `package.json`,
  then run `pnpm install` through the build queue
  (`node scripts/build-queue.mjs --label <family> -- pnpm install`).
- **Inline UI takes the dependency too.** Its blocks draw inside chat
  messages, where bundled plugins already draw shared components (the
  Workflows and Browser automation preview cards). `omnyo plugin build`
  bundles each shared-ui module a plugin imports and compiles the Tailwind
  classes in it (`packages/plugin-build/src/build-plugin-app.ts:517-538`).
  Its own CSS stays under its `data-omnyo-inline-ui` root
  (`standalone-plugins/inline-ui/AGENTS.md`). Its agent-written blocks
  (charts, comparisons, callouts) are content: each family page says whether
  they move.

### Running checks

Every test, typecheck, install and build goes through the build queue
([AGENTS.md](../../../AGENTS.md#singular-build-queue)). Use the package name from
the [package table](#packages).

| What | Command |
| --- | --- |
| One test file, Vitest package | `node scripts/build-queue.mjs --label <family> -- pnpm --filter <package> exec vitest run <path inside the package>` |
| A package with its own runner (Tests column "own runner") | `node scripts/build-queue.mjs --label <family> -- pnpm --filter <package> test` |
| Typecheck one package | `node scripts/build-queue.mjs --label <family> -- pnpm --filter <package> typecheck` |
| A package with no tests (Tests column "none") | Typecheck it as above, then check the changed screen in the app |
| Lint changed files | `pnpm exec oxlint --config .oxlintrc.json <files>`; for a forkable plugin also `pnpm --filter <package> lint`, which runs `omnyo/forkable-plugin-imports` |
| Design-token guards | `node scripts/build-queue.mjs --label <family> -- pnpm --filter @omnyo/app exec vitest run src/components/ui/design-tokens.test.ts src/components/ui/catalog-manifest.test.ts` |

Do not put `--` between `vitest run` and the file, and do not call
`pnpm --filter <package> test -- <file>`: both make Vitest ignore the file and
run the whole suite. Tests in this repository use Vitest's own matchers; no
package registers `@testing-library/jest-dom`, so `toBeChecked()` and similar
do not exist. Assert on the element (`expect(box.getAttribute("aria-checked")).toBe("true")`).

### Packages

<!-- packages:start -->
_Generated by `node scripts/design-system-inventory.mjs` from each package's `package.json`, `tsconfig.json` and `scripts/forkable-plugins.json`._

| Directory | Package | Import from | Forkable | Tests | Typecheck |
| --- | --- | --- | --- | --- | --- |
| `apps/app` | `@omnyo/app` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `packages/plugin-registry` | `@omnyo/plugin-registry` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `packages/shared-ui` | `@omnyo/shared-ui` | Relative imports | no | none | yes |
| `plugins/account-pool` | `omnyo-plugin-account-pool` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/account-usage` | `omnyo-plugin-omnyo--account-usage` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `plugins/agent-annotations` | `omnyo-plugin-agent-annotations` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/ask-user-question` | `omnyo-plugin-ask-user-question` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/automations` | `omnyo-plugin-automations` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/browser-automation` | `omnyo-plugin-browser-automation` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/chat-importer` | `omnyo-plugin-omnyo--chat-importer` | `@/components/ui/<module>` | no | Vitest | yes |
| `plugins/composer-predictions` | `omnyo-plugin-omnyo--composer-predictions` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `plugins/concurrency-limit` | `omnyo-plugin-concurrency-limit` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/connect` | `omnyo-plugin-connect` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `plugins/docs` | `omnyo-plugin-simple-notes` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/drafts` | `omnyo-plugin-drafts` | Set up `@/` first | yes | Vitest | yes |
| `plugins/environment-git-worktree` | `omnyo-plugin-environment-git-worktree` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `plugins/environment-modal-sandbox` | `omnyo-plugin-environment-modal-sandbox` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/environment-project-checkout` | `omnyo-plugin-environment-project-checkout` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `plugins/git` | `omnyo-plugin-omnyo--git` | `@/components/ui/<module>` | no | Vitest | yes |
| `plugins/inline-vis` | `omnyo-plugin-inline-vis` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/keep-awake` | `omnyo-plugin-keep-awake` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/memory` | `omnyo-plugin-memory` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/monaco-editor` | `omnyo-plugin-monaco-editor` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/omnyo-account` | `omnyo-plugin-omnyo-account` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `plugins/pdf-preview` | `omnyo-plugin-pdf-preview` | Set up `@/` first | yes | Vitest | yes |
| `plugins/plugin-api-docs` | `omnyo-plugin-plugin-api-docs` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/prompt-library` | `omnyo-plugin-omnyo--prompt-library` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/provider-acp-next` | `omnyo-plugin-omnyo--provider-acp-next` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/provider-claude-code` | `omnyo-plugin-provider-claude-code` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/provider-codex` | `omnyo-plugin-provider-codex` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/provider-pi` | `omnyo-plugin-provider-pi` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/provider-usage` | `omnyo-plugin-omnyo--provider-usage` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/push-notifications` | `omnyo-plugin-push-notifications` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/scheduled-send` | `omnyo-plugin-scheduled-send` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/secrets` | `omnyo-plugin-secrets` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/side-chat` | `omnyo-plugin-side-chat` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/storage-retention` | `omnyo-plugin-omnyo--storage-retention` | `@/components/ui/<module>` (3 files use `@omnyo/shared-ui/<module>`) | no | Vitest | yes |
| `plugins/tasks` | `omnyo-plugin-tasks` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/team-chat` | `omnyo-plugin-team-chat` | `@/components/ui/<module>` (8 files use `@omnyo/shared-ui/<module>`) | no | Vitest | yes |
| `plugins/theme-preview` | `omnyo-plugin-theme-preview` | `@/components/ui/<module>` | yes | Vitest | yes |
| `plugins/voice-mode` | `omnyo-plugin-voice-mode` | `@/components/ui/<module>` | no | Vitest | yes |
| `plugins/workflows` | `omnyo-plugin-workflows` | `@/components/ui/<module>` | yes | Vitest | yes |
| `standalone-plugins/branch-tree` | `omnyo-plugin-branch-tree` | `@omnyo/shared-ui/<module>` | no | none | yes |
| `standalone-plugins/canvas` | `omnyo-plugin-canvas` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/chat-groups` | `omnyo-plugin-chat-groups` | `@omnyo/shared-ui/<module>` | no | none | yes |
| `standalone-plugins/chat-topics` | `omnyo-plugin-chat-topics` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/chime` | `omnyo-plugin-chime-local` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/decisions` | `omnyo-plugin-decisions` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/glance` | `omnyo-plugin-glance` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/inline-ui` | `omnyo-plugin-inline-ui` | Add `@omnyo/shared-ui` first | no | Vitest | yes |
| `standalone-plugins/leftover-processes` | `omnyo-plugin-leftover-processes` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/local-voice` | `omnyo-plugin-local-voice` | Add `@omnyo/shared-ui` first | no | none | yes |
| `standalone-plugins/project-actions` | `omnyo-plugin-project-actions` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/pursue` | `omnyo-plugin-pursue` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/report-bug` | `omnyo-plugin-omnyo--report-bug` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/self-improvement` | `omnyo-plugin-self-improvement` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/sentry` | `omnyo-plugin-sentry` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/skill-discovery` | `omnyo-plugin-skill-discovery` | `@omnyo/shared-ui/<module>` | no | none | yes |
| `standalone-plugins/smart-queues` | `omnyo-plugin-smart-queues` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/state-machines` | `omnyo-plugin-state-machines` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
| `standalone-plugins/stats` | `omnyo-plugin-stats` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/tidy` | `omnyo-plugin-tidy` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/workdesk` | `omnyo-plugin-workdesk` | `@omnyo/shared-ui/<module>` | no | own runner | yes |
| `standalone-plugins/workspace-github` | `omnyo-plugin-workspace-github` | `@omnyo/shared-ui/<module>` | no | Vitest | yes |
<!-- packages:end -->

## When the target is missing something

A site that needs a size, state or variant the target lacks is not a reason to
keep the hand-written copy. Add it to the shared component first, in its own
commit, with its catalog page and its page here, then migrate. A family marked
**Build first** has no shared owner yet: its page specifies the component or
token to add, and the family waits until that lands.

### Adding or removing a token

Do every step in one commit, before any site moves. Line numbers are for
[`theme.css`](../../../apps/app/src/components/ui/theme.css) today.

1. **Value.** Declare the token in the `:root, .light` block (line 842), and
   again in `.dark` (line 1187) when the dark value differs. Build it from
   other tokens with `var()` or `color-mix()`; it then follows each palette
   that overrides them (comment at line 1470).
2. **Class.** For a colour that classes use, add
   `--color-<name>: var(--<name>);` to the first `@theme inline` block
   (line 30).
3. **Contrast and system settings.** Check the blocks that override tokens:
   `prefers-contrast: more` (lines 1766 and 1798) for borders and text,
   `prefers-reduced-transparency: reduce` (line 1777) for a translucent
   value, and `forced-colors: active` (line 1848) for borders and rings.
4. **Text on a fill.** A new fill behind muted text goes in a `:where(…)` list:
   line 1482 for fills (it holds `[class~="bg-black/55"]`), line 1656 for
   strong fills such as `bg-state-active`.
5. **Plugins.** Nothing to do. `@omnyo/plugin-build#generate` reads
   `theme.css` again before each plugin build (`turbo.json:540`), and its
   output is not committed (`.gitignore:41`).
6. **Mobile.** Follow
   [During the web migration](../foundations/mobile-tokens.md#during-the-web-migration):
   a `--color-*` line in `apps/mobile/global.css`, then regenerate and
   commit `theme.native.ts`.
7. **Docs and catalog.** Name the token, with its light and dark value, on
   its foundation page. Add a specimen to
   [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx)
   for a colour. When the token replaces a literal in shared code, add the
   literal to `LITERALS` in `design-tokens.test.ts` (line 17).
8. **Check.** Run the design-token guards from [Running checks](#running-checks),
   then
   `node scripts/build-queue.mjs --label <family> -- pnpm --filter @omnyo/app exec vitest run src/components/ui/theme.test.ts`,
   then `node scripts/design-system-inventory.mjs --check`, which fails with
   "no foundation page names --<name>" until step 7 is done.

To remove a token, first make sure nothing reads it. Then delete it from
every block above, its `--color-` line, any palette in
`apps/app/src/lib/themes/` that sets it, its `global.css` line and its
foundation page row, and regenerate the mobile theme. The mobile generator
stops on a palette token that `theme.css` lacks
(`apps/mobile/scripts/generate-native-theme.ts:806`).
[Unused tokens](unused-tokens.md) lists the tokens nothing reads.

## Done

A family is done when every migration rule reads "None left" and its
"Listed by hand" table is empty. Keep the page while it owns exceptions. When no
sites remain, remove its link from Order, delete the page, regenerate and
turn the family's search rule into a guard where one exists:
`design-tokens.test.ts` for tokens in shared code, a lint rule for the rest.

## Order

Four waves. Inside a wave the order does not matter: take the family that
touches the screen you are already changing. A family with more than about 40
sites splits into one pull request per area (app, plugins, standalone plugins).

1. **Build the missing owners.** Each lands in its own commit with its catalog
   story and its page here, before any site moves.
   - Every site waits: [Spinners](spinners.md),
     [Touch targets](touch-targets.md), [Status fills](status-fills.md),
     [Scrims](scrims.md), [Settings sections](settings-sections.md),
     [Key and value rows](key-value-rows.md),
     [Closeable tabs](closeable-tabs.md), [Option cards](option-cards.md),
     [Icon tiles](icon-tiles.md), [Data tables](data-tables.md),
     [App parts to share](app-parts-to-share.md),
     [Window chrome insets](window-chrome-insets.md) and the `--layer-*`
     tokens in [Layers](layers.md#build-first).
   - Only some variants wait; the rest can move now:
     [Copy buttons](copy-buttons.md#build-first) (`CopyIconButton`),
     [Composer stack](composer-stack.md#build-first) (the shared row class),
     [Code blocks](code-blocks.md#build-first) (`CODE_BLOCK_CLASS`),
     [Link buttons](link-buttons.md#build-first) (`size="inline"`),
     [Materials](materials.md#build-first) (the bar material),
     [Plugin-local primitives](plugin-local-primitives.md#build-first)
     (`Field`), [Plugin CSS tokens](plugin-css-tokens.md#build-first) (status
     mixes as plain properties), [Raw colours](raw-colors.md#build-first)
     (`--attention-foreground`, and a stepped failed-text token for
     `slip.tsx:40`), [Token fallbacks](token-fallbacks.md#build-first) (radius
     steps on `:root`) and Focus rings: `CHILD_FOCUS_RING_CLASS` and
     `FIELD_FRAME_FOCUS_RING_CLASS` for variants E and F
     ([add first](focus-rings.md#missing-from-focus-ring-add-first)), and the
     CSS focus tokens for plain stylesheets
     ([Build first](focus-rings.md#build-first)).
2. **Remove what nothing needs.** No visible change and few sites:
   [Unused tokens](unused-tokens.md),
   [Superseded modules](superseded-modules.md),
   [Token fallbacks](token-fallbacks.md),
   [Font families](font-families.md) and
   [Disabled opacity](disabled-opacity.md).
3. **Replace hand-built parts with components, small ones first.** Each
   replacement deletes hand-written classes that the token families in wave 4
   would otherwise have to fix.
   - Small parts: [Icons](icons.md), [Keycaps](keycaps.md),
     [Tooltips](tooltips.md), [Avatars](avatars.md), [Buttons](buttons.md),
     [Icon buttons](icon-buttons.md), [Link buttons](link-buttons.md),
     [Copy buttons](copy-buttons.md), [Field labels](field-labels.md), [Checkboxes](checkboxes.md),
     [Switches](switches.md), [Text fields](text-fields.md),
     [Text areas](textareas.md), [Search fields](search-fields.md),
     [Selects](selects.md), [Other native inputs](other-native-inputs.md),
     [Inline renames](inline-renames.md), [Spinners](spinners.md),
     [Progress bars](progress-bars.md), [Status marks](status-marks.md),
     [Count badges](count-badges.md), [Label chips](label-chips.md),
     [Success toasts](success-toasts.md), [Toasts](toasts.md) and
     [Icon tiles](icon-tiles.md).
   - Then the parts built from them: [List rows](list-rows.md),
     [Segmented controls](segmented-controls.md), [Tabs](tabs.md),
     [Closeable tabs](closeable-tabs.md),
     [Step indicators](step-indicators.md), [Option cards](option-cards.md),
     [Cards](cards.md), [Section headers](section-headers.md),
     [Key and value rows](key-value-rows.md),
     [Settings sections](settings-sections.md),
     [Data tables](data-tables.md), [Notices](notices.md),
     [Empty and loading states](empty-loading-states.md),
     [Attachments](attachments.md), [Composer stack](composer-stack.md),
     [Code blocks](code-blocks.md), [Dialogs](dialogs.md),
     [Menus and popovers](menus-and-popovers.md),
     [Interaction containers](interaction-containers.md),
     [Window chrome insets](window-chrome-insets.md) and
     [App parts to share](app-parts-to-share.md).
   - Last, [Plugin-local primitives](plugin-local-primitives.md): delete each
     plugin's own copy once its callers have moved.
4. **Sweep the tokens in what is left.** By now these inventories have shrunk
   to code that stays hand-written: [Focus rings](focus-rings.md),
   [Text sizes](text-sizes.md), [Radii](radii.md), [Borders](borders.md),
   [Dividers](dividers.md),
   [Shadows](shadows.md), [Spacing literals](spacing-literals.md),
   [Surface fills](surface-fills.md), [Status fills](status-fills.md),
   [Raw colours](raw-colors.md), [Plugin CSS tokens](plugin-css-tokens.md),
   [Materials](materials.md), [Scrims](scrims.md),
   [Motion values](motion-values.md), [Layers](layers.md),
   [Control heights](control-heights.md), [Touch targets](touch-targets.md)
   and [Hover reveal](hover-reveal.md). A plugin that no component family
   touches can take its token sweep earlier.

Before starting a family, settle the questions on its page that start with
**Owner:**, or follow their **Until decided:** line. The
[open-question index](../README.md#open-questions) counts them per page.

## Census

The table below checks the web app, packages, bundled plugins and standalone
plugins. Each match needs exactly one family that either moves it or
explains why it stays. For example, when replacing a toast removes its
buttons too, check the button inventory before migrating them.

- **Controls** include buttons, inputs other than hidden fields, selects, text areas,
  summaries, anchors and elements with a widget role.
- **Other native elements** include [labels](field-labels.md),
  [keycaps](keycaps.md), [tables](data-tables.md), [rules](dividers.md),
  [progress and quota meters](progress-bars.md), [images](avatars.md),
  [SVGs](icons.md) and [dialogs](dialogs.md). Content images, charts and
  native meters have specific reasons to stay.
- **Interaction containers** include editable elements, click, pointer,
  touch and keyboard handlers, and elements with a zero tab index.
  [Check what owns the interaction](interaction-containers.md) before
  converting a wrapper to a control.
- **Script and markup** include literal HTML in source, DOM factories
  (including the annotation and sidebar helpers), scripted widget roles
  and tab order.
  Smoke fixtures and matching examples in comments or strings have explicit
  exceptions so a reader can account for the matches.

Each opening tag counts once under its first matching category. A `tag`
rule matches that exact opener across lines. Ordinary line rules and
hand-listed `lines` claim anything whose opening tag spans the line, so
prefer a tag rule when elements share a line. Entries without `tag` count
matching source lines per category. Limit a line rule to one category with
`"census": "dom-element"`, for example, when a download handler creates a
link inside a button's opening tag. Token rules cannot claim an element.

This is a static inventory. It scans the literal forms, extensions and
exclusions below, outside the shared components, registry, stories and
standard test paths. It cannot infer arbitrary dynamic tag names, handlers
passed only through spreads or markup received at run time. When introducing
a new factory, add its call pattern here and a family rule for its uses.
For text and structure such as headings, lists and code, use the class and
token inventories, including [Section headers](section-headers.md),
[Code blocks](code-blocks.md) and [Cards](cards.md).

Run `node scripts/design-system-inventory.mjs --census` to see missing or
competing assignments. Use `--claims <file>` to inspect the rules and lines
for one file.

```census
{
  "defaults": {"exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "re:/testing/"], "fileTypes": ["tsx", "jsx", "ts", "js", "mjs", "html"]},
  "tokenFamilies": ["focus-rings", "text-sizes", "font-families", "radii", "borders", "shadows", "materials", "scrims", "motion-values", "layers", "control-heights", "touch-targets", "hover-reveal", "disabled-opacity", "spacing-literals", "surface-fills", "status-fills", "raw-colors", "plugin-css-tokens", "token-fallbacks", "unused-tokens"],
  "items": [
    {"id": "button", "label": "`<button>`", "tag": "button"},
    {"id": "input", "label": "`<input>` (not hidden)", "tag": "input", "unless": "type=[\"']hidden[\"']"},
    {"id": "select", "label": "`<select>`", "tag": "select"},
    {"id": "textarea", "label": "`<textarea>`", "tag": "textarea"},
    {"id": "summary", "label": "`<summary>`", "tag": "summary"},
    {"id": "anchor", "label": "`<a>`", "tag": "a"},
    {"id": "label", "label": "`<label>`", "tag": "label"},
    {"id": "kbd", "label": "`<kbd>`", "tag": "kbd"},
    {"id": "table", "label": "`<table>`", "tag": "table"},
    {"id": "hr", "label": "`<hr>`", "tag": "hr"},
    {"id": "progress", "label": "`<progress>`, `<meter>`", "tag": "progress|meter"},
    {"id": "img", "label": "`<img>`", "tag": "img"},
    {"id": "svg", "label": "`<svg>`", "tag": "svg"},
    {"id": "dialog", "label": "`<dialog>`", "tag": "dialog"},
    {"id": "contenteditable", "label": "`contentEditable` element", "tag": "*", "pattern": "\\scontenteditable(?=\\s|=|/?>)(?!\\s*=\\s*\\{?\\s*[\"']?false)", "flags": "i"},
    {"id": "role-widget", "label": "Other element with a widget `role`", "tag": "*", "pattern": "\\srole\\s*=\\s*(?:\\{[^{}]*?)?[\"'`](?:button|link|tab|tablist|switch|checkbox|radio|radiogroup|menuitem|menuitemcheckbox|menuitemradio|menu|menubar|option|listbox|slider|dialog|alertdialog|progressbar|tooltip|combobox|textbox|searchbox|spinbutton|tree|treeitem|grid|gridcell|treegrid|scrollbar|toolbar)[\"'`]"},
    {"id": "handler", "label": "Non-interactive element with a pointer or key handler", "tag": "*", "pattern": "\\son(?:click|auxclick|dblclick|doubleclick|mousedown|mouseup|pointerdown|pointerup|keydown|keyup|keypress|touchstart|touchend|contextmenu)(?:capture)?\\s*=", "flags": "i"},
    {"id": "focusable", "label": "Non-interactive element made focusable (`tabIndex` 0)", "tag": "*", "pattern": "\\stabindex\\s*=\\s*(?:\\{[^{}]*?[?:]\\s*|\\{\\s*)?[\"']?0(?=[\"'}\\s/>])", "flags": "i"},
    {"id": "dom-element", "label": "DOM or element factory call", "pattern": "\\b(?:createElementNS\\(\\s*[^,()]+,|(?:createElement|part|svg)\\()\\s*[\"'`](?:button|input|select|textarea|summary|details|a|label|kbd|table|hr|progress|meter|img|svg|dialog)[\"'`]"},
    {"id": "dom-role", "label": "Widget `role` set from script", "pattern": "(?:setAttribute\\(\\s*[\"']role[\"']\\s*,|\\.role\\s*=)\\s*[\"'`](?:button|link|tab|tablist|switch|checkbox|radio|radiogroup|menuitem|menuitemcheckbox|menuitemradio|menu|menubar|option|listbox|slider|dialog|alertdialog|progressbar|tooltip|combobox|textbox|searchbox|spinbutton|tree|treeitem|grid|gridcell|treegrid|scrollbar|toolbar)[\"'`]"},
    {"id": "dom-focus", "label": "Scripted tab order", "pattern": "(?:\\.tabIndex\\s*=(?!=)|setAttribute\\(\\s*[\"']tabindex[\"']\\s*,)"}
  ]
}
```

<!-- census:start -->

_Generated by `node scripts/design-system-inventory.mjs`. `--check` requires exactly one family per match, including exceptions._

| Element | Total | To move | Left alone | No family |
| --- | --- | --- | --- | --- |
| `<button>` | 899 | 761 | 138 | 0 |
| `<input>` (not hidden) | 213 | 199 | 14 | 0 |
| `<select>` | 155 | 155 | 0 | 0 |
| `<textarea>` | 41 | 37 | 4 | 0 |
| `<summary>` | 120 | 116 | 4 | 0 |
| `<a>` | 82 | 16 | 66 | 0 |
| `<label>` | 448 | 445 | 3 | 0 |
| `<kbd>` | 19 | 15 | 4 | 0 |
| `<table>` | 18 | 13 | 5 | 0 |
| `<hr>` | 3 | 0 | 3 | 0 |
| `<progress>`, `<meter>` | 2 | 1 | 1 | 0 |
| `<img>` | 48 | 6 | 42 | 0 |
| `<svg>` | 68 | 27 | 41 | 0 |
| `<dialog>` | 0 | 0 | 0 | 0 |
| `contentEditable` element | 1 | 0 | 1 | 0 |
| Other element with a widget `role` | 87 | 33 | 54 | 0 |
| Non-interactive element with a pointer or key handler | 144 | 5 | 139 | 0 |
| Non-interactive element made focusable (`tabIndex` 0) | 18 | 2 | 16 | 0 |
| DOM or element factory call | 16 | 0 | 16 | 0 |
| Widget `role` set from script | 3 | 0 | 3 | 0 |
| Scripted tab order | 4 | 0 | 4 | 0 |

<!-- census:end -->

## Status

Every family and how much is left. Counts are lines that match the family's
search rules, plus sites listed by hand that no search can find.

<!-- inventory-status:start -->

_Generated by `node scripts/design-system-inventory.mjs`._

| Family | Target | Matching lines | Files | Listed by hand | Left alone |
| --- | --- | --- | --- | --- | --- |
| [App parts to share](app-parts-to-share.md) | **Build first**, [five app parts moved to shared-ui, a new swatch picker and a wider SDK image preview](app-parts-to-share.md#build-first) | 28 | 22 | 12 | 4 |
| [Attachments](attachments.md) | [Attachment chip](../components/attachment-chip.md) | 37 | 7 | 2 | 10 |
| [Avatars](avatars.md) | [Avatar](../components/avatar.md) | 11 | 7 | 2 | 50 |
| [Borders](borders.md) | [Color → Lines](../foundations/color.md#lines) (`border-border`, `border-border-hairline`, `border-border-seam`, `border-input`) and [Size and shape → Lines](../foundations/size-and-shape.md#lines) (`--hairline`) | 75 | 45 | 3 | 0 |
| [Buttons](buttons.md) | [Button](../components/button.md) | 481 | 96 | 67 | 34 |
| [Cards](cards.md) | [Card](../components/card.md) | 149 | 76 | 47 | 17 |
| [Checkboxes](checkboxes.md) | [Checkbox](../components/checkbox.md) | 65 | 37 | 0 | 0 |
| [Closeable tabs](closeable-tabs.md) | Build first, see [Build first](closeable-tabs.md#build-first) | 10 | 5 | 2 | 1 |
| [Code blocks](code-blocks.md) | `experimental_Diff` and `experimental_SourceCode` from `@omnyo/plugin-sdk/app` for patches and files ([Modules, Plugin SDK host components](../modules.md#plugin-sdk-host-components)); **Build first** a shared class for commands and logs ([Build first](code-blocks.md#build-first)) | 41 | 29 | 3 | 0 |
| [Composer stack](composer-stack.md) | [Composer stack](../components/prompt-stack-disclosure.md) | 8 | 6 | 2 | 14 |
| [Control heights](control-heights.md) | [`Button` sizes and `coarse-pointer-sizing`](../foundations/touch.md#coarse-pointer-sizing) | 50 | 29 | 50 | 0 |
| [Copy buttons](copy-buttons.md) | [Copy button](../components/copy-button.md) | 11 | 9 | 17 | 5 |
| [Count badges](count-badges.md) | [`SECTION_COUNT_CLASS`](../components/section-header.md) for a quiet count beside a title, and [`NavBadgeMark`](../components/navigation-strip.md) for a dot or count that says work or news is waiting | 47 | 33 | 12 | 10 |
| [Data tables](data-tables.md) | **Build first**, [a styled `Table`](data-tables.md#build-first) published as `@omnyo/shared-ui/table`, or [Resource list](../components/resource-list.md) for lists of things that open | 15 | 12 | 1 | 5 |
| [Dialogs](dialogs.md) | [Dialog](../components/dialog.md), [Confirmation](../components/confirm-delete-dialog.md) and [Rename dialog](../components/rename-dialog.md) | 25 | 20 | 13 | 9 |
| [Disabled opacity](disabled-opacity.md) | [`disabled:opacity-50`](../foundations/states.md#every-state-at-a-glance) | 14 | 10 | 11 | 0 |
| [Dividers](dividers.md) | a border on the neighbouring group (`border-t`, or `divide-y` on the parent) in a line token from [Color → Lines](../foundations/color.md#lines) | 31 | 18 | 1 | 3 |
| [Empty and loading states](empty-loading-states.md) | [Empty state](../components/empty-state.md) and [Loading](../components/skeleton.md) | 264 | 157 | 45 | 0 |
| [Field labels](field-labels.md) | [Label](../components/text-field.md#label) for the name of a control | 437 | 126 | 0 | 3 |
| [Focus rings](focus-rings.md) | [Focus](../foundations/focus.md) (`FOCUS_RING_CLASS`, `INSET_FOCUS_RING_CLASS`, `FIELD_FOCUS_RING_CLASS`) | 360 | 179 | 8 | 0 |
| [Font families](font-families.md) | [Type → Families](../foundations/type.md#families) (`font-sans`, `font-mono`, `font-serif`, or `var(--font-*)` in CSS) | 3 | 3 | 0 | 0 |
| [Hover reveal](hover-reveal.md) | [`HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`](../foundations/touch.md#hover-reveal) | 14 | 9 | 4 | 0 |
| [Icon buttons](icon-buttons.md) | [Button](../components/button.md) at an icon size | 253 | 86 | 49 | 8 |
| [Icon tiles](icon-tiles.md) | **Build first**, a new [`IconTile`](icon-tiles.md#build-first) in `packages/shared-ui` | 45 | 31 | 7 | 3 |
| [Icons](icons.md) | [Icon](../components/icon.md) | 83 | 29 | 2 | 37 |
| [Inline renames](inline-renames.md) | [Inline rename](../components/inline-rename.md) | 6 | 5 | 3 | 2 |
| [Interaction containers](interaction-containers.md) | [Button](../components/button.md) for a single action, [List row](../components/list-row.md) for a single row target, or the existing container for coordinated events | 0 | 0 | 0 | 160 |
| [Key and value rows](key-value-rows.md) | **Build first**, [`DetailCard` and `DetailRow`](key-value-rows.md#build-first) moved from the app into `@omnyo/shared-ui/detail-card` | 36 | 31 | 1 | 7 |
| [Keycaps](keycaps.md) | [Keyboard hint](../components/kbd.md) | 29 | 20 | 2 | 4 |
| [Label chips](label-chips.md) | [`Badge`](../components/badge.md) for a word that names something, `StatusBadge` for a state with a colour, and `MetaChip` for a glyph with a tooltip (both in [Status row](../components/status-row.md)) | 134 | 57 | 27 | 4 |
| [Layers](layers.md) | [`APP_OVERLAY_LAYER`](../foundations/layers.md#app_overlay_layer) plus the `--layer-*` tokens in [Build first](layers.md#build-first) | 23 | 17 | 6 | 0 |
| [Link buttons](link-buttons.md) | [Button](../components/button.md) `variant="link"` | 83 | 53 | 17 | 66 |
| [List rows](list-rows.md) | [List row](../components/list-row.md) | 40 | 18 | 20 | 37 |
| [Materials](materials.md) | [`--material-raised-filter`](../foundations/elevation.md#materials) | 25 | 15 | 0 | 0 |
| [Menus and popovers](menus-and-popovers.md) | [Dropdown menu](../components/dropdown-menu.md), [Popover](../components/popover.md), [Command](../components/command.md) and [Context menu](../components/context-menu.md) | 61 | 35 | 37 | 40 |
| [Motion values](motion-values.md) | [Motion](../foundations/motion.md) | 54 | 15 | 5 | 0 |
| [Notices](notices.md) | [Notice](../components/notice.md) and [Load error](../components/load-error.md) | 116 | 75 | 39 | 2 |
| [Option cards](option-cards.md) | Build first, see [Build first](option-cards.md#build-first) | 21 | 10 | 4 | 1 |
| [Other native inputs](other-native-inputs.md) | [Radio group](../components/radio-group.md), [Slider](../components/slider.md) and [File drop zone](../components/file-drop-zone.md) | 10 | 10 | 0 | 3 |
| [Plugin CSS tokens](plugin-css-tokens.md) | host tokens read as `var(--token)` from [Color](../foundations/color.md), [States](../foundations/states.md) and [Status tones](../foundations/status-tones.md) | 19 | 6 | 0 | 0 |
| [Plugin-local primitives](plugin-local-primitives.md) | the shared module each export copies, from [the component index](../README.md#index) and [Modules](../modules.md) | 21 | 21 | 1 | 0 |
| [Progress bars](progress-bars.md) | [Progress](../components/progress.md) | 18 | 15 | 1 | 2 |
| [Radii](radii.md) | [Size and shape → Radius](../foundations/size-and-shape.md#radius) (`rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-row`, `rounded-xl`, `rounded-2xl`, or `var(--radius-*)` in CSS) | 411 | 97 | 0 | 0 |
| [Raw colours](raw-colors.md) | the named colour utilities in [Color](../foundations/color.md) and [Status tones](../foundations/status-tones.md) | 13 | 9 | 0 | 0 |
| [Scrims](scrims.md) | **Build first**, new [`--media-scrim` tokens](scrims.md#build-first) in `theme.css` | 4 | 1 | 0 | 0 |
| [Search fields](search-fields.md) | [Search field](../components/search-field.md) | 30 | 25 | 16 | 3 |
| [Section headers](section-headers.md) | [Section](../components/section-header.md) | 136 | 87 | 17 | 11 |
| [Segmented controls](segmented-controls.md) | [Segmented control](../components/segmented-control.md) | 33 | 18 | 5 | 8 |
| [Selects](selects.md) | [Select](../components/select.md) | 177 | 76 | 9 | 0 |
| [Settings sections](settings-sections.md) | **Build first**, [`SettingsSection` and `SettingsWithControl`](settings-sections.md#build-first) moved from the app into `@omnyo/shared-ui/settings-section` | 18 | 9 | 5 | 0 |
| [Shadows](shadows.md) | [Elevation](../foundations/elevation.md) (`shadow-card`, `shadow-control`, `shadow-control-primary`, `shadow-lift`, `shadow-(--material-shadow-raised)`, `shadow-(--material-shadow-float)`) | 56 | 37 | 0 | 0 |
| [Spacing literals](spacing-literals.md) | [Spacing scale](../foundations/size-and-shape.md#spacing) | 50 | 33 | 0 | 0 |
| [Spinners](spinners.md) | **Build first**, a new [`Spinner`](spinners.md#build-first) in `packages/shared-ui` | 155 | 94 | 0 | 0 |
| [Status fills](status-fills.md) | **Build first**: [`--surface-success`, `--surface-running` and their borders, plus `--surface-attention-border`](status-fills.md#build-first), beside the existing `--surface-destructive` and `--surface-attention` on [Status tones](../foundations/status-tones.md) | 30 | 15 | 8 | 0 |
| [Status marks](status-marks.md) | [`StatusDot`](../components/status-row.md) with a `StatusTone`, inside `StatusBadge` or `StatusRow` where the site already shows a word or a row | 140 | 48 | 16 | 8 |
| [Step indicators](step-indicators.md) | [Steps](../components/step-indicator.md) | 3 | 3 | 0 | 6 |
| [Success toasts](success-toasts.md) | [Success check](../components/success-check.md) | 33 | 21 | 0 | 0 |
| [Superseded modules](superseded-modules.md) | [Notice](../components/notice.md) | 23 | 11 | 0 | 0 |
| [Surface fills](surface-fills.md) | the neutral surface and state tokens on [Color](../foundations/color.md#surfaces) and [States](../foundations/states.md#state-tokens): `bg-surface-raised`, `bg-surface-recessed`, `bg-state-hover`, `bg-state-active`, `bg-surface-selected` and `bg-sidebar-accent` | 100 | 72 | 7 | 0 |
| [Switches](switches.md) | [Switch](../components/switch.md) | 5 | 5 | 1 | 0 |
| [Tabs](tabs.md) | [Tabs](../components/tabs.md) | 31 | 14 | 0 | 2 |
| [Text fields](text-fields.md) | [Text field](../components/text-field.md) | 92 | 34 | 6 | 4 |
| [Text sizes](text-sizes.md) | [Type → Sizes](../foundations/type.md#sizes) (`text-2xs`, `text-caption`, `text-xs`, `text-sm`, `text-base`, `text-lead`, `text-display` and their `--text-*` variables) | 496 | 87 | 6 | 0 |
| [Text areas](textareas.md) | [Text area](../components/textarea.md) | 37 | 22 | 0 | 6 |
| [Toasts](toasts.md) | `toast` from `sonner` in a plugin, which the host swaps for its recording toaster, and `appToast` in the app ([App parts → Toasts](../app-parts.md#toasts)) | 15 | 8 | 2 | 0 |
| [Token fallbacks](token-fallbacks.md) | `var(--token)` with no fallback | 347 | 21 | 1 | 0 |
| [Tooltips](tooltips.md) | [Tooltip](../components/tooltip.md) | 52 | 35 | 82 | 11 |
| [Touch targets](touch-targets.md) | **Build first**, [`COARSE_POINTER_TOUCH_TARGET_CLASS`](touch-targets.md#build-first) in `coarse-pointer-sizing` | 81 | 52 | 3 | 0 |
| [Unused tokens](unused-tokens.md) | removal from [`theme.css`](../../../apps/app/src/components/ui/theme.css) | 29 | 9 | 0 | 0 |
| [Window chrome insets](window-chrome-insets.md) | `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS` in [`omnyo-desktop.ts`](../../../apps/app/src/lib/omnyo-desktop.ts), plus two tokens to [build first](window-chrome-insets.md#build-first) | 5 | 5 | 1 | 0 |

<!-- inventory-status:end -->

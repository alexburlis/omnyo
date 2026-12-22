# Frontend hooks, composer, and UI

Hooks:

- `experimental_getNativeFileResolver()` returns an
  `ExperimentalNativeFileResolver` on supported desktop clients, otherwise
  null. Its `resolve(files)` returns `ExperimentalNativeFileClassification`
  values in input order: `{ kind: "directory", path }`, `{ kind: "file" }`,
  or null for generated files. Native errors reject. Core composer paste and
  drop use the same resolver; file possession does not establish a fresh
  gesture or the execution machine.
- `useSdk()` → Omnyo's public API client bound to your plugin: the same areas
  the `api` CLI and the backend `api.sdk` expose (`threads`, `threadSections`,
  `projects`, `environments`, `hosts`, `files`, …), running with the
  signed-in user's session on the app origin. The first choice for reading
  and mutating Omnyo state from a frontend: `sdk.threadSections.create({ name })`,
  `sdk.threads.update({ id, sectionId })`, `sdk.threads.pin({ id })`,
  `sdk.threads.spawn(request)`. `spawn` and `fork` stamp your plugin as the
  origin and the plugin-metadata calls default `pluginId`, exactly like the
  backend client. Thread title, section, and parent updates are optimistic in
  Omnyo's own surfaces, and synchronous calls are applied in one cache transaction;
  other writes refresh over realtime, and pin, unpin, mark read, and mark
  unread are optimistic too. For Omnyo's archive and delete flows (child
  confirmation, pane cleanup, Undo) render Omnyo's thread menu or run its
  thread actions; see "An action in every thread menu". The client is stable,
  so it is safe in dependency lists. Test with `renderSlot({ sdk: { threads: { update: async () => ({ … }) }
} } })` and read `inspection.sdkCalls`.
- Render each page section as soon as its data is available. Pass `{ pageLoad: true }` to repeatable page RPCs for a five-second deadline. Show the caught error message and a section retry. Use `experimental_useErrorReporter()` for local failures outside RPC and resource reads. The returned error includes the ID of its eligible Sentry event.
- Use `usePluginResource({ key, load, staleTime })` for page reads. Include all
  account, project, filter and permission inputs in the key. Slots with the same
  key share one pending read and keep the last result during refresh. Call
  `invalidate()` after a successful write or a relevant realtime update. Keep
  mutations in event handlers.
- Navigation panels and fixed tabs mount while styles and section reads load.
  Use section skeletons for pending data and keep successful sections visible during retries.
- `useRpc<typeof rpcContract>()` → `{ call(method, input?) }` — exact method,
  input, and result inference from a type-only backend contract import.
  Reach for it when the work needs your server: secrets, host files, or your
  plugin's own storage.
- `useRealtime(channel, handler)` — fires for this plugin's
  `api.realtime.publish(channel, …)` signals while mounted.
- `useRealtimeConnectionState()` — returns `"connecting"`, `"connected"`, or
  `"reconnecting"` for the same shared socket used by `useRealtime`. Reconcile
  durable server state on subsequent transitions to `connected` (not the first
  connection) because plugin signals are ephemeral and are not replayed.
- `useSettings()` → `{ values, isLoading }` — effective non-secret values
  (secret settings are excluded; read them server-side only).
- `experimental_useAppContext()` → `{ projectId, threadId }` from the current route.
- `experimental_usePluginId()` → this plugin's id, the same value as the
  server's `api.pluginId`. Key anything kept outside Omnyo's plugin storage with
  it (localStorage entries, log prefixes) so a copy published under another
  package name does not share the original's state. `renderSlot` returns its
  `pluginId` option, `test-plugin` by default.
- `experimental_useQuestionFormHost()` → `{ shortcuts, registerChoiceHandler }`
  inside a `pendingInteraction` component: the host-owned answer shortcuts by
  zero-based option index, and a way to act when the person presses one. The
  registry's `question-form` item uses it. Empty outside a pending interaction
  and in `renderSlot`.
- `experimental_useAppNavigate()` → `{ toThread(id), toProject(id), toPluginPanel(path,
{ subPath?, replace? }?), toCompose({ initialPrompt?, focusPrompt? }?),
openThreadPanel({ actionId, title?, params? }), openUrl(url),
experimental_prefetchThreadOpen(threadId),
experimental_openFilePreview(options), experimental_openFileExternally(options),
experimental_openTerminal({ terminalId }) }`.
  `experimental_prefetchThreadOpen` warms the thread bootstrap, initial
  timeline, and route chunk while the person is about to open that thread. It
  does not open the thread or clear its unread marker.
  `toCompose` opens the root compose screen; pass `initialPrompt` to seed the
  composer draft and `focusPrompt: true` to focus it. The panel
  opener opens one of the current plugin's registered `threadPanelAction` tabs
  in a thread, or its `experimental_newThreadPanelAction` tabs on the New
  chat screen, and returns whether the host accepted it; it returns false on
  plugin pages, which have no panel actions.
  `openUrl` owns HTTP(S) only and returns false for schemes Omnyo
  leaves to normal anchor behavior. The two file methods accept an
  `ExperimentalFileOpenOptions` live-file target.
  `experimental_openTerminal` shows a terminal the plugin created with
  `useSdk().terminals.create` in the current surface's terminal panel; the
  create scope (thread, environment, or host path) picks its directory. It
  resolves false for unknown or exited terminals, for a thread surface when
  the terminal belongs to another thread, and for the New chat screen when
  it is outside that screen's terminal scope. Plugin pages accept any
  terminal. Closing the tab closes the terminal.
- `useComposer()` → one stable handle for the composer the calling surface
  belongs to: inside a composer slot, that composer; in a thread's panels,
  that thread's composer; elsewhere, the current route's draft. The same
  composer returns the same object across renders and its methods always act
  on the current draft, so keep it in effects, callbacks and async work
  directly (no `useRef` copy). Its reactive fields re-render the component
  when they change; depend on those fields, not on the handle, in memo
  dependency lists.
  - State: `scope` (`thread`, `queued-message`, or `new-thread`, with that
    surface's identifiers), `key` (stable identity for the composer's draft:
    the same across remounts and reloads, per editing session for queued and
    sent-message editors), `layout`
    (`"expanded" | "compact"`), `isRunning`, `isSubmitting`,
    `isSubmittingBlocked` and `submittingBlockedReason` (the same decision
    and message Omnyo's send button shows: empty draft, uploads in progress,
    loading, a missing selection or setup, a pending interaction, voice
    input), `isEmpty`, and `attachmentCount`.
  - Content: `text` is the plain text; `draft` is an immutable `{ text, mentions, attachments }` snapshot where
    each `ComposerMention` carries its range and everything needed to
    recreate the pill (`kind` thread, project, section, path, command, or
    plugin with `pluginId`, `provider` and `id`).
  - Selection: `selection` is the current picker snapshot and updates reactively
    when the user or `setSelection` changes it. It contains the provider, model,
    reasoning level, service tier, and permission mode where available, plus
    project and environment in a new chat composer. Queued-message and
    sent-message editors report their read-only pickers: the thread's provider
    with the queued message's or the thread composer's settings. Missing keys
    mean the corresponding picker has no selected value; `null` means this
    composer has no pickers. Use `isSubmittingBlocked` for submission readiness.
  - Editing: `insert(parts, { at?, block? })` inserts text and pills at the
    current selection (default) or at `"end"`; `block: true` places the content
    on its own paragraph. `replace(next)` atomically sets text and mentions;
    `replace(current => next)` transforms the latest complete draft. Mention
    ranges must explicitly match the result: replacement does not reconcile
    them automatically. Omit attachments to preserve them, or provide a list
    (including `[]`) to replace them. The updater is synchronous; invalid
    results and throws leave the draft unchanged. Returning `current` is a no-op.
  - `focus()` focuses the caret. `setTextEffect({ className })` paints the
    draft (`null` clears); `setInputLock(locked)` makes the editor read-only
    and auto-releases when the slot unmounts or changes scope.
  - `experimental_setSuggestion(suggestion)` takes an
    `ExperimentalComposerSuggestion` or `null` to clear it. The host shows it
    only in an empty composer. `ready` offers `text` for submission or
    insertion with Insert or Tab; supply `onRegenerate` to offer "Suggest
    another reply". `loading` shows an animated waiting line with Stop.
    `failed` shows `message` and calls `onRetry` when retried. `none` shows
    `reason` and calls `onRequest` from "Suggest anyway". Every variant has
    `onDismiss`, called by Escape, dismissal or Stop. The suggestion belongs to the calling plugin and clears when
    the slot unmounts or its composer scope changes. Only one plugin's
    suggestion appears at a time.
  - Save `composer.draft`, then restore it with `composer.replace(saved)`.
    For an LLM rewrite, map preserved mention placeholders to explicit ranges
    in the resulting text and replace text and mentions together.
  - `setText`, `updateText`, `clear`, `addQuote`, `insertMention`, and
    `removeMention` are runtime-only compatibility methods and are absent
    from published types. Use `insert` or `replace` in new code. Legacy text
    setters retain automatic mention reconciliation; legacy `insertMention` retains its bare-label formatting.
  - `submit({ sendAt? , experimental_data? })` submits exactly as pressing
    Enter would (send, or queue while the thread is busy). It waits for
    uploads in progress, then rejects with `submittingBlockedReason` when the
    send button would refuse. `experimental_data` reaches dispatch hooks on
    the initial attempt, namespaced with your plugin id. The queued-message
    and sent-message editors reject.
  - `setSelection({ projectId?, environment?, providerId?, model?,
reasoningLevel?, serviceTier?, permissionMode? })` sets the pickers as if
    picked by hand and resolves with the settled selection; omitted fields keep
    their current values. It rejects in a
    queued-message editor. `onSubmitted(listener)` observes successful local
    submissions.
  - Lifetime: a handle writes to its own composer's draft. Thread and
    new chat drafts persist, so writes after the composer leaves the screen
    still land there. Once a queued-message or sent-message editor closes,
    `insert`, `replace`, `submit` and `setSelection` throw and the older
    text methods warn and do nothing.
  - Deprecated, gone from the types: the
    `experimental_submit`, `experimental_setSelection`,
    `experimental_onSubmitted` and `experimental_removeMention` names, and
    `richText.onDraftChange` (read `draft` instead).
- `useComposers()` → a handle for every composer on screen that composer
  customizations mount in (thread page, `ThreadChat`, new chat, open
  queued-message editors), oldest first. Use it from a panel or page that
  writes into a composer the user picks: label each by `scope`, then call
  `insert`, `focus` or `submit` on the chosen one. Handles are the same
  `PluginComposerApi` with the same lifetime rule; `setTextEffect` and
  `setInputLock` have no effect here. Re-renders when the list or a listed
  draft or selection changes.
- `experimental_useCodeTheme()` → `{ mode, name, theme }` — the code theme Omnyo
  is currently rendering with. `mode` is `"light" | "dark"`, `name` is the
  registered theme name for that mode, and `theme` is the resolved **VS Code
  theme document** behind it: `{ name, type, fg, bg, colors, tokenColors }`,
  the same document Omnyo's own highlighter paints from. Reach for it ONLY when
  your plugin renders code with an engine of its own (Monaco, CodeMirror) and
  has to build that engine's theme; for ordinary code and diffs use
  `experimental_SourceCode` / `experimental_Diff`, which are already themed.
  `theme` is null only before the first document resolves, and keeps the
  previous document while a palette switch is in flight — compare `theme.name`
  with `name` to tell a settled state from one still resolving — so a consumer
  that repaints on every change never paints an unthemed frame. Do NOT
  approximate the palette by reading Omnyo's CSS variables: `--canvas` / `--ink`
  carry the app chrome, not the syntax colors, and a custom palette that
  declares its own code theme would not follow.
- `experimental_copyToClipboard({ text, html? })` → `Promise<boolean>` — writes
  the system clipboard through the same writer Omnyo's own copy actions use. A
  plain function, not a hook: call it from components, content scripts, and
  command callbacks alike. Omnyo Desktop writes through the native clipboard, so
  copies work without window focus or a secure origin; browsers use the
  Clipboard API, then the copy command. Pass `html` to add a rich-text
  representation next to the plain text. Resolves true once the clipboard holds
  the content and false when every path failed; it never rejects. Show your own
  success or failure feedback. Never call `navigator.clipboard` directly.

```tsx
const composer = useComposer();
composer.insert("Please summarize this.", { at: "end", block: true });
```

Composer customizations:

- Register with `app.composer.customize({ id, scopes?, actions?, experimental_popups?, plusMenu?,
sendMenu?, banners?, richText? })`. Omitted `scopes` means all thread,
  queued-message, and new chat composers.
- `actions` and `banners` are plugin React components. `useComposer()` inside
  them is bound to the composer that mounted the component. Actions render
  before native voice/submit and are unavailable in compact layout; banners
  render above the composer. A banner's `chrome` is `"card"` by default or
  `"bare"`.
- To open a composer panel beside the model controls, set
  `experimental_placement: "status"` and `experimental_panelTrigger: true`.
  The action receives the optional `experimental_panel` component described
  under `experimental_threadCompanion` in [Core slots](frontend-core-slots.md).
  The action stays mounted when the overflow menu closes.
- By default, an action with `experimental_placement: "status"` is a passive status chip
  (changed files, a running server), not a button. The host shows it first and
  always inline: it does not count toward the three-plugin inline limit and
  never moves into the overflow menu. Render nothing while there is no status.
  Prefer it to a banner for one-line status, which would cost a row above the
  editor. Experimental: see `docs/api_to_audit.md`.
- `plusMenu` rows (the `+` menu) and `sendMenu` rows (the menu beside the send
  button, shown only while the composer can submit) are host-rendered so
  keyboard navigation, focus restoration, and mobile layout remain correct.
  Each item supplies `id`, `label`, optional `icon` (drawn instead of the
  plugin's branding icon), `description`, and `disabled` (a boolean or a
  function of the composer, re-evaluated when the draft or selection changes),
  plus `run({ composer })`. `plusMenu` rows, their popups, and composer commands
  also work in the sent-message editor (scope `thread`), where actions,
  banners, `sendMenu` rows and rich text do not mount.
- `richText.effects` rules return plain-text `{ from, to }` ranges and a class
  name from plugin CSS. Decorations are paint-only and never mutate the draft.
- A `messageAction`'s `run` receives `context.composer`: the composer of the
  message's thread, or null.
- Use a vendored Omnyo prompt icon-button recipe for native-matching action chrome
  and provide an accessible label. Each component/callback is isolated so one
  failing customization does not degrade the native composer. Complete
  reference: `examples/plugins/composer-customization`.

UI components use vendored shadcn source that you own. The former general host
component kit is removed. The app module still exports focused Omnyo capability
components such as `ThreadChat`, `Markdown`, file links, pickers, source and
diff viewers, and the new chat composer.

- Most builtin plugins in this repo import shared UI from `@omnyo/shared-ui`
  (the single source of truth the app also consumes and the registry
  generates from). Forkable builtins (`scripts/forkable-plugins.json`) import
  the same components through the `@/` alias, which their tsconfig maps onto
  that source; a fork vendors them from the registry. External and example
  plugins vendor source through the registry.
- `omnyo plugin new` pre-vendors button, card, input, checkbox, dialog (plus
  their support files: `lib/utils`, `lib/portal-scope`, icon,
  responsive-overlay, drawer, hooks) into `components/ui/` etc., and includes the running Omnyo release’s registry items in `vendor/omnyo-ui/`. Import via the `@/*` alias: `import { Button } from
"@/components/ui/button"` (tsconfig maps it; `omnyo plugin build` reads it).
- Add more with stock shadcn tooling: `npx shadcn add ./vendor/omnyo-ui/select.json
./vendor/omnyo-ui/table.json` — the Omnyo registry carries the full stock set (~46 items:
  accordion, alert-dialog, calendar, chart, command, form, sheet, table,
  …), generated from the Omnyo app's own component source, so vendored code is
  version-matched to your Omnyo by construction. Edit the copies freely; they
  never change out from under you. Re-running `shadcn add` is the manual
  update path.
- The registry's `icon` is a thin wrapper over `experimental_Icon`: vendored
  components draw Omnyo's glyphs, including icons other plugins register, from
  the host at runtime instead of bundling an icon set. Draw your own icons
  through it too. Plugins scaffolded before SDK 0.5.16 vendored an older
  `icon.tsx` (plus `icon-extended.tsx` and `icon-registry.ts`) that imports
  `@hugeicons/*`: rerun `npx shadcn add ./vendor/omnyo-ui/icon.json`, delete the other two
  files, and drop `@hugeicons/core-free-icons` and `@hugeicons/react` from
  `dependencies`. A git install keeps every version's `node_modules` on the
  user's disk, and the full hugeicons set is over 100 MB per copy.
- `toast`: `import { toast } from "sonner"` — runtime-shimmed to the host's
  Toaster (`toast.success("Saved")` just works; never mount your own
  `<Toaster>`).
- Never bundled (runtime-shimmed, import freely): react, the portaling
  radix families (`@radix-ui/react-dialog`, `-alert-dialog`, `-popover`,
  `-select`, `-dropdown-menu`, `-context-menu`, `-menubar`, `-hover-card`,
  `-tooltip`, `-navigation-menu`), `sonner`, `vaul`, `@pierre/diffs` (+
  `/react`). Your vendored overlays therefore share the host's
  dismissable-layer/focus/scroll-lock world — stacking against host
  overlays behaves correctly. "Import freely" is about the bundle: `tsc`
  still needs each one's declarations in `node_modules`, so every shimmed
  package is a **type-only `devDependencies` entry at the host's version**
  (the scaffold declares all of them; `omnyo plugin types` repins them; `omnyo
plugin types --check` reports drift). Never list one in `dependencies` —
  the build would not read it, and a git install would bundle a second
  copy of a singleton.
- Also never bundled, for size rather than singleton reasons: `clsx`,
  `tailwind-merge`, and `class-variance-authority`. Your app bundle uses the
  host's installed copies (tailwind-merge ^3, clsx ^2, cva ^0.7), so keep
  your declared ranges inside those majors. `zod` is NOT shimmed (exposing
  its namespace would bloat the host's boot payload) — it bundles from your
  `node_modules` in both `app.tsx` and `server.ts`, so keep it in
  `dependencies`.
- Source and diffs: use the host components
  `experimental_SourceCode` / `experimental_Diff` (see "Host components"),
  NOT a direct
  `@pierre/diffs` import. The shim stays for compatibility, but hand-rolled
  Pierre usage means owning patch normalization and the code theme yourself,
  and it opts you out of any installed renderer replacement.
- Everything else bundles from YOUR `node_modules` (lucide,
  non-portal radix, zod, form/calendar/chart libs): run `npm install`
  after adding components (`omnyo plugin new` runs the first one; `shadcn add`
  installs each item's declared deps). Users of your prebuilt artifact need no
  npm. Managed source installs do.
- Pick a component by what you are building, and reach for these before writing
  your own: a filter or search box is `search-field`, a file being added is
  `attachment-chip`, a switcher between top-level places is `nav-strip`, a
  row that picks what a panel shows is `list-row`, a row with a status is
  `status-row`, a shortcut is `kbd`, a message next to
  what it affects is `notice`, a failed load is `load-error` and an unknown
  amount of work is `progress` with `value={null}`. The Components table in
  Omnyo's `DESIGN.md` lists the rest, and `docs/design-system/` in the Omnyo
  repository has a page per component with every prop, size, state and key. Use `className` to place a shared
  component and fit it into its frame. Color, type size, height and states belong
  to the component. `ICON_NAMES` from `icon` lists the icons; an unknown name
  draws `Zap`.
- `EmptyState` ships as `npx shadcn add ./vendor/omnyo-ui/empty-state.json`. The other old Omnyo
  extras (`PageBody`, `Spinner`) are gone — write your own (each is a few
  lines; see `plugins/github/components/` for reference implementations).

One deviation from stock shadcn: `Dialog` renders as a bottom drawer on
compact viewports (the host's responsive behavior) — same API.

Crash isolation stays local to the slot. Additive slots can show a crash chip
or nothing. Replacement slots fall back to the native list or renderer.
`messageDirective` falls back to the original source text.
`experimental_codeFenceRenderer` falls back to Omnyo's code block (`Original`).

The `run` pattern (threadPanelAction): `run` is the place to resolve
server state before deciding what to open — e.g. call a backend rpc, then
`openPanel({ title: issue.title, params: { issueId: issue.id } })`, or
`toast.error("No linked issue")` and open nothing. The panel component
should treat `params` as untrusted input (it round-trips through
persistence) and re-fetch fresh data by id rather than embedding whole
payloads in params.

Styling: Tailwind classes compile against the host theme's live CSS
variables — use host token classes (`bg-card`, `text-foreground`,
`text-muted-foreground`, `border-border`, `text-destructive-text`, …). Never
define custom `@theme` colors and never hand-set `oklch(...)`/gray
literals: the build's Tailwind pass emits default-theme utilities only, and
hardcoded colors break custom palettes.

Motion: set durations with `duration-(--motion-duration-*)` and curves with
`ease-smooth`, `ease-snappy` or `ease-(--motion-ease-*)`; never write a literal
duration or `cubic-bezier()`, and never use `transition-all`. Import
`CONTROL_*`, `LIST_HOVER_TRANSITION`, `FLOATING_*`,
`getDisclosureRevealClass`, `SORTABLE_TRANSITION`, `getDragSettleMs` and
`resolveMotionEase` from `@/components/ui/motion` instead of rewriting them.
Hover on rows in a list stays instant (`LIST_HOVER_TRANSITION`). Do not add
`motion-reduce:animate-none` to `animate-in` or `animate-out`: the host
already turns them into crossfades under Reduce Motion. Spinners keep spinning.

Composer popups register `[{ id, label, component }]` through `experimental_popups`.
Popup ids must be unique across the plugin's composer customizations.
Open by popup id with `composer.experimental_openPopup(id)`, from a
`plusMenu` row's `composer`, or from a composer command (for example Ctrl+R):
`app.composer.experimental_registerCommand({ id, title, defaultShortcut?, run })`.
A composer command is listed and rebindable like any plugin command and shares
the `app.commands` ID namespace, but `run` receives `{ composer }` for the
composer that handles it, through the same path as Omnyo's own "Focus composer"
command: the composer holding the caret, or with the caret outside every
composer, the focused pane's primary composer. Its shortcut is inactive while
a terminal, browser tab or modal has focus, and the palette lists it only when
some composer would run it. The host
shares mention-menu placement and dismissal, and uses a persistent responsive
drawer for compact interactive popups. Inside the component, `useComposer()`
is bound to the opening composer; its `experimental_closePopup()` closes only
that plugin's popup and restores editor focus. Components own their search
input and result navigation. Opening returns false when the target or scoped
registration is unavailable; closing returns false if that plugin has no open
popup.

# Code blocks

Plugins and app screens that print a file, a patch, a command, a log or JSON in their own `<pre>` move onto the host's code viewers, or onto one shared look. Target: `experimental_Diff` and `experimental_SourceCode` from `@omnyo/plugin-sdk/app` for patches and files ([Modules, Plugin SDK host components](../modules.md#plugin-sdk-host-components)); **Build first** a shared class for commands and logs ([Build first](#build-first)).

Thirty-one `<pre>` lines and one block `<code>` in plugins pick their own look, and so do nine hand-built boxes in app screens ([App screens](#app-screens)). Text runs from 10 px (`text-2xs`) and 10.5 px (`report-bug/app.tsx:1016`) to 14 px (`.sd-prompt-content`). Radii are 4 px (`rounded`), 6 px (`rounded-md`, `.cnv-code`), 7 px (`.sd-file-content`) and 8 px (`rounded-lg`, `.stm-code-block`). Fills are `bg-surface-recessed`, `bg-surface-recessed/70`, `bg-background/70`, `var(--surface-raised)` or a plugin variable (`--sd-side`). The host already draws files and patches with Omnyo's highlighter and live code theme (`packages/plugin-sdk/src/app-contract.ts`: `SourceCodeProps` 474, `DiffProps` 498, the components 5181 and 5190). Workspace GitHub uses `Diff` in one file (`components/inspector.tsx:624`) and prints a raw patch in another (`components/bot-draft.tsx:200`). [Color](../foundations/color.md#surfaces) names `--surface-recessed` as the fill for code blocks.

The app's own code parts stay out of scope (`TimelineCodeBlock`, the Markdown code block in `markdown-preview.tsx:870`, the tool-call and decision views; see [App parts](../app-parts.md) and [Leave alone](#leave-alone)). Hand-built log, command, JSON and file boxes in app screens and dialogs are in: they are not code renderers, and take the same targets as a plugin's. Shared UI has one `<pre>`, the question preview in `question-form.tsx:1318`; it is [Question form](../components/question-form.md)'s own look.

## Spot it

| Variant | What it looks like | Lines | Sites |
| --- | --- | --- | --- |
| A. A patch in a `<pre>` | `<pre className="whitespace-pre-wrap text-xs select-text">{view.patch}</pre>` | 1 | `standalone-plugins/workspace-github/components/bot-draft.tsx:200` |
| B. A file's text, with its path at hand | `<pre className="sd-file-content">{file.content}</pre>` under `<code>{file.path}</code>` | 7 | `standalone-plugins/skill-discovery`: `curated-browser.tsx:347`, `library-page.tsx:368`, `pack-explorer.tsx:211`, `skill-inspector.tsx:388`; `plugins/automations/src/recipe-chooser.tsx:464` (`stage.review.payload.path`); app: `apps/app/src/components/project/ProjectRepositories.tsx:677` (a member's file preview under its label and path), `apps/app/src/components/git-diff/DiffReview.tsx:194` (`Excerpt`: a review anchor's lines with muted context before and after) |
| C. A command, log, JSON, script or prompt | `rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs`, `.stm-code-block`, `.stm-brief-pre`, `.sd-file-content sd-prompt-content`, a `<code className="block">`, or a bare `<pre>` | 24 plugin, 8 app | `standalone-plugins/glance/components/card.tsx` 169, 181, 190; `plugins/automations`: `workflow-run-history.tsx:233`, `workflow-setup.tsx:968`, `workflow-panel.tsx:1491`, `detail-view.tsx` 244, 544, `src/bot-webhook-panel.tsx:152`; `standalone-plugins/state-machines/src/ui`: `log/InstanceLog.tsx:542`, `inspector/StateInspector.tsx:481`, `inspector/TransitionInspector.tsx:199`, `screens/RunOverviewScreen.tsx` 519, 535; `standalone-plugins/report-bug/app.tsx:1016`; `standalone-plugins/skill-discovery`: `library-page.tsx:2115`, `pack-explorer.tsx:256`, `library-draft.tsx:201`; `standalone-plugins/canvas/components`: `sources.tsx:454`, `editor-value.tsx` 22, 25, 29; `standalone-plugins/workspace-github/components/bot-draft.tsx:173` (the drafted pull request body, printed verbatim); `plugins/account-pool/NativeClaudeProfiles.tsx:841` (a sign-in command as `<code className="block select-all …">`); app: `dialogs/ProviderCliInstallLogDialog.tsx:96` (a CLI install log box, `pre` at 112), `app-update/AppUpdateHost.tsx:298` (the update log box, `pre` at 306), `dialogs/AddMachineDialog.tsx:542` (the enrollment command box, `pre` at 575 and 589), `settings/UsagePrivacyControls.tsx:245` (analytics payload JSON), `thread/terminal/TerminalHandoff.tsx:213` (historical terminal output), `git-diff/DiffReview.tsx` 666 and 692 (the review notes prompt before a retry and before sending) |
| D. A Canvas code node | `.cnv-code`, `+` and `-` rows coloured by hand when the language is `diff` or `patch` | 2 | `standalone-plugins/canvas/components/node.tsx:838`, `item-share.tsx:626` |

Variant A, `standalone-plugins/workspace-github/components/bot-draft.tsx:192`:

```tsx
{view.patch && (
  <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline">Review exact change</summary>
    <pre className="whitespace-pre-wrap text-xs select-text">{view.patch}</pre>
  </details>
)}
```

Variant C, `standalone-plugins/report-bug/app.tsx:1016`:

```tsx
<pre className="max-h-32 overflow-auto rounded bg-background/70 p-2 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
  {JSON.stringify(state.context, null, 2)}
</pre>
```

Variant D, `standalone-plugins/canvas/components/node.tsx:834`:

```tsx
const diff = language === "diff" || language === "patch";
<pre className="cnv-code" onPointerDown={(event) => event.stopPropagation()}>
  {diff
    ? body.split("\n").map((row, index) => (
        <div key={index} className={row.startsWith("+") ? "text-success-foreground" : row.startsWith("-") ? "text-destructive-text" : ""}>
          {row || " "}
        </div>
      ))
    : body}
</pre>
```

## Recipe

### A. Patch → `experimental_Diff`

```tsx
// Before: standalone-plugins/workspace-github/components/bot-draft.tsx:200
<pre className="whitespace-pre-wrap text-xs select-text">{view.patch}</pre>

// After, as components/inspector.tsx:624 does
import { experimental_Diff as Diff } from "@omnyo/plugin-sdk/app";

{files.map((file) => (
  <Diff key={file.path} patch={file.patch} path={file.path} overflow="wrap" />
))}
```

- `Diff` takes the patch of exactly one file (`DiffProps.patch`, `app-contract.ts:499`). Split a multi-file patch at each `diff --git` line and render one `Diff` per file. A patch without that header is completed from `path`.
- `overflow="wrap"` keeps today's `whitespace-pre-wrap`; the default is `"scroll"`. `view` defaults to `"unified"`, `showLineNumbers` to `true`.
- Text that cannot be parsed as a patch falls back to plain monospace, so a bad patch still shows.
- The `<details>` around it stays.

### B. File → `experimental_SourceCode`

```tsx
// Before: standalone-plugins/skill-discovery/pack-explorer.tsx:211
<pre className="sd-file-content">{file.content}</pre>

// After
import { experimental_SourceCode as SourceCode } from "@omnyo/plugin-sdk/app";

<SourceCode content={file.content} path={file.path} overflow="wrap" />
```

- `path` picks the highlighter and the accessible name (`SourceCodeProps.path`, `app-contract.ts:478`). Pass the real path; never invent one.
- Keep a height cap with `className` (`className="max-h-[350px]"` for `.sd-file-content`'s 350 px).
- Then delete the plugin class: `.sd-file-content` (`skill-discovery/app.css:735`) once `library-page.tsx:2115` and `pack-explorer.tsx:256` (variant C) have moved too.

### C. Command, log, JSON, script or prompt

Wait for [Build first](#build-first) and the [open question](#open-questions). Then:

```tsx
// Before: standalone-plugins/glance/components/card.tsx:169
<pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs text-foreground">

// After
import { CODE_BLOCK_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";

<pre className={CODE_BLOCK_CLASS}>
```

- Keep a height cap the site had, through `cn()`: `cn(CODE_BLOCK_CLASS, "max-h-64")`.
- Delete the plugin classes (`.stm-code-block`, `inspector.css:415`; `.stm-brief-pre`, `overview.css:423`) when their last user moves.
- A prompt body (`library-page.tsx:2115`, `pack-explorer.tsx:256`, `library-draft.tsx:201`) takes the class too: it is text the agent reads verbatim.

### D. Canvas code node

Wait for the [open question](#open-questions).

### App screens

App code imports the host component behind the SDK one, and the class once Build first adds it.

| Site | Variant | Change |
| --- | --- | --- |
| `ProjectRepositories.tsx:677` | B | `<SourceCodeHost content={preview.data.content} path={file} overflow="wrap" className="max-h-72" />` (`import { SourceCodeHost } from "@/components/code/SourceCodeHost";`, the component `experimental_SourceCode` renders). The `{member.label} · {file}` line above stays. |
| `DiffReview.tsx:194` (`Excerpt`) | B | `SourceCodeHost` with `path={anchor.path}`, `content` the `before` line, `anchor.lines` and the `after` line joined with `"\n"`, and `highlightedLines={{ start, end }}` (1-based within that `content`, a `SourceCodeLineRange`) over `anchor.lines`, which replaces the muted before and after. If the excerpt stays a few plain lines, use `CODE_BLOCK_CLASS` instead. |
| `ProviderCliInstallLogDialog.tsx:96`, `AppUpdateHost.tsx:298` | C | The `pre` takes `cn(CODE_BLOCK_CLASS, "max-h-80 min-h-32")` and the frame drops its border, radius and fill; the "Command output" header with Copy log, or the `CopyButton`, stays above or over it. |
| `AddMachineDialog.tsx:542` | C | Both `pre`s (575, 589) take `CODE_BLOCK_CLASS` (keep `break-all`; the 589 one keeps `text-sm` only if the short command must stay larger). The frame stays: it also holds the platform switch and the setup code. |
| `UsagePrivacyControls.tsx:245`, `TerminalHandoff.tsx:213`, `DiffReview.tsx:666`, `:692` | C | `CODE_BLOCK_CLASS`, keeping a height cap through `cn()` (`max-h-48` in `TerminalHandoff`). The review notes prompt is text the agent gets verbatim, like the plugin prompt bodies. |

```tsx
// Before: apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx:96
<div className="overflow-hidden rounded-lg border border-border bg-surface-recessed">
  <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">…Command output, Copy log…</div>
  <pre className="max-h-80 min-h-32 overflow-auto p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-foreground">{state.log}</pre>
</div>

// After, once Build first adds the class
import { CODE_BLOCK_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";

<div className="space-y-1.5">
  <div className="flex items-center justify-between gap-2">…Command output, Copy log…</div>
  <pre tabIndex={0} aria-label="Command output" className={cn(CODE_BLOCK_CLASS, "max-h-80 min-h-32")}>{state.log}</pre>
</div>
```

Until the [open question](#open-questions) on `CODE_BLOCK_CLASS` is settled, move the two B sites and leave the C sites, as for plugins.

### Imports

| Where | `experimental_Diff`, `experimental_SourceCode` | `CODE_BLOCK_CLASS` (after Build first) |
| --- | --- | --- |
| `apps/app` | `PluginDiff` from `@/components/plugin/PluginDiff`, `SourceCodeHost` from `@/components/code/SourceCodeHost` | `@omnyo/shared-ui/chrome-style-tokens` |
| Standalone plugin in this repository | `@omnyo/plugin-sdk/app` | `@omnyo/shared-ui/chrome-style-tokens` |
| Bundled plugin (`plugins/*`) | `@omnyo/plugin-sdk/app` | `@/components/ui/chrome-style-tokens` |
| A plugin built outside this repository | `@omnyo/plugin-sdk/app` | Install [`chrome-style-tokens.json`](../../../packages/plugin-registry/r/chrome-style-tokens.json), then `@/components/ui/chrome-style-tokens` |

## Leave alone

| Site | Why |
| --- | --- |
| `plugins/team-chat/app/ChatMarkdown.tsx` 494, 501 | Code blocks inside Team Chat's own Markdown renderer. They go with that renderer, not here. Excluded. |
| `plugins/docs/app.tsx` 1276, 1281 | A pending change to a document's metadata, struck out and inserted in `--diff-removed` and `--diff-added`. Not a patch. Excluded. |
| `plugins/automations/src/profile-intake.tsx:76` | Preformatted prose in `font-sans`. Excluded. |
| `plugins/automations/workflow-panel.tsx` 1471, 1484 | A brief's preview in sans text (`text-sm`, `text-xs`). Prose. Skipped with `unless`. |
| Error text in a `<pre>` behind a disclosure | [App parts to share](app-parts-to-share.md) moves it to `ErrorDetail`. |
| The other 13 `<pre>` lines in `apps/app/src`: `PluginDiff.tsx`, `PluginOverviewMarkdown.tsx`, `DecisionCodeAndDiff.tsx`, `ThreadPendingInteractionBanner.tsx`, `ThreadTimelineRows.tsx`, `ToolCallDetailBlock.tsx`, `error-detail.tsx`, `event-code-block.tsx`, `markdown-mermaid-diagram.tsx`, `markdown-preview.tsx`, `question-form.tsx` (two), and `AppErrorBoundary.tsx:64` (error text, which [App parts to share](app-parts-to-share.md) moves to `ErrorDetail`) | The app's own code parts and renderers. Not counted. |

## Check your work

- Run the tests of each plugin you touch, through the build queue ([Running checks](README.md#running-checks)):
  - Workspace GitHub: `node scripts/build-queue.mjs --label code-blocks -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/bot-draft-ui.test.tsx`
  - Automations: `node scripts/build-queue.mjs --label code-blocks -- pnpm --filter omnyo-plugin-automations exec vitest run <the test beside the file>`
  - Glance, Canvas, State Machines, Report bug: the same form with `omnyo-plugin-glance`, `omnyo-plugin-canvas`, `omnyo-plugin-state-machines` or `omnyo-plugin-omnyo--report-bug`.
  - Skill Discovery has no tests ("none" in the [package table](README.md#packages)): `node scripts/build-queue.mjs --label code-blocks -- pnpm --filter omnyo-plugin-skill-discovery typecheck`, then open a pack's files in the app.
- In the app: light, dark and two palettes. The code theme follows Omnyo's. Long lines wrap or scroll as before. The text stays selectable, so copy still works.
- Forced colours: the code keeps a visible text colour; added and removed lines keep their `+` and `-`.
- Screen readers: `SourceCode` and `Diff` name the file from `path`.

## Build first

No shared look exists for commands and logs. Add one class token, its page entry and its registry item in one commit, then migrate variant C.

| | |
| --- | --- |
| Name | `CODE_BLOCK_CLASS` |
| Module | [`chrome-style-tokens.ts`](../../../packages/shared-ui/src/components/ui/chrome-style-tokens.ts), beside `CONTEXT_CARD_CLASS` |
| Value | `overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-recessed px-3 py-2 font-mono text-xs leading-relaxed text-foreground` |
| Why these values | The common form of `workflow-run-history.tsx:233`, `workflow-setup.tsx:968`, `InstanceLog.tsx:542` and `detail-view.tsx:544`: recessed fill, 12 px mono, 12 px by 8 px padding, 6 px radius. `--surface-recessed` is the code-block fill on [Color](../foundations/color.md#surfaces). |
| Not in it | A height cap (each site keeps its own `max-h-*`), a border, a margin |
| Tokens | `--surface-recessed`, `--foreground`, `--font-mono`, `--text-xs`, `--radius-md` (`rounded-md`, 6 px) |
| Touch | No change; `text-xs` grows on phones through its token. |
| Forced colours | The recessed fill drops; text stays `CanvasText`. Nothing to add. |
| Accessibility | A `<pre>` that scrolls gets `tabIndex={0}` so a keyboard can scroll it (`canvas/components/sources.tsx:456` does), and an `aria-label` that names it, as the scroll region around `automations/detail-view.tsx:244` does ("Script contents", lines 238 and 239). |

Then:

1. Add the row to [Modules, `chrome-style-tokens`](../modules.md#chrome-style-tokens).
2. Regenerate the registry item: `node scripts/build-queue.mjs --label code-blocks -- pnpm --filter @omnyo/plugin-registry generate`. `chrome-style-tokens` is already in `registry.json`.
3. Run the design-token guards ([Running checks](README.md#running-checks)).

## Inventory

```inventory
{
  "rules": [
    {
      "id": "plugin-pre",
      "pattern": "<pre\\b",
      "unless": "rounded-lg bg-surface-recessed p-3 text-sm\"|whitespace-pre-wrap break-words text-xs\">",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["tsx"],
      "exclude": [
        "plugins/team-chat/app/ChatMarkdown.tsx",
        "plugins/docs/app.tsx",
        "plugins/automations/src/profile-intake.tsx"
      ],
      "note": "A plugin's own code, patch, log or JSON block. Variants A to D. The `unless` skips the two prose blocks in Automations' workflow panel (Leave alone)."
    },
    {
      "id": "plugin-code-block",
      "pattern": "<code className=\"block\\b",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["tsx"],
      "note": "A command shown as a selectable block `<code>` instead of a `<pre>` (Account Pool's sign-in command). Variant C."
    },
    {
      "id": "app-pre",
      "pattern": "<pre\\b",
      "paths": [
        "apps/app/src/components/project/ProjectRepositories.tsx",
        "apps/app/src/components/git-diff/DiffReview.tsx",
        "apps/app/src/components/settings/UsagePrivacyControls.tsx",
        "apps/app/src/components/thread/terminal/TerminalHandoff.tsx"
      ],
      "fileTypes": ["tsx"],
      "note": "Bare `<pre>`s in app screens: a file preview and a review excerpt (variant B, `SourceCodeHost`), analytics JSON, terminal output and a review prompt (variant C). The framed log and command boxes are listed by hand."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx", "symbol": "CLI install log box (96)", "note": "A framed log box with a Command output header, Copy log and a `pre` (112). Variant C: the `pre` takes `CODE_BLOCK_CLASS`; the frame's border and fill go.", "lines": [96, 112] },
    { "file": "apps/app/src/components/app-update/AppUpdateHost.tsx", "symbol": "update log box (298)", "note": "A framed update log with a `CopyButton` over a `pre` (306). Variant C: the `pre` takes `CODE_BLOCK_CLASS`; the frame's border and fill go.", "lines": [298, 306] },
    { "file": "apps/app/src/components/dialogs/AddMachineDialog.tsx", "symbol": "enrollment command box (542)", "note": "The command box with a platform switch, a setup code and two `pre`s (575, 589). Variant C: the `pre`s take `CODE_BLOCK_CLASS`; the frame stays for the switch and code.", "lines": [542, 575, 589] }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**38 matching lines in 27 files** (plugins 8 · standalone plugins 24 · app 6), plus 3 listed by hand.

### `plugin-pre` — 31 lines in 22 files

A plugin's own code, patch, log or JSON block. Variants A to D. The `unless` skips the two prose blocks in Automations' workflow panel (Leave alone).

| File | Lines |
| --- | --- |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 244, 544 |
| [plugins/automations/src/bot-webhook-panel.tsx](../../../plugins/automations/src/bot-webhook-panel.tsx) | 152 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 464 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1491 |
| [plugins/automations/workflow-run-history.tsx](../../../plugins/automations/workflow-run-history.tsx) | 233 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 968 |
| [standalone-plugins/canvas/components/editor-value.tsx](../../../standalone-plugins/canvas/components/editor-value.tsx) | 22, 25, 29 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 626 |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 838 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 454 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 169, 181, 190 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 1016 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 347 |
| [standalone-plugins/skill-discovery/library-draft.tsx](../../../standalone-plugins/skill-discovery/library-draft.tsx) | 201 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 368, 2115 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 211, 256 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 388 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 481 |
| [standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx) | 199 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 542 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 519, 535 |
| [standalone-plugins/workspace-github/components/bot-draft.tsx](../../../standalone-plugins/workspace-github/components/bot-draft.tsx) | 173, 200 |

### `plugin-code-block` — 1 lines in 1 files

A command shown as a selectable block `<code>` instead of a `<pre>` (Account Pool's sign-in command). Variant C.

| File | Lines |
| --- | --- |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | 841 |

### `app-pre` — 6 lines in 4 files

Bare `<pre>`s in app screens: a file preview and a review excerpt (variant B, `SourceCodeHost`), analytics JSON, terminal output and a review prompt (variant C). The framed log and command boxes are listed by hand.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 194, 666, 692 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 677 |
| [apps/app/src/components/settings/UsagePrivacyControls.tsx](../../../apps/app/src/components/settings/UsagePrivacyControls.tsx) | 245 |
| [apps/app/src/components/thread/terminal/TerminalHandoff.tsx](../../../apps/app/src/components/thread/terminal/TerminalHandoff.tsx) | 213 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx](../../../apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx) | `CLI install log box (96)`, lines 96, 112 | A framed log box with a Command output header, Copy log and a `pre` (112). Variant C: the `pre` takes `CODE_BLOCK_CLASS`; the frame's border and fill go. |
| [apps/app/src/components/app-update/AppUpdateHost.tsx](../../../apps/app/src/components/app-update/AppUpdateHost.tsx) | `update log box (298)`, lines 298, 306 | A framed update log with a `CopyButton` over a `pre` (306). Variant C: the `pre` takes `CODE_BLOCK_CLASS`; the frame's border and fill go. |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | `enrollment command box (542)`, lines 542, 575, 589 | The command box with a platform switch, a setup code and two `pre`s (575, 589). Variant C: the `pre`s take `CODE_BLOCK_CLASS`; the frame stays for the switch and code. |

<!-- inventory:end -->

## Open questions

- **Owner:** Is `CODE_BLOCK_CLASS` (12 px mono, 6 px radius, recessed fill, foreground text) the look for commands, logs and JSON? Two other owners exist: the SDK's `Markdown` (`app-contract.ts:4365`) draws a fenced block exactly like a chat message, with a language label, a wrap toggle and a copy button (`markdown-preview.tsx:870`), and `experimental_SourceCode` highlights JSON given a `.json` path. Four of the 24 plugin sites draw their text in `text-muted-foreground` today (`workflow-run-history.tsx:233`, `workflow-setup.tsx:968`, `workflow-panel.tsx:1491`, `report-bug/app.tsx:1016`); the class makes them `text-foreground`. **Until decided:** move variants A and B; leave C.
- **Owner:** A Canvas code node knows its language but not a file path (`node.tsx:834`), sits on a board that pans and zooms (`onPointerDown` stops the pan), and turns muted text to its on-fill colour (`.cnv-code`, `canvas/app.css:681`). Should it use `SourceCode` and `Diff` with a name made from the language, or `CODE_BLOCK_CLASS`? **Until decided:** leave both Canvas lines.

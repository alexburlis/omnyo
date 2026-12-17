# Code blocks

Plugins that print a file, a patch, a command, a log or JSON in their own `<pre>` move onto the host's code viewers, or onto one shared look. Target: `experimental_Diff` and `experimental_SourceCode` from `@omnyo/plugin-sdk/app` for patches and files ([Modules, Plugin SDK host components](../modules.md#plugin-sdk-host-components)); **Build first** a shared class for commands and logs ([Build first](#build-first)).

Thirty `<pre>` lines in plugins pick their own look. Text runs from 10 px (`text-2xs`) and 10.5 px (`report-bug/app.tsx:1016`) to 14 px (`.sd-prompt-content`). Radii are 4 px (`rounded`), 6 px (`rounded-md`, `.cnv-code`), 7 px (`.sd-file-content`) and 8 px (`rounded-lg`, `.stm-code-block`). Fills are `bg-surface-recessed`, `bg-surface-recessed/70`, `bg-background/70`, `var(--surface-raised)` or a plugin variable (`--sd-side`). The host already draws files and patches with Omnyo's highlighter and live code theme (`packages/plugin-sdk/src/app-contract.ts`: `SourceCodeProps` 474, `DiffProps` 498, the components 5181 and 5190). Workspace GitHub uses `Diff` in one file (`components/inspector.tsx:624`) and prints a raw patch in another (`components/bot-draft.tsx:200`). [Color](../foundations/color.md#surfaces) names `--surface-recessed` as the fill for code blocks.

The app is out of scope: it has its own code parts (`TimelineCodeBlock`, the Markdown code block in `markdown-preview.tsx:870`; see [App parts](../app-parts.md)). Shared UI has one `<pre>`, the question preview in `question-form.tsx:1318`; it is [Question form](../components/question-form.md)'s own look.

## Spot it

| Variant | What it looks like | Lines | Sites |
| --- | --- | --- | --- |
| A. A patch in a `<pre>` | `<pre className="whitespace-pre-wrap text-xs select-text">{view.patch}</pre>` | 1 | `standalone-plugins/workspace-github/components/bot-draft.tsx:200` |
| B. A file's text, with its path at hand | `<pre className="sd-file-content">{file.content}</pre>` under `<code>{file.path}</code>` | 5 | `standalone-plugins/skill-discovery`: `curated-browser.tsx:347`, `library-page.tsx:368`, `pack-explorer.tsx:211`, `skill-inspector.tsx:388`; `plugins/automations/src/recipe-chooser.tsx:464` (`stage.review.payload.path`) |
| C. A command, log, JSON, script or prompt | `rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs`, `.stm-code-block`, `.stm-brief-pre`, `.sd-file-content sd-prompt-content`, or a bare `<pre>` | 22 | `standalone-plugins/glance/components/card.tsx` 169, 181, 190; `plugins/automations`: `workflow-run-history.tsx:233`, `workflow-setup.tsx:968`, `workflow-panel.tsx:1491`, `detail-view.tsx` 244, 544, `src/bot-webhook-panel.tsx:152`; `standalone-plugins/state-machines/src/ui`: `log/InstanceLog.tsx:542`, `inspector/StateInspector.tsx:481`, `inspector/TransitionInspector.tsx:199`, `screens/RunOverviewScreen.tsx` 519, 535; `standalone-plugins/report-bug/app.tsx:1016`; `standalone-plugins/skill-discovery`: `library-page.tsx:2115`, `pack-explorer.tsx:256`, `library-draft.tsx:201`; `standalone-plugins/canvas/components`: `sources.tsx:454`, `editor-value.tsx` 22, 25, 29 |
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

### Imports

| Where | `experimental_Diff`, `experimental_SourceCode` | `CODE_BLOCK_CLASS` (after Build first) |
| --- | --- | --- |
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
| `standalone-plugins/workspace-github/components/bot-draft.tsx:173` | A pull request body: prose. Skipped with `unless`. |
| Error text in a `<pre>` behind a disclosure | [App parts to share](app-parts-to-share.md) moves it to `ErrorDetail`. |
| `apps/app/src` (23 `<pre>` lines) | The app's own code parts. Not counted. |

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
      "unless": "rounded-lg bg-surface-recessed p-3 text-sm\"|whitespace-pre-wrap break-words text-xs\">|rounded-md border p-3 text-xs select-text",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["tsx"],
      "exclude": [
        "plugins/team-chat/app/ChatMarkdown.tsx",
        "plugins/docs/app.tsx",
        "plugins/automations/src/profile-intake.tsx"
      ],
      "note": "A plugin's own code, patch, log or JSON block. Variants A to D. The `unless` skips the three prose blocks in Leave alone."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**30 matching lines in 22 files** (plugins 7 · standalone plugins 23).

### `plugin-pre` — 30 lines in 22 files

A plugin's own code, patch, log or JSON block. Variants A to D. The `unless` skips the three prose blocks in Leave alone.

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
| [standalone-plugins/workspace-github/components/bot-draft.tsx](../../../standalone-plugins/workspace-github/components/bot-draft.tsx) | 200 |

<!-- inventory:end -->

## Open questions

- **Owner:** Is `CODE_BLOCK_CLASS` (12 px mono, 6 px radius, recessed fill, foreground text) the look for commands, logs and JSON? Two other owners exist: the SDK's `Markdown` (`app-contract.ts:4365`) draws a fenced block exactly like a chat message, with a language label, a wrap toggle and a copy button (`markdown-preview.tsx:870`), and `experimental_SourceCode` highlights JSON given a `.json` path. Four of the 22 sites draw their text in `text-muted-foreground` today (`workflow-run-history.tsx:233`, `workflow-setup.tsx:968`, `workflow-panel.tsx:1491`, `report-bug/app.tsx:1016`); the class makes them `text-foreground`. **Until decided:** move variants A and B; leave C.
- **Owner:** A Canvas code node knows its language but not a file path (`node.tsx:834`), sits on a board that pans and zooms (`onPointerDown` stops the pan), and turns muted text to its on-fill colour (`.cnv-code`, `canvas/app.css:681`). Should it use `SourceCode` and `Diff` with a name made from the language, or `CODE_BLOCK_CLASS`? **Until decided:** leave both Canvas lines.

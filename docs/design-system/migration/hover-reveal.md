# Hover reveal

Actions hidden until hover that write their touch fallback by hand (`[@media(hover:none)]:opacity-100`, `pointer-coarse:opacity-100`) or have none move onto the shared class. Target: [`HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`](../foundations/touch.md#hover-reveal).

`HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` is `[@media(hover:none)]:opacity-100`. Put it beside `opacity-0 group-hover:opacity-100 group-focus-within:opacity-100`, and the action stays visible where the primary input cannot hover ([States](../foundations/states.md#class-tokens-hover-reveal-and-sidebar-hover-actions)). 13 places use it today, among them `copy-button.tsx`, `disclosure.tsx`, `ResourceRow` and `plugins/tasks/views/manage/manage-panel.tsx`. Fifteen lines in 10 files write it out or use `pointer-coarse:` instead, and four places hide an action from touch with no fallback at all.

## Spot it

| Variant | What it looks like | Lines | Sites |
| --- | --- | --- | --- |
| A. The class written out | `opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100` | 7 | `apps/app/src/views/home-orientation/HomeOrientation.tsx:249`, `apps/app/src/components/notifications/NotificationCenter.tsx:65`, `apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx` 1045, 1245, 1386, `apps/app/src/components/secondary-panel/NewTabActions.tsx:79`, `apps/app/src/components/secondary-panel/info/info-list.tsx:125` |
| B. `pointer-coarse:` instead of `hover:none` | `opacity-0 group-hover/row:opacity-100 pointer-coarse:opacity-100` | 6 | `apps/app/src/components/sidebar/RailToolsLauncher.tsx:257`, `plugins/inline-vis/app.tsx:621`, `plugins/tasks/views/work/sidebar.tsx` 79, 85, `standalone-plugins/report-bug/app.tsx` 872, 947 |
| C. Both on one line | `[@media(hover:none)]:opacity-100 pointer-coarse:opacity-100` | 2 | `plugins/team-chat/app/ChatSidebar.tsx` 1130, 1145 |
| D. No fallback | `opacity-0 … group-hover/rail:opacity-100`, `visibility: hidden` until `:hover`, or a plugin CSS rule whose touch selector no longer matches | 4 sites | `standalone-plugins/workspace-github/components/workbench.tsx:229`, `standalone-plugins/workspace-github/workbench.css:71`, `standalone-plugins/canvas/project.css:1427`, `standalone-plugins/state-machines/src/styles/graph.css:642` |

Variant A, `apps/app/src/components/secondary-panel/info/info-list.tsx:125`:

```ts
"rotate-90 opacity-0 group-hover/heading:opacity-100 group-focus-visible/heading:opacity-100 [@media(hover:none)]:opacity-100",
```

Variant B, `plugins/inline-vis/app.tsx:621`:

```tsx
<div className="absolute right-2 top-2 opacity-0 transition-opacity duration-(--motion-duration-fast) focus-within:opacity-100 group-hover/inline-vis:opacity-100 pointer-coarse:opacity-100">
```

Variant D, `standalone-plugins/workspace-github/components/workbench.tsx:224`. The "Delete saved view" button is invisible on a phone or tablet:

```tsx
<button
  data-view-delete=""
  type="button"
  aria-label={`Delete saved view ${saved.name}`}
  onClick={() => onDeleteSaved(saved.id)}
  className="absolute right-1 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded bg-sidebar text-subtle-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/rail:opacity-100"
>
```

Variant D, `standalone-plugins/canvas/project.css:1426`. The touch rule still targets `.cnv-project-row-menu > summary`, but `components/project.tsx:3058` now renders the menu as `<button className="cnv-project-row-menu">` inside a `DropdownMenuTrigger`. The rule matches nothing, so the row menu stays at `opacity: 0` on touch:

```css
@media (hover: none), (pointer: coarse) {
  .cnv-project-row-menu > summary,
  .cnv-project-section > header > .cnv-project-icon-button {
    opacity: 1;
  }
```

Variant D, `standalone-plugins/workspace-github/workbench.css:71`. A row's actions (`components/workbench.tsx:1022`) are `visibility: hidden` until `.wgh-row:hover` or `:focus-within` (line 92). The file has no `hover: none` or `pointer: coarse` rule, so on touch they show only after a tap moves focus into the row.

Variant D, `standalone-plugins/state-machines/src/styles/graph.css:642`. `.stm-handle` (the four connection handles of an editable node, `src/ui/graph/Canvas.tsx:1534`) is `opacity: 0` until `.stm-node:hover` or `:focus-within`, with no touch rule.

### Where this family stops

| Site | Owner |
| --- | --- |
| `apps/app/src/components/ui/tab-pill.tsx` 23, 143, 148 | [closeable-tabs](closeable-tabs.md) (the shared closeable tab is built from it). Excluded. |
| `apps/app/src/views/thread-detail/PaneTabStrip.tsx:587` (close button, no fallback on its line) | [closeable-tabs](closeable-tabs.md). |
| `standalone-plugins/report-bug/app.tsx` 872, 947 (screenshot remove buttons) | Counted here and in [scrims](scrims.md); [attachments](attachments.md) replaces the tiles, and the lines go with them. |
| `plugins/tasks/views/detail/attachments.tsx:336` (file name caption on hover) | [attachments](attachments.md). |
| `omnyo-sidebar-hover-actions-row` written as a string (`standalone-plugins/chat-topics/app.tsx:415`, `branch-tree/app.tsx:291`, `chat-groups/app.tsx:407`) | Not counted. It is a `sidebar-hover-actions` class, not this one; see [Touch](../foundations/touch.md#hover-reveal-and-media-queries). |
| The size of a revealed action (`pointer-coarse:size-7` on `report-bug/app.tsx:872`) | [icon-buttons](icon-buttons.md) and [touch-targets](touch-targets.md). |

## Recipe

Before (variant B, `plugins/tasks/views/work/sidebar.tsx:79`):

```ts
"absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 pointer-coarse:opacity-100 data-[state=open]:opacity-100",
```

After:

```ts
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@/components/ui/hover-reveal";

cn(
  "absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 data-[state=open]:opacity-100",
  HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS,
),
```

| Before | After |
| --- | --- |
| `[@media(hover:none)]:opacity-100` | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` |
| `pointer-coarse:opacity-100` | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` |
| Both on one line (`ChatSidebar.tsx`) | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` once |
| `[@media(hover:none)]:pointer-events-auto` next to it (`HomeOrientation.tsx:249`, `QueuedMessagesList.tsx:1245`) | Keep. The class sets only opacity; a reveal that also blocks clicks at rest still needs its own `pointer-events` line. |
| `pointer-coarse:opacity-100!` (`plugins/tasks/views/work/sidebar.tsx:85`, the row's count that gives way to its action on hover) | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`. The class has no `!`, so `group-has-[[data-state=open]]/row:opacity-0` now hides the count while the row menu is open on touch, as it does with a mouse. On touch the count and the action share the row's right edge on purpose: `rowWithActionClass` (`pointer-coarse:pr-8`, line 87) keeps room for both, as the comment at line 83 says. Change it to `[@media(hover:none)]:pr-8` in the same commit so the room follows the same media query as the two reveals. Check the row on Touch. |
| A class with no fallback (`workbench.tsx:229`) | Add `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` through `cn()`. |
| Plugin CSS, stale selector (`canvas/project.css:1427`) | `.cnv-project-row-menu > summary` → `.cnv-project-row-menu` |
| Plugin CSS, no rule (`state-machines/src/styles/graph.css`) | `@media (hover: none) { .stm-handle { opacity: 1; } }` |
| Plugin CSS, `visibility: hidden` with no rule (`workspace-github/workbench.css:71`) | `@media (hover: none) { .wgh-row-actions { visibility: visible; } }` |

`NotificationCenter.tsx:65` is the reverse case: the time fades out on hover so the actions can show, and the class keeps it visible where nothing can hover. The class works the same way there.

`HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` asks whether the device can hover; `pointer-coarse:` asks whether the pointer is coarse. On a phone and a tablet both are true. They differ on a touch screen with a stylus that can hover, and on a fine pointer that cannot hover. Going to the class makes all of them visible where hovering is not possible, which is the case a hidden action has to cover.

Plain plugin CSS has no class. Write `@media (hover: none)`, the media query the class compiles to, in every new or edited rule. A working `@media (pointer: coarse)` rule you are not otherwise editing stays (Leave alone).

### Timing

[`DESIGN.md`](../../../DESIGN.md#implementation-rules) (Rows versus blocks): an action revealed by hovering a row in a list appears at once. An action revealed by hovering one content block (a message's action bar, an image caption) fades over `fast`. Fix the timing on each line you move:

| Reveal | Timing | Example |
| --- | --- | --- |
| A row in a list | No opacity transition | `NotificationCenter.tsx:60` (`ROW_ACTIONS_REVEAL_CLASS`) and `:65` (`ROW_TIME_HIDE_CLASS`) fade a notification row's actions and time with `transition-opacity`: drop it. |
| One content block | `transition-opacity duration-(--motion-duration-fast)` | `MessageActionBar.tsx:130` (`HOVER_REVEAL_CLASS`), `plugins/inline-vis/app.tsx:621`. `plugins/tasks/views/detail/attachments.tsx:336` fades an image caption with `transition-opacity`, whose default duration is already `fast`; it is right. |

### Imports

| Where | Import |
| --- | --- |
| App | `import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@omnyo/shared-ui/hover-reveal";` |
| Bundled plugin (`plugins/*`) | `import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@/components/ui/hover-reveal";` |
| Standalone plugin in this repo (`standalone-plugins/*`, such as `workspace-github` and `report-bug`) | `import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@omnyo/shared-ui/hover-reveal";` |
| Plugin built outside the repo | `npx shadcn add ./vendor/omnyo-ui/hover-reveal.json` |
| Plain CSS | `@media (hover: none) { … opacity: 1 }`; no import |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/thread/timeline/MessageActionBar.tsx:130` (`HOVER_REVEAL_CLASS`) | On a coarse pointer the bar shows no hover actions at all: `usePointerCoarse()` swaps `rowActions` for `NO_MESSAGE_ACTIONS` (line 405) and touch gets its own path. |
| `apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx:1152` | The row actions open from the toggle at line 1245, which is visible where nothing can hover (`mobileActionsExpanded`). |
| `plugins/team-chat/app/ChannelTimeline.tsx:823` | A "Message actions" button (line 813, `[@media(hover:none)]:inline-flex`) opens the same toolbar on touch. |
| `apps/app/src/components/thread/timeline/StickyUserMessage.tsx:394`, `standalone-plugins/workdesk/app.css:504` (`.wd-expand`), `standalone-plugins/chat-topics/app.css:485` (`.ct-section-fold`) | A hint or chevron inside a control that is itself visible. Nothing is lost on touch. |
| `standalone-plugins/glance/components/card.tsx:313` (`pointer-coarse:opacity-60` on an `aria-hidden` arrow) | Decoration, dimmed on touch by choice. |
| `apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx` 78, 207 | Icon cross-fade inside a visible button. |
| `opacity-50`/`opacity-60`/`opacity-70` at rest with `hover:opacity-100` (`ComposerSendMenu.tsx:168`, `NewChatDock.tsx:140`, `plugins/provider-usage/app.tsx:903`, `AppUpdateHost.tsx:303`) | Dimmed, not hidden. |
| `plugins/push-notifications/chat-notices.tsx:408` (`[@media(hover:hover)_and_(pointer:fine)]:opacity-0`), `chat-topics/app.css` 198 and 2869 (hidden inside `@media (pointer: fine)`) | Hidden only where a fine pointer works; visible everywhere else. Same result as the class. |
| Other `[@media(hover:none)]:` utilities (`:hidden`, `:flex`, `:static`, `:inline-flex`, `:pointer-events-auto`) | Layout for no-hover devices. No class; keep. |
| `markdown-typeset.ts:20` (`MARKDOWN_BLOCK_CONTROLS_CLASS`) | Both users (`markdown-preview.tsx:932`, `markdown-mermaid-diagram.tsx:1193`) add `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` beside it. |
| Plugin CSS fallbacks in `@media (pointer: coarse)`: `branch-tree/app.css:209`, `chat-groups/app.css:366`, `chat-topics/app.css` 305, 1106 | They work on phones and tablets. Switch to `(hover: none)` only when you edit the rule. |
| `@media (hover: none), (pointer: coarse)` in `canvas/app.css:462` and `canvas/project.css:1426` | Covers both cases. Fix only the stale selector above. |

## Check your work

Two tests assert the old strings. Update them in the same commit:

| Test | Now asserts | Change to |
| --- | --- | --- |
| `plugins/inline-vis/app.test.tsx` 426–428 | `pointer-coarse:opacity-100` | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` |
| `plugins/team-chat/test/app.test.tsx` 1168–1173 | both strings on Mute and Leave | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` only |

```sh
node scripts/build-queue.mjs --label hover-reveal -- pnpm --filter @omnyo/app exec vitest run src/components/promptbox/banner/QueuedMessagesList.test.tsx src/components/secondary-panel/NewTabActions.test.tsx src/components/secondary-panel/info/info-list.test.tsx src/components/sidebar/RailToolsLauncher.test.tsx src/views/home-orientation/HomeOrientation.test.tsx
node scripts/build-queue.mjs --label hover-reveal -- pnpm --filter omnyo-plugin-inline-vis exec vitest run app.test.tsx
node scripts/build-queue.mjs --label hover-reveal -- pnpm --filter omnyo-plugin-team-chat exec vitest run test/app.test.tsx
node scripts/build-queue.mjs --label hover-reveal -- pnpm --filter omnyo-plugin-tasks exec vitest run views/work/sidebar.test.tsx
node scripts/build-queue.mjs --label hover-reveal -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/app.test.tsx
node scripts/build-queue.mjs --label hover-reveal -- pnpm --filter omnyo-plugin-omnyo--report-bug exec vitest run tests/app.test.tsx
```

`NotificationCenter.tsx` has no test of its own; check its timing in the app. No test covers the Workspace GitHub row actions, the Canvas row menu or the State Machines handles; check them on touch.

The catalog cannot show this: its Tablet and Phone frames change sizes, not `hover` ([Resource list](../components/resource-list.md) says the same). Check in the app:

- **Mouse**: each action is hidden at rest and shows on row hover and on keyboard focus.
- **Touch** (a tablet or phone, or DevTools device mode with touch, which reports `hover: none`): each action is visible without a tap.
- **Light and dark**: no change from this family.
- **Forced colours**: the revealed action keeps a visible outline or text colour; opacity does not change in forced colours.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-written-no-hover-fallback",
      "pattern": "\\[@media\\(hover:none\\)\\]:opacity-100(?![\\w.-])|(?<![\\w-])pointer-coarse:opacity-100(?![\\w.-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/tab-pill.tsx"
      ],
      "note": "The no-hover fallback written by hand, or asked as pointer-coarse. Variants A to C."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "Delete saved view button (229)", "note": "`opacity-0 … group-hover/rail:opacity-100` with no fallback. Add `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`." },
    { "file": "standalone-plugins/canvas/project.css", "symbol": "@media (hover: none), (pointer: coarse) .cnv-project-row-menu > summary (1427)", "note": "Stale selector: the row menu is a button now. Use `.cnv-project-row-menu`." },
    { "file": "standalone-plugins/state-machines/src/styles/graph.css", "symbol": ".stm-handle (642)", "note": "Connection handles hidden until hover, no touch rule. Add `@media (hover: none)`." },
    { "file": "standalone-plugins/workspace-github/workbench.css", "symbol": ".wgh-row-actions (71)", "note": "Row actions (`workbench.tsx:1022`) are `visibility: hidden` until `.wgh-row:hover` or `:focus-within` (92), with no touch rule. Add `@media (hover: none) { .wgh-row-actions { visibility: visible; } }`." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**15 matching lines in 10 files** (app 8 · plugins 5 · standalone plugins 2), plus 4 listed by hand.

### `hand-written-no-hover-fallback` — 15 lines in 10 files

The no-hover fallback written by hand, or asked as pointer-coarse. Variants A to C.

| File | Lines |
| --- | --- |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 55 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 1045, 1245, 1386 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 125 |
| [apps/app/src/components/secondary-panel/NewTabActions.tsx](../../../apps/app/src/components/secondary-panel/NewTabActions.tsx) | 79 |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | 257 |
| [apps/app/src/views/home-orientation/HomeOrientation.tsx](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) | 249 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 621 |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | 80, 86 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1130, 1145 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 872, 947 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `Delete saved view button (229)` | `opacity-0 … group-hover/rail:opacity-100` with no fallback. Add `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`. |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | `@media (hover: none), (pointer: coarse) .cnv-project-row-menu > summary (1427)` | Stale selector: the row menu is a button now. Use `.cnv-project-row-menu`. |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | `.stm-handle (642)` | Connection handles hidden until hover, no touch rule. Add `@media (hover: none)`. |
| [standalone-plugins/workspace-github/workbench.css](../../../standalone-plugins/workspace-github/workbench.css) | `.wgh-row-actions (71)` | Row actions (`workbench.tsx:1022`) are `visibility: hidden` until `.wgh-row:hover` or `:focus-within` (92), with no touch rule. Add `@media (hover: none) { .wgh-row-actions { visibility: visible; } }`. |

<!-- inventory:end -->

## Open questions

- **Owner:** `.stm-handle` (the connection handles of an editable node, `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx:1534`) is 10 px. Showing it on touch makes it visible, not easy to hit. Should an editable node on touch get larger handles, or another way to connect states? **Until decided:** add the `@media (hover: none) { .stm-handle { opacity: 1; } }` rule from the recipe and leave the size as it is.

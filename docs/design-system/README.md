# Omnyo design system

This folder is the full reference for Omnyo's design system: every token, every
shared component, every pattern, the app-only parts and the plan for moving
the rest of the UI onto them. It is written so that you can migrate a screen
with these pages alone, without reading the component source first.

- **Building something new?** Go down [the decision list](#before-you-build),
  then open the page for what you need from [the index](#index).
- **Migrating old code?** Start at [Migration](migration/README.md). It lists
  every family of hand-written UI, the component or token that replaces it, a
  recipe and every place left, by file and line.

[`DESIGN.md`](../../DESIGN.md) keeps the short rules: the motion system, the
"which component" table, status marks and navigation. These pages go into the
detail behind them. When the two disagree, the code is right; fix the page.

## Design playground

Run `pnpm design:play` from the repository root and open
[the playground](http://127.0.0.1:61019/). This starts a loopback-only Vite
server that bundles the UI for local and managed previews. Saving a source
change queues a rebuild. The editor reloads automatically when it succeeds.
The selected design and device stay in the URL. Sample conversations reset.

**Live** means the page matches the latest successful build. **Updating**
keeps the previous preview available while the build waits or runs.
**Build failed** leaves that preview open until the next successful edit.
**Disconnected** means the connection dropped. A **Static build** is a
snapshot without automatic updates.

- **Current app** starts loading alongside the editor by default. The initial HTML displays the
  conversation from `.ladle/playground/sample-messages.ts` while the controls load.
  It mounts the app's route tree, styles,
  sidebar plugins, timeline and composer against local sample data. Select
  a chat, change device size or open Settings to inspect the UI. The
  preview follows this checkout, including uncommitted changes saved to disk.
  It never updates Git or connects to a coordinator. Actions that need a
  real server and native desktop integrations are unavailable.
- **[Prototype](http://127.0.0.1:61019/?composer=inbox&case=pilot)** runs
  the same app routes and local shell as Current app. The experimental
  chat list, new conversation menu, progress summaries and compact reply
  field are enabled here. Choose a **Workspace state** under **Glass**.
  See the [chat workspace guide](chat-workspace.md) for all 170 interaction cases, including [file approval](http://127.0.0.1:61019/?composer=inbox&case=file) and [unconfirmed delivery](http://127.0.0.1:61019/?composer=inbox&case=uncertain).
- **Studies** opens isolated examples for tuning glass, motion, typography,
  queue and notification components. Saved component links keep their original
  settings. These studies also run in **Start here → Playground** in the
  [component catalog](../../apps/app/.ladle/catalog/README.md).

For changes to the current app, edit production components. Keep sample
responses in the shared story fixtures. Use a prototype only for deliberate
design variations.

1. Studies opens with the Onyx glass composer over a transit map.
   Scroll the chat to see the colours change beneath the composer or select
   **Latest** to reach the last message. Adjust composer blur, opacity and
   reflection, header blur, and the opacity and blur of menus and toasts.
   Switch off **Edge refraction** to compare plain blur on supported browsers.
   Switch off **Glass finish** to try matte. **Original** shows the defaults
   while keeping edits. **Reset all** clears them.
2. In **Glass**, try **Stack** for three sample notifications. Select
   **Error** to retry or **Success** to undo a sample action. Set the preview
   duration to 0 to keep a toast open. Try **Needs you** to preview a question
   alongside a timed notification. The sample waits for your answer and does
   not affect any chat. **Clear** dismisses the samples.
3. Switch apps in the desktop icon strip, open the app picker from the title,
   search chats, right-click a row, expand **Glance** or hover over the branch.
   Adjust **Panel open** and **Panel close** under **Motion**, then toggle **Glance** to try both speeds.
   Destinations filter local sample chats. **Replay menu** opens the project
   dropdown. Choose **Phone** to try its sheet and captioned navigation.
4. In **Glass → Composer**, choose **Empty**, **Idle**, **Working**, **Queue**
   or **Recovery** to try the compact layout. Select **Original** to compare
   the same sample with the two-row editor. **Default** returns to the sample
   chat. The messages, activity and recovery actions are local examples.
5. In **Glass → Scenarios**, try **Queue + ask** for an optional question
   over 18 queued messages. Open **Needs you**, close it with Escape, then
   return to your draft. Select the queue count to expand or collapse the list.
   **Next send** sets how many messages from the top go together. Drag a row
   to reorder it. The count stays in view while the messages scroll.
   **Busy sidebar** has 48 top-level chats and 72 subchats in 16 projects.
   Expand the layers button to browse the largest group. Select **Long chat**
   for 28 messages, **Long draft** for a checklist and file path, or **Long
   labels** for the header, project menu, model and branch. **All at once**
   combines them. Try **Long alerts** with any scenario. The desktop footer
   uses sample usage and machine status. **Show activity** is under Settings
   on desktop and Profile on the phone.
   **Live status** shows Glance during a route check. **Archive** and **Long
   recap** show the completed run. Open Glance to inspect the full result
   and checks. Compare **Original** before trying **Not ready** or **Archive**.
   The archive actions affect only the selected sample chat.
   **Recap + long draft** opens Glance above a full editor. Select **1280 × 720**
   to check any scenario at a fixed laptop size, scaled to fit the playground.
6. **Copy link** captures the device, composer and toast examples, and edits. Reopen it on a machine
   serving the same playground. **Changes** shows the affected tokens.
   **Copy for agent** copies their names and before/after values. Paste that
   list into a chat to request source edits.

The preview changes only the sample. It cannot change a saved theme, send a
chat, write source or publish a release. It renders browser menus. macOS
controls native menu layout and timing.

### Inbox flows

Open [Inbox flows](http://127.0.0.1:61019/?composer=inbox) or choose **Prototype** and set
**Glass → Workspace state** to **Inbox · Sentry question**. The conversation and sidebar share local sample
data. Reload the page to start over. Nothing is sent to a bot or saved to a
real chat.

- **Reply in place.** Answer the Sentry question or type a reply. The same
  conversation stays open while its row moves from Needs you to Bots. For a
  normal chat, try Retry failed uploads. Its row moves to Working.
- **Follow a run.** Replies and retries finish after eight seconds. Before
  then, try **Ask again**, **Wait**, **Fail** or **Finish**. A new question
  or failure moves the same row back to Needs you. Resume a wait or retry a
  failure. Bots keeps the full run list across projects.
- **Read a result.** Open another conversation before a run finishes. Its
  result gets a green dot. Opening the row clears it. Mark a result unread
  or move it to Shelf. Working, Waiting and Shelf start collapsed.
- **Browse Chats.** Ordinary conversations appear newest activity first with
  their times visible. Reading, shelving and restoring preserve that order.
  Switch projects or search to narrow the list. Use **Archived** in Chats or
  Bots to find and restore archived items.

## Change a shared default

Use the [shared modules](modules.md#shared-defaults) for app screens and plugin components.
Change a value at its source, run `pnpm design:sync` at the repository root and check the affected examples.
The command updates theme durations, plugin registry items and the mobile theme.

| Change | Edit in [shared UI](../../packages/shared-ui/src/components/ui) |
| --- | --- |
| Open and close speed, hover delays | `design-tokens.ts` defines `MOTION_DURATION_MS` and `HOVER_DELAY_MS`. `motion.ts` applies them to each interaction. |
| Placement and margins | `FLOATING_PLACEMENT` controls anchor and edge distances. `SPACE` sets named gaps, insets and top margins for `Stack` and `Inline`. |
| Popovers, sheets and dialogs | `surface-styles.ts` controls panel layout. `menu-styles.ts` controls menu widths, rows and separators. |
| Buttons, toggles, fields | `control-styles.ts` uses the sizes in `coarse-pointer-sizing.ts` and shared focus and motion styles. |
| Onyx palette anchors, glass defaults, layout defaults | `design-tokens.ts` defines `ONYX_PALETTE`, `GLASS_DEFAULTS` and `LAYOUT_DEFAULTS`; `pnpm design:sync` writes them into [theme.css](../../apps/app/src/components/ui/theme.css). |
| Type, remaining Onyx tokens and easing | Edit [theme.css](../../apps/app/src/components/ui/theme.css). Use semantic roles in components. |

## Scope

| Area | Covered | How it uses the system |
| --- | --- | --- |
| `apps/app` (desktop and web app) | Yes | Imports `@omnyo/shared-ui/<module>`. App-only parts are in [App parts](app-parts.md). |
| `apps/desktop` | Yes | [Document styles](../../apps/desktop/src/desktop-document-theme.ts) use system colours before the renderer is ready. Find follows the palette of its own window through [the desktop contract](../../packages/desktop-contract/src/info.ts). |
| `packages/shared-ui` | Yes | The components and tokens themselves. |
| `packages/thread-view` and other packages that render in the app | Yes | Same imports as the app. |
| `plugins/*` (bundled) | Yes | Forkable plugins use `@/components/ui/<module>`. For other plugins check the [package table](migration/README.md#packages). Some map `@/` to their own source and use `@omnyo/shared-ui/<module>`. |
| `standalone-plugins/*` | Yes | Import `@omnyo/shared-ui/<module>` through a `workspace:*` dependency, like the app. `inline-ui` and `local-voice` do not have it yet; see [Migration](migration/README.md#when-a-package-cannot-import-shared-ui-yet). (`linear-bot` and `slack-bot` draw no UI.) |
| Plugins built outside this repository | Yes | Copy components with `npx shadcn add ./vendor/omnyo-ui/<module>.json`; the items come from `packages/plugin-registry/r/`. |
| `apps/mobile` (React Native) | Tokens only | Cannot use shared-ui. Its tokens in `apps/mobile/global.css` should match; see [Mobile tokens](foundations/mobile-tokens.md). A family that changes `theme.css` also changes `apps/mobile`; see [During the web migration](foundations/mobile-tokens.md#during-the-web-migration). |
| `apps/landing`, `apps/web` marketing pages, email | No | Separate brand surfaces. Email is in `DESIGN.md`. |

## Where things live

| What | Where |
| --- | --- |
| Components | [`packages/shared-ui/src/components/ui`](../../packages/shared-ui/src/components/ui), plus `hooks/` and `lib/` beside it |
| Tokens | [`apps/app/src/components/ui/theme.css`](../../apps/app/src/components/ui/theme.css): every colour, type size, radius, shadow, row metric and palette, light and dark |
| Class tokens | `focus-ring`, `coarse-pointer-sizing`, `chrome-style-tokens`, `menu-styles`, `sidebar-row-classes`, `activity-row-styles`, `hover-reveal`, `motion` in shared-ui; see [Foundations](#foundations-beyond-the-catalog) |
| Catalog | `pnpm --filter @omnyo/app storybook`, start at **Start here**. Index: [`apps/app/.ladle/catalog/manifest.ts`](../../apps/app/.ladle/catalog/manifest.ts) |
| Catalog examples | [`apps/app/.ladle/catalog/examples`](../../apps/app/.ladle/catalog/examples): the code each page runs and prints |
| Plugin registry | [`packages/plugin-registry/r`](../../packages/plugin-registry/r): one JSON item per module a plugin can install |
| Guards | `catalog-manifest.test.ts`, `design-tokens.test.ts`, the `omnyo/forkable-plugin-imports` lint rule and [`scripts/design-system-inventory.mjs`](../../scripts/design-system-inventory.mjs) |

## Changing the shell

Start in [Color](foundations/color.md#onyx). Set the value on the role in `theme.css` and use that role in the component. Use the existing shared components for focus, motion, sizing and interaction. Check the **Foundations → Color** gallery in light, default dark and a saved palette.

- Regenerate native values with `pnpm --filter @omnyo/mobile theme:generate` and copied components with `pnpm --filter @omnyo/plugin-registry generate` through the build queue.
- Run `pnpm test -- scripts/design-colors.test.mjs scripts/design-system-inventory.test.mjs apps/app/src/components/ui/theme.test.ts`. Run `node scripts/design-system-inventory.mjs --check` to check token documentation and component coverage.
- [The colour check](../../scripts/design-colors.mjs) flags literal paint, palette utilities, stale allowances and standalone desktop documents missing their theme. Each exception names the file, value and occurrence count. Reserve these for colours with an independent meaning, such as a logo, chart data, a media scrim or a platform bootstrap value. Verify generated and dynamically computed colours at the consumer.

## Before you build

Stop at the first yes. This is the list from `DESIGN.md`, with links.

1. **Does a pattern already do it?** Copy the closest of the
   [patterns](#patterns): list panel, chat toolbar, attachments, review panel.
2. **Does a shared component do it?** Find it in [the index](#index) by what you
   are trying to do.
3. **Is it only missing a size, state or variant?** Add it to the shared
   component, its catalog page and its page here. `className` places a
   component and fits it into its frame. Colour, type size, height and states
   belong to the component.
4. **Do two places need it?** Add a component to `packages/shared-ui`, give it a
   catalog page ([how](#catalog-pages)) and a page here.
5. **Otherwise** keep it next to its one caller, built from shared components
   and the tokens in [Foundations](#foundations-beyond-the-catalog).

## Catalog pages

Every new shared component, and every part a family's Build first adds, gets a
catalog page in the same commit. The
[catalog README](../../apps/app/.ladle/catalog/README.md) has the full guide.
These are the rules a reviewer checks:

- Register it in `CATALOG` in
  [`apps/app/.ladle/catalog/manifest.ts`](../../apps/app/.ladle/catalog/manifest.ts),
  or give a reason in `CATALOG_EXCLUSIONS`.
  [`catalog-manifest.test.ts`](../../apps/app/src/components/ui/catalog-manifest.test.ts)
  fails when it has neither, or when an entry names a story that does not
  exist.
- The page is the `Overview` export of
  `apps/app/src/components/ui/<module>.stories.tsx`, named after the main
  module. A pattern uses `apps/app/.ladle/catalog/<id>.stories.tsx`; a
  foundation uses an export in `theme.stories.tsx`.
- The copyable example is `apps/app/.ladle/catalog/examples/<id>.tsx`. The
  page imports it twice: once to run and once as `?raw` to print, so the
  printed code is the code that ran. It has one exported component and about
  60 lines at most (130 for a pattern). It imports only `@omnyo/shared-ui` and
  `react`, with no fixtures, catalog helpers or type casts.
- Parts go in this order, leaving out empty ones: `Guide`, `Example`,
  Variants, States, Sizes, Long content, Keyboard. Model a control on
  `button.stories.tsx` and an overlay on `popover.stories.tsx`.
- Show light and dark with `Stage`. Hold hover, pressed or focus with `Force`
  (give it a `target` selector when the control sits deeper than its direct
  child); never restyle a specimen to fake a state. Show anything that opens
  in a portal with `Frames`, and wrap the story it loads in `FrameBody`.
- Use believable content: file names, branches, chats, machines. Nothing on a
  page calls a server.
- Restart the catalog after adding a story file or a new export.

## Rules for every component

- **Tokens, never raw values.** A colour, type size, radius, shadow, border,
  focus ring, duration or layer that has a token uses it. Each foundation page
  has a "raw value → token" table for old code.
- **`className` places, it does not restyle.** Margins, grid placement, width,
  and dropping a border the frame already draws are fine. Colour, type size,
  height, radius and state styles are not; add a variant instead.
- **Fine and coarse pointers.** Every control has a mouse size and a touch size.
  Use the component's sizes; never set a height by hand. See [Touch](foundations/touch.md).
- **Keyboard focus is always visible.** Use the focus ring classes in
  [Focus](foundations/focus.md); a hand-made ring after `outline-none` also
  needs `focus-visible:outline-solid`.
- **Forced colours and both themes.** Every page here says what changes in dark
  mode and in Windows high contrast. Check both before you merge.
- **Motion follows `DESIGN.md`.** Durations and easings come from
  [Motion](foundations/motion.md); nothing animates where `DESIGN.md` says so.
- **Status has one mark per meaning.** See [Status tones](foundations/status-tones.md).

## Index

Every page the catalog has, grouped as the catalog groups them.

<!-- catalog-index:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the catalog manifest._

### Foundations

| Page | Use it to | Modules |
| --- | --- | --- |
| [Color](foundations/color.md) | Pick a surface, text or status color. |  |
| [Type](foundations/type.md) | Pick a text size and emphasis. |  |
| [Size and shape](foundations/size-and-shape.md) | Pick a control height, hit area, icon size, spacing or corner radius. |  |
| [Elevation](foundations/elevation.md) | Pick a shadow, a raised edge or a layer. |  |
| [States](foundations/states.md) | Show hover, press, focus, selection and errors the same way everywhere. |  |
| [Motion](foundations/motion.md) | Pick a duration and a curve. |  |

### Actions

| Page | Use it to | Modules |
| --- | --- | --- |
| [Button](components/button.md) | Let someone do something. | `button` |
| [Copy button](components/copy-button.md) | Copy text and confirm it in place. | `copy-button` |

### Fields

| Page | Use it to | Modules |
| --- | --- | --- |
| [Text field](components/text-field.md) | Take one line of text. | `input`, `label` |
| [Text area](components/textarea.md) | Take several lines of text. | `textarea` |
| [Search field](components/search-field.md) | Filter or search what is next to it. | `search-field` |
| [Checkbox](components/checkbox.md) | Turn on any number of options, applied on save. | `checkbox` |
| [Radio group](components/radio-group.md) | Choose one option when each needs an explanation. | `radio-group` |
| [Switch](components/switch.md) | Turn one setting on or off, applied at once. | `switch` |
| [Slider](components/slider.md) | Set a value by feel, in a range. | `slider` |
| [File drop zone](components/file-drop-zone.md) | Take one or more files, dropped or chosen. | `file-drop-zone` |
| [Inline rename](components/inline-rename.md) | Rename something where its name is shown. | `inline-rename`, `inline-rename-editor` |

### Pickers

| Page | Use it to | Modules |
| --- | --- | --- |
| [Select](components/select.md) | Choose one of a known list in a form. | `select` |
| [Segmented control](components/segmented-control.md) | Switch between two to five views or modes. | `segmented-control` |
| [Toggle group](components/toggle-group.md) | Turn related options on or off, side by side. | `toggle-group`, `toggle` |
| [Command list](components/command.md) | Search a long list and choose with the keyboard. | `command`, `option-display` |

### Rows and lists

| Page | Use it to | Modules |
| --- | --- | --- |
| [List row](components/list-row.md) | Pick the item that the rest of a panel shows. | `list-row` |
| [Status row](components/status-row.md) | Show a thing, its state, details and actions on one line. | `status-row`, `status-dot`, `meta-chip` |
| [Resource list](components/resource-list.md) | Browse, search and filter a collection on a full page. | `resource-list`, `resource-pagination`, `row-actions` |
| [Badge](components/badge.md) | Label something with a word. | `badge` |

### Navigation

| Page | Use it to | Modules |
| --- | --- | --- |
| [Navigation strip](components/navigation-strip.md) | Switch between an app's top-level places, with badges. | `nav-strip`, `navigation-icons` |
| [Tabs](components/tabs.md) | Switch between sections of one page. | `tabs` |
| [Steps](components/step-indicator.md) | Show progress through a flow and move between its steps. | `step-indicator`, `step-transition` |

### Panels

| Page | Use it to | Modules |
| --- | --- | --- |
| [Card](components/card.md) | Group related content on a raised, sunken or clickable surface. | `card`, `layout` |
| [Section](components/section-header.md) | Title a group, count it and let it fold. | `section-header`, `collapsible` |
| [Composer stack](components/prompt-stack-disclosure.md) | Fold a list that sits on top of the composer. | `prompt-stack-disclosure` |

### Dialogs and sheets

| Page | Use it to | Modules |
| --- | --- | --- |
| [Dialog](components/dialog.md) | Ask for input or a decision before anything else. A sheet on phones. | `dialog`, `responsive-overlay` |
| [Confirmation](components/confirm-delete-dialog.md) | Confirm an action that cannot be undone. | `confirm-delete-dialog` |
| [Rename dialog](components/rename-dialog.md) | Rename something that has no name on screen to edit. | `rename-dialog` |

### Menus and popovers

| Page | Use it to | Modules |
| --- | --- | --- |
| [Dropdown menu](components/dropdown-menu.md) | Offer actions or options from a button. | `dropdown-menu`, `action-menu-items` |
| [Context menu](components/context-menu.md) | Offer the same actions on right-click or long press. | `context-menu`, `responsive-context-menu`, `compact-long-press-menu`, `native-context-menu` |
| [Popover](components/popover.md) | Show controls or details next to what opened them. | `popover`, `hover-card` |
| [Tooltip](components/tooltip.md) | Name an icon-only control. | `tooltip` |
| [Keyboard hint](components/kbd.md) | Show the shortcut for an action. | `kbd` |

### Notices

| Page | Use it to | Modules |
| --- | --- | --- |
| [Notice](components/notice.md) | Tell someone about a problem or result, next to what it affects. | `notice` |

### Loading, empty and error

| Page | Use it to | Modules |
| --- | --- | --- |
| [Loading](components/skeleton.md) | Hold the place of content that is still loading. | `skeleton`, `delayed-loading` |
| [Progress](components/progress.md) | Show how far along a task is. | `progress` |
| [Empty state](components/empty-state.md) | Say why there is nothing here and what to do next. | `empty-state` |
| [Load error](components/load-error.md) | Say that content could not load, and offer to retry. | `load-error` |
| [Success check](components/success-check.md) | Confirm that a longer task finished. | `success-check` |

### Media

| Page | Use it to | Modules |
| --- | --- | --- |
| [Icon](components/icon.md) | Draw a glyph at the interface weight. | `icon` |
| [Avatar](components/avatar.md) | Show a person or a plugin. | `avatar`, `plugin-icon` |
| [Attachment chip](components/attachment-chip.md) | Show one file and how its upload is going. | `attachment-chip` |

### Agent questions and progress

| Page | Use it to | Modules |
| --- | --- | --- |
| [Question form](components/question-form.md) | Let someone answer an agent. | `question-form` |
| [Workflow progress](components/workflow-progress.md) | Show the phases of a running workflow. | `workflow-progress` |

### Patterns

| Page | Use it to | Modules |
| --- | --- | --- |
| [List panel](patterns/list-panel.md) | Search a list in a panel, with its loading, empty and error states. |  |
| [Chat toolbar](patterns/chat-toolbar.md) | Put choices and the send action under a text area, like the composer. |  |
| [Attachments](patterns/attachments.md) | Show files being added, uploaded, retried and removed. |  |
| [Compact review panel](patterns/review-panel.md) | Review changes one by one in a narrow side panel. |  |

<!-- catalog-index:end -->

### Foundations beyond the catalog

| Page | Covers |
| --- | --- |
| [Layers](foundations/layers.md) | z-index and overlay order, `APP_OVERLAY_LAYER` |
| [Focus](foundations/focus.md) | Focus ring classes and when each applies |
| [Touch](foundations/touch.md) | Coarse-pointer sizing and touch targets |
| [Status tones](foundations/status-tones.md) | `StatusTone`, the marks and their fills |
| [Mobile tokens](foundations/mobile-tokens.md) | How `apps/mobile` mirrors the tokens |

### Everything else

| Page | Covers |
| --- | --- |
| [Modules](modules.md) | Every shared-ui module that has no catalog page: unused stock, superseded parts, behaviour, hooks and class tokens, and what to use instead. Also the [Plugin SDK host components](modules.md#plugin-sdk-host-components) a plugin draws instead of a copy |
| [App parts](app-parts.md) | UI parts that live only in the app, and which ones should move into shared-ui |
| [Migration](migration/README.md) | How to move old code onto the system, family by family |

## Open questions

Most pages end with **Open questions**: places where the code, the catalog and
`DESIGN.md` disagree, or where a migration needs a product decision. Settle a
page's questions before migrating the family that depends on it, then delete
them from the page. Generated from the pages:

<!-- open-questions:start -->
360 questions on 120 pages.

| Page | Open questions |
| --- | --- |
| [App parts](app-parts.md#open-questions) (`app-parts.md`) | 7 |
| [Dropdown menu](components/dropdown-menu.md#open-questions) (`components/dropdown-menu.md`) | 7 |
| [Size and shape](foundations/size-and-shape.md#open-questions) (`foundations/size-and-shape.md`) | 7 |
| [Dialog](components/dialog.md#open-questions) (`components/dialog.md`) | 6 |
| [Workflow progress](components/workflow-progress.md#open-questions) (`components/workflow-progress.md`) | 6 |
| [States](foundations/states.md#open-questions) (`foundations/states.md`) | 6 |
| [App parts to share](migration/app-parts-to-share.md#open-questions) (`migration/app-parts-to-share.md`) | 6 |
| [Buttons](migration/buttons.md#open-questions) (`migration/buttons.md`) | 6 |
| [Count badges](migration/count-badges.md#open-questions) (`migration/count-badges.md`) | 6 |
| [Icon buttons](migration/icon-buttons.md#open-questions) (`migration/icon-buttons.md`) | 6 |
| [Status marks](migration/status-marks.md#open-questions) (`migration/status-marks.md`) | 6 |
| [Surface fills](migration/surface-fills.md#open-questions) (`migration/surface-fills.md`) | 6 |
| [Modules without a catalog page](modules.md#open-questions) (`modules.md`) | 6 |
| [Button](components/button.md#open-questions) (`components/button.md`) | 5 |
| [Resource list](components/resource-list.md#open-questions) (`components/resource-list.md`) | 5 |
| [Type](foundations/type.md#open-questions) (`foundations/type.md`) | 5 |
| [List rows](migration/list-rows.md#open-questions) (`migration/list-rows.md`) | 5 |
| [Raw colours](migration/raw-colors.md#open-questions) (`migration/raw-colors.md`) | 5 |
| [Chat toolbar](patterns/chat-toolbar.md#open-questions) (`patterns/chat-toolbar.md`) | 5 |
| [Context menu](components/context-menu.md#open-questions) (`components/context-menu.md`) | 4 |
| [Copy button](components/copy-button.md#open-questions) (`components/copy-button.md`) | 4 |
| [File drop zone](components/file-drop-zone.md#open-questions) (`components/file-drop-zone.md`) | 4 |
| [Inline rename](components/inline-rename.md#open-questions) (`components/inline-rename.md`) | 4 |
| [Composer stack](components/prompt-stack-disclosure.md#open-questions) (`components/prompt-stack-disclosure.md`) | 4 |
| [Color](foundations/color.md#open-questions) (`foundations/color.md`) | 4 |
| [Focus](foundations/focus.md#open-questions) (`foundations/focus.md`) | 4 |
| [Touch](foundations/touch.md#open-questions) (`foundations/touch.md`) | 4 |
| [Attachments](migration/attachments.md#open-questions) (`migration/attachments.md`) | 4 |
| [Cards](migration/cards.md#open-questions) (`migration/cards.md`) | 4 |
| [Closeable tabs](migration/closeable-tabs.md#open-questions) (`migration/closeable-tabs.md`) | 4 |
| [Data tables](migration/data-tables.md#open-questions) (`migration/data-tables.md`) | 4 |
| [Key and value rows](migration/key-value-rows.md#open-questions) (`migration/key-value-rows.md`) | 4 |
| [Layers](migration/layers.md#open-questions) (`migration/layers.md`) | 4 |
| [Notices](migration/notices.md#open-questions) (`migration/notices.md`) | 4 |
| [Segmented controls](migration/segmented-controls.md#open-questions) (`migration/segmented-controls.md`) | 4 |
| [Attachments](patterns/attachments.md#open-questions) (`patterns/attachments.md`) | 4 |
| [Compact review panel](patterns/review-panel.md#open-questions) (`patterns/review-panel.md`) | 4 |
| [Avatar](components/avatar.md#open-questions) (`components/avatar.md`) | 3 |
| [Badge](components/badge.md#open-questions) (`components/badge.md`) | 3 |
| [Card](components/card.md#open-questions) (`components/card.md`) | 3 |
| [Command list](components/command.md#open-questions) (`components/command.md`) | 3 |
| [Keyboard hint](components/kbd.md#open-questions) (`components/kbd.md`) | 3 |
| [Question form](components/question-form.md#open-questions) (`components/question-form.md`) | 3 |
| [Radio group](components/radio-group.md#open-questions) (`components/radio-group.md`) | 3 |
| [Segmented control](components/segmented-control.md#open-questions) (`components/segmented-control.md`) | 3 |
| [Status row](components/status-row.md#open-questions) (`components/status-row.md`) | 3 |
| [Steps](components/step-indicator.md#open-questions) (`components/step-indicator.md`) | 3 |
| [Text field](components/text-field.md#open-questions) (`components/text-field.md`) | 3 |
| [Elevation](foundations/elevation.md#open-questions) (`foundations/elevation.md`) | 3 |
| [Mobile tokens](foundations/mobile-tokens.md#open-questions) (`foundations/mobile-tokens.md`) | 3 |
| [Motion](foundations/motion.md#open-questions) (`foundations/motion.md`) | 3 |
| [Status tones](foundations/status-tones.md#open-questions) (`foundations/status-tones.md`) | 3 |
| [Avatars](migration/avatars.md#open-questions) (`migration/avatars.md`) | 3 |
| [Control heights](migration/control-heights.md#open-questions) (`migration/control-heights.md`) | 3 |
| [Copy buttons](migration/copy-buttons.md#open-questions) (`migration/copy-buttons.md`) | 3 |
| [Dialogs](migration/dialogs.md#open-questions) (`migration/dialogs.md`) | 3 |
| [Label chips](migration/label-chips.md#open-questions) (`migration/label-chips.md`) | 3 |
| [Link buttons](migration/link-buttons.md#open-questions) (`migration/link-buttons.md`) | 3 |
| [Option cards](migration/option-cards.md#open-questions) (`migration/option-cards.md`) | 3 |
| [Progress bars](migration/progress-bars.md#open-questions) (`migration/progress-bars.md`) | 3 |
| [Scrims](migration/scrims.md#open-questions) (`migration/scrims.md`) | 3 |
| [Spacing literals](migration/spacing-literals.md#open-questions) (`migration/spacing-literals.md`) | 3 |
| [Window chrome insets](migration/window-chrome-insets.md#open-questions) (`migration/window-chrome-insets.md`) | 3 |
| [List panel](patterns/list-panel.md#open-questions) (`patterns/list-panel.md`) | 3 |
| [Checkbox](components/checkbox.md#open-questions) (`components/checkbox.md`) | 2 |
| [Confirmation](components/confirm-delete-dialog.md#open-questions) (`components/confirm-delete-dialog.md`) | 2 |
| [Empty state](components/empty-state.md#open-questions) (`components/empty-state.md`) | 2 |
| [Icon](components/icon.md#open-questions) (`components/icon.md`) | 2 |
| [List row](components/list-row.md#open-questions) (`components/list-row.md`) | 2 |
| [Load error](components/load-error.md#open-questions) (`components/load-error.md`) | 2 |
| [Navigation strip](components/navigation-strip.md#open-questions) (`components/navigation-strip.md`) | 2 |
| [Notice](components/notice.md#open-questions) (`components/notice.md`) | 2 |
| [Progress](components/progress.md#open-questions) (`components/progress.md`) | 2 |
| [Rename dialog](components/rename-dialog.md#open-questions) (`components/rename-dialog.md`) | 2 |
| [Search field](components/search-field.md#open-questions) (`components/search-field.md`) | 2 |
| [Section](components/section-header.md#open-questions) (`components/section-header.md`) | 2 |
| [Slider](components/slider.md#open-questions) (`components/slider.md`) | 2 |
| [Switch](components/switch.md#open-questions) (`components/switch.md`) | 2 |
| [Text area](components/textarea.md#open-questions) (`components/textarea.md`) | 2 |
| [Toggle group](components/toggle-group.md#open-questions) (`components/toggle-group.md`) | 2 |
| [Layers](foundations/layers.md#open-questions) (`foundations/layers.md`) | 2 |
| [Code blocks](migration/code-blocks.md#open-questions) (`migration/code-blocks.md`) | 2 |
| [Composer stack](migration/composer-stack.md#open-questions) (`migration/composer-stack.md`) | 2 |
| [Disabled opacity](migration/disabled-opacity.md#open-questions) (`migration/disabled-opacity.md`) | 2 |
| [Dividers](migration/dividers.md#open-questions) (`migration/dividers.md`) | 2 |
| [Icon tiles](migration/icon-tiles.md#open-questions) (`migration/icon-tiles.md`) | 2 |
| [Icons](migration/icons.md#open-questions) (`migration/icons.md`) | 2 |
| [Keycaps](migration/keycaps.md#open-questions) (`migration/keycaps.md`) | 2 |
| [Menus and popovers](migration/menus-and-popovers.md#open-questions) (`migration/menus-and-popovers.md`) | 2 |
| [Plugin CSS tokens](migration/plugin-css-tokens.md#open-questions) (`migration/plugin-css-tokens.md`) | 2 |
| [Plugin-local primitives](migration/plugin-local-primitives.md#open-questions) (`migration/plugin-local-primitives.md`) | 2 |
| [Radii](migration/radii.md#open-questions) (`migration/radii.md`) | 2 |
| [Search fields](migration/search-fields.md#open-questions) (`migration/search-fields.md`) | 2 |
| [Selects](migration/selects.md#open-questions) (`migration/selects.md`) | 2 |
| [Settings sections](migration/settings-sections.md#open-questions) (`migration/settings-sections.md`) | 2 |
| [Shadows](migration/shadows.md#open-questions) (`migration/shadows.md`) | 2 |
| [Status fills](migration/status-fills.md#open-questions) (`migration/status-fills.md`) | 2 |
| [Step indicators](migration/step-indicators.md#open-questions) (`migration/step-indicators.md`) | 2 |
| [Tabs](migration/tabs.md#open-questions) (`migration/tabs.md`) | 2 |
| [Text fields](migration/text-fields.md#open-questions) (`migration/text-fields.md`) | 2 |
| [Text sizes](migration/text-sizes.md#open-questions) (`migration/text-sizes.md`) | 2 |
| [Toasts](migration/toasts.md#open-questions) (`migration/toasts.md`) | 2 |
| [Touch targets](migration/touch-targets.md#open-questions) (`migration/touch-targets.md`) | 2 |
| [Unused tokens](migration/unused-tokens.md#open-questions) (`migration/unused-tokens.md`) | 2 |
| [Attachment chip](components/attachment-chip.md#open-questions) (`components/attachment-chip.md`) | 1 |
| [Popover](components/popover.md#open-questions) (`components/popover.md`) | 1 |
| [Select](components/select.md#open-questions) (`components/select.md`) | 1 |
| [Loading](components/skeleton.md#open-questions) (`components/skeleton.md`) | 1 |
| [Tabs](components/tabs.md#open-questions) (`components/tabs.md`) | 1 |
| [Borders](migration/borders.md#open-questions) (`migration/borders.md`) | 1 |
| [Empty and loading states](migration/empty-loading-states.md#open-questions) (`migration/empty-loading-states.md`) | 1 |
| [Focus rings](migration/focus-rings.md#open-questions) (`migration/focus-rings.md`) | 1 |
| [Hover reveal](migration/hover-reveal.md#open-questions) (`migration/hover-reveal.md`) | 1 |
| [Inline renames](migration/inline-renames.md#open-questions) (`migration/inline-renames.md`) | 1 |
| [Materials](migration/materials.md#open-questions) (`migration/materials.md`) | 1 |
| [Other native inputs](migration/other-native-inputs.md#open-questions) (`migration/other-native-inputs.md`) | 1 |
| [Section headers](migration/section-headers.md#open-questions) (`migration/section-headers.md`) | 1 |
| [Success toasts](migration/success-toasts.md#open-questions) (`migration/success-toasts.md`) | 1 |
| [Superseded modules](migration/superseded-modules.md#open-questions) (`migration/superseded-modules.md`) | 1 |
| [Text areas](migration/textareas.md#open-questions) (`migration/textareas.md`) | 1 |
<!-- open-questions:end -->

## Keeping this current

- When you add or change a shared component, update its page here in the same
  change. A new catalog entry needs a page, and a new excluded module needs a
  row in [Modules](modules.md).
- `node scripts/design-system-inventory.mjs` regenerates the index above, the
  open-question counts and every migration inventory. Run it with `--check`
  to detect stale tables, missing catalog pages, omitted exclusions,
  undocumented `theme.css` tokens and shared UI exports, broken links and
  families missing from the [migration order](migration/README.md#order).
- Every [census](migration/README.md#census) match must belong to exactly one
  family, including exceptions. Use `--census` to see missing and competing
  claims as JSON and `--claims <file>` to inspect one file.

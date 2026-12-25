# Modules without a catalog page

Every shared module that has no page in the catalog, and every export under
`packages/shared-ui/src/hooks` and `packages/shared-ui/src/lib`. Each one is
listed in `CATALOG_EXCLUSIONS` in
[`manifest.ts`](../../apps/app/.ladle/catalog/manifest.ts) with the reason it
has no page. [`catalog-manifest.test.ts`](../../apps/app/src/components/ui/catalog-manifest.test.ts)
fails when a module that the app or a plugin can import has neither a page nor
a reason, and `node scripts/design-system-inventory.mjs --check` fails when this
page leaves one out.

Use this page to answer three questions about a module you found in old code:
may I keep importing it, may a plugin import it, and what replaces it.

## Shared defaults

Import these modules from `@omnyo/shared-ui/<module>` in the app and
`@/components/ui/<module>` in a plugin with the matching registry items.
Start with a component. Edit a shared style when the change should apply to every instance.

- `design-tokens` defines `ONYX_PALETTE`, `GLASS_DEFAULTS`, and `LAYOUT_DEFAULTS` (synced into `theme.css` via `pnpm design:sync`), the `Space` scale in `SPACE`, placement in `FLOATING_PLACEMENT` and timing in `MOTION_DURATION_MS` and `HOVER_DELAY_MS`. A menu opens on activation. A hover preview, tooltip, hint and immediate touch point have separate delay roles.
- `surface-styles` provides `FLOATING_PANEL_CLASS` and `COMPACT_PANEL_CLASS` for anchored and compact surfaces. Dialogs and sheets share `MODAL_OVERLAY_CLASS`, `PANEL_CLASS`, `CENTERED_PANEL_CLASS`, `PANEL_CLOSE_CLASS`, `PANEL_HEADER_CLASS` and `PANEL_FOOTER_CLASS`.
- `menu-styles` builds root and submenu classes with `menuContentClass`. `MENU_WIDTH_CLASS` caps desktop menus, `MENU_COMPACT_CONTENT_CLASS` wraps phone content and `MENU_INSET_CLASS` aligns indicator rows.
- `control-styles` maps `CONTROL_SIZE` to buttons and toggles using `BUTTON_SIZE_CLASS`, `TOGGLE_SIZE_CLASS`, `CONTROL_GROUP_GAP`, `ACTION_BASE_CLASS`, `ACTION_HOVER_CLASS` and `CONTROL_LABEL_CLASS`. Segments share `SEGMENTED_SIZE`, `SEGMENTED_TRACK_CLASS`, `SEGMENTED_SEGMENT_BASE_CLASS` and `SEGMENTED_INDICATOR_CLASS`.
- Fields use `INPUT_CLASS`, `TEXTAREA_CLASS` and `SELECT_TRIGGER_CLASS`. Checkbox and radio controls use `CHOICE_BASE_CLASS` and `CHOICE_MARK_CLASS`. Switches use `SWITCH_SIZE`, `SWITCH_TRACK_CLASS`, `SWITCH_INDICATOR_CLASS` and `SWITCH_THUMB_CLASS`. The slider shares `KNOB_CLASS`. `TOGGLE_COLOR_TRANSITION`, `TOGGLE_MARK_TRANSITION` and `TOGGLE_THUMB_TRANSITION` define how state changes appear.

## How to read this page

Counts come from a scan of commit `3d25d26aac` on 17 December 2026. The scan
read every `.ts`, `.tsx`, `.mts`, `.js`, `.jsx` and `.mjs` file (not `.d.ts`)
in `apps/app/src`, `apps/app/.ladle`, `plugins`, `standalone-plugins` and
`packages`, resolved each `import … from`, `export … from`, bare `import`,
`import()` and `vi.mock()` to a file (through `packages/shared-ui/package.json`
exports, the app's `@/` alias, the bundled plugins' `@/` mapping onto shared-ui
source and its flavors, and relative paths), and counted the files that reach
the module.

| Column | Meaning |
| --- | --- |
| Status | One of the six below. |
| App import | `@omnyo/shared-ui/<module>` resolves only when [`packages/shared-ui/package.json`](../../packages/shared-ui/package.json) exports it. "Not exported" means the app and the standalone plugins in this repository cannot import it. |
| Plugin item | The registry file in [`packages/plugin-registry/r`](../../packages/plugin-registry/r) and the `@/` path it installs to. "None" means a forkable plugin (`scripts/forkable-plugins.json`) or a plugin built outside this repository cannot use it: the `omnyo/forkable-plugin-imports` lint rule rejects an `@/` import that no registry item provides. "Flavor" means the registry ships a plugin-side version from `packages/plugin-registry/flavors` that talks to the host through `@omnyo/plugin-sdk/app`. |
| Importers | Production files outside shared-ui, as app · bundled plugins · standalone plugins. Tests, stories, catalog examples and the other Ladle files under `apps/app/.ladle` are not counted. "+N" is the number of shared-ui files that use it. |

| Status | Meaning | What to do |
| --- | --- | --- |
| In use | A component part or helper that real code uses but that has no page of its own. | Use it where its owner uses it. Do not build a second one. |
| Unused shadcn stock | A shadcn component kept so that plugins can install it. Nothing outside shared-ui imports it. | Use the component named in "Use instead". |
| Superseded | A newer component replaces it, and old code still imports it. | Migrate. The family is named in its section. |
| Internal behaviour | Hooks, contexts and helpers with nothing of their own to draw. | Use them when you need the behaviour. Most shared components already use them for you. |
| Class tokens | Class strings and constants that components share. | Read the foundation page named in its section before you use one in a screen. |
| App panel | One app panel or list, kept in shared-ui so its parts can be shared. | Do not use it outside its owner. |

## All modules

| Module | Status | App import | Plugin item | Importers | Use instead |
| --- | --- | --- | --- | --- | --- |
| `accordion` | Unused shadcn stock | Not exported | `r/accordion.json` | 0 | [Section](components/section-header.md) |
| `activity-row-styles` | Class tokens | Yes | `r/activity-row-styles.json` | 6 · 2 · 0 | Itself, for activity rows |
| `alert` | Superseded | Yes | `r/alert.json` | 0 · 5 · 1 | [Notice](components/notice.md) |
| `alert-dialog` | Unused shadcn stock | Not exported | `r/alert-dialog.json` | 0 | [Confirmation](components/confirm-delete-dialog.md) |
| `aspect-ratio` | Unused shadcn stock | Not exported | `r/aspect-ratio.json` | 0 | Tailwind `aspect-*` utilities |
| `branch-picker-primitives` | In use | Yes | `r/branch-picker-primitives.json` | 1 · 2 · 0 | Itself, inside a branch picker |
| `breadcrumb` | Unused shadcn stock | Not exported | `r/breadcrumb.json` | 0 | A page header |
| `calendar` | Unused shadcn stock | Not exported | `r/calendar.json` | 0 | A native date field |
| `carousel` | In use | Yes | `r/carousel.json` | 1 · 0 · 0 | Itself, for its one use |
| `chart` | Unused shadcn stock | Not exported | `r/chart.json` | 0 | The Stats plugin's charts |
| `chrome-style-tokens` | Class tokens | Yes | `r/chrome-style-tokens.json` | 19 · 3 · 0, +2 | Itself |
| `coarse-pointer-sizing` | Class tokens | Yes | `r/coarse-pointer-sizing.json` | 51 · 6 · 0, +12 | A component's own sizes first; see [Touch](foundations/touch.md) |
| `context-selection` | Class tokens | Yes | `r/context-selection.json` | 4 · 0 · 0 | Itself |
| `drawer` | Unused shadcn stock | Not exported | `r/drawer.json` | 0 | [Dialog](components/dialog.md) |
| `focus-ring` | Class tokens | Yes | `r/focus-ring.json` | 31 · 11 · 4, +29 | Itself; see [Focus](foundations/focus.md) |
| `form` | Unused shadcn stock | Not exported | `r/form.json` | 0 | [Text field](components/text-field.md) with `aria-invalid` |
| `hover-reveal` | Class tokens | Yes | `r/hover-reveal.json` | 7 · 3 · 0, +1 | Itself |
| `hooks/use-browser-dimming-modal` | Internal behaviour | Yes | `r/use-browser-dimming-modal.json` | 1 · 0 · 0, +1 | Itself |
| `hooks/use-compact-viewport` | Internal behaviour | Yes | `r/use-compact-viewport.json` | 70 · 3 · 12, +4 | Itself |
| `hooks/use-document-visibility` | Internal behaviour | Yes | `r/use-document-visibility.json` | 0 · 2 · 0 | Itself |
| `hooks/use-media-query` | Internal behaviour | Yes | `r/use-media-query.json` | 10 · 2 · 0, +3 | Itself |
| `hooks/use-minute-now` | Internal behaviour | Yes | `r/use-minute-now.json` | 7 · 0 · 1 | Itself |
| `hooks/use-pointer-coarse` | Internal behaviour | Yes | `r/use-pointer-coarse.json` | 22 · 2 · 0, +3 | Itself |
| `glass-toast` | In use | Yes | `r/glass-toast.json` | [GlassToast](app-parts.md) | [Color](foundations/color.md) |
| `machine-platform-icon` | In use | Yes | None | [MachinePlatformIcon](components/icon.md) | [Color](foundations/color.md) |
| `icon-extended` | In use | Yes | None | 5 · 0 · 0, +1 | [Icon](components/icon.md) |
| `icon-registry` | Internal behaviour | Yes | None | 3 · 0 · 0, +2 | [Icon](components/icon.md) |
| `image-lightbox` | In use | Yes | None | 1 · 0 · 1 | Itself; see [App parts](app-parts.md) |
| `input-otp` | Unused shadcn stock | Not exported | `r/input-otp.json` | 0 | [Text field](components/text-field.md) |
| `lib/portal-scope` | Internal behaviour | Yes | `r/portal-scope.json` | 3 · 0 · 0, +11 | Itself |
| `lib/random-uuid` | Internal behaviour | Yes | None | 1 · 0 · 5 | Itself |
| `lib/utils` | Internal behaviour | Yes | `r/utils.json` | 299 · 70 · 8, +83 | Itself |
| `mcp-elicitation-field` | In use | Yes | `r/mcp-elicitation-field.json` | 0 · 0 · 0, +1 | `McpElicitationForm` |
| `mcp-elicitation-form` | In use | Yes | `r/mcp-elicitation-form.json` | 0 · 2 · 0 | Itself |
| `menu-item-hover` | Internal behaviour | Yes | `r/menu-item-hover.json` | 2 · 1 · 0, +3 | [Dropdown menu](components/dropdown-menu.md), [Context menu](components/context-menu.md) |
| `menu-styles` | Class tokens | Yes | `r/menu-styles.json` | 35 · 1 · 1, +7 | [Dropdown menu](components/dropdown-menu.md), [Context menu](components/context-menu.md) |
| `menubar` | Unused shadcn stock | Not exported | `r/menubar.json` | 0 | [Dropdown menu](components/dropdown-menu.md) |
| `motion` | Class tokens | Yes | `r/motion.json` | 107 · 29 · 1, +36 | Itself; see [Motion](foundations/motion.md) |
| `native-presentation-context` | Internal behaviour | Yes | `r/native-presentation-context.json` (flavor) | 5 · 0 · 0, +2 | Itself |
| `navigation-menu` | Unused shadcn stock | Not exported | `r/navigation-menu.json` | 0 | [Navigation strip](components/navigation-strip.md) |
| `overlay-trigger` | Internal behaviour | Yes | `r/overlay-trigger.json` | 3 · 1 · 0, +5 | Itself |
| `pagination` | Unused shadcn stock | Not exported | `r/pagination.json` | 0 | [Resource list](components/resource-list.md) (`resource-pagination`) |
| `question-form-host` | Internal behaviour | Yes | `r/question-form-host.json` (flavor) | 3 · 0 · 0, +1 | [Question form](components/question-form.md) |
| `question-form-state` | Internal behaviour | Yes | `r/question-form-state.json` | 4 · 0 · 0, +2 | [Question form](components/question-form.md) |
| `resizable` | Unused shadcn stock | Not exported | `r/resizable.json` | 0 | The app's own panes |
| `resource-edit-prompt` | Internal behaviour | Yes | None | 1 · 0 · 0 | Itself |
| `resource-route-label` | Internal behaviour | Yes | `r/resource-route-label.json` | 1 · 1 · 0, +1 | `useResourceRouteLabel` from [Resource list](components/resource-list.md) |
| `scroll-area` | Unused shadcn stock | Not exported | `r/scroll-area.json` | 0, +1 | Native scrolling |
| `separator` | Unused shadcn stock | Not exported | `r/separator.json` | 0 | A border or `divide-y` |
| `sheet` | Unused shadcn stock | Not exported | `r/sheet.json` | 0 | [Dialog](components/dialog.md) |
| `sidebar-customize-panel` | App panel | Yes | `r/sidebar-customize-panel.json` | 2 · 0 · 0, +1 | Itself, in the sidebar |
| `sidebar-hover-actions` | Class tokens | Not exported | `r/sidebar-hover-actions.json` | 0, +1 | `sidebar-row-classes` |
| `sidebar-row-classes` | Class tokens | Yes | `r/sidebar-row-classes.json` | 6 · 0 · 0, +1 | Itself, for sidebar rows; [List row](components/list-row.md) elsewhere |
| `sidebar-visibility-customize` | App panel | Yes | `r/sidebar-visibility-customize.json` | 2 · 0 · 0 | Itself, in the sidebar |
| `sortable-motion` | Internal behaviour | Yes | `r/sortable-motion.json` | 3 · 0 · 0, +1 | Itself |
| `spinner.css` | Class tokens | Yes | Host styles | Added after scan | Shared [spinner styles](migration/spinners.md) |
| `table` | Unused shadcn stock | Not exported | `r/table.json` | 0 | [Resource list](components/resource-list.md) |
| `thread-list-empty-state` | App panel | Yes | `r/thread-list-empty-state.json` | 1 · 0 · 0 | [Empty state](components/empty-state.md) |
| `use-dialog-state` | Internal behaviour | Yes | `r/use-dialog-state.json` | 4 · 0 · 0 | Itself |
| `use-drag-click-suppression` | Internal behaviour | Yes | `r/use-drag-click-suppression.json` | 1 · 0 · 0, +1 | `useReorderDnd` |
| `use-reorder-dnd` | Internal behaviour | Yes | `r/use-reorder-dnd.json` | 2 · 0 · 0, +1 | Itself |
| `use-sidebar-reorder-dnd` | Internal behaviour | Yes | `r/use-sidebar-reorder-dnd.json` | 1 · 0 · 0, +1 | Itself, in the sidebar |
| `video-preview` | In use | Yes | None | 1 · 0 · 1 | Itself |
| `voice-input-textarea` | In use | Yes | `r/voice-input-textarea.json` (flavor) | 4 · 0 · 0, +1 | Itself, for a text box with dictation |

The plugin path is `@/components/ui/<module>` for every row except these:
`hooks/<name>` installs to `@/components/ui/hooks/<name>`,
`hooks/use-browser-dimming-modal` installs to `@/hooks/useBrowserDimmingModal`,
`lib/utils` to `@/lib/utils` and `lib/portal-scope` to `@/lib/portal-scope`.
For `hooks/use-browser-dimming-modal`, write `@/hooks/useBrowserDimmingModal`
in every plugin: the registry installs it there, and a bundled plugin's `@/`
maps onto `packages/shared-ui/src`, where the file is `hooks/useBrowserDimmingModal.ts`.
`importsFor` in `manifest.ts:476–481` would turn it into
`@/components/ui/hooks/use-browser-dimming-modal`, a path with no file; no
example uses it yet.

## Unused shadcn stock

None of these is exported from `packages/shared-ui/package.json`, so the app
cannot import them. The resource collection uses `scroll-area` internally. Use the collection directly. A bundled plugin could, because its tsconfig maps `@/` onto
shared-ui source and each has a registry item, but none does. They are not a
migration family. The manifest's reason for each is "Unused shadcn stock,
published so that plugins can install it. Prefer …", and the last column is
that "Prefer".

| Module | Exports | npm packages it brings | Used by | Use instead |
| --- | --- | --- | --- | --- |
| `accordion` | `Accordion`, `AccordionItem`, `AccordionTrigger`, `AccordionContent` | `@radix-ui/react-accordion` | Nothing | [Section](components/section-header.md): `CollapsibleSection` |
| `alert-dialog` | `AlertDialog`, `AlertDialogPortal`, `AlertDialogOverlay`, `AlertDialogTrigger`, `AlertDialogContent`, `AlertDialogHeader`, `AlertDialogFooter`, `AlertDialogTitle`, `AlertDialogDescription`, `AlertDialogAction`, `AlertDialogCancel` | `@radix-ui/react-alert-dialog` | Nothing | [Confirmation](components/confirm-delete-dialog.md) |
| `aspect-ratio` | `AspectRatio` | `@radix-ui/react-aspect-ratio` | Nothing | Tailwind `aspect-*` utilities |
| `breadcrumb` | `Breadcrumb`, `BreadcrumbList`, `BreadcrumbItem`, `BreadcrumbLink`, `BreadcrumbPage`, `BreadcrumbSeparator`, `BreadcrumbEllipsis` | `@radix-ui/react-slot` | Nothing | A page header. Shared-ui has none; the app's are in [App parts](app-parts.md). |
| `calendar` | `Calendar`, `CalendarDayButton` | `react-day-picker` | Nothing | A native date field |
| `chart` | `ChartContainer`, `ChartTooltip`, `ChartTooltipContent`, `ChartLegend`, `ChartLegendContent`, `ChartStyle`, `useChart`, type `ChartConfig` | `recharts` | Nothing | The Stats plugin's charts, [`stats-chart.tsx`](../../standalone-plugins/stats/components/stats-chart.tsx) |
| `drawer` | `Drawer`, `DrawerPortal`, `DrawerOverlay`, `DrawerTrigger`, `DrawerClose`, `DrawerContent`, `DrawerTitle`, `DrawerDescription` | `vaul` | Nothing | [Dialog](components/dialog.md), which is a sheet on phones |
| `form` | `useFormField`, `Form`, `FormItem`, `FormLabel`, `FormControl`, `FormDescription`, `FormMessage`, `FormField` | `react-hook-form`, `@radix-ui/react-label`, `@radix-ui/react-slot` | Nothing | [Text field](components/text-field.md) with `aria-invalid` and `aria-describedby` |
| `input-otp` | `InputOTP`, `InputOTPGroup`, `InputOTPSlot`, `InputOTPSeparator` | `input-otp` | Nothing | [Text field](components/text-field.md) |
| `menubar` | `Menubar`, `MenubarMenu`, `MenubarTrigger`, `MenubarContent`, `MenubarItem`, `MenubarSeparator`, `MenubarLabel`, `MenubarCheckboxItem`, `MenubarRadioGroup`, `MenubarRadioItem`, `MenubarPortal`, `MenubarSubContent`, `MenubarSubTrigger`, `MenubarGroup`, `MenubarSub`, `MenubarShortcut` | `@radix-ui/react-menubar` | Nothing | [Dropdown menu](components/dropdown-menu.md) |
| `navigation-menu` | `navigationMenuTriggerStyle`, `NavigationMenu`, `NavigationMenuList`, `NavigationMenuItem`, `NavigationMenuContent`, `NavigationMenuTrigger`, `NavigationMenuLink`, `NavigationMenuIndicator`, `NavigationMenuViewport` | `@radix-ui/react-navigation-menu`, `class-variance-authority` | Nothing | [Navigation strip](components/navigation-strip.md) |
| `pagination` | `Pagination`, `PaginationContent`, `PaginationLink`, `PaginationItem`, `PaginationPrevious`, `PaginationNext`, `PaginationEllipsis` | none | Nothing | [Resource list](components/resource-list.md), whose own paging is `ResourcePagination` and `useResourcePagination` in `resource-pagination` (the manifest's "has its own") |
| `resizable` | `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle` | `react-resizable-panels` | Nothing | The app's own panes ([App parts](app-parts.md)) |
| `scroll-area` | `ScrollArea`, `ScrollBar` | `@radix-ui/react-scroll-area` | `resource/collection.tsx` in shared-ui only | Native scrolling (`overflow-y-auto`) |
| `separator` | `Separator` | `@radix-ui/react-separator` | Nothing | A border or `divide-y` |
| `sheet` | `Sheet`, `SheetPortal`, `SheetOverlay`, `SheetTrigger`, `SheetClose`, `SheetContent`, `SheetHeader`, `SheetFooter`, `SheetTitle`, `SheetDescription` | `@radix-ui/react-dialog`, `class-variance-authority` | Nothing | [Dialog](components/dialog.md), which is a sheet on phones |
| `table` | `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableHead`, `TableRow`, `TableCell`, `TableCaption` | none | Nothing | [Resource list](components/resource-list.md) |

## Superseded

### `alert`

Replaced by [Notice](components/notice.md). The manifest says "Superseded by
Notice. Six plugin files still import it." The scan agrees.

| | |
| --- | --- |
| Source | [`alert.tsx`](../../packages/shared-ui/src/components/ui/alert.tsx) |
| Exports | `Alert` (a `div` with `role="alert"`, which a `role` prop overrides, and `variant` `default`, `destructive`, `warning` or `success`), `AlertTitle` (an inline `h5`, `mr-1.5 font-medium`), `AlertDescription` (an inline `div`, `text-xs leading-5 text-muted-foreground`). `alertVariants` is not exported. |
| Frame | `rounded-xl border px-2.5 py-1.5 text-xs leading-5`; a leading `Icon` child sits absolutely at 10 px left, 9 px top, 14 px square, and the padding on the left becomes 32 px (`pl-8`) |
| Importers | 6: `plugins/automations/workflow-panel.tsx`, `plugins/inline-vis/app.tsx`, `plugins/keep-awake/app.tsx`, `plugins/memory/app.tsx`, `plugins/push-notifications/device-settings.tsx`, `standalone-plugins/state-machines/src/ui/primitives.tsx` |
| Elements | 11 `<Alert>`: automations 3 (`:1199`, `:1552`, `:1594`), inline-vis 3 (`:756`, `:771`, `:816`), memory 2 (`:478`, `:487`), keep-awake 1 (`:194`), push-notifications 1 (`:119`), state-machines 1 (`primitives.tsx:148`, wrapped in that plugin's own `Alert` with `tone` `danger`, `warning` or `info`, which its screens use) |
| Migration family | The `alert` kind of [Notices](migration/notices.md) |

| `Alert` | `Notice` |
| --- | --- |
| `variant="default"` | `tone="neutral"` (draws the `Info` icon unless you pass `icon`) |
| `variant="destructive"` | `tone="error"` |
| `variant="warning"` | `tone="warning"` |
| `variant="success"` | `tone="success"` (draws the green check) |
| `<AlertTitle>` | `heading` |
| `<AlertDescription>` | children |
| A leading `<Icon>` child | Drop it; the tone draws the mark. Pass `icon` only when the glyph means something the tone does not. |
| `role="alert"` unless you pass another `role` | `Notice` renders a `section` with no role. Pass `role="alert"` where the notice reports something that just went wrong; State Machines already passes `alert` or `status` to `Alert`. |

Every fill changes:

| Tone | `Alert` | `Notice` |
| --- | --- | --- |
| Neutral | `border-border bg-surface-raised`, icon `text-muted-foreground` | `border-border bg-surface-raised-solid`, `Info` in `text-muted-foreground` |
| Error | `border-surface-destructive-border bg-surface-destructive text-destructive-text` | `border-destructive/25 bg-destructive/8`, heading `text-destructive-text` |
| Warning | `border-warning/30 bg-warning/10`, icon `text-warning-text` | `border-status-needs-you/40 bg-surface-attention`, heading `text-status-needs-you-text` |
| Success | `border-success/30 bg-success/10`, icon `text-success-foreground` | `border-success/25 bg-success/8`, heading `text-success-foreground` |

## Plugin SDK host components

A plugin can draw some of Omnyo's own controls through
`@omnyo/plugin-sdk/app`. Use them instead of a copy; the host keeps them in
step with the app. All are experimental. Props and comments are in
[`app-contract.ts`](../../packages/plugin-sdk/src/app-contract.ts) (line
numbers below). `plugins/plugin-api-docs/src/surfaces.ts` lists them all for
the API docs; it is not counted as a use.

| Export | What the host draws | Use instead of | Used in |
| --- | --- | --- | --- |
| `experimental_SourceCode` (`content`, `path`, `overflow`, `highlightedLines`, `className`; :474, :5181) | Omnyo's source viewer with syntax highlighting, gutters and the live code theme | A file's text in a `<pre>` | Not used yet |
| `experimental_Diff` (`patch`, `path`, `view`, `overflow`, `showLineNumbers`, `experimental_fullFileContents`, `className`; :498, :5190) | Omnyo's diff viewer, one file per patch, unified or split | A patch in a `<pre>`, or `+` and `-` rows coloured by hand | `standalone-plugins/workspace-github/components/inspector.tsx:624`, `:692`; `plugins/storage-retention/src/worktrees/app.tsx:2027` |
| `experimental_ProjectIcon` (:4729) | A project's icon as the sidebar project rail draws it: icon file, else monogram, else the personal glyph | A hand-drawn project tile or monogram | `standalone-plugins/chat-topics/components/feed.tsx`, `peek.tsx` |
| `experimental_BranchPicker` (:5135) | The New chat composer's "Branch from" picker, with its own branch loading | A `Select` of branches | Not used yet |
| `experimental_ThreadMergeBasePicker` (:5170) | The picker for what the hosting thread's changes compare with; nothing outside a thread | A `Select` of base branches | `plugins/git/GitChangesTray.tsx:152` |
| `experimental_PermissionModePicker` (:5128) | Omnyo's permission-mode picker, limited by the provider and the machine | A `Select` of modes | `plugins/automations/detail-view.tsx:642`, `plugins/tasks/views/manage/preset-dialog.tsx:236`, `standalone-plugins/state-machines/src/ui/inspector/ModelField.tsx:144` |
| `experimental_ThreadActionsMenu` (:4897) | Omnyo's thread menu behind a trigger: the same items, order, choice submenus and compact drawer as the thread header's menu | A plugin's own menu of chat actions | `standalone-plugins/chat-topics/components/chat-actions.tsx` |
| `experimental_ThreadActionsContextMenu` (:4903) | The same menu on right-click or long-press | A plugin's own context menu of chat actions | `chat-topics/components/chat-actions.tsx`, `glance/components/page.tsx`, `branch-tree/app.tsx`, `chat-groups/app.tsx` (all in `standalone-plugins`) |
| `experimental_ThreadAttention` (`threadId`; :4982) | The native questions and callback panel the composer uses | A plugin's own question card | `plugins/push-notifications/chat-notices.tsx:542`, `standalone-plugins/decisions/app.tsx:133` |
| `experimental_usePageBreadcrumbs` (:4783) | Breadcrumbs in the header Omnyo draws above a nav panel page, in place of the panel title | A breadcrumb row inside the panel | `standalone-plugins/state-machines/src/ui/shell.tsx:228` |
| `experimental_useActionHistory` (:4787) | Omnyo's single undo history | A local undo stack | `plugins/tasks/views/detail/index.tsx`, `standalone-plugins/canvas/components/undo.ts`, `project-history.tsx`, `panel.tsx` |
| `experimental_matchesShortcutKey` (:5067) | A key match the way Omnyo matches its own shortcuts, by physical key on non-Latin layouts | `event.key === "k"` checks | `plugins/tasks` (6 files), `plugins/prompt-library/app.tsx` |
| `experimental_useCodeTheme` (:5044) | The active code theme as a VS Code theme file, for a plugin's own code engine | Hard-coded syntax colours | `plugins/monaco-editor/app.tsx` |

`experimental_ThreadStatusGlyph` is covered in
[Status marks](migration/status-marks.md), `experimental_ImagePreview` in
[App parts to share](migration/app-parts-to-share.md), and
`experimental_copyToClipboard` in [Copy buttons](migration/copy-buttons.md).

## Class tokens

Class strings shared by components and screens. Values are given where they
are short; the foundation pages have the full tables.

### `spinner.css`

The app imports [Swell Offset](../../packages/shared-ui/src/components/ui/spinner.css)
from `@omnyo/shared-ui/spinner.css`. Animated `Spinner` and `Loading` icons
use it automatically. Chat Topics also bundles the stylesheet for its
counted rings. Keep the count outside the rotating element.

### `activity-row-styles`

Rows in activity lists (todos, background commands, workflow phases), five
states each. [Source](../../packages/shared-ui/src/components/ui/activity-row-styles.ts).

| Export | What it returns |
| --- | --- |
| type `ActivityRowState` | `"active"`, `"pending"`, `"completed"`, `"failed"`, `"muted"` |
| `activityRowClass(state, className?)` | `active`: `rounded-md bg-background/70 px-2 py-1 shadow-xs ring-1 ring-border/60`; `failed`: `rounded-md bg-destructive/5 px-2 py-1 ring-1 ring-destructive/20`; others `rounded-md px-2 py-0.5` |
| `activityIconClass(state, className?)` | `active`: `animate-shine-icon text-foreground`; `failed`: `text-destructive-text`; others `text-subtle-foreground` |
| `activityTextClass(state, className?)` | `active`: `animate-shine font-medium text-foreground`; `pending`: `text-muted-foreground`; `completed`: `text-subtle-foreground line-through decoration-subtle-foreground/70`; `failed`: `text-destructive-text`; `muted`: `text-subtle-foreground` |
| `activityMetaClass(state, className?)` | `active`: `text-muted-foreground`; `failed`: `text-destructive-text`; others `text-subtle-foreground` |

Importers (8): `apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx`,
`ThreadBackgroundCommandsCard.tsx`, `ThreadPromptContextBanner.tsx`,
`ThreadTodoCard.tsx`, `ThreadWorkflowCard.tsx` (same folder),
`apps/app/src/components/thread/timeline/PresentationWorkRowBodies.tsx`,
`plugins/browser-automation/app.tsx`, `plugins/workflows/src/app.tsx`.

### `chrome-style-tokens`

Section labels, subtle icon buttons and the composer's context cards.
[Source](../../packages/shared-ui/src/components/ui/chrome-style-tokens.ts).

| Export | Value |
| --- | --- |
| `CHROME_SECTION_LABEL_CLASS` | `text-xs font-normal leading-5 text-subtle-foreground` |
| `SIDEBAR_DISCLOSURE_ACTION_CLASS` | `text-sm leading-5 text-subtle-foreground [&>[data-icon-root]]:size-3.5` |
| `CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS` | `text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-subtle-foreground` |
| `CONTEXT_CARD_CLASS` | `rounded-2xl border border-border bg-surface-raised-solid` |
| `CONTEXT_CARD_INSET_CLASS` | `p-1` |
| `CONTEXT_CARD_SEGMENT_CLASS` | `min-h-6 px-2 py-1 rounded-xl` |
| `CONTEXT_CARD_TOGGLE_CLASS` | `flex cursor-pointer items-center text-xs transition-colors hover:bg-state-hover` |
| `CONTEXT_CARD_CHEVRON_CLASS` | `size-3.5 shrink-0 text-subtle-foreground` plus `DISCLOSURE_CHEVRON_TRANSITION` from `motion` |

Importers (22): such as `apps/app/src/components/layout/PluginPageFocusButton.tsx`,
`apps/app/src/components/promptbox/PromptBoxInternal.tsx`,
`apps/app/src/components/sidebar/SidebarListHeader.tsx`,
`plugins/agent-annotations/app.tsx`, `plugins/workflows/src/app.tsx`. In
shared-ui: `prompt-stack-disclosure.tsx`, `sidebar-customize-panel.tsx`.

### `coarse-pointer-sizing`

Twenty-two class strings that pair a mouse size with a touch size. Prefer a
component's own `size`; use these only for a part that has no component. Every
value is on [Touch](foundations/touch.md) and
[Size and shape](foundations/size-and-shape.md).
[Source](../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts).

Exports: `COARSE_POINTER_TEXT_BASE_CLASS`, `COARSE_POINTER_TEXT_SM_CLASS`,
`COARSE_POINTER_ICON_SIZE_CLASS`, `COARSE_POINTER_ICON_SIZE_SHRINK_CLASS`,
`COARSE_POINTER_COMPACT_ICON_SIZE_CLASS`,
`COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS`,
`COARSE_POINTER_DOT_SIZE_CLASS`, `COARSE_POINTER_GLYPH_BOX_CLASS`,
`COARSE_POINTER_CHECK_SLOT_CLASS`, `COARSE_POINTER_HEADER_ICON_BUTTON_CLASS`,
`COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS`,
`COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS`,
`COARSE_POINTER_CHILD_ICON_BUTTON_CLASS`,
`COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS`,
`COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS`,
`COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS`,
`COARSE_POINTER_PROMPT_COMBO_BUTTON_CLASS`, `COARSE_POINTER_INPUT_HEIGHT_CLASS`
(`h-7 pointer-coarse:h-9 max-md:pointer-coarse:h-10`),
`COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS`, `COARSE_POINTER_ROW_HEIGHT_CLASS`,
`COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS`, `COARSE_POINTER_ROW_ACTION_SIZE_CLASS`.

Importers (57): such as `apps/app/src/components/layout/AppPageHeader.tsx`,
`apps/app/src/components/pickers/BranchPicker.tsx`,
`apps/app/src/components/dialogs/RemotePathBrowser.tsx`,
`plugins/agent-annotations/app.tsx`, `plugins/automations/overview-view.tsx`.
In shared-ui: 12 files, including `input.tsx`, `select.tsx`, `search-field.tsx`
and `context-menu.tsx`.

### `context-selection`

The fill and the muted text of a pane header or tab pill that holds the
context. The manifest lists it as behaviour, but it exports two class strings.
[Source](../../packages/shared-ui/src/components/ui/context-selection.ts).

| Export | Value |
| --- | --- |
| `CONTEXT_SELECTION_SURFACE_CLASS` | `bg-state-active` |
| `CONTEXT_INACTIVE_TEXT_CLASS` | `text-subtle-foreground` |

Importers (4): `apps/app/src/components/plugin/PluginPanelHeader.tsx`,
`apps/app/src/components/ui/tab-pill.tsx`,
`apps/app/src/views/thread-detail/SplitThreadArea.tsx`,
`apps/app/src/views/thread-detail/ThreadDetailHeader.tsx`.

### `focus-ring`

The focus ring classes. Full rules on [Focus](foundations/focus.md).
[Source](../../packages/shared-ui/src/components/ui/focus-ring.ts).

| Export | Value | Use on |
| --- | --- | --- |
| `FOCUS_RING_CLASS` | `outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/80` | Controls |
| `INSET_FOCUS_RING_CLASS` | Same, with `focus-visible:-outline-offset-2` | Full-bleed rows and tight tracks, where an outside ring is clipped |
| `FIELD_FOCUS_RING_CLASS` | `outline-none focus-visible:border-ring focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/35` | Inputs |
| `FIELD_INVALID_CLASS` | `aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:outline-destructive/35` | Fields; follows `aria-invalid` |
| `FIELD_READ_ONLY_CLASS` | `[&[readonly]]:border-border-hairline [&[readonly]]:bg-surface-recessed` | Fields; follows the `readonly` attribute |

Importers (46): such as `apps/app/src/components/layout/AppPageHeader.tsx`,
`apps/app/src/components/git-diff/GitDiffCardHeader.tsx`,
`plugins/automations/workflow-setup.tsx`,
`plugins/browser-automation/visual-controls.tsx`,
`standalone-plugins/glance/components/loop.tsx`. In shared-ui: 29 files.

### `hover-reveal`

Shows an action that appears on hover when the device cannot hover.
[Source](../../packages/shared-ui/src/components/ui/hover-reveal.ts).

| Export | Value |
| --- | --- |
| `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` | `[@media(hover:none)]:opacity-100` |

Add it next to the `opacity-0 group-hover:opacity-100` classes of the action.
It is the rule for showing a hover-revealed action: eight sites use
`pointer-coarse:opacity-100` for the same job instead, which differs on a fine
pointer that cannot hover and on a touch screen that can. Move them to this
class (see [Hand-written copies](#hand-written-copies)).
Importers (10): `apps/app/src/components/notifications/NotificationCenter.tsx`,
`apps/app/src/components/secondary-panel/info/info-list.tsx`,
`apps/app/src/components/thread/toc/ThreadTableOfContents.tsx`,
`plugins/automations/detail-view.tsx`, `plugins/prompt-library/app.tsx`, and 5
more. In shared-ui: `resource/row.tsx`. Hand-written copies are listed
[below](#hand-written-copies).

### `menu-styles`

The classes every menu shares: [Dropdown menu](components/dropdown-menu.md),
[Context menu](components/context-menu.md), `select`, `command` and the branch
picker. Use the menu components; reach for these only to style a menu-like list
that is not a menu. [Source](../../packages/shared-ui/src/components/ui/menu-styles.ts).

| Export | What it is |
| --- | --- |
| `MENU_CONTENT_BASE_CLASS` | The raised panel: `rounded-xl`, `p-[5px]`, `min-w-28`, the raised material and its shadow |
| `MENU_CONTENT_SIZE_CLASSES`, type `MenuContentSize` | `auto` (none), `compact` (`min-w-40`), `default` (`min-w-44`), `wide` (`min-w-52`) |
| `MENU_CONTENT_SCROLLABLE_CLASS` | `max-h-[min(24rem,calc(100vh-2rem))] overflow-y-auto` |
| `MENU_ITEM_BASE_CLASS` | Item: `rounded-lg px-2 py-1 text-sm leading-4`, `pointer-coarse:min-h-9`, 16 px icons |
| `MENU_ITEM_NEUTRAL_STATE_CLASS` | Highlight in `--system-accent` with `--system-accent-foreground` text on focus, `data-[highlighted]` and `data-[last-hovered]` |
| `MENU_ITEM_DESTRUCTIVE_STATE_CLASS`, `MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS` | Destructive item: `text-destructive-text`, filled `bg-destructive` when highlighted; on touch `bg-destructive/15` on focus and `/20` when pressed |
| `MENU_SUB_TRIGGER_BASE_CLASS`, `MENU_CHECKBOX_ITEM_BASE_CLASS`, `MENU_RADIO_ITEM_BASE_CLASS`, `MENU_INDICATOR_SLOT_CLASS` | Submenu trigger, checkable items (`pl-7 pr-2`) and the 14 px indicator slot |
| `MENU_LABEL_BASE_CLASS`, `MENU_LABEL_TRUNCATE_CLASS`, `MENU_HINT_LABEL_CLASS` | Group label (`text-caption font-semibold text-muted-foreground`), `max-w-56 truncate`, a hint line |
| `MENU_SEPARATOR_BASE_CLASS` | `mx-2 my-[5px] h-(--hairline) bg-border-hairline` |
| `MENU_SHORTCUT_BASE_CLASS` | Trailing shortcut text in `text-subtle-foreground`, hidden on phones (`max-md:pointer-coarse:hidden`) |
| `MENU_COMPACT_ITEM_BASE_CLASS`, `MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS`, `MENU_COMPACT_LABEL_BASE_CLASS`, `MENU_COMPACT_SEPARATOR_BASE_CLASS` | The same parts in the phone sheet. Items are `pointer-coarse:min-h-11` (44 px) with `INSET_FOCUS_RING_CLASS`; the checkable item leaves `pr-8` for its mark; the separator is `h-px` |
| `truncateMenuLabel(text, maxLength = 110)` | Collapses white space and cuts to 110 characters with `…`, so native macOS menus accept the title |
| `preventSecondaryPointerUp(caller?)` | Wraps a pointer-up handler: calls `caller`, then prevents the default for any button but the main one |

Importers (37): such as `apps/app/src/components/layout/AccountContextMenu.tsx`,
`apps/app/src/components/git-diff/GitDiffCardHeader.tsx`,
`apps/app/src/components/pickers/ModelPickerMatrix.tsx`,
`plugins/monaco-editor/components/FileTreePanel.tsx`,
`standalone-plugins/canvas/components/project.tsx`. In shared-ui: 7 files.

### `motion`

Durations, curves, springs and the transition classes. The manifest says
"Constants. See Foundations, Motion." Every value and when to use it is on
[Motion](foundations/motion.md); `DESIGN.md` owns the rules.
[Source](../../packages/shared-ui/src/components/ui/motion.ts).

| Group | Exports |
| --- | --- |
| Tokens | `MOTION_EASE`, type `MotionEaseName`, `MOTION_DURATION_MS` (`fast` 150, `base` 250, `slow` 350, `sheet` 240, `sidebar` 60, `panel` 90, `drawer` 180, `stagger` 30), `TRANSITION_FALLBACK_SLACK_MS` (50), type `SpringMotion`, `MOTION_SPRING` |
| Control and list classes | `CONTROL_HOVER_TRANSITION`, `CONTROL_PRESS_TRANSITION`, `CONTROL_PRESS_FEEDBACK`, `LIST_HOVER_TRANSITION`, `SEGMENTED_INDICATOR_TRANSITION`, `PROGRESS_FILL_TRANSITION`, `REVEALED_CONTENT_MOTION` |
| Overlay classes | `FLOATING_MENU_MOTION`, `FLOATING_POPOVER_MOTION`, `FLOATING_FADE_MOTION`, `TOOLTIP_MOTION`, `MODAL_OVERLAY_MOTION`, `MODAL_CONTENT_MOTION`, `COLLAPSIBLE_CONTENT_MOTION` |
| Named CSS classes | `STAGGER_ITEM_CLASS`, `CARD_LIFT_CLASS`, `SUCCESS_CHECK_DRAW_CLASS`, `SUCCESS_CHECK_BADGE_CLASS`, `STEP_ENTER_CLASS`, `STEP_EXIT_CLASS` |
| Disclosure | `DISCLOSURE_CHEVRON_TRANSITION`, `getDisclosureDurationMs`, `getDisclosureDurationClass`, `getDisclosureRevealClass` |
| Stagger | type `StaggerItemStyle`, `getStaggerItemStyle`, `getStaggerDelayMs`, `getStaggerItemProps` |
| Sorting and drag | `SORTABLE_TRANSITION`, `getSortableTransition`, `getSortableDropAnimation`, `getDragSettleMs`, `dragSettleTransition`, `projectGestureMomentum`, `springPositionAt`, `springEasing`, `resolveMotionEase` |
| Reduced motion | `usePrefersReducedMotion` (re-exported from `hooks/use-media-query`), `prefersReducedMotion()` (a one-off read) |
| Other | `useChangedSinceMount(value)`: true once `value` has changed since the first render |

Importers (137): such as `apps/app/src/components/layout/BlockingOverlay.tsx`,
`apps/app/src/components/pickers/ModelPickerMatrix.tsx`,
`plugins/account-pool/AccountListRow.tsx`, `plugins/account-pool/app.tsx`,
`standalone-plugins/report-bug/app.tsx`. In shared-ui: 36 files.

### `sidebar-hover-actions`

Marker classes for the actions that appear on a sidebar row;
`apps/app/src/components/ui/theme.css` and `apps/app/src/app.css` style them. Only `sidebar-row-classes` imports it, and the shared-ui package does not
export it, so the app and the standalone plugins cannot import it.
[Source](../../packages/shared-ui/src/components/ui/sidebar-hover-actions.ts).

| Export | Value |
| --- | --- |
| `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` | `omnyo-sidebar-hover-actions-row` |
| `SIDEBAR_HOVER_ACTIONS_CLASS` | `omnyo-sidebar-hover-actions` |
| `SIDEBAR_HOVER_ACTIONS_GAP_CLASS` | `gap-0.5` |
| `SIDEBAR_HOVER_ACTIONS_INSET_CLASS` | `omnyo-sidebar-hover-actions-inset` |
| `SIDEBAR_HOVER_ACTIONS_FADE_CLASS` | `omnyo-sidebar-hover-actions-fade` |
| `SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE` | `always` |

### `sidebar-row-classes`

The sidebar row: base layout, slots, states, controls and drop targets. Use it
only for rows in the sidebar column; a list beside content uses
[List row](components/list-row.md).
[Source](../../packages/shared-ui/src/components/ui/sidebar-row-classes.ts).

| Group | Exports |
| --- | --- |
| Row | `SIDEBAR_ROW_BASE_CLASS` (`flex w-full items-center gap-2 rounded-row pr-0 text-sm` plus `LIST_HOVER_TRANSITION`), `SIDEBAR_STANDARD_ROW_PADDING_CLASS` (`pl-2`), `SIDEBAR_ROW_TEXT_CLASS` (`text-sidebar-foreground`), `SIDEBAR_GROUP_TEXT_CLASS` (`text-muted-foreground`) |
| Slots | `SIDEBAR_ROW_LEAD_SLOT_CLASS` (16 px), `SIDEBAR_ROW_GLYPH_SLOT_CLASS`, `SIDEBAR_STATUS_ICON_CLASS`, `SIDEBAR_STATUS_GLYPH_BOX_CLASS` |
| Status colours | `SIDEBAR_WORKING_STATUS_COLOR_CLASS`, `SIDEBAR_SUCCESS_STATUS_COLOR_CLASS` (both `text-muted-foreground`), `SIDEBAR_SUCCESS_STATUS_DOT_CLASS` |
| States | `SIDEBAR_ROW_INTERACTIVE_STATE_CLASS`, `SIDEBAR_ROW_ACCENT_STATE_CLASS`, `SIDEBAR_ROW_SELECTED_STATE_CLASS` (`omnyo-sidebar-selected-row`), `SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS` (`omnyo-sidebar-open-in-split-row`) |
| Controls | `SIDEBAR_CONTROL_TONE_CLASS`, `SIDEBAR_CONTROL_STATE_CLASS`, `SIDEBAR_CONTROL_BUTTON_CLASS` (28 px, 36 px on phones), `SIDEBAR_CONTROL_PRIMARY_BUTTON_CLASS` (28 px square; 36 px tall and 32 px wide on phones), `SIDEBAR_CONTROL_PAIR_GAP_CLASS`, `SIDEBAR_CONTROL_PAIR_SIZE_CLASS` (28 px tall and 58 px wide; 36 and 68 px on phones), `PROJECT_LIST_ACTION_BUTTON_CLASS`, `SIDEBAR_FOOTER_ACTION_CLASS` |
| Drop targets | `SIDEBAR_SECTION_DROP_TARGET_CLASS`, `SIDEBAR_SECTION_DROP_TARGET_UNCHANGED_CLASS` |
| Indent | `getSidebarThreadRowPaddingLeft(depth)` (4 px + 24 px per level), `getSidebarThreadGroupLineLeft(depth)` (that plus 8 px) |

Importers (6): `apps/app/src/components/plugin/PluginSidebarEntry.tsx`,
`apps/app/src/components/plugin/PluginSidebarFooterItems.tsx`,
`apps/app/src/components/sidebar/SectionSidebar.tsx`,
`apps/app/src/components/sidebar/SidebarHeaderActions.tsx`,
`apps/app/src/components/thread/ThreadStatusGlyph.tsx`,
`apps/app/src/views/RootComposeStartingChats.tsx`. In shared-ui:
`inline-rename-editor.tsx`.

## Internal behaviour

### Hooks

Hooks live in two folders: `packages/shared-ui/src/components/ui/hooks` and,
for one hook, `packages/shared-ui/src/hooks`.

| Module | Exports | What it does | Importers |
| --- | --- | --- | --- |
| `hooks/use-compact-viewport` ([source](../../packages/shared-ui/src/components/ui/hooks/use-compact-viewport.tsx)) | `COMPACT_VIEWPORT_QUERY` (`"(max-width: 767px)"`), `CompactViewportOverrideProvider({ isCompactViewport, children })`, `useIsCompactViewport(): boolean` | True on a phone-width viewport. The provider forces the answer for everything inside it; the catalog's Phone device uses it. | 85: such as `apps/app/src/App.tsx`, `apps/app/src/components/commands/CommandPalette.tsx`, `plugins/automations/src/bot-connector-reply.tsx`, `plugins/composer-predictions/app.tsx`, `standalone-plugins/canvas/components/header.tsx` |
| `hooks/use-pointer-coarse` ([source](../../packages/shared-ui/src/components/ui/hooks/use-pointer-coarse.ts)) | `POINTER_COARSE_QUERY` (`"(pointer: coarse)"`), `usePointerCoarse(): boolean` | True when the main pointer is a finger. For sizes, prefer the `pointer-coarse:` variant in CSS. | 24: such as `apps/app/src/components/dialogs/ProjectPathDialog.tsx`, `apps/app/src/components/git-diff/GitDiffCardBody.tsx`, `apps/app/src/components/promptbox/PromptBoxInternal.tsx`, `plugins/tasks/editor/tasks-editor.tsx`, `plugins/tasks/views/work/board.tsx` |
| `hooks/use-media-query` ([source](../../packages/shared-ui/src/components/ui/hooks/use-media-query.ts)) | `DARK_COLOR_SCHEME_QUERY`, `REDUCED_MOTION_QUERY`, `subscribeMediaQuery(query, notify)`, `getMediaQuerySnapshot(query)`, `useMediaQuery(query): boolean`, `usePrefersReducedMotion()` | Subscribes to a media query with one shared `MediaQueryList` per query. `false` on the server and where `matchMedia` is missing. `getMediaQuerySnapshot` is the one-off read for code outside React. | 12: such as `apps/app/src/hooks/useTheme.ts`, `apps/app/src/components/onboarding/OnboardingFlow.tsx`, `apps/app/src/lib/kept-thread-views.ts`, `plugins/plugin-api-docs/src/surface-card.tsx`, `plugins/plugin-api-docs/src/used-by.tsx` |
| `hooks/use-document-visibility` ([source](../../packages/shared-ui/src/components/ui/hooks/use-document-visibility.ts)) | `useDocumentVisibility(): boolean` | True unless `document.visibilityState` is `"hidden"`; `true` on the server. Listens to `visibilitychange` only. | 2: `plugins/browser-automation/app.tsx`, `plugins/workflows/src/app.tsx` |
| `hooks/use-minute-now` ([source](../../packages/shared-ui/src/components/ui/hooks/use-minute-now.ts)) | `useMinuteNow(): number` | `Date.now()` from one shared timer that ticks every 30 000 ms (not every minute, despite the name), stops while the document is hidden and ticks at once when it comes back. Use it for "5 min ago" labels. | 8: `apps/app/src/components/thread/decision-view/DecisionContextPane.tsx`, `ThreadWaitingStatus.tsx` (same folder), `apps/app/src/components/thread/timeline/GeneratedConversationMessage.tsx`, `MessageActionBar.tsx`, `TimelineTurnActivityLine.tsx` (same folder), `apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx`, `apps/app/src/views/home-orientation/HomeOrientation.tsx`, `standalone-plugins/glance/components/chat-card.ts` |
| `hooks/use-browser-dimming-modal` ([source](../../packages/shared-ui/src/hooks/useBrowserDimmingModal.ts)) | `useBrowserDimmingModal(active)`, `useIsBrowserDimmingModalOpen(): boolean` | Counts open modals on `window` (key `Symbol.for("omnyo.browser-dimming-modal-count.v1")`, event `omnyo:browser-dimming-modal-change`). `Dialog` calls it while open. The app's browser tab reads the second hook and treats its native view as hidden while it is true. | 1: `apps/app/src/hooks/useBrowserDimmingModal.ts`, which re-exports `useBrowserDimmingModal` as `useBrowserDimmingOverlay` (used by `image-lightbox.tsx` and `PaneMaximizeButton.tsx`) and `useIsBrowserDimmingModalOpen` (used by `BrowserTabContent.tsx`). In shared-ui: `dialog.tsx`. |

### Lib

| Module | Exports | What it does | Importers |
| --- | --- | --- | --- |
| `lib/utils` ([source](../../packages/shared-ui/src/lib/utils.ts)) | `cn(...inputs)`, `formatHomePathForDisplay(path)` | `cn` joins classes with `clsx` and resolves conflicts with `tailwind-merge`, extended so that `rounded-row`, the text sizes `caption`, `2xs`, `prose`, `lead`, `display`, `numeral` and the shadows `control`, `control-primary`, `card`, `card-hover`, `lift`, `thumb` merge correctly. `formatHomePathForDisplay` turns `/Users/<name>`, `/home/<name>`, `/root` or `C:\Users\<name>` into `~`. | 377: such as `apps/app/src/components/code/OmnyoDiff.tsx`, `plugins/account-pool/app.tsx`, `plugins/automations/detail-view.tsx`, `standalone-plugins/tidy/app.tsx`, `standalone-plugins/workspace-github/app.tsx`. In shared-ui: 83 files. |
| `lib/random-uuid` ([source](../../packages/shared-ui/src/lib/random-uuid.ts)) | `createRandomUuid(): string` | An RFC 4122 v4 UUID that also works on plain-HTTP origins, where `crypto.randomUUID` is missing. Falls back to `crypto.getRandomValues`, then `Math.random`. | 6: `apps/app/src/lib/random-uuid.ts` (a re-export that 10 app files use, such as `apps/app/src/lib/sharing.ts` and `apps/app/src/components/git-diff/DiffReview.tsx`), `standalone-plugins/chat-topics/lib/list-diagnostics.ts`, `standalone-plugins/glance/components/dev-servers.tsx`, `standalone-plugins/glance/components/refresh-diagnostics.ts`, `standalone-plugins/state-machines/src/ui/data/client.ts`, `standalone-plugins/state-machines/src/ui/graph/edit-model.ts` |
| `lib/portal-scope` ([source](../../packages/shared-ui/src/lib/portal-scope.ts)) | `PluginPortalRetentionContext`, `pluginPortalVisibility` (`subscribe`, `isVisible`, `forget`, `setVisible`), `usePortalScopeProps(ownerPluginId?)` | Marks a portaled overlay so the app knows it is one and which plugin owns it: `data-omnyo-portaled-overlay`, `data-omnyo-plugin-root`, `data-omnyo-plugin`, `data-omnyo-retention-scope` and `data-omnyo-retention-hidden` (which `app.css` hides). Every shared overlay spreads it. Spread it on any portal you write yourself. | 3: `apps/app/src/components/ui/image-lightbox.tsx`, `apps/app/src/lib/plugin-frontend.ts`, `apps/app/src/lib/plugin-portal-retention.tsx`. In shared-ui: 11 overlays, such as `dialog.tsx`, `popover.tsx`, `tooltip.tsx`. |

### Other behaviour modules

| Module | Exports | What it does | Importers |
| --- | --- | --- | --- |
| `icon-registry` ([source](../../packages/shared-ui/src/components/ui/icon-registry.ts)) | `EXTENDED_ICON_NAMES`, types `ExtendedIconName`, `ExtendedIconMap`; `registerExtendedIcons`, `getExtendedIcons`, `subscribeExtendedIcons`; `setAppIcons`, `getAppIcon`, `subscribeAppIcons`; `setPluginAssetIcons`, `getPluginAssetIcon`, `subscribePluginAssetIcons` | Three small stores that `Icon` reads: the lazily loaded extra glyphs, icons that plugins register by name, and plugin asset icons by glyph. | 3: `apps/app/src/components/plugin/PluginIcon.tsx`, `apps/app/src/lib/plugin-frontend.ts`, `apps/app/src/lib/plugin-slots.ts`. In shared-ui: `icon.tsx`, `icon-extended.tsx`. |
| `menu-item-hover` ([source](../../packages/shared-ui/src/components/ui/menu-item-hover.tsx)) | `MENU_ITEM_LAST_HOVERED_CLASS` (`data-[last-hovered]:bg-state-hover data-[last-hovered]:text-foreground`), `MenuHoverProvider`, type `MenuItemHoverProps`, `useMenuItemHover(handlers?)` returning `{ isLastHovered, hoverProps }` | Keeps the item the pointer last entered highlighted (`data-last-hovered`) until Up, Down, Home, End, Page Up or Page Down moves the highlight. Left and Right do not clear it. | 3: `apps/app/src/components/pickers/BranchPicker.tsx`, `apps/app/src/components/pickers/ModelReasoningMenu.tsx`, `plugins/environment-project-checkout/app.tsx`. In shared-ui: `context-menu.tsx`, `dropdown-menu.tsx`, `branch-picker-primitives.tsx`. |
| `native-presentation-context` ([source](../../packages/shared-ui/src/components/ui/native-presentation-context.tsx)) | types `NativeHapticKind`, `NativeConfirmPayload`, `NativePromptPayload`, `NativePresentation`; `NativePresentationProvider`, `useNativePresentation()`, `useNativePresentationRequest({ enabled, request, onResult })` returning `{ error, retry }` | Lets a native shell supply haptics, a native confirm and a native prompt. The default does nothing. The plugin item re-exports the host's copy. | 5: `apps/app/src/components/dialogs/ProjectRenameDialog.tsx`, `RenameDialogContent.tsx`, `ThreadRenameDialog.tsx`, `apps/app/src/lib/native-shell/NativeShellPresentation.tsx`, `apps/app/src/lib/plugin-frontend.ts`. In shared-ui: `confirm-delete-dialog.tsx`, `compact-long-press-menu.tsx`. |
| `overlay-trigger` ([source](../../packages/shared-ui/src/components/ui/overlay-trigger.ts)) | `getOverlayTriggerClassName(className?)` (adds `select-none`), `blurActiveKeyboardInputWithin(container)`, `blurActiveKeyboardInputBeforeOverlayOpen()`, `blurActiveKeyboardInputBeforeOverlayClose()`, `preventOverlayTriggerSelection(event)`, `isLastInputKeyboard()` | Blurs a focused text field before an overlay opens or closes, so a phone keyboard closes, and tracks whether the last input was a key or a pointer. | 4: `apps/app/src/components/pickers/BranchPicker.tsx`, `apps/app/src/components/promptbox/PromptBoxInternal.tsx`, `apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx`, `plugins/environment-project-checkout/app.tsx`. In shared-ui: `select.tsx`, `tooltip.tsx`, `responsive-overlay.tsx`, `drawer.tsx`, `branch-picker-primitives.tsx`. |
| `question-form-host` ([source](../../packages/shared-ui/src/components/ui/question-form-host.tsx)) | types `QuestionShortcut`, `QuestionNoteEditorProps`, `QuestionFormHost`; `QuestionFormHostProvider`, `useQuestionFormHost()` | Lets the host give [Question form](components/question-form.md) its option shortcuts, a choice handler and a submit hint. The plugin item reads the host through `experimental_useQuestionFormHost`. | 3: `apps/app/src/components/thread/user-questions/ThreadQuestionFormHost.tsx`, `apps/app/src/lib/plugin-frontend.ts`, `apps/app/src/lib/plugin-sdk-app-impl.tsx`. In shared-ui: `question-form.tsx`. |
| `question-form-state` ([source](../../packages/shared-ui/src/components/ui/question-form-state.ts)) | types `QuestionOption`, `Question`, `QuestionAnswer`, `QuestionAnswerState`, `QuestionFormState`, `QuestionShortcutChoice`; `createInitialFormState`, `answerStateFor`, `isQuestionAnswered`, `buildQuestionAnswers`, `resolveQuestionShortcutChoice` | The data and pure functions behind Question form. | 4: `apps/app/src/components/thread/decision-view/DecisionContextPane.tsx`, `useThreadDecisionRequest.ts`, `apps/app/src/components/thread/user-questions/native-question-answering.ts`, `provider-question-answering.ts`. In shared-ui: `question-form.tsx`, `question-form-draft.ts`. |
| `resource-edit-prompt` ([source](../../packages/shared-ui/src/components/ui/resource-edit-prompt.ts)) | `buildPluginEditThreadPrompt({ name, path })` | Returns `Edit the Omnyo plugin "<name>" at <path>. I want to `. | 1: `apps/app/src/views/ToolsView.tsx` |
| `resource-route-label` ([source](../../packages/shared-ui/src/components/ui/resource-route-label.ts)) | `RESOURCE_ROUTE_LABEL_EVENT` (`"omnyo:resource-route-label"`), `useResourceRouteLabel(label, routeKey?)` | Tells the app shell the title of the resource a page shows, through a window event, and clears it on unmount. `resource-list` re-exports the hook. | 2: `apps/app/src/components/layout/AppLayout.tsx` (listens), `plugins/team-chat/app.tsx`. In shared-ui: `resource-list.tsx`. |
| `sortable-motion` ([source](../../packages/shared-ui/src/components/ui/sortable-motion.ts)) | type `SidebarSortableDragBindings`, `useSidebarSortable({ id, disabled, displace = true })` returning `{ dragBindings, isOver, setNodeRef, style }` | `useSortable` from dnd-kit with the motion tokens: the `SORTABLE_TRANSITION` (250 ms, `smooth`; none under reduced motion), a lifted row at `z-index: 100` and `opacity: 0.8` while it drags. With `displace: false` the row neither moves nor lifts. | 3: `apps/app/src/components/secondary-panel/NewTabActions.tsx`, `apps/app/src/components/settings/SidebarFooterSettings.tsx`, `apps/app/src/components/sidebar/AppNavRail.tsx`. In shared-ui: `sidebar-visibility-customize.tsx`. |
| `use-dialog-state` ([source](../../packages/shared-ui/src/components/ui/use-dialog-state.ts)) | `useDialogState<T>()` returning `{ isOpen, target, setTarget, onOpen, onClose, onOpenChange }` | Holds the item a dialog is open for; `null` means closed. | 4: `apps/app/src/components/project/ProjectActionsProvider.tsx`, `apps/app/src/components/thread/ThreadActionsProvider.tsx`, `apps/app/src/hooks/useLocalPathPicker.tsx`, `apps/app/src/views/thread-detail/useThreadGitActions.ts` |
| `use-drag-click-suppression` ([source](../../packages/shared-ui/src/components/ui/use-drag-click-suppression.ts)) | type `ConsumeDragClickSuppression`, `useDragClickSuppression()` returning `beginDragClickSuppression`, `clearDragClickSuppressionSoon`, `consumeDragClickSuppression` | Swallows the click that ends a drag, for 350 ms. | 1: `apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx`. In shared-ui: `use-reorder-dnd.ts`. |
| `use-reorder-dnd` ([source](../../packages/shared-ui/src/components/ui/use-reorder-dnd.ts)) | `reorderCollisionDetection`, types `UseReorderDndArgs`, `ReorderDndContextProps`, `UseReorderDndResult`; `useReorderDnd({ onDragEnd, onDragStart?, onDragMove?, onDragOver?, onDragCancel?, collisionDetection?, touchSensor?, axis = "vertical", measuring? })` | Props for a dnd-kit `DndContext` that reorders a list: mouse starts after 8 px, touch after 200 ms within 6 px, keyboard with sortable coordinates; locks to the vertical axis unless `axis="free"`; suppresses the click after a drag. Returns `{ dndContextProps, consumeClickSuppression, onClickCapture }`. | 2: `apps/app/src/components/secondary-panel/NewTabActions.tsx`, `apps/app/src/components/settings/SidebarFooterSettings.tsx`. In shared-ui: `use-sidebar-reorder-dnd.ts`. |
| `use-sidebar-reorder-dnd` ([source](../../packages/shared-ui/src/components/ui/use-sidebar-reorder-dnd.ts)) | `useSidebarReorderDnd(args)` (the same arguments, with a required `touchSensor`) | `useReorderDnd` that also sets `data-sidebar-dragging` on `body` while a drag runs. | 1: `apps/app/src/components/sidebar/AppNavRail.tsx`. In shared-ui: `sidebar-visibility-customize.tsx`. |

## In use, without a page

| Module | Exports | What it is | Importers | Notes |
| --- | --- | --- | --- | --- |
| `branch-picker-primitives` ([source](../../packages/shared-ui/src/components/ui/branch-picker-primitives.tsx)) | `BRANCH_PICKER_CONTENT_CLASS_NAME`, `BranchPickerSectionHeader`, `BranchPickerRow`, `BranchPickerSearch`, `BranchPickerPopover` | The parts of the branch picker: a popover with a search field, sticky section headers and rows. Manifest: "Parts of the branch picker. See Pickers, Branch picker." | 3: `apps/app/src/components/pickers/BranchPicker.tsx`, `plugins/environment-git-worktree/app.tsx`, `plugins/environment-project-checkout/app.tsx` | Build a branch picker from these, not from a popover and rows. |
| `carousel` ([source](../../packages/shared-ui/src/components/ui/carousel.tsx)) | type `CarouselApi`, `Carousel`, `CarouselContent`, `CarouselItem`, `CarouselPrevious`, `CarouselNext` | shadcn's carousel on `embla-carousel-react`. Manifest: "One use, in onboarding. Not a general component yet." | 1: `apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx` | The one use is the plugin marketplace listing, not onboarding. |
| `icon-extended` ([source](../../packages/shared-ui/src/components/ui/icon-extended.tsx)) | `EXTENDED_ICON_MAP` | The extra glyphs. Importing the file registers them. `Icon` loads it lazily through `preloadExtendedIcons()`. Manifest: "Extra glyphs. Icon lists them." | 5, all side-effect imports (`import "@omnyo/shared-ui/icon-extended"`): `apps/app/src/components/settings/ProjectsSettingsSection.tsx`, `apps/app/src/views/ProjectDetailSettingsView.tsx`, `SettingsView.tsx`, `SplitWorkspaceRoute.tsx`, `ToolsView.tsx` | No registry item: a plugin's `Icon` draws from the host's registry. Names are on [Icon](components/icon.md). |
| `image-lightbox` ([source](../../packages/shared-ui/src/components/ui/image-lightbox.tsx)) | `IMAGE_TRANSPARENCY_CHECKER_STYLE`, `getImageLightboxKeyAction`, `getWrappedImageIndex`, `ImageLightbox` | Full-window image viewer with zoom, previous and next. Manifest: "Full-window image viewer. See App parts, Image lightbox." | 2: `apps/app/src/components/ui/image-lightbox.tsx` (re-export), `standalone-plugins/canvas/components/media.tsx` | Described on [App parts](app-parts.md). |
| `mcp-elicitation-form` ([source](../../packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx)) | type `McpElicitationSubmission`, `useMcpElicitationSubmission({ submit, cancel })`, `McpServerHeading`, `McpElicitationStatus`, `McpElicitationForm(props: PluginPendingInteractionProps)` | The form a provider plugin shows for an MCP elicitation request. Manifest: "Needs a live MCP request. See Plugins, Codex MCP elicitation." | 2: `plugins/provider-claude-code/app.tsx`, `plugins/provider-codex/app.tsx` | |
| `mcp-elicitation-field` ([source](../../packages/shared-ui/src/components/ui/mcp-elicitation-field.tsx)) | type `McpFormDraftValue`, `McpElicitationField` | One field of that form, built from `input`, `checkbox`, `radio-group` and `label`. Manifest: "Drawn by the MCP elicitation form." | Only `mcp-elicitation-form.tsx` | |
| `video-preview` ([source](../../packages/shared-ui/src/components/ui/video-preview.tsx)) | `VideoPreview` | Inline video preview frame and fallback state. Manifest: "Inline video preview card. Internal shared media helper." | 2: `apps/app/src/components/ui/markdown-preview.tsx`, `standalone-plugins/canvas/components/node.tsx` | |
| `voice-input-textarea` ([source](../../packages/shared-ui/src/components/ui/voice-input-textarea.tsx)) | type `VoiceInputTextareaProps`, `VoiceInputTextareaProvider`, `VoiceInputTextarea({ value, onValueChange, onVoiceInputActiveChange?, ...textarea props })` | A text box that takes dictation when the host provides one. Without a provider it renders a plain `textarea` with no styling. The plugin item is `experimental_VoiceInputTextarea` from the SDK. Manifest: "Needs a microphone session. See Promptbox, Prompt box internal." | 4: `apps/app/src/components/promptbox/VoiceInputTextarea.tsx`, `apps/app/src/components/thread/decision-view/DecisionView.tsx`, `apps/app/src/components/thread/user-questions/ThreadQuestionFormHost.tsx`, `apps/app/src/lib/plugin-frontend.ts`. In shared-ui: `question-form.tsx`. | Team Chat uses the SDK export directly (`plugins/team-chat/app/MessageComposer.tsx`). |

## App panels

| Module | Exports | What it is | Importers |
| --- | --- | --- | --- |
| `sidebar-customize-panel` ([source](../../packages/shared-ui/src/components/ui/sidebar-customize-panel.tsx)) | `SidebarCustomizePanel({ title, variant: "compact" \| "card", onDone, autoFocusDone?, testIdPrefix?, children })` | The frame of the sidebar's customize mode, with a Done button. Manifest: "One app panel. See Sidebar, Shell." | 2: `apps/app/src/components/sidebar/SidebarNavigationCustomize.tsx`, `SidebarVisibilityControls.tsx`. In shared-ui: `sidebar-visibility-customize.tsx`. |
| `sidebar-visibility-customize` ([source](../../packages/shared-ui/src/components/ui/sidebar-visibility-customize.tsx)) | types `SidebarVisibilityItem`, `SidebarActivationModifiers`; `SidebarVisibilityCustomize({ items, listLabel, visibleIds, onVisibleChange, onReorder, onDone, touchSensor, variant, title, onActivate?, onExit?, testIdPrefix? })` | The list of sidebar places to show, hide and reorder. Manifest: "One app panel. See Sidebar, Shell." | 2: `apps/app/src/components/sidebar/SidebarNavigationCustomize.tsx`, `SidebarVisibilityCustomize.tsx` |
| `thread-list-empty-state` ([source](../../packages/shared-ui/src/components/ui/thread-list-empty-state.tsx)) | `NO_THREADS_MESSAGE` (`"No threads"`), `ThreadListEmptyState({ message?, showIcon = true, className? })` | `EmptyState` with the `MessageSquare` icon at 14 px and `text-xs leading-4 text-subtle-foreground`. Manifest: "One app list. See Sidebar, Thread list states." | 1: `apps/app/src/components/commands/ThreadSearchPaletteMode.tsx` |

## Files that are not modules

These files are in the registry, so plugins receive them with the component
that needs them, but the app cannot import them on their own. The catalog test
does not list them because they are neither app exports nor `uiItems`.

| File | Exports | Used by |
| --- | --- | --- |
| [`hooks/use-return-focus.ts`](../../packages/shared-ui/src/components/ui/hooks/use-return-focus.ts) | `useReturnFocus()` returning `{ captureFocus, returnFocus }` | `confirm-delete-dialog.tsx`, `rename-dialog.tsx`: a dialog with no trigger of its own sends focus back to what had it, unless that element is gone or inside `aria-hidden` or `inert` |
| [`long-press-guards.ts`](../../packages/shared-ui/src/components/ui/long-press-guards.ts) | `TOUCH_LONG_PRESS_MS` (500), type `LongPressOrigin`, `trackLongPressScrolls`, `beginLongPress`, `isLongPressStill`, `isLongPressIntact` | `compact-long-press-menu.tsx`: a long press starts only when no scroller around the element is moving, and opens the menu only if the element moved 10 px or less on screen and is still under the finger |
| [`media-surface.tsx`](../../packages/shared-ui/src/components/ui/media-surface.tsx) | `fittedStyle`, `MediaSurface` | `image-lightbox.tsx`, `zoomable-image.tsx`, `video-preview.tsx`: shared media frame helper inside `shared-ui` (not exported in `package.json` or the registry) |
| [`question-form-draft.ts`](../../packages/shared-ui/src/components/ui/question-form-draft.ts) | `useQuestionFormDraft(draftKey, questions)` | `question-form.tsx`: keeps unsent answers in `localStorage` under `omnyo.question-draft.v1:<draftKey>` (and reads the old `bb.question-draft.v1:` key) |
| `resource/atoms.tsx`, `collection.tsx`, `detail-controls.tsx`, `detail-sections.tsx`, `detail-shell.tsx`, `row.tsx`, `toolbar.tsx` | Re-exported by `resource-list` | [Resource list](components/resource-list.md) |

The registry also swaps five files for plugin flavors in
[`packages/plugin-registry/flavors/components/ui`](../../packages/plugin-registry/flavors/components/ui):
`icon`, `native-context-menu`, `native-presentation-context`,
`question-form-host` and `voice-input-textarea`.

One registry item has no shared-ui source at all:
`r/tiptap-markdown-extensions.json` installs
[`packages/plugin-registry/items/lib/tiptap-markdown-extensions.ts`](../../packages/plugin-registry/items/lib/tiptap-markdown-extensions.ts)
at `@/lib/tiptap-markdown-extensions` (`pluginLibItems` in
`packages/plugin-registry/registry.json`). It exports
`createTiptapMarkdownExtensions(deps)`, which returns `{ TightTaskList,
MarkdownTaskInput, MarkdownTable }`, the three builders `createTightTaskList`,
`createMarkdownTaskInput` and `createMarkdownTable`, and the types
`TiptapAttributeSpec`, `MarkdownTaskInputDeps`, `MarkdownTableNode`,
`TableMarkdownState` and `MarkdownTableDeps`, for plugins that edit Markdown
with Tiptap. `plugins/docs/editor-extensions.ts` and
`plugins/tasks/editor/extensions.ts` use it. It draws nothing and is not in
`CATALOG_EXCLUSIONS`.

## Hand-written copies

Code that rebuilds one of these modules instead of importing it. Counts are
from 17 December 2026, outside shared-ui, tests and stories. The first one is a
migration family; the rest are candidates for the lead to accept or drop.

| Family | Use instead | How to recognise it | Sites |
| --- | --- | --- | --- |
| [Notices](migration/notices.md), `alert` kind | [Notice](components/notice.md) | `from "@/components/ui/alert"` or `"@omnyo/shared-ui/alert"` | 6 files, 11 elements ([above](#alert)) |
| `media-query-reads` (candidate) | `useMediaQuery`, `usePointerCoarse`, `useIsCompactViewport`, `getMediaQuerySnapshot`, `prefersReducedMotion()` | `matchMedia\??\.?\(` | 17 lines. Reduced motion read once: `standalone-plugins/chime/client-audio.ts:104`, `standalone-plugins/canvas/components/project.tsx:1096`, `panel.tsx:494`, `world.tsx:1529`, `apps/app/src/components/onboarding/OnboardingIntro.tsx:24`. Coarse pointer read once: `apps/app/src/lib/diff-worker-pool.ts:60`, `apps/app/src/hooks/realtime-cache-effects.ts:61`, `apps/app/src/hooks/cache-owners/boot-cache-owner.ts:252`, `standalone-plugins/canvas/components/node-measurement.ts:15`, `standalone-plugins/glance/components/card.tsx:1159`. A listener by hand: `standalone-plugins/chat-topics/components/task-manager.tsx:64` (`max-width: 640px`), `plugins/plugin-api-docs/src/product-map.tsx:866` and `:919` (`max-width: 767px`). Leave alone: `plugins/browser-automation/smoke-visuals.ts:112` (a script string), `plugins/inline-vis/frame-runtime.ts:35` (runs in the frame), `plugins/automations/src/bot-connector-reply.tsx:342` and `profile-intake.tsx:241` (compare the width before and after a history move) |
| `random-uuid` (candidate) | `createRandomUuid()` from `lib/random-uuid` | `crypto\.randomUUID\(` in code that runs in the window | 33 lines in 26 files outside `server.ts`, `host.ts` and the SDK's test harness (`packages/plugin-sdk/src/testing/app.tsx`), such as `apps/app/src/components/secondary-panel/NewTabContentSearch.tsx:224`, `plugins/team-chat/app/BotPanel.tsx:659`, `plugins/automations/workflow-panel.tsx:192`, `standalone-plugins/report-bug/app.tsx:345`, `standalone-plugins/workspace-github/app.tsx:629`. Forkable plugins cannot import `lib/random-uuid` until it has a registry item. Check each file runs in the window before you move it. |
| `minute-clock` (candidate) | `useMinuteNow()` | A `useState(() => Date.now())` with `setInterval(() => setNow(Date.now()), 30_000)` or `60_000` | 6: `plugins/account-usage/components/usage-panel.tsx:15` (`useNow(30_000)`), `apps/app/src/components/settings/UpdatesSettingsSection.tsx:2011` (`useNow(30_000)`), `plugins/scheduled-send/app.tsx:260`, `plugins/push-notifications/chat-notices.tsx:793` (`CLOCK_MS = 30_000`), `standalone-plugins/chat-topics/components/feed.tsx:1929` (60 s), `standalone-plugins/state-machines/src/ui/primitives.tsx:293` (`useNow(active, intervalMs = 1000)`, called with 30 s at eight sites and 60 s in `screens/Versions.tsx`; `instance/InstanceScreen.tsx` keeps the 1 s default and stays). Leave alone: one-second countdowns (`AddMachineDialog.tsx:533`, `ThreadContinueControl.tsx:252`, `plugins/connect/app.tsx:590`, `standalone-plugins/project-actions/app.tsx:32`). |
| `document-visibility` (candidate) | `useDocumentVisibility()` | `useState(!document.hidden)` kept up to date by an `addEventListener("visibilitychange"` listener | 3 keep a flag: `plugins/memory/bot-knowledge-panel.tsx:57`, `plugins/automations/src/bot-suggestion-inbox.tsx:556`, `plugins/automations/src/recipe-chooser.tsx:842`. 34 files listen to `visibilitychange` in all, counting `apps/app/src/lib/document-visibility.ts`; the rest act on the event (refresh, pause polling, flush a draft) and stay. The app has a second module, `apps/app/src/lib/document-visibility.ts`. |
| `hover-reveal` (candidate) | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` | `\[@media\(hover:none\)\]:opacity-100` or `pointer-coarse:opacity-100` on an `opacity-0 group-hover:opacity-100` action | The first on 12 lines in 7 files (`apps/app/src/views/home-orientation/HomeOrientation.tsx:249`, `apps/app/src/components/notifications/NotificationCenter.tsx:65`, `apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx:1045`, `:1245` and `:1386`, `apps/app/src/components/ui/tab-pill.tsx:23`, `:143` and `:148`, `apps/app/src/components/secondary-panel/NewTabActions.tsx:79`, `apps/app/src/components/secondary-panel/info/info-list.tsx:125`, `plugins/team-chat/app/ChatSidebar.tsx:1130` and `:1145`); the second on 8 lines in 5 files (`plugins/inline-vis/app.tsx:621`, `plugins/team-chat/app/ChatSidebar.tsx:1130` and `:1145`, which carry both, `plugins/tasks/views/work/sidebar.tsx:79` and `:85`, `apps/app/src/components/sidebar/RailToolsLauncher.tsx:257`, `standalone-plugins/report-bug/app.tsx:872` and `:947`) |
| `reorder-dnd` (candidate) | `useReorderDnd` (and `useSidebarSortable`) | `useSensor\((PointerSensor\|MouseSensor)` outside shared-ui | 4, each starting a drag after 4 px instead of 8 px: `plugins/account-pool/app.tsx:1418`, `apps/app/src/components/settings/sortable-settings-rows.tsx:69`, `apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx:1601`, `apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx:298` (already uses `useDragClickSuppression`) |
| `portal-scope` (candidate) | `usePortalScopeProps()` | `createPortal(` with a hand-written `data-omnyo-portaled-overlay=""`, or with no scope attributes | 4 hand-written: `standalone-plugins/glance/components/companion.tsx:404`, `standalone-plugins/self-improvement/app.tsx:724`, `standalone-plugins/skill-discovery/pack-import-popover.tsx:310`, `apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx:176`. 4 with none: `plugins/storage-retention/src/worktrees/sidebar.tsx:435` and `:503`, `standalone-plugins/canvas/components/fullscreen.tsx:42`, `standalone-plugins/chat-topics/app.tsx:640`. The app's `TimelineSelectionMenu.tsx` uses a second `usePortalScopeProps` from `apps/app/src/lib/portal-scope.ts`. Seven more `createPortal` calls in the app mount into an app slot, a drag overlay or the shortcut overlay (which sets its own attribute) and are not counted, such as `ThreadDetailPromptArea.tsx:2095`, `ThreadCompanions.tsx:199` and `SecondaryPanelTabStrip.tsx:780`. |
| `sidebar-row-classes` (candidate) | `SIDEBAR_ROW_SELECTED_STATE_CLASS`, `SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS`, `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` | A literal `omnyo-sidebar-(hover-actions-row\|selected-row\|open-in-split-row)` in a `className` | 6 classes: `standalone-plugins/branch-tree/app.tsx:291`, `standalone-plugins/chat-groups/app.tsx:407`, `standalone-plugins/chat-topics/app.tsx:415` (two), `plugins/theme-preview/mock-frame.tsx:147` and `:148`. 4 more are CSS selectors and can stay: 3 in `plugins/ask-user-question/src/sidebar/` and `standalone-plugins/chat-topics/app.css:2841`. `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` needs a package export before standalone plugins can import it. |

`useDialogState` has many look-alikes (43 `open={x !== null}` in `.tsx`), but
the manifest records it as behaviour and no rule asks for it, so it is not
listed as a family.

## Open questions

- **How standalone plugins import shared-ui.** All 20 standalone plugins in
  this repository with UI import `@omnyo/shared-ui/<module>` through a
  `"@omnyo/shared-ui": "workspace:*"` dependency, while the component pages
  say standalone plugins install the registry item. **Until decided:** a
  standalone plugin in this repository imports `@omnyo/shared-ui/<module>`, as
  the 20 do; a forkable plugin (`scripts/forkable-plugins.json`) or one built
  outside the repository installs the registry item and imports
  `@/components/ui/<module>`.
- **`sidebar-hover-actions` has no package export.** It is a registry item
  but not in `packages/shared-ui/package.json`, so the app and in-repo
  standalone plugins cannot import it, and `chat-groups/app.tsx:407`,
  `branch-tree/app.tsx:291` and `chat-topics/app.tsx:415` write
  `omnyo-sidebar-hover-actions-row` by hand. **Until decided:** a bundled
  plugin imports `@/components/ui/sidebar-hover-actions`; a standalone plugin
  in this repository keeps the class string; app code uses
  `sidebar-row-classes`.
- **`lib/random-uuid` has no registry item**, so forkable plugins and the
  Attachments example call `crypto.randomUUID()`, which fails on plain-HTTP
  origins. **Until decided:** app code and in-repo standalone plugins import
  `@omnyo/shared-ui/lib/random-uuid` (as `chat-topics` and `glance` do), a
  bundled plugin `@/lib/random-uuid`; a forkable or outside plugin keeps
  `crypto.randomUUID()`.
- **Two `usePortalScopeProps`.** The app's `apps/app/src/lib/portal-scope.ts`
  reads `PluginContext` and sets no retention scope; shared-ui's
  (`lib/portal-scope.ts`) reads the retention context, and every shared
  overlay uses it. `TimelineSelectionMenu.tsx:13` uses the app's,
  `image-lightbox.tsx:15` shared-ui's. **Until decided:** new code uses
  shared-ui's; leave `TimelineSelectionMenu` as it is.
- **Two document visibility modules.** `apps/app/src/lib/document-visibility.ts`
  also listens to `pageshow` and `focus` (7 app importers);
  `useDocumentVisibility` listens only to `visibilitychange`. **Until
  decided:** app code keeps `@/lib/document-visibility`; plugin code uses
  `useDocumentVisibility`, as the hand-written copies table says.
- **`VoiceInputTextarea` without a host** renders a bare `textarea` with only
  the caller's props (`voice-input-textarea.tsx:39–44`), none of the
  `Textarea` classes. **Until decided:** pass the field's full classes in
  `className`, as `QuestionForm` does, and use it only where a host provides
  dictation (the app's `ThreadQuestionFormHost`, or the SDK's
  `experimental_VoiceInputTextarea` in a plugin); use `Textarea` everywhere
  else.

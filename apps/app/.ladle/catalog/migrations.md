# What still has to move onto the library

Each row names the one component to use and the places that still build their
own. The counts come from an audit of commit `14c08c421e` on 16 December 2026,
so search again before you start a row. When you finish one, delete it.

App code imports from `@omnyo/shared-ui/<name>`. Plugins import from
`@/components/ui/<name>`. A row marked **App only** has no shared owner yet.

## Components

| Family                   | Use                                        | Still hand-written in                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Icon buttons             | `button`, sizes `icon-xs` and `icon-sm`    | About 41 raw or resized buttons in the app, such as `GitDiffCardHeader`, `ThreadStorageSection`, `ModelPickerMatrix` and `AttachmentPreview`. The Team Chat formatting toolbar has no focus ring and 24 px touch targets. |
| Buttons in plugins       | `button`                                   | `standalone-plugins/skill-discovery`, `standalone-plugins/sentry` and Team Chat each keep a button style of their own.                                                                                                    |
| Copy buttons             | `copy-button`                              | The app's `components/ui/copy-button.tsx` and `useCopyFeedback` differ: one confirms for 2 s, the other for 1.5 s.                                                                                                        |
| Search fields            | `search-field`                             | `ModelReasoningPicker`, `GitDiffToolbar`, the shared resource toolbar, Workdesk and Canvas.                                                                                                                               |
| Selects in plugins       | `select`                                   | More than 130 raw `<select>` elements, most of them in State Machines, Tasks publication settings and Storage Retention.                                                                                                  |
| List rows                | `list-row`                                 | The Tasks work and settings sidebars, the Automations bot list, the Team Chat conversation list and Skill Discovery. They use three corner sizes and three selected fills.                                                |
| Segmented controls       | `segmented-control`                        | Workdesk, Canvas, Glance, Automations, State Machines and the Tasks top bar.                                                                                                                                              |
| Option cards             | `option-display`, `question-form`          | `DecisionView` copies the card twice. `MachineSettingsView` has a third version that ignores the arrow keys.                                                                                                              |
| Attachments              | `attachment-chip`                          | `promptbox/AttachmentPreview` (open in #180), `ConversationAttachments` and the Tasks detail view.                                                                                                                        |
| Navigation strip         | `nav-strip`                                | `AppNavRail` and `RailButton`. #178 replaces both, so move them after it lands.                                                                                                                                           |
| Closeable tabs           | **App only**                               | `PaneTabStrip` and `TabPill` put the close button on opposite sides.                                                                                                                                                      |
| Cards                    | `card`                                     | About 35 hand-written surfaces, such as `MachinesSettingsSection`, `TerminalOutputBlock` and `RouteErrorBoundary`.                                                                                                        |
| Notices                  | `notice`, `load-error`                     | `SharePopover`, `ThreadCommentsPanel`, `GitHubAppSettingsSection`, `TeamSettingsPage`, `AddPluginDialog`, `ModelPickerMatrix`, Glance, Workdesk and Sentry.                                                               |
| Empty and loading states | `empty-state`, `delayed-loading`           | At least 17 paragraphs in the app, and lists in Sentry, Workdesk, Canvas and Storage Retention. Several plugins show loading text at once instead of after the delay.                                                     |
| Count badges             | `SECTION_COUNT_CLASS` in `section-header`  | 7 places in the app and 12 in plugins.                                                                                                                                                                                    |
| Label chips              | `badge`, `pill`, `meta-chip`, `status-row` | `SettingsBadge`, `TurnGitPill`, the new-chat chips, and the State Machines `Pill` and `Chip`.                                                                                                                             |
| Collapsible sections     | `section-header`                           | The inspector's `InfoSection`. `SettingsSection` is app only and has a copy in a plugin.                                                                                                                                  |
| Key and value rows       | **App only**                               | `DetailRow`, `SettingsDetailRow` and four `<dl>` grids.                                                                                                                                                                   |
| Keycaps                  | `kbd`                                      | `AppCommandShortcutOverlay`, `AppCommandShortcutHint`, `DecisionView` and Workspace GitHub.                                                                                                                               |
| Spinners                 | **No owner**                               | 139 uses of `animate-spin` in 85 files, with different sizes and no status for screen readers.                                                                                                                            |

## Known gaps in shared components

These are open questions or larger changes, so they were left alone.

| Component                       | Gap                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `dialog`                        | It has no height limit of its own on desktop, so a long body needs its own scroll area. A long title can run under the close button. |
| `dropdown-menu`, `context-menu` | Rows are 24 to 27 px tall on a tablet, below a comfortable touch target. `menu-metrics.test.ts` fixes the current sizes.             |
| `badge`, `pill`                 | Two components draw the same label. Merge them into one.                                                                             |
| `select`                        | Its trigger is 36 px on a phone and `input` is 40 px, so a form row does not line up.                                                |
| `notice`                        | `active` and `pending` look the same.                                                                                                |
| `file-drop-zone`                | It takes one file at a time.                                                                                                         |
| `prompt-stack-disclosure`       | Its card clips the focus ring of the controls at its edge.                                                                           |
| `resource-list`                 | Its loading state shows at once instead of after the usual delay.                                                                    |

## Foundations

| Role           | Use                        | Still off it                                                                                                                                                       |
| -------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Focus          | `focus-ring`               | 126 hand-written `ring-*` lines in `apps/app`. Plugins have more.                                                                                                  |
| Text size      | `text-caption`, `text-2xs` | 49 uses of `text-[11px]` and 21 of `text-[10px]`. They ignore the larger phone sizes.                                                                              |
| Motion         | `motion`                   | 99 plugin styles repeat a token's value as a fallback, and some of those values are wrong.                                                                         |
| Borders        | `border-border-hairline`   | 36 uses of `border-border/N`.                                                                                                                                      |
| Control height | `coarse-pointer-sizing`    | The 28 px and 36 px pair is written five ways. `Input` is 40 px on phones and `Button` is 36 px.                                                                   |
| Touch targets  | No token yet               | Sizes of 32, 36, 40 and 44 px. `menu-metrics.test.ts` fixes menu rows at 32 px.                                                                                    |
| Layers         | No token yet               | Shared overlays use `z-50`. App overlays use 60 to 100. Only the app has `APP_OVERLAY_LAYER`.                                                                      |
| Status fills   | No token yet               | Warning and success have no surface token, so `Notice` and `Alert` use different fills.                                                                            |
| Unused         | Remove                     | `--shadow-2xl`, `--shadow-x`, `--shadow-y`, `--shadow-blur`, `--shadow-spread`, `--shadow-opacity`, `--material-drawer-*`, `--brand-discord` and `--text-numeral`. |

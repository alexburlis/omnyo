# Field labels

Target: [Label](../components/text-field.md#label) for the name of a control.

Use this page for the text that names a field. The field keeps its own
recipe. If replacing a checkbox or switch also replaces its label, do both
in one change and regenerate both inventories. A [label chip](label-chips.md)
names an object, not a control.

## Spot it

| Source | Example | What changes |
| --- | --- | --- |
| A sibling with `htmlFor` | [Add plugin](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx), Source | Swap only the label. |
| A visually hidden name | [Unlock overlay](../../../apps/app/src/components/LocalAuthUnlockOverlay.tsx), Local access token | Keep `sr-only` and the existing ID. |
| A wrapper around a field | [Automations](../../../plugins/automations/src/bot-event-rule.tsx), conditional fields | Keep visibility, spacing and keys on a wrapper. Connect the name to the field inside. |
| A row with a description or icon | [Sidebar tools](../../../apps/app/src/components/sidebar/SidebarNavigationCustomize.tsx) | Keep the row layout, hit area and focus style. Make only the name label the control. |

## Recipe

Import `Label` from `@omnyo/shared-ui/label` in the app, or
`@/components/ui/label` for a forkable plugin. Follow the [package table](README.md#packages)
for other plugins. A fork needs [label.json](../../../packages/plugin-registry/r/label.json)
and `@radix-ui/react-label`.

1. Reuse an existing ID. Otherwise call React's `useId()` once per field at
   the top of its component. For a list, extract a row component or derive
   a unique ID from a stable key and one prefix outside the loop.
2. Keep the same text and point `htmlFor` at the focusable control. For a
   [Select](../components/select.md), put the ID on `SelectTrigger`.
   Preserve an existing `aria-label` or `aria-labelledby` when it supplies
   the accessible name. For example, Add plugin displays “Source” while the
   field's accessible name is “Plugin source”.
   Move helper text and errors outside the label and preserve their IDs in
   `aria-describedby`. Keep required and invalid state on the field.
3. Drop local type, weight and line-height overrides. `Label` supplies
   `text-sm font-medium leading-none`. Keep wrapping and placement. If the
   original label hid the whole field, move `hidden` to the group.
4. For a [checkbox](checkboxes.md) or [switch](switches.md), keep the
   control and its name as siblings. Preserve the full clickable text area.
   Never add a second click handler to toggle the value. Keep independent
   links or buttons outside the label. If no single field owns the text,
   use a heading or a `fieldset` with a `legend` for the group.

```tsx
// Before
<label className="block space-y-1">
  Title
  <Input value={title} onChange={rename} />
</label>

// After, with titleId = useId() at the top of the component
<div className="space-y-1">
  <Label htmlFor={titleId} className="block">Title</Label>
  <Input id={titleId} value={title} onChange={rename} />
</div>
```

For a local `Field` wrapper, follow [Plugin-local primitives](plugin-local-primitives.md#build-first)
first. Pass the same ID through both sides. A label beside arbitrary
`children` without `htmlFor` leaves the field unnamed.

## Leave alone

[Option cards](option-cards.md) replaces the whole radio tile. Keep the
Theme Preview specimen's palette and the API guide's illustration independent
of the form migration. A schema placeholder has no rendered control.

## Check your work

- Find the field by its existing accessible name. Click its label and verify
  focus or one toggle. Check that a disabled field stays unchanged.
- Render two copies. Each name must target its own field, including after
  reordering. Tab through once and check that help and errors are announced.
- Compare the Text field catalog example in light, dark and forced colours.
  On touch, check wrapping and row targets. Run the containing form's tests
  via [Running checks](README.md#running-checks), then refresh this page.

## Inventory

```inventory
{
  "rules": [
    {"id": "field-name", "tag": "label", "pattern": "", "unless": "TILE_CLASS|sd-source-card|stm-choice-card|cursor-pointer items-center gap-2\\.5 rounded-lg border px-3 py-2\\.5|items-center gap-2\\.5 rounded-md border px-3 py-2 text-left text-sm|items-start gap-2\\.5 rounded-lg border px-2\\.5 py-2|items-start gap-3 rounded-lg border px-3 py-2\\.5 transition-colors|flex items-start gap-3 rounded-md border p-3", "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "re:/testing/", "plugins/theme-preview/", "plugins/plugin-api-docs/src/wireframes.tsx"], "note": "Move the field name to `Label`. Preserve the control ID and the wrapper’s layout. Option cards owns the radio tiles."},
    {"id": "specimen-label", "tag": "label", "pattern": "", "paths": ["plugins/theme-preview/specimens.tsx", "plugins/plugin-api-docs/src/wireframes.tsx"], "leave": true, "note": "The example draws the product or previews the palette with specimen styles."},
    {"id": "schema-example", "tag": "label", "pattern": "", "paths": ["plugins/omnyo-account/src/schemas.ts"], "fileTypes": ["ts"], "leave": true, "note": "The placeholder in the example gate URL is plain text."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**437 matching lines in 126 files** (app 55 · plugins 208 · standalone plugins 174).

### `field-name` — 437 elements in 126 files

Move the field name to `Label`. Preserve the control ID and the wrapper’s layout. Option cards owns the radio tiles.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 559 |
| [apps/app/src/components/dialogs/CheckoutDecisionForm.tsx](../../../apps/app/src/components/dialogs/CheckoutDecisionForm.tsx) | 270 |
| [apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) | 319 |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 758, 769, 776, 787, 844, 976 |
| [apps/app/src/components/LocalAuthUnlockOverlay.tsx](../../../apps/app/src/components/LocalAuthUnlockOverlay.tsx) | 99 |
| [apps/app/src/components/machines/MachineAccessPermissions.tsx](../../../apps/app/src/components/machines/MachineAccessPermissions.tsx) | 126, 144, 229 |
| [apps/app/src/components/machines/MachineRowControls.tsx](../../../apps/app/src/components/machines/MachineRowControls.tsx) | 40 |
| [apps/app/src/components/machines/MoveServerDialog.tsx](../../../apps/app/src/components/machines/MoveServerDialog.tsx) | 369, 495 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 955, 1140 |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | 354 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 93, 301, 310, 337, 355, 364, 372 |
| [apps/app/src/components/promptbox/CompactBeforeSendChip.tsx](../../../apps/app/src/components/promptbox/CompactBeforeSendChip.tsx) | 104 |
| [apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx) | 382 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 433, 477 |
| [apps/app/src/components/settings/CapabilityInventory.tsx](../../../apps/app/src/components/settings/CapabilityInventory.tsx) | 243, 292, 307 |
| [apps/app/src/components/settings/GitHubAppSettingsSection.tsx](../../../apps/app/src/components/settings/GitHubAppSettingsSection.tsx) | 437, 473, 486, 499, 516, 530 |
| [apps/app/src/components/settings/InstallCliSkillsDialog.tsx](../../../apps/app/src/components/settings/InstallCliSkillsDialog.tsx) | 88 |
| [apps/app/src/components/settings/InterfaceDetailSetting.tsx](../../../apps/app/src/components/settings/InterfaceDetailSetting.tsx) | 137 |
| [apps/app/src/components/settings/InterfaceOptions.tsx](../../../apps/app/src/components/settings/InterfaceOptions.tsx) | 35 |
| [apps/app/src/components/settings/MachineAccessSettings.tsx](../../../apps/app/src/components/settings/MachineAccessSettings.tsx) | 906, 966 |
| [apps/app/src/components/settings/MobileUpdateLogin.tsx](../../../apps/app/src/components/settings/MobileUpdateLogin.tsx) | 232 |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 709, 788, 798, 1065, 1106, 1122 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 598 |
| [apps/app/src/components/sidebar/glassy/glass-input.tsx](../../../apps/app/src/components/sidebar/glassy/glass-input.tsx) | 38 |
| [apps/app/src/components/sidebar/SidebarNavigationCustomize.tsx](../../../apps/app/src/components/sidebar/SidebarNavigationCustomize.tsx) | 107 |
| [apps/app/src/components/tools/PluginDetail.tsx](../../../apps/app/src/components/tools/PluginDetail.tsx) | 495 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 835, 870 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 202, 346 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 456, 643, 682, 755, 765 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 394, 637 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 253, 524, 560, 605, 618, 637, 659, 670, 685, 707, 760, 1156, 1187 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 131, 140, 644 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 189, 435, 630, 644, 693, 709, 721, 729, 738 |
| [plugins/automations/src/bot-schedule-panel.tsx](../../../plugins/automations/src/bot-schedule-panel.tsx) | 629, 649, 665, 676, 691, 718, 729, 748, 759, 772, 783 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 448, 509 |
| [plugins/automations/src/bot-suggestion-review.tsx](../../../plugins/automations/src/bot-suggestion-review.tsx) | 291 |
| [plugins/automations/src/bot-upkeep-view.tsx](../../../plugins/automations/src/bot-upkeep-view.tsx) | 137, 154, 166 |
| [plugins/automations/src/bot-webhook-panel.tsx](../../../plugins/automations/src/bot-webhook-panel.tsx) | 116 |
| [plugins/automations/src/connector-fields.tsx](../../../plugins/automations/src/connector-fields.tsx) | 239, 273, 292 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 408, 430, 446, 467, 604 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 125, 157, 206, 227, 245 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 447, 465 |
| [plugins/automations/src/private-selection.tsx](../../../plugins/automations/src/private-selection.tsx) | 200, 220 |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 610, 624, 651, 670, 709, 724, 792 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 718, 745, 754, 791, 798, 970, 1019, 1104, 1121 |
| [plugins/automations/src/slack-reply.tsx](../../../plugins/automations/src/slack-reply.tsx) | 233 |
| [plugins/automations/src/webhook-fields.tsx](../../../plugins/automations/src/webhook-fields.tsx) | 68, 108, 118, 132, 142, 156, 160, 168, 331, 342 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 136, 512, 593, 606, 1785, 1801, 1810, 1820, 1844 |
| [plugins/automations/workflow-research.tsx](../../../plugins/automations/workflow-research.tsx) | 296, 348, 496 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 290, 356, 375, 540, 551 |
| [plugins/browser-automation/visual-controls.tsx](../../../plugins/browser-automation/visual-controls.tsx) | 296 |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | 163, 507 |
| [plugins/chat-importer/src/ui/ExternalChats.tsx](../../../plugins/chat-importer/src/ui/ExternalChats.tsx) | 147 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 2807, 2862, 2872, 2881 |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | 550 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 53, 167 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 329 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 86, 97, 107, 120, 142, 155 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 240, 734, 890, 974 |
| [plugins/memory/bot-memory-receipt.tsx](../../../plugins/memory/bot-memory-receipt.tsx) | 32 |
| [plugins/memory/bot-remember.tsx](../../../plugins/memory/bot-remember.tsx) | 353, 362 |
| [plugins/side-chat/app.tsx](../../../plugins/side-chat/app.tsx) | 381 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1725, 1745 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 402, 423, 448 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1061 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 300, 333, 399 |
| [plugins/tasks/views/manage/shared.tsx](../../../plugins/tasks/views/manage/shared.tsx) | 122 |
| [plugins/tasks/views/work/deploy-source-dialog.tsx](../../../plugins/tasks/views/work/deploy-source-dialog.tsx) | 212 |
| [plugins/tasks/views/work/header.tsx](../../../plugins/tasks/views/work/header.tsx) | 119, 321 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 262, 286 |
| [plugins/tasks/views/work/milestone-dialog.tsx](../../../plugins/tasks/views/work/milestone-dialog.tsx) | 148, 159, 174 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 560, 581, 603, 634, 645, 662, 681, 692, 707, 727, 749, 778, 804, 827 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 1143, 1154, 1164 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 531, 545, 560, 571, 579, 590, 599, 609, 617, 628, 994, 1027, 1037, 1061, 1079, 1102, 1127, 1145, 1340 |
| [plugins/team-chat/app/ChannelProjectField.tsx](../../../plugins/team-chat/app/ChannelProjectField.tsx) | 25 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1365, 1381, 1415, 1529 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1277 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1064, 1136, 1416, 1425, 1445, 1484, 1703 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 83, 108, 121 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 274, 283 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 991, 1000 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 408, 417, 427, 442, 457, 468, 490, 506, 529, 537, 559, 570, 581, 593, 610, 931, 955, 969, 980, 993 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 771 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3013, 3427, 3448 |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | 194, 204, 227 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 501, 539, 550, 569 |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | 86, 114 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 250, 299 |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 328, 339, 356, 370, 399, 436, 486 |
| [standalone-plugins/inline-ui/plan-action.tsx](../../../standalone-plugins/inline-ui/plan-action.tsx) | 714 |
| [standalone-plugins/pursue/plan-settings.tsx](../../../standalone-plugins/pursue/plan-settings.tsx) | 77 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 751, 993 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 439, 830 |
| [standalone-plugins/sentry/src/ui/policy-control.tsx](../../../standalone-plugins/sentry/src/ui/policy-control.tsx) | 58 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 440, 462, 487, 505, 510, 532, 542, 553 |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | 119, 123, 127, 131, 140, 144, 157, 170, 179, 183, 190, 198, 206, 210, 215, 219, 228 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 537, 563, 578, 598, 614, 1114, 1127 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 368 |
| [standalone-plugins/skill-discovery/library-draft.tsx](../../../standalone-plugins/skill-discovery/library-draft.tsx) | 162 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 208, 227, 256, 267, 547, 557, 569, 576, 586, 600, 610, 617, 637, 642, 649 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 257, 267, 276, 288 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 816, 834, 1091, 1095, 1105, 1109 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 191 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 311, 332 |
| [standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx](../../../standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx) | 202, 219 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 61, 334 |
| [standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx](../../../standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx) | 205 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 19, 206 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 1447 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 187 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 283 |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | 228 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 302, 313 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 142, 161, 177, 190, 208, 225, 244, 252, 262, 383, 396, 411, 430, 450, 464, 483, 502, 521, 542, 550, 559, 573 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 380 |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 445, 466, 485 |
| [standalone-plugins/stats/components/stats-skeleton.tsx](../../../standalone-plugins/stats/components/stats-skeleton.tsx) | 24 |
| [standalone-plugins/stats/components/stats-speed.tsx](../../../standalone-plugins/stats/components/stats-speed.tsx) | 66 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 766, 857, 1250, 1273 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 382, 399, 405 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 744 |
| [standalone-plugins/workspace-github/components/investigation-entry.tsx](../../../standalone-plugins/workspace-github/components/investigation-entry.tsx) | 133, 220, 224 |
| [standalone-plugins/workspace-github/components/mention-card.tsx](../../../standalone-plugins/workspace-github/components/mention-card.tsx) | 77 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 359 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 437 |
| [standalone-plugins/workspace-github/components/review-follow-up.tsx](../../../standalone-plugins/workspace-github/components/review-follow-up.tsx) | 151 |

## Left alone on purpose

3 more sites match this family but stay as they are, for the reason in each rule. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `specimen-label` — 2 elements in 2 files

The example draws the product or previews the palette with specimen styles.

| File | Lines |
| --- | --- |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | 1098 |
| [plugins/theme-preview/specimens.tsx](../../../plugins/theme-preview/specimens.tsx) | 1146 |

### `schema-example` — 1 elements in 1 files

The placeholder in the example gate URL is plain text.

| File | Lines |
| --- | --- |
| [plugins/omnyo-account/src/schemas.ts](../../../plugins/omnyo-account/src/schemas.ts) | 16 |

<!-- inventory:end -->

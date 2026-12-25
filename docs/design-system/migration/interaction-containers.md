# Interaction containers

Target: [Button](../components/button.md) for a single action, [List row](../components/list-row.md) for a single row target, or the existing container for coordinated events.

A handler on a wrapper can serve every child. Replacing the wrapper with a
button can swallow text selection, move focus twice or put a button inside a
button. This page records which wrappers need to stay when their children
move. Check the [census](README.md#census) again after moving the children.

## Spot it

| Example | What the wrapper owns | What to keep |
| --- | --- | --- |
| [Changed file](../../../apps/app/src/components/secondary-panel/info/ChangesSection.tsx), `ChangedFileRow` | Clicking the diff bar invokes the same selection as the row target | One focus stop for the action and separate menu actions |
| [Machines](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx), `data-machine-row` | A click on blank row space opens the same detail as the name link | The link, nested actions and `targetsResourceAction` guard |
| [Needs you](../../../apps/app/src/views/NeedsYouPage.tsx), `data-needs-you-item` | Row keys, context menu and a pane drag outside nested controls | List semantics, key handling and the drag exclusion |
| [Canvas](../../../standalone-plugins/canvas/components/world.tsx) | Hit testing, pointer capture, pan and zoom | The viewport, minimap and independent zoom controls |

## Recipe

1. Trace the handler to its effect. For a new **standalone action** with
   no children that can take focus, use `<Button type="button" onClick={run}>`
   with the same accessible name. Follow [Buttons](buttons.md) for the
   variant and [Imports](README.md#imports) for the package. Remove the
   emulated button role, zero tab index and Enter or Space activation when
   the native button supplies them. A single row opener follows
   [List rows](list-rows.md). Keep a destination as a [link](link-buttons.md).
2. For a **second hit area**, keep one semantic target. Replace only the
   child control if its family calls for it. Preserve target filtering,
   selection checks, event propagation and the order of the capture and
   bubble phases. A pointer on a nested action must never also open the row.
3. For **keyboard groups**, preserve the group, its label and its focus
   model. Keep `aria-activedescendant` IDs stable. Retain the guards for
   text inputs, composition and already handled keys. Escape should act on
   the innermost open surface first. Keep focusable scroll regions reachable.
4. For **gesture surfaces**, preserve pointer IDs, capture, movement
   thresholds, release and cancellation. Keep the keyboard side of a
   resizer on the separator, distinct from its larger pointer target.
   Keep [tooltips](tooltips.md) on any disabled controls that explain why
   they cannot be used.

## Leave alone

The rules below identify the reviewed containers. A toolbar groups controls.
An editor, a zoom surface and a scroll area have their own input models.
An expandable preview may contain selectable or scrollable content.
Keep their current elements. When a new handler has no family, classify it
by its effect before extending a rule. The grid picker, tree and inline
activation cases are in [Menus and popovers](menus-and-popovers.md),
[List rows](list-rows.md) and [Link buttons](link-buttons.md).

## Check your work

Use [Running checks](README.md#running-checks) for the enclosing screen.
Exercise the action by click and keyboard and assert a single invocation.
Try a child button, a text selection, Escape with a child open, a touch
drag and a cancelled drag. Check focus returns to the same trigger, arrow
keys still move within the group, and the focus outline remains visible in
light, dark and forced colours. Compare migrated child controls with the
Button or List row catalog example.

## Inventory

```inventory
{
  "rules": [
    {"id": "composer-keyboard", "tag": "section|div", "pattern": "(?:data-panel-body=|data-composer-strip=).*onKeyDown=", "paths": ["apps/app/src/components/promptbox/ComposerPanels.tsx", "apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx"], "note": "The panel and strip handle Escape for their child controls. Keep the handler on the owning region."},
    {"id": "scroll-when-expanded", "tag": "div", "pattern": "data-(?:queued-messages-scroll|inline-vis-document)=", "paths": ["apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx", "plugins/inline-vis/app.tsx"], "leave": true, "note": "Tab reaches this scroll area only when the queue or document is expanded."},
    {"id": "file-alert", "tag": "div", "pattern": "tabIndex=\\{focusRef", "paths": ["plugins/monaco-editor/app.tsx"], "leave": true, "note": "File conflict messages receive focus through the supplied ref. Preserve the status announcement and the actions inside."},
    {"id": "svg-targets", "tag": "path|g", "pattern": "stm-edge-hit|omnyo-inline-chart__point", "paths": ["standalone-plugins/state-machines/src/ui/graph/Canvas.tsx", "standalone-plugins/inline-ui/chart.tsx"], "leave": true, "note": "Keep the larger path for edge selection and the labelled, arrow-key accessible chart marks. Their geometry and focus follow the data."},
    {"id": "managed-focus", "pattern": "\\.tabIndex\\s*=(?!=)", "paths": ["apps/app/src/App.tsx", "apps/app/src/components/promptbox/PromptBoxInternal.tsx", "standalone-plugins/canvas/components/project-outline.tsx"], "leave": true, "note": "The app sets a programmatic focus target, the composer enters the tab order only when editable and the Canvas tree keeps one item reachable. Preserve the existing focus owner.", "census": "dom-focus"},
    {"id": "library-search-key", "tag": "div", "pattern": "showingInstalled.*searchInput", "paths": ["standalone-plugins/skill-discovery/library-page.tsx"], "leave": true, "note": "The slash shortcut focuses search without stealing keystrokes from a field or editable content. The same wrapper handles file drops."},
    {"id": "keyboard-dismissal", "tag": "form|div|section|article|aside|details|span", "pattern": "onKeyDown=\\{(?:escape\\}|closeDetails\\}|.*?[\"\\']Escape[\"\\'])", "exclude": ["packages/shared-ui/", "packages/plugin-registry/", "re:/testing/"], "unless": "role=\"(?:button|menu|menuitem|tab|checkbox|radio|option)\"|pa-confirm|aria-label=\"Diff review\"|Investigation for ", "leave": true, "note": "Escape cancels a child draft, closes a disclosure or exits a nested surface. Preserve input and busy guards."},
    {"id": "toolbar-group", "tag": "div", "pattern": "role=\"toolbar\"", "paths": ["apps/app/src/components/layout/DesktopZoomIndicator.tsx", "apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx", "apps/app/src/components/settings/UpdatesSettingsSection.tsx", "plugins/docs/app.tsx", "plugins/tasks/editor/tasks-editor.tsx", "plugins/team-chat/app/MessageComposer.tsx", "standalone-plugins/canvas/components/project-header.tsx", "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx"], "leave": true, "note": "Keep the labelled group and its keyboard scope. Migrate each child independently."},
    {"id": "scroll-region", "tag": "div", "pattern": "role=\"region\".*tabIndex=\\{0\\}|tabIndex=\\{0\\}.*role=\"region\"", "paths": ["apps/app/src/components/ui/markdown-preview.tsx", "plugins/automations/detail-view.tsx", "standalone-plugins/chat-topics/components/task-overview.tsx"], "leave": true, "note": "Keep the named region in the tab order so keyboard users can scroll its contents."},
    {"id": "decision-keys", "tag": "section|div", "pattern": "onKeyDown=\\{handleKeyDown\\}", "paths": ["apps/app/src/components/thread/decision-view/DecisionView.tsx", "apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx"], "leave": true, "note": "The decision or pending question owns shortcuts across several children."},
    {"id": "list-navigation", "tag": "div|section", "pattern": "onKeyDown=\\{(?:handleListKey|onKeyDown|keyboardRows)\\}|onKeyDown=.*(?:ArrowDown|ArrowLeft|isComposing)", "paths": ["apps/app/src/components/dialogs/RemotePathBrowser.tsx", "plugins/plugin-api-docs/src/product-map.tsx", "plugins/plugin-api-docs/src/used-by.tsx", "plugins/tasks/views/work/list.tsx", "standalone-plugins/chat-topics/components/feed.tsx", "standalone-plugins/skill-discovery/curated-browser.tsx", "standalone-plugins/skill-discovery/library-page.tsx", "standalone-plugins/workspace-github/components/workbench.tsx"], "leave": true, "note": "The list, carousel or browser handles traversal and selection across rows. Preserve its focus owner."},
    {"id": "row-hit-area", "tag": "div|li|span", "pattern": "\\b(?:data-machine-row|data-needs-you-item|onChangedFileClick|omnyo-working-tab )", "paths": ["apps/app/src/components/settings/MachinesSettingsSection.tsx", "apps/app/src/components/secondary-panel/info/ChangesSection.tsx", "apps/app/src/views/NeedsYouPage.tsx"], "leave": true, "note": "Keep the row's action target, drag exclusions and nested controls as described above."},
    {"id": "expandable-preview", "tag": "div", "pattern": "role=\\{expandable \\? \"button\"", "paths": ["apps/app/src/components/promptbox/ComposerSuggestionCard.tsx", "apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx"], "leave": true, "note": "The preview becomes interactive only when expandable. Preserve its measured height, focus handling and keyboard toggle. Static text stays out of the tab order."},
    {"id": "model-menu", "tag": "div", "pattern": "onContextMenu=", "paths": ["apps/app/src/components/pickers/ModelPickerMatrix.tsx"], "leave": true, "note": "The model matrix routes context clicks to a row or keeps the browser menu. Preserve the grid focus model."},
    {"id": "editor-input", "tag": "form|div|span", "pattern": "on(?:MouseDown|PointerDown|PointerUpCapture|PointerDownCapture|KeyDownCapture|KeyDown)=", "paths": ["apps/app/src/components/plugin/PluginNewThreadComposer.tsx", "apps/app/src/components/promptbox/ComposerSendMenu.tsx", "apps/app/src/components/promptbox/ComposerEditorSlot.tsx", "apps/app/src/components/promptbox/FollowUpPromptBox.tsx", "apps/app/src/components/promptbox/PromptBoxInternal.tsx", "plugins/tasks/editor/tasks-editor.tsx"], "leave": true, "note": "The editor manages focus, composition, menu keys and pointer events around the field. Keep the editor in place."},
    {"id": "event-routing", "tag": "div|span", "pattern": "onClickCapture=|onClick=\\{(?:onRouteAnchorClick|onClose)\\}", "paths": ["apps/app/src/components/plugin/PluginComposerActions.tsx", "apps/app/src/components/plugin/PluginSlotMount.tsx", "apps/app/src/components/sidebar/AccountCard.tsx", "apps/app/src/components/secondary-panel/NewTabActions.tsx", "apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx"], "leave": true, "note": "Wrappers observe child activation, route anchors or dismiss the menu after a choice. Keep the child's own activation handler."},
    {"id": "event-boundary", "tag": "div|span", "pattern": "on(?:Click|PointerDown)=.*stopPropagation", "paths": ["apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx", "apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx", "standalone-plugins/workspace-github/components/workbench.tsx"], "leave": true, "note": "The wrapper prevents a parent click or drag when an inner control is used."},
    {"id": "source-selection", "tag": "div", "pattern": "lineSelectionActions", "paths": ["apps/app/src/components/code/OmnyoDiff.tsx", "apps/app/src/components/code/OmnyoSourceCode.tsx"], "leave": true, "note": "The source viewer tracks line selections in the capture phase."},
    {"id": "terminal-input", "tag": "div", "pattern": "on(?:KeyDownCapture|ContextMenuCapture)=", "paths": ["apps/app/src/components/thread/terminal/TerminalFrame.tsx", "apps/app/src/components/thread/terminal/ThreadTerminalView.tsx"], "leave": true, "note": "Terminal selection, keyboard input and touch belong to the terminal surface."},
    {"id": "resizer", "tag": "div", "pattern": "role=\"separator\"|aria-hidden.*onPointerDown=\\{handlePointerDown\\}", "paths": ["apps/app/src/components/ui/SplitResizeDivider.tsx", "apps/app/src/components/sidebar/SidebarChrome.tsx", "plugins/monaco-editor/components/FileTreePanel.tsx"], "leave": true, "note": "Keep the keyboard separator and its enlarged pointer target. A button cannot represent a resizable boundary."},
    {"id": "pane-and-tab-drag", "tag": "div|span", "pattern": "on(?:PointerDown(?:Capture)?|MouseDown)=.*(?:onFocusPane|beginPaneDrag|onBeginTabDrag|onPointerDown|event.button|pane.canOpenBeside)", "paths": ["apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx", "apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx", "apps/app/src/components/secondary-panel/SidebarSplitContainer.tsx", "apps/app/src/views/thread-detail/PaneTabStrip.tsx", "apps/app/src/views/thread-detail/SplitThreadArea.tsx", "plugins/tasks/views/board/index.tsx"], "leave": true, "note": "Preserve pane focus, split gestures and tab movement without adding another button around the tab.", "unless": "data-task-key="},
    {"id": "media-gestures", "tag": "div", "pattern": "onPointerDown=", "paths": ["packages/shared-ui/src/components/ui/zoomable-image.tsx", "apps/app/src/components/ui/markdown-mermaid-diagram.tsx", "apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx"], "leave": true, "note": "Pan, zoom and scroll gestures require pointer tracking on the surface itself."},
    {"id": "dismiss-background", "tag": "div", "pattern": "on(?:MouseDown|Click)=.*(?:onDismiss|event.target === event.currentTarget)", "paths": ["packages/shared-ui/src/components/ui/image-lightbox.tsx", "apps/app/src/components/ui/sidebar.tsx", "standalone-plugins/skill-discovery/pack-import-popover.tsx"], "leave": true, "note": "Keep click-away and drawer swipe handling separate from the child dialog and its controls."},
    {"id": "scene-skip", "tag": "div", "pattern": "onPointerDown=\\{skip\\}|onClick=\\{onDone\\}", "paths": ["apps/app/src/components/onboarding/OnboardingIntro.tsx", "standalone-plugins/report-bug/app.tsx"], "leave": true, "note": "A tap skips an intro or dismisses a timed acknowledgement. Preserve the automatic transition and status announcement."},
    {"id": "guide-gesture", "tag": "div", "pattern": "onTouchStartCapture=", "paths": ["plugins/plugin-api-docs/src/product-map.tsx"], "leave": true, "note": "The guide recognises a page swipe and suppresses the click after it."},
    {"id": "stop-focus-restore", "tag": "div", "pattern": "onPointerDownCapture=\\{stop", "paths": ["plugins/tasks/views/work/page.tsx"], "leave": true, "note": "A pointer or key cancels pending focus restoration so it cannot steal focus."},
    {"id": "message-hold", "tag": "div", "pattern": "onPointerDown=.*clearTouchHoldTimer", "paths": ["plugins/team-chat/app/ChannelTimeline.tsx"], "leave": true, "note": "Long press opens message actions. Preserve cancellation and text selection."},
    {"id": "canvas-interactions", "tag": "div|section|aside|header|span", "pattern": "on(?:PointerDown|DoubleClick|ClickCapture|ContextMenuCapture)=", "paths": ["standalone-plugins/canvas/components/node.tsx", "standalone-plugins/canvas/components/panel.tsx", "standalone-plugins/canvas/components/project-chat.tsx", "standalone-plugins/canvas/components/project-drawer.tsx", "standalone-plugins/canvas/components/project.tsx", "standalone-plugins/canvas/components/world.tsx", "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx"], "leave": true, "note": "Preserve canvas panning, node and connector dragging, zoom, section jumps, child link routing and event boundaries."},
    {"id": "chat-gestures", "tag": "div", "pattern": "on(?:PointerDown(?:Capture)?|DoubleClick|ContextMenuCapture)=.*(?:shelf|[Ss]plitDrag|gesture|renameOnDoubleClick)", "paths": ["standalone-plugins/chat-topics/app.tsx", "standalone-plugins/chat-topics/components/chat-actions.tsx", "standalone-plugins/chat-topics/components/chat-selection.tsx", "standalone-plugins/chat-topics/components/feed.tsx"], "leave": true, "note": "The wrapper distinguishes selection, rename, shelf drag and opening a split from link clicks."},
    {"id": "chart-focus", "tag": "div", "pattern": "omnyo-inline-comparison__bar", "paths": ["standalone-plugins/inline-ui/comparison.tsx"], "leave": true, "note": "A chart mark uses arrow keys to visit values with one tab stop."}
  ],
  "sites": [
    {"file": "standalone-plugins/workspace-github/app.tsx", "symbol": "Work list keyboard navigation", "lines": [1100], "note": "Keep row-key navigation delegated to the list container. Child controls handle their own shortcuts.", "leave": true},
    {"file": "standalone-plugins/workspace-github/components/review-browser.tsx", "symbol": "Review files keyboard navigation", "lines": [235], "note": "Keep the focus target and file navigation keys on the review browser.", "leave": true},
    {"file": "standalone-plugins/workspace-github/components/review-workspace.tsx", "symbol": "Review workspace shortcuts", "lines": [140], "note": "Keep section keyboard handling on the workspace and skip inputs and handled events.", "leave": true},
    {"file": "apps/app/src/components/pickers/ModelPickerCliInstall.tsx", "symbol": "Install cell", "lines": [73], "note": "Keep the dedicated install cell.", "leave": true},
    {"file": "apps/app/src/components/sidebar/RailToolsLauncher.tsx", "symbol": "Launcher state", "lines": [508], "note": "Keep the dedicated launcher state.", "leave": true},
    {"file": "apps/app/src/components/plugin/management/PluginCatalogCard.tsx", "symbol": "Prefetch detail", "lines": [147], "note": "Keep the dedicated prefetch detail.", "leave": true},
    {"file": "apps/app/src/components/promptbox/ComposerToolbar.tsx", "symbol": "Toolbar context menu", "lines": [111], "note": "Keep the dedicated toolbar context menu.", "leave": true},
    {"file": "apps/app/src/components/promptbox/dock/NewChatDock.tsx", "symbol": "Project keyboard shortcuts", "lines": [204, 217], "note": "Keep the dedicated project keyboard shortcuts.", "leave": true}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**2 matching lines in 2 files** (app 2).

### `composer-keyboard` — 2 elements in 2 files

The panel and strip handle Escape for their child controls. Keep the handler on the owning region.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx) | 148 |
| [apps/app/src/components/promptbox/ComposerPanels.tsx](../../../apps/app/src/components/promptbox/ComposerPanels.tsx) | 241 |

## Left alone on purpose

151 more sites match this family but stay as they are, for the reason in each rule, plus 8 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `scroll-when-expanded` — 2 elements in 2 files

Tab reaches this scroll area only when the queue or document is expanded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 2220 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 317 |

### `file-alert` — 1 elements in 1 files

File conflict messages receive focus through the supplied ref. Preserve the status announcement and the actions inside.

| File | Lines |
| --- | --- |
| [plugins/monaco-editor/app.tsx](../../../plugins/monaco-editor/app.tsx) | 635 |

### `svg-targets` — 2 elements in 2 files

Keep the larger path for edge selection and the labelled, arrow-key accessible chart marks. Their geometry and focus follow the data.

| File | Lines |
| --- | --- |
| [standalone-plugins/inline-ui/chart.tsx](../../../standalone-plugins/inline-ui/chart.tsx) | 265 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1220 |

### `managed-focus` — 4 lines in 3 files

The app sets a programmatic focus target, the composer enters the tab order only when editable and the Canvas tree keeps one item reachable. Preserve the existing focus owner.

| File | Lines |
| --- | --- |
| [apps/app/src/App.tsx](../../../apps/app/src/App.tsx) | 398 |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 2410 |
| [standalone-plugins/canvas/components/project-outline.tsx](../../../standalone-plugins/canvas/components/project-outline.tsx) | 16, 30 |

### `library-search-key` — 1 elements in 1 files

The slash shortcut focuses search without stealing keystrokes from a field or editable content. The same wrapper handles file drops.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2331 |

### `keyboard-dismissal` — 50 elements in 43 files

Escape cancels a child draft, closes a disclosure or exits a nested surface. Preserve input and busy guards.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/PaletteModeChip.tsx](../../../apps/app/src/components/commands/PaletteModeChip.tsx) | 20 |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 642 |
| [apps/app/src/components/layout/DesktopZoomIndicator.tsx](../../../apps/app/src/components/layout/DesktopZoomIndicator.tsx) | 65 |
| [apps/app/src/components/promptbox/RoomSkillPicker.tsx](../../../apps/app/src/components/promptbox/RoomSkillPicker.tsx) | 117 |
| [apps/app/src/components/settings/BotAccessSettingsPage.tsx](../../../apps/app/src/components/settings/BotAccessSettingsPage.tsx) | 190 |
| [apps/app/src/components/settings/SidebarFooterSettings.tsx](../../../apps/app/src/components/settings/SidebarFooterSettings.tsx) | 59 |
| [apps/app/src/components/sidebar/AppNavRail.tsx](../../../apps/app/src/components/sidebar/AppNavRail.tsx) | 1019 |
| [apps/app/src/components/sidebar/LazySidebarFooterCustomize.tsx](../../../apps/app/src/components/sidebar/LazySidebarFooterCustomize.tsx) | 18 |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | 583 |
| [apps/app/src/components/sidebar/SidebarFooterCustomize.tsx](../../../apps/app/src/components/sidebar/SidebarFooterCustomize.tsx) | 20 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 337 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 1329 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 476 |
| [plugins/automations/bot-profiles.tsx](../../../plugins/automations/bot-profiles.tsx) | 337 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 984 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 188, 584 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 393, 408, 617 |
| [plugins/automations/src/bot-maintenance-view.tsx](../../../plugins/automations/src/bot-maintenance-view.tsx) | 114 |
| [plugins/automations/src/bot-schedule-panel.tsx](../../../plugins/automations/src/bot-schedule-panel.tsx) | 333 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 346 |
| [plugins/automations/src/bot-suggestion-review.tsx](../../../plugins/automations/src/bot-suggestion-review.tsx) | 271 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 337 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 626 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 386 |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 580 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 342, 1071 |
| [plugins/automations/src/slack-reply.tsx](../../../plugins/automations/src/slack-reply.tsx) | 199 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 219, 592 |
| [plugins/memory/bot-memory-receipt.tsx](../../../plugins/memory/bot-memory-receipt.tsx) | 96 |
| [plugins/side-chat/app.tsx](../../../plugins/side-chat/app.tsx) | 351 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1939 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 199 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 438, 849 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 129 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 1457 |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | 578 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 195 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 954 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 276 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 533 |
| [standalone-plugins/workspace-github/components/investigation.tsx](../../../standalone-plugins/workspace-github/components/investigation.tsx) | 197 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 222, 413 |
| [standalone-plugins/workspace-github/components/review-follow-up.tsx](../../../standalone-plugins/workspace-github/components/review-follow-up.tsx) | 241 |

### `toolbar-group` — 8 elements in 8 files

Keep the labelled group and its keyboard scope. Migrate each child independently.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/DesktopZoomIndicator.tsx](../../../apps/app/src/components/layout/DesktopZoomIndicator.tsx) | 65 |
| [apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) | 1310 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1881 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1875 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 706 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1044 |
| [standalone-plugins/canvas/components/project-header.tsx](../../../standalone-plugins/canvas/components/project-header.tsx) | 204 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1598 |

### `scroll-region` — 3 elements in 3 files

Keep the named region in the tab order so keyboard users can scroll its contents.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1330 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 237 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 266 |

### `decision-keys` — 4 elements in 2 files

The decision or pending question owns shortcuts across several children.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 782, 1142, 1369 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 355 |

### `list-navigation` — 10 elements in 8 files

The list, carousel or browser handles traversal and selection across rows. Preserve its focus owner.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 722 |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 1120 |
| [plugins/plugin-api-docs/src/used-by.tsx](../../../plugins/plugin-api-docs/src/used-by.tsx) | 97, 149 |
| [plugins/tasks/views/work/list.tsx](../../../plugins/tasks/views/work/list.tsx) | 385 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 3405 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 276 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1649, 1810 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 781 |

### `row-hit-area` — 3 elements in 3 files

Keep the row's action target, drag exclusions and nested controls as described above.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/info/ChangesSection.tsx](../../../apps/app/src/components/secondary-panel/info/ChangesSection.tsx) | 197 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 541 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 102 |

### `expandable-preview` — 1 elements in 1 files

The preview becomes interactive only when expandable. Preserve its measured height, focus handling and keyboard toggle. Static text stays out of the tab order.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx](../../../apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx) | 328 |

### `model-menu` — 2 elements in 1 files

The model matrix routes context clicks to a row or keeps the browser menu. Preserve the grid focus model.

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 1050, 1248 |

### `editor-input` — 5 elements in 5 files

The editor manages focus, composition, menu keys and pointer events around the field. Keep the editor in place.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/PluginNewThreadComposer.tsx](../../../apps/app/src/components/plugin/PluginNewThreadComposer.tsx) | 244 |
| [apps/app/src/components/promptbox/ComposerEditorSlot.tsx](../../../apps/app/src/components/promptbox/ComposerEditorSlot.tsx) | 267 |
| [apps/app/src/components/promptbox/ComposerSendMenu.tsx](../../../apps/app/src/components/promptbox/ComposerSendMenu.tsx) | 123 |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 4554 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 697 |

### `event-routing` — 5 elements in 5 files

Wrappers observe child activation, route anchors or dismiss the menu after a choice. Keep the child's own activation handler.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/PluginComposerActions.tsx](../../../apps/app/src/components/plugin/PluginComposerActions.tsx) | 309 |
| [apps/app/src/components/plugin/PluginSlotMount.tsx](../../../apps/app/src/components/plugin/PluginSlotMount.tsx) | 348 |
| [apps/app/src/components/secondary-panel/NewTabActions.tsx](../../../apps/app/src/components/secondary-panel/NewTabActions.tsx) | 288 |
| [apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) | 860 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 184 |

### `event-boundary` — 3 elements in 3 files

The wrapper prevents a parent click or drag when an inner control is used.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 1127 |
| [apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) | 1339 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 1100 |

### `source-selection` — 2 elements in 2 files

The source viewer tracks line selections in the capture phase.

| File | Lines |
| --- | --- |
| [apps/app/src/components/code/OmnyoDiff.tsx](../../../apps/app/src/components/code/OmnyoDiff.tsx) | 155 |
| [apps/app/src/components/code/OmnyoSourceCode.tsx](../../../apps/app/src/components/code/OmnyoSourceCode.tsx) | 534 |

### `terminal-input` — 2 elements in 2 files

Terminal selection, keyboard input and touch belong to the terminal surface.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | 72 |
| [apps/app/src/components/thread/terminal/ThreadTerminalView.tsx](../../../apps/app/src/components/thread/terminal/ThreadTerminalView.tsx) | 1942 |

### `resizer` — 5 elements in 3 files

Keep the keyboard separator and its enlarged pointer target. A button cannot represent a resizable boundary.

| File | Lines |
| --- | --- |
| [apps/app/src/components/sidebar/SidebarChrome.tsx](../../../apps/app/src/components/sidebar/SidebarChrome.tsx) | 144 |
| [apps/app/src/components/ui/SplitResizeDivider.tsx](../../../apps/app/src/components/ui/SplitResizeDivider.tsx) | 262, 284 |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | 291, 311 |

### `pane-and-tab-drag` — 6 elements in 5 files

Preserve pane focus, split gestures and tab movement without adding another button around the tab.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) | 960 |
| [apps/app/src/components/secondary-panel/SidebarSplitContainer.tsx](../../../apps/app/src/components/secondary-panel/SidebarSplitContainer.tsx) | 875 |
| [apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) | 1721 |
| [apps/app/src/views/thread-detail/SplitThreadArea.tsx](../../../apps/app/src/views/thread-detail/SplitThreadArea.tsx) | 1390, 1942 |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | 421 |

### `media-gestures` — 2 elements in 2 files

Pan, zoom and scroll gestures require pointer tracking on the surface itself.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx](../../../apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx) | 53 |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | 997 |

### `dismiss-background` — 2 elements in 2 files

Keep click-away and drawer swipe handling separate from the child dialog and its controls.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 2522 |
| [packages/shared-ui/src/components/ui/image-lightbox.tsx](../../../packages/shared-ui/src/components/ui/image-lightbox.tsx) | 219 |

### `scene-skip` — 2 elements in 2 files

A tap skips an intro or dismisses a timed acknowledgement. Preserve the automatic transition and status announcement.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingIntro.tsx](../../../apps/app/src/components/onboarding/OnboardingIntro.tsx) | 64 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 172 |

### `guide-gesture` — 1 elements in 1 files

The guide recognises a page swipe and suppresses the click after it.

| File | Lines |
| --- | --- |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 1151 |

### `stop-focus-restore` — 2 elements in 1 files

A pointer or key cancels pending focus restoration so it cannot steal focus.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/work/page.tsx](../../../plugins/tasks/views/work/page.tsx) | 745, 865 |

### `message-hold` — 1 elements in 1 files

Long press opens message actions. Preserve cancellation and text selection.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 371 |

### `canvas-interactions` — 16 elements in 7 files

Preserve canvas panning, node and connector dragging, zoom, section jumps, child link routing and event boundaries.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 270, 347 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 1022 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 579, 636 |
| [standalone-plugins/canvas/components/project-drawer.tsx](../../../standalone-plugins/canvas/components/project-drawer.tsx) | 22 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2356, 2387, 2675, 2702, 2715 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1613, 1671, 1805 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1154, 1533 |

### `chat-gestures` — 5 elements in 4 files

The wrapper distinguishes selection, rename, shelf drag and opening a split from link clicks.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 474 |
| [standalone-plugins/chat-topics/components/chat-actions.tsx](../../../standalone-plugins/chat-topics/components/chat-actions.tsx) | 122 |
| [standalone-plugins/chat-topics/components/chat-selection.tsx](../../../standalone-plugins/chat-topics/components/chat-selection.tsx) | 211 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1532, 1556 |

### `chart-focus` — 1 elements in 1 files

A chart mark uses arrow keys to visit values with one tab stop.

| File | Lines |
| --- | --- |
| [standalone-plugins/inline-ui/comparison.tsx](../../../standalone-plugins/inline-ui/comparison.tsx) | 100 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `Work list keyboard navigation`, lines 1100 | Keep row-key navigation delegated to the list container. Child controls handle their own shortcuts. |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | `Review files keyboard navigation`, lines 235 | Keep the focus target and file navigation keys on the review browser. |
| [standalone-plugins/workspace-github/components/review-workspace.tsx](../../../standalone-plugins/workspace-github/components/review-workspace.tsx) | `Review workspace shortcuts`, lines 140 | Keep section keyboard handling on the workspace and skip inputs and handled events. |
| [apps/app/src/components/pickers/ModelPickerCliInstall.tsx](../../../apps/app/src/components/pickers/ModelPickerCliInstall.tsx) | `Install cell`, lines 73 | Keep the dedicated install cell. |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | `Launcher state`, lines 508 | Keep the dedicated launcher state. |
| [apps/app/src/components/plugin/management/PluginCatalogCard.tsx](../../../apps/app/src/components/plugin/management/PluginCatalogCard.tsx) | `Prefetch detail`, lines 147 | Keep the dedicated prefetch detail. |
| [apps/app/src/components/promptbox/ComposerToolbar.tsx](../../../apps/app/src/components/promptbox/ComposerToolbar.tsx) | `Toolbar context menu`, lines 111 | Keep the dedicated toolbar context menu. |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | `Project keyboard shortcuts`, lines 204, 217 | Keep the dedicated project keyboard shortcuts. |

<!-- inventory:end -->

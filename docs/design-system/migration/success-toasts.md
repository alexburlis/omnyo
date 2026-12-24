# Success toasts

A toast that only says a routine action worked moves into the control that did it, or goes when the screen already shows the result. Target: [Success check](../components/success-check.md).

[`DESIGN.md`](../../../DESIGN.md#motion) (Motion, the Toasts row, line 151) keeps toasts for "Errors, background results and Undo hints. A routine success uses the control's check." Its Success confirmation row names the owner: `SuccessCheck` and `CheckMark` for "a completed step, a saved form". Today 72 lines in 48 files call `toast.success`, `appToast.success`, `pluginToast.success` or `sonnerToast.success` (tests and stories excluded). Most stay. This family counts the 30 that confirm something the person just did while its control, or its result, is still on screen.

| Kind | Lines | Here? |
| --- | --- | --- |
| Routine success, the control stays (variant A) | 9 | Yes |
| Routine success, the screen already shows it (variant B) | 9 | Yes |
| Routine success whose control closes, or that reports a count or a time (variant C) | 12 | Yes, waiting on [Open questions](#open-questions) |
| Undo hints, background results, commands with no control, copies | 42 | No; see [Leave alone](#leave-alone). The rule skips their files and every "Copied" line. |

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. The control stays | A Save, Install, Refresh or Retry button that is still there after it worked, followed by `appToast.success("…")` | `TeamSettingsPage.tsx` 480 ("Workspace name updated"), 504 ("Profile updated"); `MarketplacesSettingsSection.tsx:123` ("Marketplace refreshed"); `CliSkillsSettingsSection.tsx:92` ("Installed the … on …"); `MachineSettingsView.tsx:766` and `MachinesSettingsSection.tsx:1332` ("Update retry requested for …"); `MachinesSettingsSection.tsx:1347` ("Cleanup retried for …"); `UpdatesSettingsSection.tsx` 2303, 2315 ("Retrying the update on …"); all in `apps/app/src/` |
| B. The screen already shows it | A switch that flipped, a row that appeared, left or changed state, a message that appears in the chat, a page that opens on the new item | `TeamSettingsPage.tsx` 583 (the Team Chat switch), 625 (the member's row leaves); `MarketplacesSettingsSection.tsx` 91 (the row appears with its plugin count, line 287), 150 (the row leaves; the confirm text at line 327 already says installed plugins stay); `MachinesSettingsSection.tsx` 1339, 1343 (the machine row shows suspended or running); `NeedsYouPage.tsx:390` (the chats leave the Failed group); `useThreadGitActions.ts:60` (the commit request appears in the chat or its queue); `standalone-plugins/workspace-github/app.tsx:358` ("Issue created", then `onCreated` opens the issue, `app.tsx:929`) |
| C. Unsettled | The control closes (a menu, a dialog, a card that removes itself), or the toast says something the screen does not | See [Open questions](#open-questions) |

Variant A, `apps/app/src/components/settings/TeamSettingsPage.tsx:478`:

```tsx
try {
  await updateWorkspace.mutateAsync({ name: trimmed });
  appToast.success("Workspace name updated");
} catch (error) {
  setWorkspaceNameDraft(previousDraft);
  setErrorMessage(errorText(error, "Couldn't update workspace name."));
}
```

Variant B, `apps/app/src/components/settings/TeamSettingsPage.tsx:583`, after the switch has already moved:

```tsx
setJustEnabledTeamChat(enabled);
appToast.success(enabled ? "Team Chat enabled" : "Team Chat disabled");
```

## Recipe

Keep every error, warning and plain `message` toast in the same handler. Only the success call changes.

### A. The control stays → a check beside it

Show the result where the person pressed, then delete the toast. Use the status line from the [Success check](../components/success-check.md#example) example: one `role="status"` element that is always mounted, so a screen reader announces the change once and the layout does not shift.

```tsx
// Before: apps/app/src/components/settings/TeamSettingsPage.tsx
await updateWorkspace.mutateAsync({ name: trimmed });
appToast.success("Workspace name updated");

// After
const [savedCount, setSavedCount] = useState(0);
// in the handler, after the await:
setSavedCount((count) => count + 1);

// beside the Save button:
<p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
  {savedCount > 0 ? (
    <>
      <SuccessCheck key={savedCount} animate size="sm" />
      Saved
    </>
  ) : null}
</p>
```

- `key={savedCount}` replays the draw on every save. Clear the count when the field changes again, so a stale "Saved" does not sit next to an unsaved edit.
- Keep the toast's words when they say more than "Saved": "Retry requested", "Installed on Studio Mac and Build box".
- A retry button that already swaps its label while pending (`MachineSettingsView.tsx:773`, "Retrying…") gets the line after its label, not a second label.
- `plugins/push-notifications/device-settings.tsx:140` and `plugins/automations/workflow-panel.tsx:1671` already do this. Copy them.

### B. The screen already shows it → delete the toast

Delete the `success` call and add nothing. The switch, the row or the opened page is the confirmation. If the toast's description held a sentence the screen does not (`MarketplacesSettingsSection.tsx:92`, "Adding a marketplace installs nothing."), move it into the form's help text.

### Imports

| Where | Import |
| --- | --- |
| App | `import { SuccessCheck } from "@omnyo/shared-ui/success-check";` |
| Standalone plugin in this repository | `import { SuccessCheck } from "@omnyo/shared-ui/success-check";` |
| Bundled plugin (`plugins/*`) | `import { SuccessCheck } from "@/components/ui/success-check";` |
| A plugin built outside this repository | Install [`success-check.json`](../../../packages/plugin-registry/r/success-check.json) first, then import from `@/components/ui/success-check`. |

## Leave alone

| Site | Why |
| --- | --- |
| Undo hints: `ThreadActionsProvider.tsx` 669, 847, 1061; `useThreadGroupActions.ts` 279, 363; `useQueuedMessageActions.ts:420`; `KeyboardSettingsSection.tsx:609`; `standalone-plugins/chat-topics/components/feed.tsx:1949` | Each carries `undo` or an Undo action. Archive and shelve toasts are instant on purpose (`DESIGN.md`, Toasts row). |
| Background results: `PluginInstallJobsHost.tsx:78`, `PluginUpdateJobsHost.tsx:70`, `ServerMoveOverlay.tsx:179`, `ThreadDetailView.tsx:2215` (replaces its own loading toast), `ProjectMachineSetupDialog.tsx:181` (a clone that finishes later), `plugins/storage-retention/app.tsx` 151, 184, `plugins/side-chat/app.tsx:430` (lands in another chat) | The result arrives later or out of view. |
| No control on screen: `action-history-replay.ts:23` (undo and redo from the keyboard), `usePluginCachePruneCommand.ts:14`, `usePluginSafeModeCommands.ts:46` (command palette) | Nothing is left to hold a check. |
| Plugin removal: `ToolsView.tsx:335`, `usePluginRemoval.tsx:47` | The view leaves the plugin's page; the toast links back to it (`pluginToast`, `PluginNotificationDescription.tsx:82`). |
| Copies: `apps/app/src/lib/clipboard.ts` 241, 247 (`copyToClipboardWithToast`) and the 19 plugin lines that toast "Copied …" or "Path copied" | `DESIGN.md` ("Copying text", line 300) gives a menu item's copy a toast. A copy button is [Copy buttons](copy-buttons.md). |

## Check your work

- Run the test next to each file you change, through the build queue ([Running checks](README.md#running-checks)). These spy on the toast today and must assert the status line or the visible state instead:
  - `node scripts/build-queue.mjs --label success-toasts -- pnpm --filter @omnyo/app exec vitest run src/views/thread-detail/useThreadGitActions.test.tsx` (line 77 expects `Commit request ${delivery}`)
  - `node scripts/build-queue.mjs --label success-toasts -- pnpm --filter @omnyo/app exec vitest run src/components/settings/TeamSettingsPage.test.tsx src/components/settings/MarketplacesSettingsSection.test.tsx src/components/settings/MachinesSettingsSection.test.tsx src/components/settings/UpdatesSettingsSection.test.tsx src/components/settings/CliSkillsSettingsSection.test.tsx src/views/MachineSettingsView.test.tsx src/views/NeedsYouPage.test.tsx`
  - Workspace GitHub: `node scripts/build-queue.mjs --label success-toasts -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/app.test.tsx`
- Tests assert on the element, not with `jest-dom`: `expect(screen.getByRole("status").textContent).toContain("Saved")`.
- Catalog: Components → Success check (`components--success-check--overview`) shows the line at each size.
- In the app: press each control. The check draws once beside it and no toast appears. VoiceOver reads "Saved" once. Errors still toast.
- Light and dark: the badge stays green on `bg-background` and on a `SettingsSection` card. Reduce Motion: the check appears already drawn. Coarse pointer: the line keeps its place beside the control and does not wrap under it. Forced colours: the words carry the meaning.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "success-toast",
      "pattern": "(?<![\\w.])(?:toast|appToast|pluginToast|sonnerToast)\\.success\\(",
      "unless": "\\b[Cc]opied\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/thread/ThreadActionsProvider.tsx",
        "apps/app/src/hooks/useThreadGroupActions.ts",
        "apps/app/src/components/thread/embedded-chat/useQueuedMessageActions.ts",
        "apps/app/src/components/settings/KeyboardSettingsSection.tsx",
        "standalone-plugins/chat-topics/components/feed.tsx",
        "apps/app/src/components/plugin/PluginInstallJobsHost.tsx",
        "apps/app/src/components/plugin/PluginUpdateJobsHost.tsx",
        "apps/app/src/components/machines/ServerMoveOverlay.tsx",
        "apps/app/src/views/thread-detail/ThreadDetailView.tsx",
        "apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx",
        "plugins/storage-retention/app.tsx",
        "plugins/side-chat/app.tsx",
        "apps/app/src/lib/action-history-replay.ts",
        "apps/app/src/hooks/usePluginCachePruneCommand.ts",
        "apps/app/src/hooks/usePluginSafeModeCommands.ts",
        "apps/app/src/lib/clipboard.ts",
        "apps/app/src/views/ToolsView.tsx",
        "apps/app/src/components/plugin/management/usePluginRemoval.tsx"
      ],
      "note": "A success toast for something the person just did. Variants A and B move now; variant C waits on Open questions. Undo hints, background results, commands, plugin removal and copies are excluded (Leave alone)."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**33 matching lines in 21 files** (app 26 · plugins 4 · standalone plugins 3).

### `success-toast` — 33 lines in 21 files

A success toast for something the person just did. Variants A and B move now; variant C waits on Open questions. Undo hints, background results, commands, plugin removal and copies are excluded (Leave alone).

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 876 |
| [apps/app/src/components/machines/OldServerCopySection.tsx](../../../apps/app/src/components/machines/OldServerCopySection.tsx) | 108 |
| [apps/app/src/components/settings/BrowserSettingsSection.tsx](../../../apps/app/src/components/settings/BrowserSettingsSection.tsx) | 205 |
| [apps/app/src/components/settings/CliSkillsSettingsSection.tsx](../../../apps/app/src/components/settings/CliSkillsSettingsSection.tsx) | 92 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 1000, 1007, 1011, 1015 |
| [apps/app/src/components/settings/MarketplacesSettingsSection.tsx](../../../apps/app/src/components/settings/MarketplacesSettingsSection.tsx) | 97, 135, 173 |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 480, 504, 556, 583, 625 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 2281, 2293 |
| [apps/app/src/components/sidebar/SidebarNavigationModel.tsx](../../../apps/app/src/components/sidebar/SidebarNavigationModel.tsx) | 371 |
| [apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx](../../../apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx) | 237 |
| [apps/app/src/components/ui/web-link-context-menu-items.tsx](../../../apps/app/src/components/ui/web-link-context-menu-items.tsx) | 37 |
| [apps/app/src/hooks/useForkThreadFromMessage.ts](../../../apps/app/src/hooks/useForkThreadFromMessage.ts) | 142 |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | 812 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 403 |
| [apps/app/src/views/PluginDetailPaneView.tsx](../../../apps/app/src/views/PluginDetailPaneView.tsx) | 275 |
| [apps/app/src/views/thread-detail/useThreadGitActions.ts](../../../apps/app/src/views/thread-detail/useThreadGitActions.ts) | 60 |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | 639, 853, 867 |
| [plugins/scheduled-send/app.tsx](../../../plugins/scheduled-send/app.tsx) | 109 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 362 |
| [standalone-plugins/workspace-github/components/bulk-merge.tsx](../../../standalone-plugins/workspace-github/components/bulk-merge.tsx) | 254 |
| [standalone-plugins/workspace-github/components/item-actions.tsx](../../../standalone-plugins/workspace-github/components/item-actions.tsx) | 153 |

<!-- inventory:end -->

## Open questions

- **Owner:** Twelve routine successes have no control left to hold a check, or say something the screen does not. A card or banner that removes itself once the setting is on: `OnboardingFlow.tsx` 1132, 1177, `ArchiveStorageCleanupBannerHost.tsx:233`. A dialog or overlay that closes first: `TeamSettingsPage.tsx:556` (the invite dialog closes at line 528 before the request), `OldServerCopySection.tsx:108` (two outcomes), `AppCommandShortcutOverlay.tsx:832` (the new shortcut). A menu item: `SidebarNavigationModel.tsx:395` (the plugin leaves the sidebar), `web-link-context-menu-items.tsx:37` (a preference changed from a link's menu). A count or a time: `BrowserSettingsSection.tsx:205` (the row badge says "imported", even for zero cookies), `plugins/scheduled-send/app.tsx:109` (when it sends), `standalone-plugins/workspace-github/components/item-actions.tsx:153` and `bulk-merge.tsx:254` (merges). Is each a background result that keeps its toast, or should the surface show the check before it closes? **Until decided:** leave them, and move only variants A and B.

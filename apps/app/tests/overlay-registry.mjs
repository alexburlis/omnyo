const standard = [
  [780, 280, 1],
  [390, 380, 1],
  [920, 480, 1.25],
];

const shared = "packages/shared-ui/src/components/ui";

const components = "apps/app/src/components";

const shortcuts = components + "/commands/AppCommandShortcutOverlay.tsx#";

const servers = "standalone-plugins/glance/components/dev-servers.tsx#";

const nativeZooms = [
  [920, 480, 1],
  [920, 480, 1.25],
];

const actions = "standalone-plugins/project-actions/bar-view.tsx";

/** Each id names an exported renderer fixture or a native driver. Sites name actual production expressions. */
export const overlayRegistry = [
  {
    id: "NativeViews",
    kind: "native",
    // INVARIANT: Both zoom checks start with 920 content pixels excluding the window frame.
    viewports: [[920, 480, 1]],
    sites: [
      "apps/desktop/src/desktop-browser-view.ts#createDesktopBrowserViewManager.createTabView WebContentsView",
      "apps/desktop/src/desktop-find-view.ts#createFindBarView WebContentsView",
      "apps/desktop/src/desktop-dialog-window.ts#createDesktopDialogWindow.window BrowserWindow",
      components + "/layout/BlockingOverlay.tsx#BlockingOverlay aria-modal",
      components +
        "/secondary-panel/CompactSecondaryPanelShelf.tsx#CompactSecondaryPanelShelf createPortal",
      components +
        "/secondary-panel/CompactSecondaryPanelShelf.tsx#CompactSecondaryPanelShelf aria-modal",
      shared +
        "/responsive-overlay.tsx#PersistentResponsiveDrawerShell createPortal",
      shared +
        "/responsive-overlay.tsx#PersistentResponsiveDrawerShell aria-modal",
      shared + "/context-menu.tsx#HtmlContextMenuContent ContextMenuContent",
    ],
  },
  {
    id: "DecisionBrowser",
    kind: "native",
    viewports: [[1280, 800, 1]],
    sites: [
      components + "/AppToasterView.tsx#AppToasterView Toaster",
      "apps/desktop/src/desktop-toast-overlay-view.ts#createToastOverlayView WebContentsView",
    ],
  },
  {
    id: "Shortcuts",
    kind: "native",
    viewports: nativeZooms,
    sites: [
      shortcuts + "AppCommandShortcutOverlay createPortal",
      shortcuts + "ShortcutBadges positioned layer",
      shortcuts + "ShortcutEditorPopover PopoverContent",
      shortcuts + "ShortcutSheet positioned layer",
      shortcuts + "ShortcutSheet positioned layer #2",
    ],
  },
  {
    id: "ImagePreview",
    kind: "native",
    viewports: nativeZooms,
    sites: [
      components +
        "/promptbox/editor/PromptImageAnchorPill.tsx#PromptImageAnchorPill HoverCardContent",
      components +
        "/promptbox/AttachmentImageMenu.tsx#AttachmentImageMenu ContextMenuContent",
    ],
  },
  {
    id: "LocalUnlock",
    kind: "native",
    sites: [
      components + "/LocalAuthUnlockOverlay.tsx#Unlock DialogContent",
      shared + "/dialog.tsx#Dialog.body Dialog",
      shared + "/dialog.tsx#DialogContent DialogContent",
      shared + "/dialog.tsx#DialogContent DialogPortal",
      shared + "/dialog.tsx#DialogContent ResponsiveDrawerShell",
      shared + "/dialog.tsx#DialogOverlay positioned layer",
    ],
  },
  {
    id: "Header",
    kind: "surface",
    sites: [actions + "#ActionHint TooltipContent"],
    selector: ".pa-status",
    text: "Step 4 of 4",
    hover: ".pa-running",
  },
  {
    id: "ChartHint",
    kind: "flow",
    sites: [shared + "/chart.tsx#ChartTooltip Tooltip"],
  },
  {
    id: "ChatMarker",
    kind: "flow",
    viewports: [
      [1024, 360, 1],
      [1280, 480, 1.25],
    ],
    sites: [
      components +
        "/thread/toc/ThreadTableOfContents.tsx#PromptScrubber TooltipContent",
    ],
  },
  {
    id: "ComposerStop",
    kind: "surface",
    sites: [
      shared + "/tooltip.tsx#Tooltip Tooltip",
      components +
        "/promptbox/PromptStopButton.tsx#PromptStopButton TooltipContent",
    ],
    selector: "[data-promptbox-stop-hint]",
    text: "Running pnpm test",
    hover: '[aria-label="Stop run"]',
  },
  {
    id: "MachinePermission",
    kind: "surface",
    sites: [
      components +
        "/machines/MachineRowControls.tsx#MachineControlHint TooltipContent",
    ],
    selector: "[data-machine-control-hint]",
    text: "Permission limit for Build: Full Access",
    hover: '[aria-label="Permission limit for Build: Full Access"]',
  },
  {
    id: "InlinePreviewMenu",
    kind: "surface",
    sites: [
      "plugins/inline-vis/preview-menu.tsx#PreviewMenu ContextMenuContent",
    ],
    selector: '[role="menu"]',
    text: "Open in browser",
    minActions: 2,
    trigger: "button",
  },
  {
    id: "MenubarSubmenu",
    kind: "surface",
    sites: [shared + "/menubar.tsx#MenubarSubContent MenubarPortal"],
    selector: "[data-test-menubar-sub]",
    text: "Second project",
    minActions: 2,
  },
  {
    id: "MachineHistory",
    kind: "surface",
    sites: [
      components +
        "/promptbox/ThreadExecutionMachine.tsx#ThreadExecutionMachine PopoverContent",
    ],
    selector: '[aria-label="Move history"]',
    text: "because Mac Studio was full.",
    minActions: 2,
    trigger: '[aria-label="Execution machine: MacBook Pro"]',
  },
  {
    id: "ServiceRestart",
    kind: "surface",
    sites: [
      shared +
        "/confirm-delete-dialog.tsx#WebConfirmDeleteDialog DialogContent",
    ],
    selector: '[role="dialog"]',
    text: "Force restart on Mac Pro?",
    minActions: 2,
    trigger: '[aria-label="Force restart on Mac Pro"]',
  },
  {
    id: "ReferenceDetails",
    kind: "surface",
    sites: [
      components +
        "/ui/message-reference-menu.tsx#MessageReferences PopoverContent",
    ],
    selector: '[aria-label="Reference details"]',
    text: "feature/preview-links",
    minActions: 1,
    trigger: '[data-message-reference="branch"]',
  },
  {
    id: "Picker",
    kind: "surface",
    sites: [
      components + "/pickers/OptionPicker.tsx#OptionPicker DropdownMenuContent",
    ],
    selector: ".fixture-picker",
    text: "Second option",
    minActions: 2,
    trigger: '[aria-label="Test options"]',
  },
  {
    id: "AntigravitySetup",
    kind: "surface",
    sites: [
      components +
        "/settings/AntigravityAccountDialog.tsx#AntigravityAccountDialog DialogContent",
    ],
    selector: "[data-antigravity-setup]",
    text: "All overflow machines",
    minActions: 3,
    trigger: "button",
  },
  {
    id: "Hover",
    kind: "surface",
    sites: [
      shared + "/hover-card.tsx#HoverCard HoverCard",
      shared + "/hover-card.tsx#HoverCardContent HoverCardPortal",
      shared + "/hover-card.tsx#HoverCardContent HoverCardContent",
    ],
    selector: "[data-test-hover]",
    text: "Image preview",
  },
  {
    id: "Rename",
    kind: "surface",
    sites: [
      shared + "/inline-rename-editor.tsx#InlineRenameEditor PopoverPortal",
      shared + "/inline-rename-editor.tsx#InlineRenameEditor PopoverContent",
    ],
    selector: '[role="alert"]',
    text: "Name cannot be empty",
    focus: '[aria-label="Rename"]',
  },
  {
    id: "Selection",
    kind: "surface",
    sites: [
      components +
        "/thread/timeline/TimelineSelectionMenu.tsx#TimelineSelectionMenu PopoverPortal",
      components +
        "/thread/timeline/TimelineSelectionMenu.tsx#TimelineSelectionMenu PopoverContent",
    ],
    selector: '[aria-label="Selection actions"]',
    text: "ActionWithAnUnbrokenLabel",
    minActions: 10,
    activateLast: "touch",
  },
  {
    id: "Composer",
    kind: "surface",
    sites: [
      components +
        "/promptbox/ComposerPopupHost.tsx#AnchoredComposerPopup Portal",
      components +
        "/promptbox/ComposerPopupHost.tsx#AnchoredComposerPopup PopperContent",
    ],
    selector: "[data-promptbox-typeahead-menu]",
    text: "Suggestion 9",
    minActions: 10,
    placements: ["top", "bottom"],
    activateLast: "click",
  },
  {
    id: "RoomSkills",
    kind: "surface",
    sites: [
      components +
        "/promptbox/RoomSkillPicker.tsx#RoomSkillPicker ComposerPopupHost",
      components +
        "/promptbox/RoomSkillPicker.tsx#RoomSkillPicker PluginComposerPopup",
    ],
    selector: "[data-room-skills]",
    text: "safe-cleanup",
    minActions: 3,
    activateLast: "click",
  },
  {
    id: "WorkspaceOverlays",
    kind: "flow",
    viewports: [[1120, 760, 1]],
    sites: [
      "apps/app/.ladle/playground/new-chat.tsx#NewChat DialogContent",
      "apps/app/.ladle/playground/new-chat.tsx#NewChat PopoverContent",
      "apps/app/.ladle/playground/reply.tsx#Recording DialogContent",
      "apps/app/.ladle/playground/reply.tsx#Progress PopoverContent",
    ],
  },
  {
    id: "ShortWorkspace",
    kind: "flow",
    viewports: [[1080, 524, 1]],
    sites: ["apps/app/.ladle/playground/reply.tsx#Progress DialogContent"],
  },
  {
    id: "Playground",
    kind: "flow",
    viewports: [[1120, 760, 1]],
    sites: [
      "apps/app/.ladle/playground/scene.tsx#Workspace DropdownMenuContent",
      "apps/app/.ladle/playground/scene.tsx#Workspace ContextMenuContent",
      "apps/app/.ladle/playground/scene.tsx#Workspace PopoverContent",
      "apps/app/.ladle/playground/scene.tsx#Conversation.headerActions DropdownMenuContent",
      "apps/app/.ladle/playground/scene.tsx#Conversation DropdownMenuContent",
      "apps/app/.ladle/playground/scene.tsx#Conversation HoverCardContent",
    ],
  },
  {
    id: "ContextMenus",
    kind: "flow",
    minActions: 1,
    sites: [
      components +
        "/ui/GlobalContextMenuHost.tsx#GlobalContextMenuHost ContextMenuContent",
      components +
        "/promptbox/ComposerToolbar.tsx#ComposerControl.control ContextMenuContent",
      components +
        "/promptbox/VoiceInputButton.tsx#VoiceInputButton ContextMenuContent",
      "standalone-plugins/chat-topics/components/task-manager.tsx#TaskManagerToggle ContextMenuContent",
    ],
  },
  {
    id: "ComposerControls",
    kind: "flow",
    minActions: 1,
    sites: [
      components + "/promptbox/ComposerPanels.tsx#ComposerPanel createPortal",
      components +
        "/promptbox/ComposerToolbar.tsx#ComposerControl createPortal",
    ],
  },
  {
    id: "ComposerGuide",
    kind: "flow",
    sites: [
      "plugins/plugin-api-docs/src/wireframes.tsx#StaticEmbeddedComposer positioned layer",
      "plugins/plugin-api-docs/src/wireframes.tsx#StaticEmbeddedComposer positioned layer #2",
      "plugins/plugin-api-docs/src/wireframes.tsx#StaticEmbeddedComposer positioned layer #3",
    ],
    viewports: [
      [980, 680, 1],
      [1150, 860, 1.25],
    ],
  },
  {
    id: "HeaderInteraction",
    minActions: 1,
    kind: "flow",
    sites: [
      actions + "#HeaderPopover PopoverContent",
      "standalone-plugins/glance/components/companion.tsx#ToolbarCardView PopoverContent",
    ],
    viewports: [
      [780, 280, 1],
      [920, 480, 1],
    ],
  },
  {
    id: "DevServerChips",
    kind: "flow",
    sites: [
      servers + "DevServerChips PopoverContent",
      servers + "ServerChip PopoverContent",
    ],
    minActions: 1,
    viewports: [
      [780, 280, 1],
      [920, 480, 1],
    ],
  },
  {
    id: "DevServerHeader",
    kind: "flow",
    sites: [servers + "ServerHeader PopoverContent"],
    minActions: 1,
    viewports: [
      [390, 380, 1],
      [920, 480, 1.25],
    ],
  },
  {
    id: "Canvas",
    minActions: 1,
    kind: "flow",
    sites: [
      "standalone-plugins/canvas/components/fullscreen.tsx#CanvasFullScreen DialogContent",
    ],
    viewports: [
      [920, 480, 1],
      [390, 480, 1],
    ],
  },
  {
    id: "OnboardingAutomationsProject",
    kind: "surface",
    sites: [
      components +
        "/onboarding/OnboardingViews.tsx#AutomationsStep DropdownMenuContent",
    ],
    selector: "[data-onboarding-automation-project-menu]",
    text: "mailwerk",
    minActions: 2,
    trigger: '[aria-label="Choose automation project"]',
  },
  {
    id: "OnboardingAutomationsModel",
    kind: "surface",
    sites: [
      components +
        "/onboarding/OnboardingViews.tsx#AutomationsStep DropdownMenuContent #2",
    ],
    selector: "[data-onboarding-automation-model-menu]",
    text: "Claude Opus 4.6",
    minActions: 2,
    trigger: '[aria-label="Choose automation model"]',
  },
  {
    id: "OnboardingSlackImport",
    kind: "surface",
    sites: [
      components +
        "/onboarding/OnboardingViews.tsx#OnboardingSlackImportDialog DialogContent",
    ],
    selector: "[data-onboarding-slack-dialog]",
    text: "Import from Slack",
    minActions: 1,
    trigger: '[aria-label="Open Slack import"]',
  },
  {
    id: "SkillWorkspacePicker",
    kind: "surface",
    sites: [
      "standalone-plugins/skill-discovery/workspace-picker.tsx#WorkspacePicker PopoverContent",
    ],
    selector: '[aria-label="Skill workspace"]',
    text: "Refresh inventory",
    minActions: 1,
    trigger: ".sd-workspace",
  },
  {
    id: "CustomizerFolderPicker",
    kind: "surface",
    sites: [
      "standalone-plugins/self-improvement/folder-picker.tsx#FolderPicker PopoverContent",
    ],
    selector: '[role="listbox"][aria-label="Chat folder"]',
    text: "Primary folders",
    minActions: 2,
    trigger: '[aria-label="Chat folder"]',
  },
  {
    id: "StateMachineUpgradeDialog",
    kind: "flow",
    minActions: 2,
    sites: [
      "standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx#UpgradeInstanceDialog Dialog",
    ],
    viewports: [
      [920, 480, 1],
      [390, 480, 1],
    ],
  },
];

export function nativeOverlayRuns(registry = overlayRegistry) {
  return registry
    .filter((entry) => entry.kind === "native")
    .flatMap((entry) =>
      (entry.viewports ?? [null]).map((viewport) => ({ entry, viewport })),
    );
}

export function overlayRuns(registry = overlayRegistry) {
  const runs = [];

  for (const entry of registry) {
    if (entry.kind === "native") continue;

    for (const viewport of entry.viewports ?? standard) {
      for (const placement of entry.placements ?? [null]) {
        runs.push({ id: entry.id, viewport, placement });
      }
    }
  }

  return runs;
}

export function requireSiteHits(entry, hits) {
  const missing = entry.sites.filter((site) => !hits.has(site));

  if (missing.length) {
    throw new Error(
      entry.id + " fixture never exercised " + missing.join(", "),
    );
  }
}

/** Give test-only markup and applied CSS rules distinct, stable names in both bundles. */
export function overlayMarkers(sites) {
  return new Map(
    Array.from(sites, (key, index) => [key, "omnyo-overlay-hit-" + index]),
  );
}

export const markers = overlayMarkers(
  overlayRegistry.flatMap((entry) => entry.sites),
);

export function observeOverlay(entry, hits, names = markers) {
  return (element, style) => {
    let matched = false;

    for (const site of entry.sites) {
      const key = names.get(site);

      if (/\.s?css#/u.test(site)) {
        const property = "--" + key;

        if (
          !style.getPropertyValue(property) ||
          (element.parentElement &&
            getComputedStyle(element.parentElement).getPropertyValue(property))
        )
          continue;
      } else if (!element.hasAttribute("data-" + key)) continue;
      hits.add(site);
      matched = true;
    }

    return matched;
  };
}

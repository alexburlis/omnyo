import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import type { PluginThreadActionsInlineItem } from "@omnyo/plugin-sdk";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import {
  HEADER_ICON_BUTTON_CLASS,
  HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
} from "@/components/layout/AppPageHeader";
import { WindowRightPanelToggle } from "@/components/layout/WindowRightPanelToggle";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useState } from "react";
import {
  useOptionalPaneContext,
  usePaneContext,
  type PaneContextValue,
} from "./PaneContext";
import { PANE_MENU_GROUP } from "./thread-header-menu-items";

const NEW_CHAT_BESIDE_LABEL = "New chat beside";

interface PaneMenuActions {
  newTab: (() => void) | null;
  newChatBeside: { run: () => void; disabled: boolean } | null;
  closeOtherTabs: (() => void) | null;
  closePane: (() => void) | null;
}

/** `onRequestClose` overrides the pane's own when defined, as in PaneHeaderControls. */
function getPaneMenuActions(
  pane: PaneContextValue,
  onRequestClose: (() => void) | null = pane.onRequestClose,
): PaneMenuActions {
  const tabs = pane.tabs ?? [];

  return {
    newTab: pane.onNewTab ?? null,
    newChatBeside:
      pane.onSplitRight === undefined
        ? null
        : {
            run: pane.onSplitRight,
            disabled: pane.canSplitRight === false,
          },
    closeOtherTabs:
      tabs.length > 1 && pane.onCloseOtherTabs !== undefined
        ? pane.onCloseOtherTabs
        : null,
    closePane:
      pane.isSplitPane && onRequestClose !== null ? onRequestClose : null,
  };
}

function hasPaneMenuActions(actions: PaneMenuActions): boolean {
  return (
    actions.newTab !== null ||
    actions.newChatBeside !== null ||
    actions.closeOtherTabs !== null ||
    actions.closePane !== null
  );
}

/**
 * The pane menu's rows as thread-menu inline items, so a thread pane shows
 * one merged "..." menu with the pane group last.
 */
export function usePaneMenuInlineItems({
  onRequestClose,
}: {
  onRequestClose?: (() => void) | null;
} = {}): PluginThreadActionsInlineItem[] {
  const actions = getPaneMenuActions(usePaneContext(), onRequestClose);
  const items: PluginThreadActionsInlineItem[] = [];

  if (actions.newTab !== null) {
    const run = actions.newTab;
    items.push({
      key: "pane/new-tab",
      group: PANE_MENU_GROUP,
      action: { icon: "Plus", label: "New tab", run: () => run() },
    });
  }

  if (actions.newChatBeside !== null) {
    const { run, disabled } = actions.newChatBeside;
    items.push({
      key: "pane/new-chat-beside",
      group: PANE_MENU_GROUP,
      action: {
        icon: "Columns2",
        label: NEW_CHAT_BESIDE_LABEL,
        disabled,
        run: () => run(),
      },
    });
  }

  if (actions.closeOtherTabs !== null) {
    const run = actions.closeOtherTabs;
    items.push({
      key: "pane/close-other-tabs",
      group: PANE_MENU_GROUP,
      action: { icon: "X", label: "Close other tabs", run: () => run() },
    });
  }

  if (actions.closePane !== null) {
    const run = actions.closePane;
    items.push({
      key: "pane/close",
      group: PANE_MENU_GROUP,
      action: {
        icon: "CloseThreadPane",
        label: "Close pane",
        run: () => run(),
      },
    });
  }

  return items;
}

export function PaneHeaderMenuItems({
  surface,
  separatorBefore = false,
  onRequestClose,
  onSelectComplete,
}: {
  surface: "context" | "dropdown";
  separatorBefore?: boolean;
  onRequestClose?: (() => void) | null;
  onSelectComplete?: () => void;
}) {
  const actions = getPaneMenuActions(usePaneContext(), onRequestClose);
  const { newTab, newChatBeside, closeOtherTabs, closePane } = actions;
  const newTabShortcut = useAppCommandShortcut("pane.tab.new");
  const closePaneShortcut = useAppCommandShortcut("pane.close");

  if (!hasPaneMenuActions(actions)) return null;

  const run = (callback: (() => void) | null) => {
    onSelectComplete?.();
    callback?.();
  };

  if (surface === "dropdown") {
    return (
      <>
        {separatorBefore ? <DropdownMenuSeparator /> : null}
        {newTab ? (
          <DropdownMenuItem onSelect={() => run(newTab)}>
            <Icon name="Plus" aria-hidden="true" />
            New tab
            {newTabShortcut ? (
              <DropdownMenuShortcut>
                {newTabShortcut.label}
              </DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
        ) : null}
        {newChatBeside ? (
          <DropdownMenuItem
            disabled={newChatBeside.disabled}
            onSelect={() => run(newChatBeside.run)}
          >
            <Icon name="Columns2" aria-hidden="true" />
            {NEW_CHAT_BESIDE_LABEL}
          </DropdownMenuItem>
        ) : null}
        {closeOtherTabs ? (
          <DropdownMenuItem onSelect={() => run(closeOtherTabs)}>
            <Icon name="X" aria-hidden="true" />
            Close other tabs
          </DropdownMenuItem>
        ) : null}
        {closePane ? (
          <DropdownMenuItem onSelect={() => run(closePane)}>
            <Icon name="CloseThreadPane" aria-hidden="true" />
            Close pane
            {closePaneShortcut ? (
              <DropdownMenuShortcut>
                {closePaneShortcut.label}
              </DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
        ) : null}
      </>
    );
  }

  return (
    <>
      {separatorBefore ? <ContextMenuSeparator /> : null}
      {newTab ? (
        <ContextMenuItem onSelect={() => run(newTab)}>
          <Icon name="Plus" aria-hidden="true" />
          New tab
          {newTabShortcut ? (
            <ContextMenuShortcut>{newTabShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
      {newChatBeside ? (
        <ContextMenuItem
          disabled={newChatBeside.disabled}
          onSelect={() => run(newChatBeside.run)}
        >
          <Icon name="Columns2" aria-hidden="true" />
          {NEW_CHAT_BESIDE_LABEL}
        </ContextMenuItem>
      ) : null}
      {closeOtherTabs ? (
        <ContextMenuItem onSelect={() => run(closeOtherTabs)}>
          <Icon name="X" aria-hidden="true" />
          Close other tabs
        </ContextMenuItem>
      ) : null}
      {closePane ? (
        <ContextMenuItem onSelect={() => run(closePane)}>
          <Icon name="CloseThreadPane" aria-hidden="true" />
          Close pane
          {closePaneShortcut ? (
            <ContextMenuShortcut>{closePaneShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
    </>
  );
}

export function PaneHeaderContextMenu({
  label = "Pane actions",
  shouldOpen,
  extraItems,
  children,
}: {
  label?: string;
  shouldOpen?: (event: React.MouseEvent) => boolean;
  extraItems?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pane = useOptionalPaneContext();

  const hasActions =
    extraItems !== undefined ||
    (pane !== null && hasPaneMenuActions(getPaneMenuActions(pane)));

  if (!hasActions) {
    return <>{children}</>;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild shouldOpen={shouldOpen}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label={label}>
        {extraItems}
        <PaneHeaderMenuItems
          surface="context"
          separatorBefore={extraItems !== undefined}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function PaneHeaderControls({
  closeIconName = "CloseThreadPane",
  isSecondaryPanelOpen: isRightPanelOpenProp,
  onRequestClose: onRequestCloseProp,
  onToggleSecondaryPanel: onToggleRightPanelProp,
  showPaneMenu = true,
}: {
  closeIconName?: "CloseThreadPane" | "ClosePluginPane";
  isSecondaryPanelOpen?: boolean;
  onRequestClose?: (() => void) | null;
  onToggleSecondaryPanel?: () => void;
  /** False when the pane rows are merged into the header's own "..." menu. */
  showPaneMenu?: boolean;
}) {
  const pane = usePaneContext();

  const {
    isSplitPane,
    isRightPanelOpen: contextRightPanelOpen = false,
    onToggleRightPanel: contextToggleRightPanel = null,
  } = pane;

  const onRequestClose =
    onRequestCloseProp !== undefined ? onRequestCloseProp : pane.onRequestClose;

  const isCompactViewport = useIsCompactViewport();
  const [menuOpen, setMenuOpen] = useState(false);

  const isRightPanelOpen = isRightPanelOpenProp ?? contextRightPanelOpen;
  const onToggleRightPanel = onToggleRightPanelProp ?? contextToggleRightPanel;

  const showClosePane = isSplitPane && onRequestClose !== null;

  const hasMenuActions = hasPaneMenuActions(
    getPaneMenuActions(pane, onRequestClose),
  );

  if (isCompactViewport) {
    return (
      <>
        {showClosePane ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              "size-7 rounded-md p-0",
              HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
            )}
            aria-label="Close pane"
            onClick={onRequestClose}
          >
            <Icon name={closeIconName} />
          </Button>
        ) : null}
        {onToggleRightPanel !== null ? (
          <WindowRightPanelToggle
            isOpen={isRightPanelOpen}
            onToggle={onToggleRightPanel}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      {showPaneMenu && hasMenuActions ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-testid="pane-menu-button"
                  className={cn(
                    HEADER_ICON_BUTTON_CLASS,
                    CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
                  )}
                  aria-label="Pane menu"
                >
                  <Icon name="MoreHorizontal" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Pane menu</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="end"
            sideOffset={6}
            size="compact"
            className="w-52"
          >
            <PaneHeaderMenuItems
              surface="dropdown"
              onRequestClose={onRequestClose}
              onSelectComplete={() => setMenuOpen(false)}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {showClosePane ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                HEADER_ICON_BUTTON_CLASS,
                CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
              )}
              aria-label="Close pane"
              onClick={onRequestClose}
            >
              <Icon name={closeIconName} aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Close pane</TooltipContent>
        </Tooltip>
      ) : null}
      {onToggleRightPanel !== null ? (
        <WindowRightPanelToggle
          isOpen={isRightPanelOpen}
          onToggle={onToggleRightPanel}
        />
      ) : null}
    </>
  );
}

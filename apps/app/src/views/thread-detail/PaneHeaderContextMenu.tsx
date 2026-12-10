import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import {
  MENU_CONTENT_SIZE_CLASSES,
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_SHORTCUT_BASE_CLASS,
} from "@omnyo/shared-ui/menu-styles";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { HEADER_PANE_ACTION_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import { WindowRightPanelToggle } from "@/components/layout/WindowRightPanelToggle";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SecondaryPanelHostLayoutContext } from "@/components/secondary-panel/SecondaryPanelHostLayoutContext";
import { useContext, useState } from "react";
import { useOptionalPaneContext, usePaneContext } from "./PaneContext";

const MENU_ITEM_CLASS = cn(
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  "w-full text-left hover:bg-(--system-accent) hover:text-(--system-accent-foreground) focus-visible:bg-(--system-accent) focus-visible:text-(--system-accent-foreground)",
);

export function PaneHeaderMenuItems({
  surface,
  separatorBefore = false,
  onSelectComplete,
}: {
  surface: "context" | "popover";
  separatorBefore?: boolean;
  onSelectComplete?: () => void;
}) {
  const {
    tabs = [],
    isSplitPane,
    canSplitRight = true,
    onNewTab,
    onSplitRight,
    onCloseOtherTabs,
    onRequestClose,
  } = usePaneContext();

  const newTabShortcut = useAppCommandShortcut("pane.tab.new");
  const closePaneShortcut = useAppCommandShortcut("pane.close");

  const hasClosePane = onRequestClose !== null && isSplitPane;
  const hasCloseOtherTabs = tabs.length > 1 && onCloseOtherTabs !== undefined;

  if (!onNewTab && !onSplitRight && !hasCloseOtherTabs && !hasClosePane) {
    return null;
  }

  const run = (callback: (() => void) | undefined) => {
    onSelectComplete?.();
    callback?.();
  };

  if (surface === "popover") {
    return (
      <>
        {onNewTab ? (
          <button
            type="button"
            className={MENU_ITEM_CLASS}
            onClick={() => run(onNewTab)}
          >
            <Icon name="Plus" aria-hidden="true" />
            <span>New tab</span>
            {newTabShortcut ? (
              <span className={MENU_SHORTCUT_BASE_CLASS}>
                {newTabShortcut.label}
              </span>
            ) : null}
          </button>
        ) : null}
        {onSplitRight ? (
          <button
            type="button"
            disabled={!canSplitRight}
            className={MENU_ITEM_CLASS}
            onClick={() => run(onSplitRight)}
          >
            <Icon name="Columns2" aria-hidden="true" />
            <span>Split right</span>
          </button>
        ) : null}
        {hasCloseOtherTabs ? (
          <button
            type="button"
            className={MENU_ITEM_CLASS}
            onClick={() => run(onCloseOtherTabs)}
          >
            <Icon name="X" aria-hidden="true" />
            <span>Close other tabs</span>
          </button>
        ) : null}
        {hasClosePane ? (
          <button
            type="button"
            className={MENU_ITEM_CLASS}
            onClick={() => run(onRequestClose ?? undefined)}
          >
            <Icon name="CloseThreadPane" aria-hidden="true" />
            <span>Close pane</span>
            {closePaneShortcut ? (
              <span className={MENU_SHORTCUT_BASE_CLASS}>
                {closePaneShortcut.label}
              </span>
            ) : null}
          </button>
        ) : null}
      </>
    );
  }

  return (
    <>
      {separatorBefore ? <ContextMenuSeparator /> : null}
      {onNewTab ? (
        <ContextMenuItem onSelect={() => run(onNewTab)}>
          <Icon name="Plus" aria-hidden="true" />
          New tab
          {newTabShortcut ? (
            <ContextMenuShortcut>{newTabShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
      {onSplitRight ? (
        <ContextMenuItem
          disabled={!canSplitRight}
          onSelect={() => run(onSplitRight)}
        >
          <Icon name="Columns2" aria-hidden="true" />
          Split right
        </ContextMenuItem>
      ) : null}
      {hasCloseOtherTabs ? (
        <ContextMenuItem onSelect={() => run(onCloseOtherTabs)}>
          <Icon name="X" aria-hidden="true" />
          Close other tabs
        </ContextMenuItem>
      ) : null}
      {hasClosePane ? (
        <ContextMenuItem onSelect={() => run(onRequestClose ?? undefined)}>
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
    (pane !== null &&
      (Boolean(pane.onNewTab) ||
        Boolean(pane.onSplitRight) ||
        ((pane.tabs?.length ?? 0) > 1 && Boolean(pane.onCloseOtherTabs)) ||
        (Boolean(pane.onRequestClose) && pane.isSplitPane)));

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
}: {
  closeIconName?: "CloseThreadPane" | "ClosePluginPane";
  isSecondaryPanelOpen?: boolean;
  onRequestClose?: (() => void) | null;
  onToggleSecondaryPanel?: () => void;
}) {
  const {
    isLastPane = true,
    isSplitPane,
    isRightPanelOpen: contextRightPanelOpen = false,
    onToggleRightPanel: contextToggleRightPanel = null,
    onRequestClose: contextOnRequestClose,
    onSplitRight,
    canSplitRight = true,
  } = usePaneContext();

  const onRequestClose =
    onRequestCloseProp !== undefined
      ? onRequestCloseProp
      : contextOnRequestClose;

  const hostLayout = useContext(SecondaryPanelHostLayoutContext);
  const isCompactViewport = useIsCompactViewport();
  const [menuOpen, setMenuOpen] = useState(false);

  const isRightPanelOpen =
    isRightPanelOpenProp ??
    (isSplitPane ? hostLayout?.isOpen === true : contextRightPanelOpen);

  const onToggleRightPanel =
    onToggleRightPanelProp ??
    (isSplitPane ? (hostLayout?.onToggle ?? null) : contextToggleRightPanel);

  const showClosePane = isSplitPane && onRequestClose !== null;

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
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="pane-menu-button"
            className={cn(
              "size-7 rounded-md p-0",
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
            )}
            aria-label="Pane menu"
          >
            <Icon name="MoreHorizontal" className="size-4" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={6}
          className={cn("w-52 p-1", MENU_CONTENT_SIZE_CLASSES.compact)}
        >
          <PaneHeaderMenuItems
            surface="popover"
            onSelectComplete={() => setMenuOpen(false)}
          />
        </PopoverContent>
      </Popover>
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
      {isLastPane && (onSplitRight !== undefined || !isRightPanelOpen) ? (
        <>
          <span
            aria-hidden="true"
            className="mx-0.5 h-4 w-px shrink-0 bg-border"
          />
          {onSplitRight !== undefined ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-testid="pane-split-right-button"
                  disabled={!canSplitRight}
                  className={cn(
                    "size-7 rounded-md p-0",
                    CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
                  )}
                  aria-label="Split right"
                  onClick={onSplitRight}
                >
                  <Icon name="Columns2" className="size-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Split right</TooltipContent>
            </Tooltip>
          ) : null}
          {!isRightPanelOpen && onToggleRightPanel !== null ? (
            <WindowRightPanelToggle
              isOpen={false}
              onToggle={onToggleRightPanel}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

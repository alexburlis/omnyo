import {
  useCallback,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { useOpenBesideLabel } from "@/components/sidebar/usePaneContentSplitDrag";
import { useOptionalRouteNavigation } from "@/components/ui/app-route-anchor";
import { TabCloseMenuItems } from "@/components/ui/tab-context-menu-items";
import { openSettingsDestination } from "@/components/layout/AccountContextMenu";
import { appCommandTarget } from "@/lib/app-command-targets";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import {
  MACOS_APP_REGION_NO_DRAG_CLASS,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
} from "@/lib/omnyo-desktop";
import {
  useWindowTabActions,
  useWindowTabCount,
  useWindowTabsState,
  type WindowTabActions,
} from "@/lib/window-tabs/hooks";
import { MAX_WINDOW_TABS } from "@/lib/window-tabs/ops";
import type { WindowTab } from "@/lib/window-tabs/types";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { TITLE_BAR_SEGMENT_CLASS } from "./title-bar-segment";
import {
  useWindowTabPresentations,
  type WindowTabPresentation,
} from "./window-tab-presentation";

interface WindowTabStripProps {
  hidden: boolean;
}

interface WindowTabItemProps {
  tab: WindowTab;
  index: number;
  tabCount: number;
  presentation: WindowTabPresentation;
  selected: boolean;
  actions: WindowTabActions;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

const MIDDLE_MOUSE_BUTTON = 1;

const WINDOW_TAB_ID_ATTRIBUTE = "data-window-tab-id";

const NO_WINDOW_TABS: readonly WindowTab[] = [];

export function useShowsWindowTabStrip(): boolean {
  const tabCount = useWindowTabCount();
  const isCompactViewport = useIsCompactViewport();

  return !isCompactViewport && tabCount > 1;
}

export function WindowTabNewButton() {
  const isCompactViewport = useIsCompactViewport();
  const tabCount = useWindowTabCount();
  const { openNew } = useWindowTabActions();
  const shortcut = useAppCommandShortcut("windowTab.new");
  const routeNavigation = useOptionalRouteNavigation();

  if (isCompactViewport) return null;

  const disabled = tabCount === 0 || tabCount >= MAX_WINDOW_TABS;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="inline-flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  TITLE_BAR_SEGMENT_CLASS,
                  disabled &&
                    "cursor-default opacity-50 hover:text-(--chrome-foreground)",
                )}
                {...appCommandTarget("windowTab.new")}
                aria-label="New tab"
                aria-disabled={disabled || undefined}
                aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
                onClick={() => {
                  if (!disabled) openNew();
                }}
              >
                <Icon name="Plus" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent className="flex items-center gap-1.5 px-1.5 py-1">
              New tab
              {shortcut ? (
                <kbd className="font-sans leading-4 tabular-nums">
                  {shortcut.label}
                </kbd>
              ) : null}
            </TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="New tab options">
        <ContextMenuItem
          disabled={disabled}
          onSelect={() => {
            if (!disabled) openNew();
          }}
        >
          <Icon name="Plus" aria-hidden="true" />
          New tab
          {shortcut ? (
            <ContextMenuShortcut>{shortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() =>
            openSettingsDestination(
              SETTINGS_ROUTE_PATH,
              routeNavigation?.navigate ?? (() => undefined),
            )
          }
        >
          <Icon name="Settings" aria-hidden="true" />
          Settings
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function WindowTabItem({
  tab,
  index,
  tabCount,
  presentation,
  selected,
  actions,
  onKeyDown,
}: WindowTabItemProps) {
  const navigation = useOptionalRouteNavigation();
  const openBesideLabel = useOpenBesideLabel();

  const canOpenInSplit =
    navigation !== null &&
    paneContentForPathname(stripRoutePathSuffix(tab.url)) !== null;

  const canCloseSelf = tabCount > 1;
  const canCloseOthers = tabCount > 1;
  const canCloseRight = index < tabCount - 1;
  const canDuplicate = tabCount < MAX_WINDOW_TABS;

  const handleMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button === MIDDLE_MOUSE_BUTTON) event.preventDefault();
  };

  const handleAuxClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== MIDDLE_MOUSE_BUTTON) return;

    event.preventDefault();
    actions.close(tab.id);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-selected={selected || undefined}
          className={cn(
            "group/window-tab @container flex h-7 max-w-[180px] min-w-0 flex-1 basis-0 items-center rounded-lg transition-none",
            "text-(--chrome-foreground) hover:text-foreground data-selected:bg-muted data-selected:text-foreground",
            MACOS_APP_REGION_NO_DRAG_CLASS,
          )}
          onMouseDown={handleMouseDown}
          onAuxClick={handleAuxClick}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="tab"
                id={`window-tab-${tab.id}`}
                data-window-tab-id={tab.id}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 outline-none select-none focus-visible:ring-2 focus-visible:ring-sidebar-ring rounded-lg @max-[72px]:justify-center"
                onClick={() => actions.select(tab.id)}
                onKeyDown={onKeyDown}
              >
                <span className="flex shrink-0 items-center">
                  {presentation.leading}
                </span>
                <span className="min-w-0 truncate text-sm @max-[72px]:hidden">
                  {presentation.title}
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent className="px-1.5 py-1">
              {presentation.title}
            </TooltipContent>
          </Tooltip>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Close tab: ${presentation.title}`}
            className="mr-1 hidden size-5 shrink-0 items-center justify-center rounded-md text-(--chrome-foreground) hover:text-foreground group-hover/window-tab:flex group-data-selected/window-tab:flex @max-[72px]:hidden"
            onClick={() => actions.close(tab.id)}
          >
            <Icon name="X" className="size-3" aria-hidden />
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${presentation.title} tab options`)}
      >
        <ContextMenuItem
          disabled={!canDuplicate}
          onSelect={() => actions.duplicate(tab.id)}
        >
          <Icon name="Copy" aria-hidden="true" />
          Duplicate tab
        </ContextMenuItem>
        {canOpenInSplit ? (
          <ContextMenuItem onSelect={() => navigation.openInSplit(tab.url)}>
            <Icon name="Columns2" aria-hidden="true" />
            {openBesideLabel}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem
          onSelect={() => {
            const href =
              typeof window === "undefined"
                ? tab.url
                : new URL(tab.url, window.location.origin).href;

            void copyToClipboardWithToast(href, {
              successMessage: "Link copied",
              errorMessage: "Failed to copy link",
            });
          }}
        >
          <Icon name="Link" aria-hidden="true" />
          Copy link
        </ContextMenuItem>
        <TabCloseMenuItems
          separatorBefore
          canCloseSelf={canCloseSelf}
          canCloseOthers={canCloseOthers}
          canCloseRight={canCloseRight}
          onCloseSelf={() => actions.close(tab.id)}
          onCloseOthers={() => actions.closeOthers(tab.id)}
          onCloseRight={() => actions.closeToRight(tab.id)}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function WindowTabStrip({ hidden }: WindowTabStripProps) {
  const state = useWindowTabsState();
  const actions = useWindowTabActions();
  const isCompactViewport = useIsCompactViewport();
  const listRef = useRef<HTMLDivElement>(null);
  const tabs = state?.tabs ?? NO_WINDOW_TABS;
  const presentations = useWindowTabPresentations(tabs);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      const index = tabs.findIndex(
        (tab) =>
          tab.id === event.currentTarget.getAttribute(WINDOW_TAB_ID_ATTRIBUTE),
      );

      const lastIndex = tabs.length - 1;

      const targetIndex =
        event.key === "ArrowRight"
          ? index === lastIndex
            ? 0
            : index + 1
          : event.key === "ArrowLeft"
            ? index <= 0
              ? lastIndex
              : index - 1
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? lastIndex
                : null;

      const target = targetIndex === null ? undefined : tabs[targetIndex];

      if (target === undefined) return;

      event.preventDefault();
      actions.select(target.id);
      listRef.current
        ?.querySelector<HTMLButtonElement>(
          `[${WINDOW_TAB_ID_ATTRIBUTE}="${target.id}"]`,
        )
        ?.focus();
    },
    [actions, tabs],
  );

  if (isCompactViewport || state === null || tabs.length < 2) return null;

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="Tabs"
      data-testid="window-tab-strip"
      className={cn(
        "ml-3 flex min-w-0 flex-1 items-center gap-1 pr-16",
        MACOS_CHROME_CONTROL_AXIS_CLASS,
        hidden && "invisible",
      )}
    >
      {tabs.map((tab, index) => {
        const presentation = presentations.get(tab.id);

        return presentation === undefined ? null : (
          <WindowTabItem
            key={tab.id}
            tab={tab}
            index={index}
            tabCount={tabs.length}
            presentation={presentation}
            selected={tab.id === state.activeTabId}
            actions={actions}
            onKeyDown={handleKeyDown}
          />
        );
      })}
    </div>
  );
}

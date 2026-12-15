import { useId, useRef, useState, type KeyboardEvent } from "react";
import {
  classifyOpenIntent,
  type OpenIntent,
} from "@/components/ui/app-route-anchor";
import { isMacKeyboardPlatform } from "@omnyo/domain";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { Button } from "@omnyo/shared-ui/button";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { Input } from "@omnyo/shared-ui/input";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { RailToolContextMenuItems } from "./rail-context-menus";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";
import { appCommandTarget } from "@/lib/app-command-targets";
import { RailBadge, RailBadgeRowIndicator } from "./RailBadge";
import { railBadgeLabel } from "./rail-badge-data";
import { SidebarNavigationIcon } from "./SidebarNavigationModel";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";
import {
  getPluginsRouteIntent,
  preloadPluginPanelIntent,
} from "@/lib/route-intent-preload";
import { useOpenBesideLabel } from "./usePaneContentSplitDrag";

interface RailToolsLauncherProps {
  tools: readonly SidebarNavigationItem[];
  pinnedKeys: readonly string[];
  badges?: ReadonlyMap<string, ExperimentalPluginNavPanelBadge>;
  triggerBadge?: ExperimentalPluginNavPanelBadge;
  scopeLabel: string;
  onTogglePin: (id: string) => void;
  onOpenTool: (
    id: string,
    openInSplit: boolean,
    openIntent?: OpenIntent,
  ) => void;
  onOpenPlugins: () => void;
  onCustomize: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  arranging?: boolean;
  triggerClassName?: string;
  /** Names the button under its icon, as the phone tab bar does. */
  showCaption?: boolean;
}

const DOTS = Array.from({ length: 9 }, (_, index) => index);

export function RailToolsLauncher({
  tools,
  pinnedKeys,
  badges,
  triggerBadge,
  scopeLabel,
  onTogglePin,
  onOpenTool,
  onOpenPlugins,
  onCustomize,
  buttonRef,
  arranging = false,
  triggerClassName,
  showCaption = false,
}: RailToolsLauncherProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const shortcut = useAppCommandShortcut("tools.open");
  const badgeLabel = railBadgeLabel(triggerBadge);
  const openBesideLabel = useOpenBesideLabel();
  const isCompact = useIsCompactViewport();

  const changeOpen = (next: boolean) => {
    setOpen(next);

    if (next) {
      setQuery("");
      setHighlightedId(null);
      setAnnouncement("");
    }
  };

  useAppCommandHandler("tools.open", () => {
    changeOpen(true);

    return true;
  });

  const search = query.trim().toLocaleLowerCase();

  const matchingTools = tools.filter((tool) =>
    tool.label.toLocaleLowerCase().includes(search),
  );

  const byId = new Map(matchingTools.map((tool) => [tool.id, tool]));
  const pinned = new Set(pinnedKeys);
  const railTools = pinnedKeys.flatMap((id) => byId.get(id) ?? []);
  const moreTools = matchingTools.filter((tool) => !pinned.has(tool.id));

  const selectable = [...railTools, ...moreTools].filter(
    (tool) => !tool.isDisabled && !tool.isLoading,
  );

  const selected =
    selectable.find((tool) => tool.id === highlightedId) ?? selectable[0];

  const rowId = (id: string) => `${resultsId}-${encodeURIComponent(id)}`;

  const togglePin = (tool: SidebarNavigationItem) => {
    const wasPinned = pinned.has(tool.id);
    onTogglePin(tool.id);
    setAnnouncement(
      wasPinned ? `Unpinned ${tool.label}` : `Pinned ${tool.label}`,
    );
  };

  const openTool = (
    tool: SidebarNavigationItem,
    intent: OpenIntent | boolean,
  ) => {
    if (tool.isDisabled || tool.isLoading) return;

    changeOpen(false);

    const resolved: OpenIntent =
      typeof intent === "boolean" ? (intent ? "beside" : "here") : intent;

    const beside = resolved === "beside" && !isCompact;

    onOpenTool(
      tool.id,
      beside,
      isCompact && resolved !== "here" ? "here" : resolved,
    );
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (selected === undefined || event.nativeEvent.isComposing) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const currentIndex = selectable.indexOf(selected);
      const step = event.key === "ArrowDown" ? 1 : -1;

      const next =
        selectable[
          (currentIndex + step + selectable.length) % selectable.length
        ];

      if (next === undefined) return;
      setHighlightedId(next.id);
      document
        .getElementById(rowId(next.id))
        ?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();

      if (event.altKey) togglePin(selected);
      else openTool(selected, event.metaKey || event.ctrlKey);
    }
  };

  const renderGroup = (
    label: string,
    entries: readonly SidebarNavigationItem[],
  ) =>
    entries.length === 0 ? null : (
      <div role="rowgroup" aria-label={label}>
        <div role="row">
          <span
            role="columnheader"
            className="block px-2 pt-1.5 pb-1 text-xs font-medium text-subtle-foreground"
          >
            {label}
          </span>
        </div>
        {entries.map((tool) => {
          const isPinned = pinned.has(tool.id);
          const isSelected = selected?.id === tool.id;
          const disabled = tool.isDisabled || tool.isLoading;

          return (
            <ContextMenu key={tool.id}>
              <ContextMenuTrigger asChild>
                <div
                  id={rowId(tool.id)}
                  role="row"
                  aria-selected={isSelected}
                  aria-disabled={disabled || undefined}
                  data-tool-row={tool.id}
                  data-highlighted={isSelected ? "" : undefined}
                  className="group/tool flex h-8 min-w-0 items-center rounded-md hover:bg-state-hover data-[highlighted]:bg-state-active"
                  onPointerMove={() => {
                    if (!disabled) {
                      setHighlightedId(tool.id);

                      if (tool.pluginId)
                        preloadPluginPanelIntent(tool.pluginId);
                    }
                  }}
                  onFocus={() => {
                    if (!disabled && tool.pluginId) {
                      preloadPluginPanelIntent(tool.pluginId);
                    }
                  }}
                >
                  <div role="gridcell" className="min-w-0 flex-1">
                    <button
                      type="button"
                      tabIndex={-1}
                      disabled={disabled}
                      className="flex h-8 w-full min-w-0 items-center gap-2 px-2 text-left text-sm disabled:opacity-50"
                      onPointerDown={() => {
                        if (!disabled && tool.pluginId) {
                          preloadPluginPanelIntent(tool.pluginId);
                        }
                      }}
                      onClick={(event) =>
                        openTool(tool, classifyOpenIntent(event) ?? "here")
                      }
                    >
                      <SidebarNavigationIcon
                        icon={tool.icon}
                        className="size-4 shrink-0"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {tool.label}
                      </span>
                      <RailBadgeRowIndicator badge={badges?.get(tool.id)} />
                    </button>
                  </div>
                  <div role="gridcell" className="shrink-0">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      tabIndex={-1}
                      aria-label={`Pin ${tool.label}`}
                      aria-pressed={isPinned}
                      className={cn(
                        "mr-1 size-7 text-muted-foreground",
                        !isPinned &&
                          "opacity-0 group-hover/tool:opacity-100 group-data-highlighted/tool:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                      )}
                      onClick={() => togglePin(tool)}
                    >
                      <Icon
                        name="Pin"
                        className={cn("size-3.5", isPinned && "fill-current")}
                        aria-hidden="true"
                      />
                    </Button>
                  </div>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent
                size="default"
                aria-label={truncateMenuLabel(`${tool.label} options`)}
              >
                <RailToolContextMenuItems
                  showOpenBeside={
                    !isCompact && tool.action.kind === "open-plugin-panel"
                  }
                  openBesideDisabled={disabled}
                  openBesideLabel={openBesideLabel}
                  onOpenBeside={() => openTool(tool, true)}
                  togglePinLabel={isPinned ? "Unpin" : "Pin"}
                  onTogglePin={() => togglePin(tool)}
                />
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    );

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <span className="flex min-w-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    ref={buttonRef}
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-nav-rail-tools=""
                    aria-label={badgeLabel ? `Tools, ${badgeLabel}` : "Tools"}
                    aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
                    className={cn(
                      "relative shrink-0 text-(--chrome-foreground) data-[state=open]:bg-state-active",
                      showCaption
                        ? "h-12 w-full flex-col gap-[3px] rounded-xl p-0 pointer-coarse:h-12 pointer-coarse:w-full"
                        : "size-7 rounded-md",
                      triggerClassName,
                      arranging && "omnyo-rail-wiggle",
                    )}
                    {...appCommandTarget("tools.open")}
                  >
                    <span
                      aria-hidden="true"
                      data-rail-badge-face=""
                      className={cn(
                        "grid gap-[2px]",
                        showCaption
                          ? "size-[22px] grid-cols-[repeat(3,4px)] place-content-center"
                          : "grid-cols-3",
                      )}
                    >
                      {DOTS.map((dot) => (
                        <span
                          key={dot}
                          className={cn(
                            "rounded-full bg-current",
                            showCaption ? "size-1" : "size-[3px]",
                          )}
                        />
                      ))}
                    </span>
                    {showCaption ? (
                      <span className="text-[11px] leading-[13px] font-medium">
                        Tools
                      </span>
                    ) : null}
                    <RailBadge
                      kind="tool"
                      badge={triggerBadge}
                      className={
                        showCaption
                          ? "top-1 right-auto left-[calc(50%+8px)]"
                          : undefined
                      }
                    />
                  </Button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side={showCaption ? "top" : "bottom"}>
                Tools{badgeLabel ? ` · ${badgeLabel}` : ""}
                {shortcut ? ` ${shortcut.label}` : ""}
              </TooltipContent>
            </Tooltip>
          </span>
        </ContextMenuTrigger>
        <ContextMenuContent size="compact" aria-label="Tools launcher options">
          <ContextMenuItem onSelect={() => changeOpen(true)}>
            <Icon name="GridView" aria-hidden="true" />
            Open tools
          </ContextMenuItem>
          <ContextMenuItem onSelect={onOpenPlugins}>
            <Icon name="Puzzle" aria-hidden="true" />
            Plugins…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onCustomize}>
            <Icon name="SlidersHorizontal" aria-hidden="true" />
            Customize apps
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        autoFocusRef={inputRef}
        aria-label="Tools"
        mobileTitle="Tools"
        data-testid="nav-rail-tools-launcher"
        className="flex max-h-(--radix-popover-content-available-height) min-w-0 flex-col gap-2 p-2 md:w-80"
      >
        <div className="flex items-center gap-2 px-1 pt-1">
          <h2 className="text-sm font-semibold">Tools</h2>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {scopeLabel}
          </span>
          {shortcut ? <AppCommandShortcutPill shortcut={shortcut} /> : null}
        </div>
        <Input
          ref={inputRef}
          role="combobox"
          aria-label="Find a tool"
          aria-expanded={open}
          aria-haspopup="grid"
          aria-controls={resultsId}
          aria-activedescendant={
            selected === undefined ? undefined : rowId(selected.id)
          }
          placeholder="Find a tool…"
          value={query}
          onKeyDown={handleSearchKeyDown}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setHighlightedId(null);
          }}
        />
        <div
          id={resultsId}
          role="grid"
          aria-label="Tools"
          className="min-h-0 max-h-72 overflow-y-auto overscroll-contain"
        >
          {renderGroup("Pinned", railTools)}
          {renderGroup("More tools", moreTools)}
        </div>
        {matchingTools.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">No tools found</p>
        ) : null}
        <div className="flex items-center gap-1 border-t border-hairline pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            {...getPluginsRouteIntent()}
            onClick={() => {
              changeOpen(false);
              onOpenPlugins();
            }}
          >
            Plugins…
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              changeOpen(false);
              onCustomize();
            }}
          >
            Customize apps
          </Button>
        </div>
        <p className="px-2 text-xs text-subtle-foreground pointer-coarse:hidden">
          {isMacKeyboardPlatform(
            typeof navigator === "undefined" ? "" : navigator.platform,
          )
            ? "↑ ↓ Move · ↩ Open · ⌘↩ Open beside · ⌥↩ Pin"
            : "↑ ↓ Move · ↩ Open · Ctrl+↩ Open beside · Alt+↩ Pin"}
        </p>
        <span className="sr-only" role="status">
          {announcement}
        </span>
      </PopoverContent>
    </Popover>
  );
}

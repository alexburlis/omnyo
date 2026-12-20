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
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { Input } from "@omnyo/shared-ui/input";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { NavAction } from "@omnyo/shared-ui/nav-strip";
import { RailIconSize } from "./RailIconSize";
import { RailToolContextMenuItems } from "./rail-context-menus";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";
import { MACOS_APP_REGION_NO_DRAG_CLASS } from "@/lib/omnyo-desktop";
import { appCommandTarget } from "@/lib/app-command-targets";
import { RailBadgeRowIndicator } from "./RailBadgeRowIndicator";
import { railBadgeLabel, railToolBadge } from "./rail-badge-data";
import { SidebarNavigationIcon } from "./SidebarNavigationModel";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";
import {
  getPluginsRouteIntent,
  preloadPluginPanelIntent,
} from "@/lib/route-intent-preload";
import { useOpenBesideLabel } from "./usePaneContentSplitDrag";

interface LauncherApp {
  id: string;
  label: string;
  icon: BuiltinIconName;
  disabled: boolean;
  open: () => void;
}

interface RailToolsLauncherProps {
  switcher?: { title: string; apps: readonly LauncherApp[] };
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
  handlesShortcut?: boolean;
  onUnpin?: () => void;
  onReveal?: () => void;
}

export function RailToolsLauncher({
  tools,
  pinnedKeys,
  badges,
  triggerBadge,
  switcher,
  scopeLabel,
  onTogglePin,
  onOpenTool,
  onOpenPlugins,
  onCustomize,
  buttonRef,
  handlesShortcut,
  onUnpin,
  onReveal,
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

  useAppCommandHandler(
    "tools.open",
    () => {
      onReveal?.();
      changeOpen(true);

      return true;
    },
    0,
    handlesShortcut ?? !switcher,
  );

  const search = query.trim().toLocaleLowerCase();
  const heading = switcher ? "All apps" : "Tools";
  const prompt = switcher ? "Find an app" : "Find a tool";

  const apps =
    open && switcher
      ? switcher.apps.filter((app) =>
          app.label.toLocaleLowerCase().includes(search),
        )
      : [];

  const openApp = (app: LauncherApp) => {
    changeOpen(false);
    app.open();
  };

  const matchingTools = open
    ? tools.filter((tool) => tool.label.toLocaleLowerCase().includes(search))
    : [];

  const byId = new Map(matchingTools.map((tool) => [tool.id, tool]));
  const pinned = new Set(pinnedKeys);
  const railTools = pinnedKeys.flatMap((id) => byId.get(id) ?? []);
  const moreTools = matchingTools.filter((tool) => !pinned.has(tool.id));

  const selectable = [
    ...apps.filter((app) => !app.disabled),
    ...[...railTools, ...moreTools].filter(
      (tool) => !tool.isDisabled && !tool.isLoading,
    ),
  ];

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

      if ("open" in selected) openApp(selected);
      else if (event.altKey) togglePin(selected);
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
      {switcher ? (
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              MACOS_APP_REGION_NO_DRAG_CLASS,
              "flex h-7 min-w-0 items-center gap-0.5 rounded-lg px-0.5 hover:bg-state-hover data-[state=open]:bg-state-active",
            )}
            ref={buttonRef}
            aria-label={`${switcher.title} · All apps`}
          >
            <span className="truncate" title={switcher.title}>
              {switcher.title}
            </span>
            <Icon
              name="ChevronDown"
              className="size-3 shrink-0 text-muted-foreground"
              aria-hidden
            />
          </button>
        </PopoverTrigger>
      ) : (
        <ContextMenu nativeMenu={isCompact}>
          <ContextMenuTrigger asChild>
            <span className="flex min-w-0">
              <PopoverTrigger asChild>
                <NavAction
                  ref={buttonRef}
                  icon={<Icon name="Toolbox" aria-hidden="true" />}
                  label="Tools"
                  aria-label={badgeLabel ? `Tools, ${badgeLabel}` : "Tools"}
                  tooltip={`Tools${badgeLabel ? ` · ${badgeLabel}` : ""}${shortcut ? ` ${shortcut.label}` : ""}`}
                  badge={railToolBadge(triggerBadge)}
                  data-nav-rail-tools=""
                  aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
                  {...appCommandTarget("tools.open")}
                />
              </PopoverTrigger>
            </span>
          </ContextMenuTrigger>
          <ContextMenuContent
            scrollable
            size="compact"
            aria-label="Tools launcher options"
          >
            <ContextMenuItem onSelect={() => changeOpen(true)}>
              <Icon name="Toolbox" aria-hidden="true" />
              Open tools
            </ContextMenuItem>
            <ContextMenuItem onSelect={onOpenPlugins}>
              <Icon name="Puzzle" aria-hidden="true" />
              Plugins…
            </ContextMenuItem>
            <ContextMenuSeparator />
            {onUnpin && (
              <ContextMenuItem onSelect={onUnpin}>
                <Icon name="PinOff" aria-hidden />
                Unpin
              </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={onCustomize}>
              <Icon name="SlidersHorizontal" aria-hidden="true" />
              Customize apps
            </ContextMenuItem>
            {!isCompact && <RailIconSize />}
          </ContextMenuContent>
        </ContextMenu>
      )}
      <PopoverContent
        side="bottom"
        align={switcher ? "center" : "end"}
        sideOffset={8}
        autoFocusRef={inputRef}
        aria-label={heading}
        mobileTitle={heading}
        data-testid={
          switcher ? "nav-rail-app-switcher" : "nav-rail-tools-launcher"
        }
        className="flex max-h-(--radix-popover-content-available-height) min-w-0 flex-col gap-2 p-2 md:w-80"
      >
        <div className="flex items-center gap-2 px-1 pt-1">
          <h2 className="text-sm font-semibold">{heading}</h2>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {scopeLabel}
          </span>
          {!switcher && shortcut ? (
            <AppCommandShortcutPill shortcut={shortcut} />
          ) : null}
        </div>
        <Input
          ref={inputRef}
          role="combobox"
          aria-label={prompt}
          aria-expanded={open}
          aria-haspopup="grid"
          aria-controls={resultsId}
          aria-activedescendant={
            selected === undefined ? undefined : rowId(selected.id)
          }
          placeholder={`${prompt}…`}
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
          aria-label={heading}
          className="min-h-0 max-h-72 overflow-y-auto overscroll-contain"
        >
          {apps.length ? (
            <div role="rowgroup" aria-label="Apps">
              {apps.map((app) => (
                <div
                  key={app.id}
                  id={rowId(app.id)}
                  role="row"
                  aria-selected={app.id === selected?.id}
                  onPointerMove={() => {
                    if (!app.disabled) setHighlightedId(app.id);
                  }}
                  className="rounded-md hover:bg-state-hover aria-selected:bg-state-active"
                >
                  <div role="gridcell">
                    <button
                      type="button"
                      tabIndex={-1}
                      disabled={app.disabled}
                      onClick={() => openApp(app)}
                      className="flex h-8 w-full items-center gap-2 px-2 text-sm disabled:opacity-50"
                    >
                      <Icon name={app.icon} className="size-4" aria-hidden />
                      {app.label}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {renderGroup("Pinned", railTools)}
          {renderGroup("More tools", moreTools)}
        </div>
        {apps.length === 0 && matchingTools.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">
            {switcher ? "No apps found" : "No tools found"}
          </p>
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
          {selected && "open" in selected
            ? "↑ ↓ Move · ↩ Open"
            : isMacKeyboardPlatform(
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

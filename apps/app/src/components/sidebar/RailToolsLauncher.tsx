import { useId, useRef, useState, type KeyboardEvent } from "react";
import {
  classifyOpenIntent,
  type OpenIntent,
} from "@/components/ui/app-route-anchor";
import type { SidebarVisibilityItem } from "@omnyo/shared-ui/sidebar-visibility-customize";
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
import { GlassInput } from "./glassy/glass-input";
import { GlassDock, GlassDockItem } from "./glassy/glass-dock";
import "./glassy/app-picker.css";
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
import { MACOS_APP_REGION_NO_DRAG_CLASS } from "@/lib/omnyo-desktop";
import { appCommandTarget } from "@/lib/app-command-targets";
import { RailBadgeRowIndicator } from "./RailBadgeRowIndicator";
import { railBadgeLabel, railToolBadge } from "./rail-badge-data";
import {
  getPluginsRouteIntent,
  preloadPluginPanelIntent,
} from "@/lib/route-intent-preload";
import { useOpenBesideLabel } from "./usePaneContentSplitDrag";

export type RailEntry = SidebarVisibilityItem &
  (
    | { kind: "space"; open: () => void }
    | { kind: "tool"; pluginId: string | null }
    | { kind: "launcher" }
  );

function rowsOf(entries: RailEntry[], columns: number) {
  const rows: RailEntry[][] = [];

  for (let i = 0; i < entries.length; i += columns) {
    rows.push(entries.slice(i, i + columns));
  }

  return rows;
}

interface RailToolsLauncherProps {
  switcherTitle?: string;
  entries: readonly RailEntry[];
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
  entries,
  pinnedKeys,
  badges,
  triggerBadge,
  switcherTitle,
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
  const [{ open, view }, setPanel] = useState<{
    open: boolean;
    view: "all" | "tools" | null;
  }>({ open: false, view: null });

  const switcher = switcherTitle !== undefined;
  const [query, setQuery] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const shortcut = useAppCommandShortcut("tools.open");
  const badgeLabel = railBadgeLabel(triggerBadge);
  const openBesideLabel = useOpenBesideLabel();
  const isCompact = useIsCompactViewport();

  const resultsRef = useRef<HTMLDivElement>(null);

  function changeQuery(value: string) {
    setQuery(value);
    setHighlightedId(null);

    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }

  function show(next: "all" | "tools") {
    setPanel({ open: true, view: next });
    changeQuery("");
    setAnnouncement("");
    inputRef.current?.focus();
  }

  function changeOpen(next: boolean) {
    if (next) show(switcher ? "all" : "tools");
    else setPanel({ open: false, view });
  }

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
  const heading = view === "all" ? "All apps" : "Tools";
  const prompt = view === "all" ? "Find an app" : "Find a tool";

  const matching = view
    ? entries.filter(
        (entry) =>
          (view === "all" || entry.kind === "tool") &&
          entry.title.toLocaleLowerCase().includes(search),
      )
    : [];

  const byId = new Map(matching.map((entry) => [entry.id, entry]));
  const pinned = new Set(pinnedKeys);
  const pinnedEntries = pinnedKeys.flatMap((id) => byId.get(id) ?? []);

  const available = matching
    .filter((entry) => !pinned.has(entry.id))
    .sort((a, b) => a.title.localeCompare(b.title));

  const dockRows = rowsOf(pinnedEntries, search ? 1 : 4);
  const libraryRows = rowsOf(available, search || isCompact ? 1 : 2);

  const selectable = [...pinnedEntries, ...available].filter(
    (entry) => !entry.disabled,
  );

  const selected =
    selectable.find((entry) => entry.id === highlightedId) ?? selectable[0];

  const rowId = (id: string) => `${resultsId}-${encodeURIComponent(id)}`;

  function togglePin(entry: RailEntry) {
    setHighlightedId(entry.id);
    onTogglePin(entry.id);
    setAnnouncement(
      `${pinned.has(entry.id) ? "Unpinned" : "Pinned"} ${entry.title}`,
    );
    inputRef.current?.focus({ preventScroll: true });
  }

  function activate(entry: RailEntry, intent: OpenIntent) {
    if (entry.disabled) return;

    if (entry.kind === "launcher") {
      show("tools");

      return;
    }

    changeOpen(false);

    if (entry.kind === "space") entry.open();
    else
      onOpenTool(
        entry.id,
        !isCompact && intent === "beside",
        isCompact ? "here" : intent,
      );
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (selected === undefined || event.nativeEvent.isComposing) return;

    const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";

    const horizontal =
      !query && (event.key === "ArrowLeft" || event.key === "ArrowRight");

    if (vertical || horizontal) {
      event.preventDefault();

      const direction =
        event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;

      let next: RailEntry | undefined;

      if (horizontal) {
        next =
          selectable[
            (selectable.indexOf(selected) + direction + selectable.length) %
              selectable.length
          ];
      } else {
        const all = [...dockRows, ...libraryRows];
        const index = all.findIndex((row) => row.includes(selected));
        const column = all[index]!.indexOf(selected);

        for (let step = 1; step <= all.length; step++) {
          const row =
            all[(index + step * direction + all.length) % all.length]!;

          const target = row[Math.min(column, row.length - 1)];
          next = target?.disabled ? row.find((item) => !item.disabled) : target;

          if (next) break;
        }
      }

      if (!next) return;
      setHighlightedId(next.id);
      document
        .getElementById(rowId(next.id))
        ?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();

      if (event.altKey) {
        togglePin(selected);
        requestAnimationFrame(() =>
          document
            .getElementById(rowId(selected.id))
            ?.scrollIntoView?.({ block: "nearest" }),
        );
      } else
        activate(selected, event.metaKey || event.ctrlKey ? "beside" : "here");
    }
  };

  const renderGroup = (label: string, rows: RailEntry[][], inDock: boolean) => {
    if (!rows.length) return null;
    const Container = inDock ? GlassDock : "div";

    return (
      <div role="rowgroup" aria-label={label} className="picker-section">
        <div role="row">
          <div role="columnheader" className="picker-heading">
            <span>{label}</span>
            <span className="text-subtle-foreground tabular-nums">
              {rows.flat().length}
            </span>
          </div>
        </div>
        <Container className={inDock ? undefined : "picker-library"}>
          {rows.map((row) => (
            <div key={row[0]!.id} role="row" className="picker-row">
              {row.map((entry) => {
                const isPinned = pinned.has(entry.id);
                const pluginId = entry.kind === "tool" ? entry.pluginId : null;

                const preload = () => {
                  if (pluginId && !entry.disabled)
                    preloadPluginPanelIntent(pluginId);
                };

                const badge = (
                  <RailBadgeRowIndicator
                    badge={badges?.get(entry.id)}
                    className="picker-badge"
                  />
                );

                return (
                  <ContextMenu key={entry.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        id={rowId(entry.id)}
                        role="gridcell"
                        aria-selected={entry.id === selected?.id}
                        data-tool-row={
                          entry.kind === "tool" ? entry.id : undefined
                        }
                        data-app={entry.id}
                        className="picker-cell"
                        onPointerEnter={preload}
                        onPointerMove={() => {
                          if (!entry.disabled) setHighlightedId(entry.id);
                        }}
                        onFocus={preload}
                      >
                        <GlassDockItem
                          type="button"
                          label={entry.title}
                          title={entry.title}
                          className="picker-open"
                          tabIndex={-1}
                          disabled={entry.disabled}
                          onPointerDown={preload}
                          onClick={(event) =>
                            activate(entry, classifyOpenIntent(event) ?? "here")
                          }
                        >
                          <span className="picker-art">
                            {entry.icon}
                            {badge}
                          </span>
                          {entry.kind === "launcher" && !inDock && (
                            <Icon
                              name="ChevronRight"
                              className="picker-next size-3.5 text-muted-foreground"
                              aria-hidden
                            />
                          )}
                        </GlassDockItem>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          tabIndex={-1}
                          aria-label={`Pin ${entry.title}`}
                          aria-pressed={isPinned}
                          aria-keyshortcuts="Alt+Enter"
                          className="picker-pin"
                          onClick={() => togglePin(entry)}
                        >
                          <Icon
                            name={isPinned ? "Minus" : "Plus"}
                            aria-hidden
                          />
                        </Button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent
                      size="default"
                      aria-label={truncateMenuLabel(`${entry.title} options`)}
                    >
                      <RailToolContextMenuItems
                        showOpenBeside={!isCompact && entry.kind === "tool"}
                        openBesideDisabled={entry.disabled}
                        openBesideLabel={openBesideLabel}
                        onOpenBeside={() => activate(entry, "beside")}
                        togglePinLabel={isPinned ? "Unpin" : "Pin"}
                        onTogglePin={() => togglePin(entry)}
                      />
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </div>
          ))}
        </Container>
      </div>
    );
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      {switcher ? (
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              MACOS_APP_REGION_NO_DRAG_CLASS,
              "picker-title flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full px-3",
            )}
            ref={buttonRef}
            aria-label={`${switcherTitle} · All apps`}
          >
            <span className="truncate" title={switcherTitle}>
              {switcherTitle}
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
        collisionPadding={10}
        className="app-picker lg-popover-content flex max-h-(--radix-popover-content-available-height) w-[min(25rem,calc(100vw-20px))] min-w-0 flex-col overflow-hidden p-0 max-md:w-full"
      >
        <div className="picker-header">
          {switcher && view === "tools" && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Back to all apps"
              onClick={() => show("all")}
            >
              <Icon name="ArrowLeft" aria-hidden />
            </Button>
          )}
          <div className="picker-search">
            <Icon
              name="Search"
              aria-hidden
              className="pointer-events-none absolute left-3 size-4 text-muted-foreground"
            />
            <GlassInput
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
              spellCheck={false}
              autoComplete="off"
              enterKeyHint="search"
              value={query}
              onKeyDown={handleSearchKeyDown}
              onChange={(event) => changeQuery(event.target.value)}
            />
            {query ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Clear search"
                className="absolute right-2 rounded-full text-muted-foreground"
                onClick={() => {
                  changeQuery("");
                  inputRef.current?.focus();
                }}
              >
                <Icon name="X" aria-hidden />
              </Button>
            ) : (
              <span
                className="pointer-events-none absolute right-3 max-w-[42%] truncate text-xs text-subtle-foreground"
                title={scopeLabel}
              >
                {scopeLabel}
              </span>
            )}
          </div>
        </div>
        <div
          id={resultsId}
          ref={resultsRef}
          role="grid"
          aria-label={heading}
          className="picker-results"
          data-single-column={!!search || isCompact}
          data-navigating={!!search || highlightedId !== null}
        >
          {renderGroup("Pinned", dockRows, !search)}
          {renderGroup("Available", libraryRows, false)}
          {matching.length === 0 && (
            <div role="row">
              <span
                role="gridcell"
                className="block py-6 text-center text-sm text-muted-foreground"
              >
                {view === "all" ? "No apps found" : "No tools found"}
              </span>
            </div>
          )}
        </div>
        <div className="picker-actions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-2 rounded-full px-3 text-xs"
            {...getPluginsRouteIntent()}
            onClick={() => {
              changeOpen(false);
              onOpenPlugins();
            }}
          >
            <Icon name="Puzzle" aria-hidden />
            Plugins…
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-2 rounded-full px-3 text-xs"
            onClick={() => {
              changeOpen(false);
              onCustomize();
            }}
          >
            <Icon name="SlidersHorizontal" aria-hidden />
            Customize apps
          </Button>
        </div>
        <span className="sr-only" role="status">
          {announcement}
        </span>
      </PopoverContent>
    </Popover>
  );
}

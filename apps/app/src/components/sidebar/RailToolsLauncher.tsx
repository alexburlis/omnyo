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
import { SearchField } from "@omnyo/shared-ui/search-field";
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

  function show(next: "all" | "tools") {
    setPanel({ open: true, view: next });
    setQuery("");
    setHighlightedId(null);
    setAnnouncement("");

    if (resultsRef.current) resultsRef.current.scrollTop = 0;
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

  const renderGroup = (label: string, rows: readonly RailEntry[]) =>
    rows.length === 0 ? null : (
      <div role="rowgroup" aria-label={label} className="not-first:mt-2">
        <div role="row">
          <span
            role="columnheader"
            className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground"
          >
            {label}
            <span aria-hidden className="text-subtle-foreground tabular-nums">
              {rows.length}
            </span>
          </span>
        </div>
        {rows.map((entry) => {
          const isPinned = pinned.has(entry.id);
          const pluginId = entry.kind === "tool" ? entry.pluginId : null;

          const preload = () => {
            if (pluginId && !entry.disabled) preloadPluginPanelIntent(pluginId);
          };

          return (
            <ContextMenu key={entry.id}>
              <ContextMenuTrigger asChild>
                <div
                  id={rowId(entry.id)}
                  role="row"
                  aria-selected={entry.id === selected?.id}
                  data-tool-row={entry.kind === "tool" ? entry.id : undefined}
                  className="flex min-h-9 min-w-0 items-center rounded-lg pr-1 aria-selected:bg-state-hover pointer-coarse:min-h-11"
                  onPointerEnter={preload}
                  onPointerMove={() => {
                    if (!entry.disabled) setHighlightedId(entry.id);
                  }}
                  onFocus={preload}
                >
                  <div role="gridcell" className="min-w-0 flex-1">
                    <button
                      type="button"
                      tabIndex={-1}
                      disabled={entry.disabled}
                      className="flex h-9 w-full min-w-0 items-center gap-2.5 px-2.5 text-left text-sm disabled:opacity-50 pointer-coarse:h-11"
                      onPointerDown={preload}
                      onClick={(event) =>
                        activate(entry, classifyOpenIntent(event) ?? "here")
                      }
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&>*]:size-4.5">
                        {entry.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {entry.title}
                      </span>
                      {entry.kind === "launcher" ? (
                        <Icon
                          name="ChevronRight"
                          className="size-3.5 text-muted-foreground"
                          aria-hidden
                        />
                      ) : (
                        <RailBadgeRowIndicator badge={badges?.get(entry.id)} />
                      )}
                    </button>
                  </div>
                  <div role="gridcell" className="shrink-0">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      tabIndex={-1}
                      aria-label={`Pin ${entry.title}`}
                      aria-pressed={isPinned}
                      aria-keyshortcuts="Alt+Enter"
                      className="text-subtle-foreground aria-pressed:bg-transparent aria-pressed:text-foreground aria-pressed:hover:bg-state-hover"
                      onClick={() => togglePin(entry)}
                    >
                      <Icon
                        name="Pin"
                        aria-hidden
                        className={cn("size-3.5", isPinned && "fill-current")}
                      />
                    </Button>
                  </div>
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
    );

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      {switcher ? (
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              MACOS_APP_REGION_NO_DRAG_CLASS,
              "flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-lg px-2.5 hover:bg-state-hover data-[state=open]:bg-state-hover",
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
        className="flex max-h-(--radix-popover-content-available-height) w-[min(21rem,calc(100vw-20px))] min-w-0 flex-col overflow-hidden p-0 max-md:w-full"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-2 focus-within:border-ring/50">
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
          <SearchField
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
            className="flex-1 [&>input]:h-8 [&>input]:border-0 [&>input]:bg-transparent [&>input]:text-sm [&>input]:focus-visible:outline-none [&>input]:pointer-coarse:text-base"
            value={query}
            onKeyDown={handleSearchKeyDown}
            onValueChange={(value) => {
              setQuery(value);
              setHighlightedId(null);

              if (resultsRef.current) resultsRef.current.scrollTop = 0;
            }}
          />
          {!query && (
            <span
              className="max-w-[40%] truncate pr-1 text-xs text-subtle-foreground"
              title={scopeLabel}
            >
              {scopeLabel}
            </span>
          )}
        </div>
        <div
          id={resultsId}
          ref={resultsRef}
          role="grid"
          aria-label={heading}
          className="min-h-0 max-h-[min(26rem,55dvh)] overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:thin]"
        >
          {renderGroup("Pinned", pinnedEntries)}
          {renderGroup("Available", available)}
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
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-hairline p-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-2 rounded-lg text-xs text-muted-foreground"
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
            className="h-8 gap-2 rounded-lg text-xs text-muted-foreground"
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

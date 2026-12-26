import { useServerChoices } from "@/hooks/useServerChoices";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useNavigate } from "react-router-dom";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Icon } from "@omnyo/shared-ui/icon";
import { Kbd } from "@omnyo/shared-ui/kbd";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { appToast } from "@/components/ui/app-toast";
import { formatErrorForDisplay } from "@/lib/http-error";
import {
  PALETTE_ACTION_BUCKETS,
  type PaletteAction,
} from "@/lib/command-palette/palette-action";
import { paletteActionIdForCommand } from "@/lib/command-palette/palette-app-commands";
import {
  rankPaletteActions,
  type RankedPaletteAction,
} from "@/lib/command-palette/palette-ranking";
import {
  usePluginSlots,
  type PluginPaletteProviderSlot,
} from "@/lib/plugin-slots";
import { activatePluginDeferredSurface } from "@/lib/plugin-frontend-lazy";
import { PluginHookBoundary } from "@/components/plugin/PluginHookBoundary";
import { buildSettingsPaletteActions } from "@/lib/command-palette/palette-settings-actions";
import { buildPluginPagePaletteActions } from "@/lib/command-palette/palette-plugin-page-actions";
import {
  buildPluginSettingsEntries,
  type PluginSettingsCandidate,
} from "@/components/settings/plugin-settings-entries";
import { useSettingsNavSections } from "@/components/settings/settings-nav";
import { PALETTE_SECTION_LABEL_CLASS, PaletteShell } from "./PaletteShell";
import { COMMAND_PALETTE_INPUT } from "./PaletteInputBand";

const THREAD_SEARCH_ACTION_ID = paletteActionIdForCommand("thread.search");

export interface CommandPaletteBodyProps {
  actions: readonly PaletteAction[];
  installedPlugins: readonly PluginSettingsCandidate[];
  recents: readonly string[];
  query: string;
  onQueryChange: (value: string) => void;
  onChoose: (action: PaletteAction) => void;
}

function PluginPaletteProviderCollector({
  provider,
  query,
  onItems,
}: {
  provider: PluginPaletteProviderSlot;
  query: string;
  onItems: (
    key: string,
    items: readonly PaletteAction[],
    signature: string,
  ) => void;
}) {
  const providerKey = `${provider.pluginId}:${provider.id}`;
  const rawItems = provider.useItems(query);
  const runnersRef = useRef(new Map<string, () => void | Promise<void>>());

  const nextRunners = new Map<string, () => void | Promise<void>>();
  const signatureParts: string[] = [];

  for (const item of rawItems) {
    nextRunners.set(item.id, item.run);
    signatureParts.push(
      JSON.stringify([
        item.id,
        item.title,
        item.subtitle ?? null,
        item.section ?? null,
        item.badgeCount ?? null,
        item.keywords ?? null,
      ]),
    );
  }

  runnersRef.current = nextRunners;
  const signature = signatureParts.join("\n");

  const actions = useMemo<readonly PaletteAction[]>(
    () =>
      rawItems.map((item) => ({
        id: `plugin-provider:${provider.pluginId}:${provider.id}:${item.id}`,
        bucket: "Actions",
        group: item.section ?? provider.pluginId,
        title: item.title,
        ...(item.subtitle !== undefined ? { subtitle: item.subtitle } : {}),
        ...(item.keywords !== undefined ? { keywords: item.keywords } : {}),
        ...(item.badgeCount !== undefined
          ? { badgeCount: item.badgeCount }
          : {}),
        shortcut: null,
        run: () => {
          const run = runnersRef.current.get(item.id);

          if (run) {
            void Promise.resolve()
              .then(run)
              .catch((error: unknown) => {
                appToast.error("Could not run action", {
                  description: formatErrorForDisplay(error),
                });
              });
          }
        },
      })),

    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider.id, provider.pluginId, signature],
  );

  useEffect(() => {
    onItems(providerKey, actions, signature);
  }, [actions, onItems, providerKey, signature]);

  useEffect(
    () => () => {
      onItems(providerKey, [], "");
    },
    [onItems, providerKey],
  );

  return null;
}

export function CommandPaletteBody({
  actions,
  installedPlugins,
  recents,
  query,
  onQueryChange,
  onChoose,
}: CommandPaletteBodyProps) {
  const navigate = useNavigate();
  const isCompactViewport = useIsCompactViewport();
  const listId = useId();
  const optionIdPrefix = useId();
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const [providerItemsByKey, setProviderItemsByKey] = useState<
    Record<string, { signature: string; items: readonly PaletteAction[] }>
  >({});

  const pluginSlots = usePluginSlots();
  useEffect(() => {
    activatePluginDeferredSurface("settings");
    activatePluginDeferredSurface("file-opener");
  }, []);
  const paletteProviders = pluginSlots.paletteProviders ?? [];
  const settingsSections = useSettingsNavSections(pluginSlots.fileOpeners);

  const handleProviderItems = useCallback(
    (key: string, nextItems: readonly PaletteAction[], signature: string) => {
      setProviderItemsByKey((current) => {
        const existing = current[key];

        if (nextItems.length === 0) {
          if (existing === undefined) return current;
          const rest = { ...current };
          delete rest[key];

          return rest;
        }

        if (existing?.signature === signature) return current;

        return { ...current, [key]: { signature, items: nextItems } };
      });
    },
    [],
  );

  const pluginSettingsEntries = useMemo(
    () =>
      buildPluginSettingsEntries({
        installedPlugins,
        settingsSections: pluginSlots.settingsSections,
      }),
    [installedPlugins, pluginSlots.settingsSections],
  );

  const settingsActions = useMemo(
    () =>
      buildSettingsPaletteActions({
        navigate: (path) => void navigate(path),
        pluginEntries: settingsSections.some(({ id }) => id === "plugins")
          ? pluginSettingsEntries
          : [],
        sections: settingsSections,
      }),
    [navigate, pluginSettingsEntries, settingsSections],
  );

  const pluginPageActions = useMemo(
    () =>
      buildPluginPagePaletteActions({
        navigate: (path) => void navigate(path),
        panels: pluginSlots.navPanels,
      }),
    [navigate, pluginSlots.navPanels],
  );

  const { choices, select } = useServerChoices();

  const serverActions = useMemo<PaletteAction[]>(
    () =>
      select === undefined
        ? []
        : choices
            .filter((choice) => !choice.active)
            .map((choice) => ({
              id: `server:${choice.id}`,
              title: `Switch to ${choice.name}`,
              bucket: "Actions",
              group: "Servers",
              shortcut: null,
              run: () => select(choice.id),
            })),
    [choices, select],
  );

  const dynamicProviderActions = useMemo<PaletteAction[]>(
    () => Object.values(providerItemsByKey).flatMap((entry) => entry.items),
    [providerItemsByKey],
  );

  const availableActions = useMemo<readonly PaletteAction[]>(
    () => [
      ...actions,
      ...settingsActions,
      ...pluginPageActions,
      ...serverActions,
      ...dynamicProviderActions,
    ],
    [
      actions,
      dynamicProviderActions,
      pluginPageActions,
      settingsActions,
      serverActions,
    ],
  );

  const commandQuery = query.startsWith(">") ? query.slice(1) : query;

  const ranked = useMemo(
    () =>
      rankPaletteActions({
        actions: availableActions,
        query: commandQuery,
        recentIds: recents,
      }),
    [availableActions, commandQuery, recents],
  );

  const isGroupedRoot = commandQuery.trim() === "";

  const rootGroups = useMemo(() => {
    const groups = PALETTE_ACTION_BUCKETS.map((bucket) => ({
      bucket,
      entries: ranked.filter((entry) => entry.action.bucket === bucket),
    })).filter((group) => group.entries.length > 0);

    return groups.map((group, index) => ({
      ...group,
      startIndex: groups
        .slice(0, index)
        .reduce((total, prior) => total + prior.entries.length, 0),
    }));
  }, [ranked]);

  const visibleEntries = useMemo(
    () =>
      isGroupedRoot ? rootGroups.flatMap((group) => group.entries) : ranked,
    [isGroupedRoot, ranked, rootGroups],
  );

  const activeIndex =
    visibleEntries.length === 0
      ? -1
      : Math.min(highlightedIndex, visibleEntries.length - 1);

  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollOnNextHighlightRef = useRef(false);
  useEffect(() => {
    if (!scrollOnNextHighlightRef.current) return;
    scrollOnNextHighlightRef.current = false;
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;

      if (visibleEntries.length === 0) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        scrollOnNextHighlightRef.current = true;
        setHighlightedIndex((current) =>
          current + 1 >= visibleEntries.length ? 0 : current + 1,
        );

        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        scrollOnNextHighlightRef.current = true;
        setHighlightedIndex((current) =>
          current <= 0 ? visibleEntries.length - 1 : current - 1,
        );

        return;
      }

      if (event.key === "Home") {
        event.preventDefault();
        scrollOnNextHighlightRef.current = true;
        setHighlightedIndex(0);

        return;
      }

      if (event.key === "End") {
        event.preventDefault();
        scrollOnNextHighlightRef.current = true;
        setHighlightedIndex(visibleEntries.length - 1);

        return;
      }

      if (event.key === "Enter") {
        const choice = visibleEntries[activeIndex];

        if (choice === undefined) return;
        event.preventDefault();
        onChoose(choice.action);
      }
    },
    [activeIndex, onChoose, visibleEntries],
  );

  return (
    <>
      {paletteProviders.map((provider) => (
        <PluginHookBoundary
          key={`${provider.pluginId}:${provider.id}`}
          pluginId={provider.pluginId}
          scope={`paletteProvider:${provider.id}`}
          resetKey={String(provider.generation)}
        >
          <PluginPaletteProviderCollector
            provider={provider}
            query={commandQuery}
            onItems={handleProviderItems}
          />
        </PluginHookBoundary>
      ))}
      <PaletteShell
        activeDescendantId={
          activeIndex === -1 ? undefined : `${optionIdPrefix}-${activeIndex}`
        }
        inputDescription={COMMAND_PALETTE_INPUT.description}
        inputLabel={COMMAND_PALETTE_INPUT.label}
        listId={listId}
        listLabel="Commands"
        listRef={listRef}
        onInputChange={(value) => {
          onQueryChange(value);
          setHighlightedIndex(0);

          if (listRef.current !== null) listRef.current.scrollTop = 0;
        }}
        onInputKeyDown={handleKeyDown}
        placeholder={COMMAND_PALETTE_INPUT.placeholder}
        value={query}
      >
        {!isGroupedRoot && visibleEntries.length === 0 ? (
          <PaletteNoMatches query={commandQuery.trim()} />
        ) : isGroupedRoot ? (
          rootGroups.map((group) => {
            const labelId = `${optionIdPrefix}-${group.bucket.toLowerCase()}-label`;

            return (
              <div
                key={group.bucket}
                role="group"
                aria-labelledby={labelId}
                data-palette-bucket={group.bucket}
              >
                <div id={labelId} className={PALETTE_SECTION_LABEL_CLASS}>
                  {group.bucket}
                </div>
                {group.entries.map((entry, index) => {
                  const visibleIndex = group.startIndex + index;

                  return (
                    <PaletteRow
                      key={entry.action.id}
                      entry={entry}
                      id={`${optionIdPrefix}-${visibleIndex}`}
                      isActive={visibleIndex === activeIndex}
                      isDrillIn={entry.action.id === THREAD_SEARCH_ACTION_ID}
                      showShortcut={!isCompactViewport}
                      onActivate={() => {
                        setHighlightedIndex(visibleIndex);
                      }}
                      onSelect={() => onChoose(entry.action)}
                    />
                  );
                })}
              </div>
            );
          })
        ) : (
          visibleEntries.map((entry, index) => (
            <PaletteRow
              key={entry.action.id}
              entry={entry}
              id={`${optionIdPrefix}-${index}`}
              isActive={index === activeIndex}
              isDrillIn={entry.action.id === THREAD_SEARCH_ACTION_ID}
              showShortcut={!isCompactViewport}
              onActivate={() => {
                setHighlightedIndex(index);
              }}
              onSelect={() => onChoose(entry.action)}
            />
          ))
        )}
      </PaletteShell>
    </>
  );
}

function PaletteRow({
  entry,
  id,
  isActive,
  isDrillIn,
  showShortcut,
  onActivate,
  onSelect,
}: {
  entry: RankedPaletteAction;
  id: string;
  isActive: boolean;
  isDrillIn: boolean;
  showShortcut: boolean;
  onActivate: () => void;
  onSelect: () => void;
}) {
  const metadataGroup =
    entry.action.group === "Browser" ||
    entry.action.id.startsWith("plugin:") ||
    entry.action.id.startsWith("plugin-provider:")
      ? entry.action.group
      : null;

  const title = isDrillIn ? `${entry.action.title}…` : entry.action.title;
  const subtitle = entry.action.subtitle;
  const badgeCount = entry.action.badgeCount;
  const shortcut = showShortcut ? entry.action.shortcut : null;

  const hasTrailing =
    metadataGroup !== null ||
    badgeCount !== undefined ||
    shortcut !== null ||
    isDrillIn;

  return (
    <div
      id={id}
      role="option"
      aria-selected={isActive}
      data-palette-action-kind={isDrillIn ? "drill-in" : "terminal"}
      className={cn(
        "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm outline-none",
        isActive && "bg-state-hover text-foreground",
      )}
      onPointerMove={onActivate}
      onClick={onSelect}
    >
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate">
          <HighlightedTitle title={title} positions={entry.positions} />
        </span>
        {subtitle ? (
          <span className="truncate text-xs text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </span>
      {hasTrailing ? (
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {badgeCount !== undefined && badgeCount > 0 ? (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground">
              {badgeCount > 99 ? "99+" : badgeCount}
            </span>
          ) : null}
          {metadataGroup === null ? null : (
            <span className="text-xs text-muted-foreground">
              {metadataGroup}
            </span>
          )}
          {shortcut === null ? null : (
            <Kbd variant="soft">{shortcut.label}</Kbd>
          )}
          {isDrillIn ? (
            <span className="sr-only">Opens a search view</span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

function PaletteNoMatches({ query }: { query: string }) {
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-1 px-3 py-8 text-center"
      data-palette-no-matches
    >
      <span
        aria-hidden
        className="mb-2 flex size-9 items-center justify-center rounded-full bg-state-hover text-muted-foreground"
      >
        <Icon name="Search" className="size-4" />
      </span>
      <p className="max-w-full truncate text-sm font-medium text-foreground">
        No commands match “{query}”
      </p>
      <p className="text-xs text-muted-foreground">
        Try a shorter or different word.
      </p>
    </div>
  );
}

function HighlightedTitle({
  title,
  positions,
}: {
  title: string;
  positions: readonly number[];
}) {
  if (positions.length === 0) return <>{title}</>;
  const emphasized = new Set(positions);

  return (
    <span className="text-muted-foreground" data-palette-match-title>
      {[...title].map((character, index) =>
        emphasized.has(index) ? (
          <span key={index} className="font-semibold text-foreground">
            {character}
          </span>
        ) : (
          <span key={index}>{character}</span>
        ),
      )}
    </span>
  );
}

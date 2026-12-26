import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useAtom, useAtomValue, useStore } from "jotai";
import { isMacKeyboardPlatform } from "@omnyo/domain";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Kbd } from "@omnyo/shared-ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  resolveThreadListIndicator,
  threadListIndicatorStateForThread,
} from "@omnyo/client-core";
import { usePromptDraftHasInput } from "@/hooks/usePromptDraftStorage";
import {
  highlightedText,
  ThreadTitle,
} from "@/components/thread/ThreadTitleMentions";
import {
  ThreadStatusGlyph,
  resolveThreadStatus,
} from "@/components/thread/ThreadStatusGlyph";
import { usePluginThreadRowStatus } from "@/lib/plugin-thread-row-status";
import { THREAD_LIFECYCLE_OPTIONS } from "@/components/thread/ThreadLifecycleFilter";
import {
  paletteThreadLifecyclesAtom,
  paletteThreadSortAtom,
  paletteThreadSortDirectionAtom,
} from "@/lib/command-palette/palette-preferences";
import {
  normalizeThreadLifecycleFilter,
  type ThreadArchiveFilter,
} from "@/lib/thread-lifecycle-filter";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { usePaletteRecentArchivedThreads } from "@/hooks/queries/palette-thread-queries";
import {
  hasThreadSearchableQuery,
  useThreadSearch,
} from "@/hooks/queries/thread-queries";
import {
  useActivatedRouteNavigate,
  useRouteNavigate,
} from "@/components/ui/app-route-anchor";
import {
  NO_THREADS_MESSAGE,
  ThreadListEmptyState,
} from "@omnyo/shared-ui/thread-list-empty-state";
import { getThreadRoutePath } from "@/lib/route-paths";
import {
  keepThreadView,
  THREAD_VIEW_INTENT_DELAY_MS,
} from "@/lib/kept-thread-views";
import { openThreadInSplit } from "@/lib/split-layout/openThreadInSplit";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { useChatOpenHaptic } from "@/lib/visible-chat-haptics";
import { countPanes, findPaneByContent, MAX_PANES } from "@/lib/split-layout";
import {
  preparePaletteThreadSearch,
  type PaletteThreadSearchRow,
} from "@/lib/command-palette/palette-thread-search";
import { windowPaletteThreadSearchText } from "@/lib/command-palette/palette-thread-search-window";
import { PaletteThreadViewMenu } from "./PaletteThreadViewMenu";
import {
  CHAT_PICKER_INPUT,
  PaletteStatusMessage,
  THREAD_SEARCH_INPUT,
  threadSearchModeChip,
} from "./ThreadSearchPalettePlaceholder";
import { PALETTE_SECTION_LABEL_CLASS, PaletteShell } from "./PaletteShell";

const GROUP_LIMIT = 6;

const ARCHIVED_BESIDE_ACTIVE_LIMIT = 3;

const NO_MATCHING_THREADS_MESSAGE = "No matching threads";

interface ThreadSearchOption {
  lifecycle: ThreadArchiveFilter;
  row: PaletteThreadSearchRow | null;
}

function optionKey(option: ThreadSearchOption): string {
  return option.row?.id ?? `more:${option.lifecycle}`;
}

export interface ThreadSearchProps {
  query: string;
  onQueryChange: (query: string) => void;
  onExit: () => void;
  onChoose: (open: () => void, row: PaletteThreadSearchRow) => void;
  picker?: { isFocused: boolean; onNewChat: () => void };
}

export function ThreadSearchPaletteMode({
  query,
  onQueryChange: setQuery,
  onExit,
  onChoose,
  picker,
}: ThreadSearchProps) {
  const inTab = picker !== undefined;
  const input = inTab ? CHAT_PICKER_INPUT : THREAD_SEARCH_INPUT;
  const listId = useId();
  const optionIdPrefix = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const navigate = useRouteNavigate();
  const activate = useActivatedRouteNavigate();
  const playChatOpenHaptic = useChatOpenHaptic();
  const store = useStore();
  const splitLayout = useAtomValue(splitLayoutAtom);
  const isCompact = useIsCompactViewport();

  const [selectedLifecycles, setLifecycles] = useAtom(
    paletteThreadLifecyclesAtom,
  );

  const trimmedQuery = query.trim();
  const searchable = hasThreadSearchableQuery(trimmedQuery);
  const searchArchived = inTab && searchable;

  const lifecycles = useMemo<ThreadArchiveFilter[]>(
    () =>
      inTab
        ? searchArchived
          ? ["active", "archived"]
          : ["active"]
        : normalizeThreadLifecycleFilter(selectedLifecycles),
    [inTab, searchArchived, selectedLifecycles],
  );

  const [preferredSort, setSort] = useAtom(paletteThreadSortAtom);

  const sort = inTab ? "relevance" : preferredSort;

  const [sortDirection, setSortDirection] = useAtom(
    paletteThreadSortDirectionAtom,
  );

  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);

  const [expandedGroups, setExpandedGroups] = useState<ThreadArchiveFilter[]>(
    [],
  );

  const [shownCounts, setShownCounts] = useState<
    Partial<Record<ThreadArchiveFilter, number>>
  >({});

  const filterKey = `${lifecycles.join(",")}:${sort}:${sortDirection}`;
  const [previousFilterKey, setPreviousFilterKey] = useState(filterKey);

  if (previousFilterKey !== filterKey) {
    setPreviousFilterKey(filterKey);
    setExpandedGroups([]);
    setShownCounts({});
    setHighlightedKey(null);
  }

  const [now] = useState(() => Date.now());
  const navigation = useSidebarNavigation();
  const threadSearch = useThreadSearch({ active: true, query });

  const archived = usePaletteRecentArchivedThreads({
    enabled: trimmedQuery.length === 0 && lifecycles.includes("archived"),
  });

  const searchResultsAreCurrent =
    !searchable ||
    (threadSearch.debouncedQuery === trimmedQuery &&
      !threadSearch.isPlaceholderData);

  const projectNamesById = useMemo(() => {
    const entries = [
      ...(navigation.data?.projects ?? []),
      ...(navigation.data === undefined
        ? []
        : [navigation.data.personalProject]),
    ].map((project) => [project.id, project.name] as const);

    return new Map(entries);
  }, [navigation.data]);

  const recentThreads = useMemo(
    () => [
      ...[
        ...(navigation.data?.projects.flatMap((project) => project.threads) ??
          []),
        ...(navigation.data?.personalProject.threads ?? []),
      ],
      ...(lifecycles.includes("archived") ? (archived.data ?? []) : []),
    ],
    [archived.data, lifecycles, navigation.data],
  );

  const buildRows = useMemo(
    () =>
      preparePaletteThreadSearch({
        lifecycles,
        now,
        projectNamesById,
        query: trimmedQuery,
        recentThreads,
        sort,
        sortDirection,
      }),
    [
      lifecycles,
      now,
      projectNamesById,
      trimmedQuery,
      recentThreads,
      sort,
      sortDirection,
    ],
  );

  const result = useMemo(
    () =>
      buildRows({ searchResponse: threadSearch.data, searchResultsAreCurrent }),
    [buildRows, threadSearch.data, searchResultsAreCurrent],
  );

  const options = useMemo(() => {
    return lifecycles.flatMap((lifecycle) => {
      const rows = result.rows.filter((row) => row.lifecycle === lifecycle);

      const limit =
        lifecycle === "archived" && lifecycles.includes("active")
          ? ARCHIVED_BESIDE_ACTIVE_LIMIT
          : GROUP_LIMIT;

      const visible = expandedGroups.includes(lifecycle)
        ? rows
        : rows.slice(
            0,
            Math.max(
              limit,
              shownCounts[lifecycle] ?? 0,
              rows.findIndex((row) => row.id === highlightedKey) + 1,
            ),
          );

      const groupOptions: ThreadSearchOption[] = visible.map((row) => ({
        lifecycle,
        row,
      }));

      if (visible.length < rows.length)
        groupOptions.push({ row: null, lifecycle });

      return groupOptions;
    });
  }, [expandedGroups, highlightedKey, lifecycles, result, shownCounts]);

  useLayoutEffect(() => {
    setShownCounts((current) => {
      let next = current;

      for (const lifecycle of lifecycles) {
        const shown = options.filter(
          (option) => option.lifecycle === lifecycle && option.row !== null,
        ).length;

        if (shown > (next[lifecycle] ?? 0))
          next = { ...next, [lifecycle]: shown };
      }

      return next;
    });
  }, [lifecycles, options]);

  const retainedIndex = options.findIndex(
    (option) => optionKey(option) === highlightedKey,
  );

  const activeIndex =
    retainedIndex >= 0
      ? retainedIndex
      : options.length === 0
        ? -1
        : Math.min(highlightedIndex, options.length - 1);

  useLayoutEffect(() => {
    setHighlightedIndex(Math.max(activeIndex, 0));
    setHighlightedKey(activeIndex < 0 ? null : optionKey(options[activeIndex]));
  }, [activeIndex, options]);

  const highlightOption = useCallback(
    (index: number) => {
      setHighlightedIndex(index);
      setHighlightedKey(
        options[index] === undefined ? null : optionKey(options[index]),
      );
    },
    [options],
  );

  const recentQueries = lifecycles.map((lifecycle) =>
    lifecycle === "active" ? navigation : archived,
  );

  const isRecentLoading =
    result.isRecent && recentQueries.some((result) => result.isLoading);

  const hasLoadError = result.isRecent
    ? recentQueries.some((result) => result.isError)
    : searchable && searchResultsAreCurrent && threadSearch.isError;

  const showThreadListEmptyState =
    result.rows.length === 0 &&
    result.isRecent &&
    !isRecentLoading &&
    !hasLoadError;

  const activeDescendantId =
    activeIndex < 0 ? undefined : `${optionIdPrefix}-${activeIndex}`;

  const activeRow = options[activeIndex]?.row;

  const intentProjectId =
    activeRow?.lifecycle === "active" ? activeRow.projectId : null;

  const intentThreadId =
    activeRow?.lifecycle === "active" ? activeRow.threadId : null;

  useEffect(() => {
    if (intentProjectId === null || intentThreadId === null) return;

    const timer = setTimeout(
      () =>
        keepThreadView({
          projectId: intentProjectId,
          threadId: intentThreadId,
        }),
      THREAD_VIEW_INTENT_DELAY_MS,
    );

    return () => clearTimeout(timer);
  }, [intentProjectId, intentThreadId]);

  const splitAvailable =
    !inTab &&
    !isCompact &&
    splitLayout !== null &&
    countPanes(splitLayout.root) < MAX_PANES;

  const canSplit =
    activeRow != null &&
    splitAvailable &&
    splitLayout !== null &&
    findPaneByContent(splitLayout.root, {
      kind: "thread",
      projectId: activeRow.projectId,
      threadId: activeRow.threadId,
    }) === null;

  const splitModifier = isMacKeyboardPlatform(navigator.platform)
    ? "⌘"
    : "Ctrl";

  const scrollOnNextHighlightRef = useRef(false);
  useEffect(() => {
    if (!scrollOnNextHighlightRef.current) return;
    scrollOnNextHighlightRef.current = false;
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, options]);

  const selectOption = useCallback(
    ({ row, lifecycle }: ThreadSearchOption, index: number, split = false) => {
      if (row === null) {
        scrollOnNextHighlightRef.current = true;
        setExpandedGroups((current) => [...current, lifecycle]);
        setHighlightedIndex(index);
        setHighlightedKey(null);
        inputRef.current?.focus();

        return;
      }

      onChoose(() => {
        const state =
          row.messageSeq === null
            ? undefined
            : {
                searchMessageSeq: row.messageSeq,
                searchThreadId: row.threadId,
              };

        if (split) {
          playChatOpenHaptic(row.threadId);
          openThreadInSplit({
            store,
            navigate,
            projectId: row.projectId,
            threadId: row.threadId,
            isCompact,
            state,
          });

          return;
        }

        activate(
          getThreadRoutePath({
            projectId: row.projectId,
            threadId: row.threadId,
          }),
          inTab ? { state, replace: true } : { state },
        );
      }, row);
    },
    [activate, isCompact, navigate, playChatOpenHaptic, onChoose, inTab, store],
  );

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;

      if (!inTab && event.key === "Backspace" && query.length === 0) {
        event.preventDefault();
        event.stopPropagation();
        onExit();

        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onExit();

        return;
      }

      if (options.length === 0) return;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        scrollOnNextHighlightRef.current = true;
        highlightOption(
          event.key === "ArrowDown"
            ? (activeIndex + 1) % options.length
            : activeIndex <= 0
              ? options.length - 1
              : activeIndex - 1,
        );

        return;
      }

      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        scrollOnNextHighlightRef.current = true;
        highlightOption(event.key === "Home" ? 0 : options.length - 1);

        return;
      }

      if (event.key === "Enter") {
        const option = options[activeIndex];

        if (option === undefined) return;
        event.preventDefault();
        selectOption(
          option,
          activeIndex,
          !inTab && (event.metaKey || event.ctrlKey),
        );
      }
    },
    [
      activeIndex,
      highlightOption,
      inTab,
      onExit,
      options,
      query.length,
      selectOption,
    ],
  );

  const focusInputAfterMenuClose = (event: Event) => {
    event.preventDefault();
    inputRef.current?.focus();
  };

  const isLoading =
    searchable &&
    (!searchResultsAreCurrent ||
      threadSearch.isDebouncing ||
      threadSearch.isLoading);

  let emptyMessage: string | null = null;

  if (result.rows.length === 0) {
    emptyMessage =
      isLoading || isRecentLoading
        ? result.isRecent
          ? "Loading threads"
          : "Searching threads"
        : hasLoadError
          ? "Couldn’t load threads"
          : trimmedQuery.length === 1 && !lifecycles.includes("active")
            ? "Type at least 2 characters"
            : result.isRecent
              ? NO_THREADS_MESSAGE
              : NO_MATCHING_THREADS_MESSAGE;
  }

  return (
    <PaletteShell
      autoFocus={picker?.isFocused ?? true}
      activeDescendantId={activeDescendantId}
      inputDescription={
        inTab
          ? "Use the arrow keys to choose a chat and Enter to open it. Escape clears the search or closes the tab."
          : canSplit
            ? `Use ${splitModifier}+Enter to open in split. Use Escape to return to commands.`
            : "Use Escape to return to commands."
      }
      inputLabel={input.label}
      inputAccessory={
        picker ? (
          <Button
            type="button"
            variant="soft"
            size="sm"
            onClick={picker.onNewChat}
          >
            <Icon name="Plus" className="size-3.5" aria-hidden />
            New chat
          </Button>
        ) : (
          <div className="max-w-[45%] shrink-0">
            <PaletteThreadViewMenu
              lifecycles={lifecycles}
              onLifecyclesChange={setLifecycles}
              sort={sort}
              sortDirection={sortDirection}
              onSortChange={(nextSort, nextDirection) => {
                setSort(nextSort);
                setSortDirection(nextDirection);
              }}
              onCloseAutoFocus={focusInputAfterMenuClose}
            />
          </div>
        )
      }
      inputRef={inputRef}
      listId={listId}
      listLabel={inTab ? "Chats" : "Threads"}
      listRef={listRef}
      modeChip={inTab ? undefined : threadSearchModeChip(onExit, isCompact)}
      onInputChange={(value) => {
        setQuery(value);
        setHighlightedIndex(0);
        setHighlightedKey(null);
        setExpandedGroups([]);
        setShownCounts({});

        if (listRef.current !== null) listRef.current.scrollTop = 0;
      }}
      onInputKeyDown={handleInputKeyDown}
      placeholder={input.placeholder}
      value={query}
    >
      {emptyMessage === null ? (
        THREAD_LIFECYCLE_OPTIONS.map(({ value: lifecycle, label }) => {
          if (!result.rows.some((row) => row.lifecycle === lifecycle)) {
            return null;
          }

          const labelId = `${optionIdPrefix}-${lifecycle}-label`;

          return (
            <div
              key={lifecycle}
              role="group"
              aria-labelledby={labelId}
              className="not-last:mb-2"
            >
              <div id={labelId} className={PALETTE_SECTION_LABEL_CLASS}>
                {inTab && result.isRecent ? "Recent chats" : label}
              </div>
              {options.map((option, index) =>
                option.lifecycle !== lifecycle ? null : (
                  <div
                    key={
                      option.row === null
                        ? `more:${lifecycle}`
                        : `${option.row.id}:${option.row.primaryText}`
                    }
                    className={cn(
                      "flex min-w-0 items-center rounded-md",
                      index === activeIndex && "bg-state-hover text-foreground",
                    )}
                    onPointerMove={() => highlightOption(index)}
                  >
                    <div
                      id={`${optionIdPrefix}-${index}`}
                      role="option"
                      aria-selected={index === activeIndex}
                      aria-label={
                        option.row !== null
                          ? undefined
                          : lifecycle === "archived"
                            ? "Show more archived threads"
                            : "Show more threads"
                      }
                      className={cn(
                        "flex min-w-0 flex-1 cursor-pointer items-center rounded-md px-2 py-1.5",
                        option.row === null
                          ? "gap-1.5 text-xs text-subtle-foreground"
                          : "min-h-11 gap-3 text-left text-sm",
                      )}
                      onClick={() => selectOption(option, index)}
                    >
                      {option.row === null ? (
                        <>
                          Show more
                          <Icon
                            name="ChevronDown"
                            className="size-3.5"
                            aria-hidden
                          />
                        </>
                      ) : (
                        <ThreadSearchPaletteRow row={option.row} />
                      )}
                    </div>
                    {option.row !== null && splitAvailable ? (
                      <button
                        type="button"
                        aria-label="Open in split"
                        aria-hidden={
                          index !== activeIndex || !canSplit || undefined
                        }
                        tabIndex={
                          index === activeIndex && canSplit ? undefined : -1
                        }
                        className={cn(
                          "ml-4 mr-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-sm px-1 text-xs text-subtle-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
                          (index !== activeIndex || !canSplit) && "invisible",
                        )}
                        onClick={() => selectOption(option, index, true)}
                      >
                        <span className="mr-1">Open in split</span>
                        <Kbd variant="soft">{`${splitModifier} ↵`}</Kbd>
                      </button>
                    ) : null}
                  </div>
                ),
              )}
            </div>
          );
        })
      ) : showThreadListEmptyState ||
        emptyMessage === NO_MATCHING_THREADS_MESSAGE ? (
        <ThreadListEmptyState
          message={emptyMessage}
          className="justify-center px-3 py-4"
        />
      ) : hasLoadError && emptyMessage !== null ? (
        <div role="alert" className="space-y-2 px-3 py-4 text-center text-sm">
          <p className="text-destructive-text">{emptyMessage}</p>
          <Button
            type="button"
            variant="soft"
            size="xs"
            onClick={() => {
              if (result.isRecent) {
                for (const queryResult of recentQueries) {
                  if (queryResult.isError) void queryResult.refetch();
                }
              } else {
                void threadSearch.refetch();
              }
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <PaletteStatusMessage>{emptyMessage}</PaletteStatusMessage>
      )}
    </PaletteShell>
  );
}

function ThreadSearchPaletteRow({ row }: { row: PaletteThreadSearchRow }) {
  const metadata = [row.projectName, row.relativeTime]
    .filter(Boolean)
    .join(" · ");

  return (
    <span className="min-w-0 flex-1">
      <PaletteMatchText
        text={row.primaryText}
        highlightRanges={row.highlightRanges}
        className="text-foreground"
      />
      <span
        className="flex min-h-4 items-center gap-1.5"
        data-palette-thread-details
      >
        {row.excerpt !== null ? (
          <PaletteMatchText
            text={row.excerpt.text}
            highlightRanges={row.excerpt.highlightRanges}
            className="text-xs leading-4 text-subtle-foreground"
            data-palette-thread-excerpt
          />
        ) : metadata.length === 0 ? null : (
          <span
            className="min-w-0 truncate text-xs leading-4 text-subtle-foreground"
            data-palette-thread-metadata
            title={metadata}
          >
            {row.projectName === null ? null : (
              <>
                <Icon
                  name="Folder"
                  className="mr-1 inline-block size-3.5 align-text-bottom"
                  aria-hidden
                />
                {highlightedText(
                  row.projectName,
                  0,
                  row.projectHighlightRanges,
                )}
                {" · "}
              </>
            )}
            {row.relativeTime}
          </span>
        )}
        <ThreadSearchPaletteStatus row={row} />
      </span>
    </span>
  );
}

function PaletteMatchText({
  text,
  highlightRanges,
  className,
  ...spanProps
}: {
  text: string;
  highlightRanges: PaletteThreadSearchRow["highlightRanges"];
  className: string;
} & Omit<ComponentPropsWithoutRef<"span">, "children" | "title">) {
  const ref = useRef<HTMLSpanElement | null>(null);

  const matchKey = `${text}\u0000${highlightRanges
    .map((range) => `${range.start}:${range.end}`)
    .join(",")}`;

  const [windowedMatchKey, setWindowedMatchKey] = useState<string | null>(null);
  const shouldWindowMatch = windowedMatchKey === matchKey;

  const shown = shouldWindowMatch
    ? windowPaletteThreadSearchText({ text, highlightRanges })
    : { text, highlightRanges };

  useLayoutEffect(() => {
    if (shouldWindowMatch || highlightRanges.length === 0) return;
    const container = ref.current;

    if (container === null) return;
    const firstMatch = container.querySelector("mark");

    if (firstMatch === null) return;
    const containerRect = container.getBoundingClientRect();
    const matchRect = firstMatch.getBoundingClientRect();

    if (
      matchRect.left < containerRect.left ||
      matchRect.right > containerRect.right
    ) {
      setWindowedMatchKey(matchKey);
    }
  }, [highlightRanges.length, matchKey, shouldWindowMatch]);

  return (
    <ThreadTitle
      {...spanProps}
      ref={ref}
      title={shown.text}
      highlightRanges={shown.highlightRanges}
      className={cn("[&_span]:whitespace-nowrap", className)}
    />
  );
}

function ThreadSearchPaletteStatus({ row }: { row: PaletteThreadSearchRow }) {
  const hasUnsubmittedDraft = usePromptDraftHasInput({
    kind: "thread",
    projectId: row.projectId,
    threadId: row.threadId,
  });

  const indicator = resolveThreadListIndicator(
    threadListIndicatorStateForThread(row.thread, hasUnsubmittedDraft),
  );

  const rowStatus = usePluginThreadRowStatus(row.threadId);
  const { accessibleLabel: label } = resolveThreadStatus(indicator, rowStatus);

  if (label === null) return null;

  return (
    <>
      <span
        aria-hidden="true"
        className="shrink-0 text-xs leading-4 text-subtle-foreground"
        data-palette-thread-status-separator
      >
        ·
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={label}
            className="inline-flex size-3.5 shrink-0 cursor-default items-center justify-center text-subtle-foreground"
            data-palette-thread-status
          >
            <span aria-hidden="true" className="inline-flex">
              <ThreadStatusGlyph
                indicator={indicator}
                rowStatus={rowStatus}
                size="compact"
              />
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="left">{label}</TooltipContent>
      </Tooltip>
    </>
  );
}

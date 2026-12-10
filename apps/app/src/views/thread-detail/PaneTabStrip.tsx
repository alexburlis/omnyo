import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  resolveThreadListIndicator,
  threadListIndicatorStateForThread,
} from "@omnyo/client-core";
import type { ThreadListEntry } from "@omnyo/domain";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { PluginItemIcon } from "@/components/plugin/PluginIcon";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { useResolveThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { useSidebarNavigationThreadSelection } from "@/hooks/queries/sidebar-navigation-query";
import { MACOS_APP_REGION_NO_DRAG_CLASS } from "@/lib/omnyo-desktop";
import {
  usePluginNavPanelChrome,
  type PluginNavPanelChromeEntry,
} from "@/lib/plugin-nav-panel-chrome";
import type { PaneContent, PaneTab } from "@/lib/split-layout";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { usePaneContext } from "./PaneContext";

export type PaneTabUrgency = "failed" | "needs" | "running" | null;

const INACTIVE_TAB_MIN_WIDTH_PX = 100;

const TAB_GAP_PX = 2;

const OVERFLOW_CHIP_WIDTH_PX = 34;

export interface PartitionPaneTabsResult {
  visibleTabs: PaneTab[];
  hiddenTabs: PaneTab[];
}

/**
 * Keeps the active tab at natural width (clipping only if the strip itself is
 * narrower than the active tab alone), shrinks inactive tabs down to 100 px,
 * and folds trailing inactive tabs into the `+N` overflow menu.
 */
export function partitionPaneTabsForWidth({
  tabs,
  activeTabId,
  containerWidth,
  activeNaturalWidth,
}: {
  tabs: readonly PaneTab[];
  activeTabId: string;
  containerWidth: number;
  activeNaturalWidth: number;
}): PartitionPaneTabsResult {
  if (tabs.length <= 1 || containerWidth <= 0) {
    return { visibleTabs: [...tabs], hiddenTabs: [] };
  }

  const activeIndex = tabs.findIndex((tab) => tab.tabId === activeTabId);
  const safeActiveIndex = activeIndex === -1 ? 0 : activeIndex;
  const activeTab = tabs[safeActiveIndex]!;
  const inactiveTabs = tabs.filter((_, index) => index !== safeActiveIndex);

  const allFitWidth =
    activeNaturalWidth +
    inactiveTabs.length * (INACTIVE_TAB_MIN_WIDTH_PX + TAB_GAP_PX);

  if (allFitWidth <= containerWidth) {
    return { visibleTabs: [...tabs], hiddenTabs: [] };
  }

  const remainingForInactive = Math.max(
    0,
    containerWidth - activeNaturalWidth - OVERFLOW_CHIP_WIDTH_PX - TAB_GAP_PX,
  );

  const visibleInactiveSlots = Math.floor(
    remainingForInactive / (INACTIVE_TAB_MIN_WIDTH_PX + TAB_GAP_PX),
  );

  const keepCountFromStart = Math.max(0, visibleInactiveSlots);
  const keptInactiveIds = new Set<string>();

  for (
    let index = 0;
    index < inactiveTabs.length && keptInactiveIds.size < keepCountFromStart;
    index += 1
  ) {
    keptInactiveIds.add(inactiveTabs[index]!.tabId);
  }

  const visibleTabs: PaneTab[] = [];
  const hiddenTabs: PaneTab[] = [];

  for (const tab of tabs) {
    if (tab.tabId === activeTab.tabId || keptInactiveIds.has(tab.tabId)) {
      visibleTabs.push(tab);
    } else {
      hiddenTabs.push(tab);
    }
  }

  return { visibleTabs, hiddenTabs };
}

export function resolveMostUrgentTabTone(
  urgencies: readonly PaneTabUrgency[],
): PaneTabUrgency {
  if (urgencies.includes("failed")) return "failed";

  if (urgencies.includes("needs")) return "needs";

  if (urgencies.includes("running")) return "running";

  return null;
}

function threadUrgency(thread: ThreadListEntry | undefined): PaneTabUrgency {
  if (thread === undefined) return null;

  const kind = resolveThreadListIndicator(
    threadListIndicatorStateForThread(thread, false),
  );

  if (kind === "unread-error" || kind === "dependency-failed") return "failed";

  if (
    kind === "waiting-for-input" ||
    kind === "input-welcome" ||
    kind === "callback-waiting" ||
    kind === "external"
  ) {
    return "needs";
  }

  if (kind === "runtime" || kind === "working-draft") return "running";

  return null;
}

interface TabVisualPresentation {
  title: string;
  leading: ReactNode;
  urgency: PaneTabUrgency;
}

function threadsById(
  threads: ThreadListEntry[],
): ReadonlyMap<string, ThreadListEntry> {
  return new Map(threads.map((thread) => [thread.id, thread]));
}

function neutralIcon(name: IconName): ReactNode {
  return <Icon name={name} className="size-3.5 shrink-0" aria-hidden="true" />;
}

function presentPaneTab(
  content: PaneContent,
  threads: ReadonlyMap<string, ThreadListEntry> | undefined,
  navPanelChrome: readonly PluginNavPanelChromeEntry[],
  resolveThreadTitle: (title: string) => string,
): TabVisualPresentation {
  switch (content.kind) {
    case "thread": {
      const thread = threads?.get(content.threadId);

      if (thread === undefined) {
        return {
          title: `Chat ${content.threadId.slice(0, 6)}`,
          leading: neutralIcon("MessageSquare"),
          urgency: null,
        };
      }

      return {
        title: resolveThreadTitle(getThreadDisplayTitle(thread)),
        leading: (
          <ThreadStatusGlyph
            indicator={resolveThreadListIndicator(
              threadListIndicatorStateForThread(thread, false),
            )}
            size="compact"
          />
        ),
        urgency: threadUrgency(thread),
      };
    }

    case "new-thread":
      return {
        title: "New chat",
        leading: neutralIcon("MessageSquarePlus"),
        urgency: null,
      };

    case "plugin-detail":
      return {
        title: content.pluginId,
        leading: neutralIcon("Puzzle"),
        urgency: null,
      };

    case "plugin-panel": {
      const chrome = navPanelChrome.find(
        (entry) =>
          entry.chrome.pluginId === content.pluginId &&
          entry.chrome.path === content.panelPath,
      )?.chrome;

      return {
        title: chrome?.title ?? content.panelPath,
        leading:
          chrome === undefined ? (
            neutralIcon("AppWindow")
          ) : (
            <PluginItemIcon
              pluginId={chrome.pluginId}
              icon={chrome.icon}
              className="size-3.5 shrink-0"
            />
          ),
        urgency: null,
      };
    }
  }
}

function estimateTabNaturalWidth(title: string): number {
  return Math.max(88, Math.ceil(title.length * 7.2) + 56);
}

const URGENCY_DOT_CLASS: Record<Exclude<PaneTabUrgency, null>, string> = {
  failed: "bg-destructive",
  needs: "bg-amber-500",
  running: "bg-sky-500",
};

interface PaneTabStripProps {
  /** Optional override width used in unit tests when JSDOM layout is unmeasured. */
  measuredWidthOverride?: number;
}

export function PaneTabStrip({
  measuredWidthOverride,
}: PaneTabStripProps = {}) {
  const {
    tabs = [],
    activeTabId = "",
    isFocused: isPaneFocused,
    onSelectTab,
    onCloseTab,
  } = usePaneContext();

  const { data: threads } = useSidebarNavigationThreadSelection(threadsById);
  const navPanelChrome = usePluginNavPanelChrome();
  const resolveThreadTitle = useResolveThreadTitle();
  const containerRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);

  const [measuredWidth, setMeasuredWidth] = useState(
    measuredWidthOverride ?? 0,
  );

  const [measuredActiveWidth, setMeasuredActiveWidth] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);

  const presentations = useMemo(
    () =>
      new Map(
        tabs.map((tab) => [
          tab.tabId,
          presentPaneTab(
            tab.content,
            threads,
            navPanelChrome,
            resolveThreadTitle,
          ),
        ]),
      ),
    [navPanelChrome, resolveThreadTitle, tabs, threads],
  );

  const updateMeasurements = useCallback(() => {
    const container = containerRef.current;

    if (measuredWidthOverride !== undefined) {
      setMeasuredWidth(measuredWidthOverride);
    } else if (container !== null) {
      const nextWidth = container.clientWidth;

      if (nextWidth > 0) setMeasuredWidth(nextWidth);
    }

    const activeEl = activeTabRef.current;

    if (activeEl !== null && activeEl.scrollWidth > 0) {
      setMeasuredActiveWidth(activeEl.scrollWidth);
    }
  }, [measuredWidthOverride]);

  useLayoutEffect(() => {
    updateMeasurements();
  }, [activeTabId, tabs, updateMeasurements]);

  useEffect(() => {
    const container = containerRef.current;

    if (container === null || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(updateMeasurements);
    observer.observe(container);

    return () => observer.disconnect();
  }, [updateMeasurements]);

  const activePresentation = presentations.get(activeTabId);

  const activeNaturalWidth =
    measuredActiveWidth > 0
      ? measuredActiveWidth
      : estimateTabNaturalWidth(activePresentation?.title ?? "");

  const { visibleTabs, hiddenTabs } = useMemo(
    () =>
      partitionPaneTabsForWidth({
        tabs,
        activeTabId,
        containerWidth: measuredWidthOverride ?? measuredWidth,
        activeNaturalWidth,
      }),
    [
      activeNaturalWidth,
      activeTabId,
      measuredWidth,
      measuredWidthOverride,
      tabs,
    ],
  );

  const mostUrgentHiddenTone = useMemo(
    () =>
      resolveMostUrgentTabTone(
        hiddenTabs.map((tab) => presentations.get(tab.tabId)?.urgency ?? null),
      ),
    [hiddenTabs, presentations],
  );

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label="Pane tabs"
      data-testid="pane-tab-strip"
      className={cn(
        "flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden",
        MACOS_APP_REGION_NO_DRAG_CLASS,
      )}
    >
      {visibleTabs.map((tab) => {
        const isActive = tab.tabId === activeTabId;
        const info = presentations.get(tab.tabId)!;

        return (
          <div
            key={tab.tabId}
            ref={isActive ? activeTabRef : undefined}
            data-pane-tab-id={tab.tabId}
            data-active={isActive ? "true" : "false"}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
                onCloseTab?.(tab.tabId);
              }
            }}
            onMouseDown={(event) => {
              if (event.button === 1) {
                event.preventDefault();
              }
            }}
            className={cn(
              "group/pane-tab relative flex h-7 items-center rounded-lg px-2 transition-colors",
              isActive
                ? cn(
                    "min-w-0 max-w-full shrink font-medium",
                    isPaneFocused
                      ? "bg-state-selected text-foreground"
                      : "bg-state-selected text-muted-foreground",
                  )
                : "min-w-[100px] max-w-[188px] shrink text-muted-foreground hover:bg-state-hover hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onSelectTab?.(tab.tabId)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-[5px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {info.leading}
              <span className="truncate text-[13px] leading-none">
                {info.title}
              </span>
            </button>
            <button
              type="button"
              aria-label={`Close ${info.title}`}
              onClick={(event) => {
                event.stopPropagation();
                onCloseTab?.(tab.tabId);
              }}
              className={cn(
                "ml-1 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:bg-state-active hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                  ? "opacity-100"
                  : "opacity-0 group-hover/pane-tab:opacity-100 group-focus-within/pane-tab:opacity-100",
              )}
            >
              <Icon name="X" className="size-3" aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {hiddenTabs.length > 0 ? (
        <Popover open={overflowOpen} onOpenChange={setOverflowOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="pane-tab-overflow-chip"
              data-urgent-dot={mostUrgentHiddenTone ?? undefined}
              aria-label={`${hiddenTabs.length} more tabs`}
              className="relative inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-1.5 text-xs font-semibold tabular-nums text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>+{hiddenTabs.length}</span>
              {mostUrgentHiddenTone !== null ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    URGENCY_DOT_CLASS[mostUrgentHiddenTone],
                  )}
                />
              ) : null}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={6} className="w-60 p-1">
            <div
              role="menu"
              aria-label="Hidden pane tabs"
              className="flex flex-col gap-0.5"
            >
              {hiddenTabs.map((tab) => {
                const info = presentations.get(tab.tabId)!;

                return (
                  <div
                    key={tab.tabId}
                    className="group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs hover:bg-state-hover"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverflowOpen(false);
                        onSelectTab?.(tab.tabId);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-foreground focus-visible:outline-none"
                    >
                      {info.leading}
                      <span className="truncate">{info.title}</span>
                      {info.urgency !== null ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "ml-auto size-1.5 shrink-0 rounded-full",
                            URGENCY_DOT_CLASS[info.urgency],
                          )}
                        />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      aria-label={`Close ${info.title}`}
                      onClick={() => onCloseTab?.(tab.tabId)}
                      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                    >
                      <Icon name="X" className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}

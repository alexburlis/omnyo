import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  resolveThreadListIndicator,
  threadListIndicatorStateForThread,
} from "@omnyo/client-core";
import type { ThreadListEntry } from "@omnyo/domain";
import {
  FOCUS_RING_CLASS,
  INSET_FOCUS_RING_CLASS,
} from "@omnyo/shared-ui/focus-ring";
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
import { createMeasuredWidthSource } from "@/lib/measured-width-source";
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

interface PaneTabsFitArgs {
  tabs: readonly PaneTab[];
  activeTabId: string;
  containerWidth: number;
  activeNaturalWidth: number;
}

/**
 * How many inactive tabs stay visible beside the active tab. The partition is
 * fully determined by this count, so components can subscribe to it instead
 * of the raw strip width.
 */
export function countVisibleInactivePaneTabs({
  tabs,
  containerWidth,
  activeNaturalWidth,
}: PaneTabsFitArgs): number {
  const inactiveCount = Math.max(0, tabs.length - 1);

  if (tabs.length <= 1 || containerWidth <= 0) {
    return inactiveCount;
  }

  const allFitWidth =
    activeNaturalWidth +
    inactiveCount * (INACTIVE_TAB_MIN_WIDTH_PX + TAB_GAP_PX);

  if (allFitWidth <= containerWidth) {
    return inactiveCount;
  }

  const remainingForInactive = Math.max(
    0,
    containerWidth - activeNaturalWidth - OVERFLOW_CHIP_WIDTH_PX - TAB_GAP_PX,
  );

  const visibleInactiveSlots = Math.floor(
    remainingForInactive / (INACTIVE_TAB_MIN_WIDTH_PX + TAB_GAP_PX),
  );

  return Math.min(inactiveCount, Math.max(0, visibleInactiveSlots));
}

export function partitionPaneTabsByVisibleInactiveCount(
  tabs: readonly PaneTab[],
  activeTabId: string,
  visibleInactiveCount: number,
): PartitionPaneTabsResult {
  if (tabs.length <= 1) {
    return { visibleTabs: [...tabs], hiddenTabs: [] };
  }

  const activeIndex = tabs.findIndex((tab) => tab.tabId === activeTabId);
  const safeActiveIndex = activeIndex === -1 ? 0 : activeIndex;
  const visibleTabs: PaneTab[] = [];
  const hiddenTabs: PaneTab[] = [];
  let keptInactive = 0;

  tabs.forEach((tab, index) => {
    if (index === safeActiveIndex) {
      visibleTabs.push(tab);
    } else if (keptInactive < visibleInactiveCount) {
      keptInactive += 1;
      visibleTabs.push(tab);
    } else {
      hiddenTabs.push(tab);
    }
  });

  return { visibleTabs, hiddenTabs };
}

/**
 * Keeps the active tab at natural width (clipping only if the strip itself is
 * narrower than the active tab alone), shrinks inactive tabs down to 100 px,
 * and folds trailing inactive tabs into the `+N` overflow menu.
 */
export function partitionPaneTabsForWidth(
  args: PaneTabsFitArgs,
): PartitionPaneTabsResult {
  return partitionPaneTabsByVisibleInactiveCount(
    args.tabs,
    args.activeTabId,
    countVisibleInactivePaneTabs(args),
  );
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

    case "chat-picker":
      return {
        title: "New tab",
        leading: neutralIcon("Search"),
        urgency: null,
      };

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
  needs: "bg-attention",
  running: "bg-timeline-accent",
};

const URGENCY_SR_LABEL: Record<Exclude<PaneTabUrgency, null>, string> = {
  failed: "Failed",
  needs: "Needs attention",
  running: "Running",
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

  /**
   * The strip width lives outside React state; the strip subscribes to the
   * visible-tab count it implies, so a resize re-renders it only when a tab
   * moves into or out of the overflow menu.
   */
  const [stripWidth] = useState(createMeasuredWidthSource);

  /**
   * A width first measured in the layout effect has no store subscriber yet
   * (useSyncExternalStore subscribes in a passive effect), so the layout
   * effect re-renders before paint when it changed the width.
   */
  const [, rerenderWithMeasuredWidth] = useReducer(
    (revision: number) => revision + 1,
    0,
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

  const activePresentation = presentations.get(activeTabId);
  const activeTitle = activePresentation?.title ?? "";

  useLayoutEffect(() => {
    const activeEl = activeTabRef.current;
    const rawActiveWidth = activeEl?.scrollWidth ?? 0;
    const nextActiveWidth = rawActiveWidth > 0 ? rawActiveWidth : 0;

    setMeasuredActiveWidth(nextActiveWidth);

    const container = containerRef.current;

    if (measuredWidthOverride !== undefined || container === null) {
      return;
    }

    const nextWidth = container.clientWidth;

    if (nextWidth <= 0) {
      return;
    }

    const prevWidth = stripWidth.read() ?? 0;

    const activeWidthForCount =
      nextActiveWidth > 0
        ? nextActiveWidth
        : estimateTabNaturalWidth(activeTitle);

    const beforeCount = countVisibleInactivePaneTabs({
      tabs,
      activeTabId,
      containerWidth: prevWidth,
      activeNaturalWidth: activeWidthForCount,
    });

    const afterCount = countVisibleInactivePaneTabs({
      tabs,
      activeTabId,
      containerWidth: nextWidth,
      activeNaturalWidth: activeWidthForCount,
    });

    if (stripWidth.write(nextWidth) && afterCount !== beforeCount) {
      rerenderWithMeasuredWidth();
    }
  }, [activeTabId, activeTitle, measuredWidthOverride, stripWidth, tabs]);

  useEffect(() => {
    const container = containerRef.current;

    if (
      measuredWidthOverride !== undefined ||
      container === null ||
      typeof ResizeObserver === "undefined"
    ) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      const inlineSize = entry?.contentBoxSize?.[0]?.inlineSize;

      const rawWidth =
        typeof inlineSize === "number" &&
        Number.isFinite(inlineSize) &&
        inlineSize > 0
          ? inlineSize
          : (entry?.contentRect?.width ?? container.clientWidth);

      const nextWidth = Math.floor(rawWidth);

      if (Number.isFinite(nextWidth) && nextWidth > 0) {
        stripWidth.write(nextWidth);
      }
    });

    observer.observe(container);

    return () => observer.disconnect();
  }, [measuredWidthOverride, stripWidth]);

  const activeNaturalWidth =
    measuredActiveWidth > 0
      ? measuredActiveWidth
      : estimateTabNaturalWidth(activeTitle);

  const selectVisibleInactiveCount = () =>
    countVisibleInactivePaneTabs({
      tabs,
      activeTabId,
      containerWidth: measuredWidthOverride ?? stripWidth.read() ?? 0,
      activeNaturalWidth,
    });

  const visibleInactiveCount = useSyncExternalStore(
    stripWidth.subscribe,
    selectVisibleInactiveCount,
    selectVisibleInactiveCount,
  );

  const { visibleTabs, hiddenTabs } = useMemo(
    () =>
      partitionPaneTabsByVisibleInactiveCount(
        tabs,
        activeTabId,
        visibleInactiveCount,
      ),
    [activeTabId, tabs, visibleInactiveCount],
  );

  const mostUrgentHiddenTone = useMemo(
    () =>
      resolveMostUrgentTabTone(
        hiddenTabs.map((tab) => presentations.get(tab.tabId)?.urgency ?? null),
      ),
    [hiddenTabs, presentations],
  );

  const focusTabByOffset = (
    container: HTMLElement,
    delta: -1 | 1 | "first" | "last",
  ) => {
    const tabButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[role="tab"]:not(:disabled)',
      ),
    );

    if (tabButtons.length === 0) return;
    let nextButton: HTMLButtonElement | undefined;

    if (delta === "first") {
      nextButton = tabButtons[0];
    } else if (delta === "last") {
      nextButton = tabButtons[tabButtons.length - 1];
    } else {
      const index = tabButtons.indexOf(
        document.activeElement as HTMLButtonElement,
      );

      nextButton =
        index === -1
          ? tabButtons[0]
          : tabButtons[(index + delta + tabButtons.length) % tabButtons.length];
    }

    nextButton?.focus();
  };

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label="Pane tabs"
      data-testid="pane-tab-strip"
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          focusTabByOffset(event.currentTarget, 1);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          focusTabByOffset(event.currentTarget, -1);
        } else if (event.key === "Home") {
          event.preventDefault();
          focusTabByOffset(event.currentTarget, "first");
        } else if (event.key === "End") {
          event.preventDefault();
          focusTabByOffset(event.currentTarget, "last");
        }
      }}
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
            role="none"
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
              tabIndex={isActive ? 0 : -1}
              onClick={() => onSelectTab?.(tab.tabId)}
              className={cn(
                "flex min-w-0 flex-1 cursor-pointer items-center gap-[5px] rounded-sm text-left",
                INSET_FOCUS_RING_CLASS,
              )}
            >
              {info.leading}
              <span className="truncate text-[13px] leading-none">
                {info.title}
              </span>
              {info.urgency === "failed" ? (
                <Icon
                  name="AlertCircle"
                  className="size-3 shrink-0 text-destructive-text"
                  aria-hidden="true"
                />
              ) : null}
              {info.urgency !== null ? (
                <span className="sr-only">
                  {` (${URGENCY_SR_LABEL[info.urgency]})`}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              aria-label={`Close ${info.title}`}
              onClick={(event) => {
                event.stopPropagation();
                onCloseTab?.(tab.tabId);
              }}
              className={cn(
                "relative ml-1 inline-flex size-5 pointer-coarse:size-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-opacity after:content-[''] after:absolute after:-inset-1 hover:bg-state-active hover:text-foreground focus-visible:opacity-100",
                INSET_FOCUS_RING_CLASS,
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
              aria-label={
                mostUrgentHiddenTone !== null
                  ? `${hiddenTabs.length} more tabs (${URGENCY_SR_LABEL[mostUrgentHiddenTone]})`
                  : `${hiddenTabs.length} more tabs`
              }
              className={cn(
                "relative inline-flex h-7 min-w-7 pointer-coarse:h-9 pointer-coarse:min-w-9 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-1.5 text-xs font-semibold tabular-nums text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground",
                INSET_FOCUS_RING_CLASS,
              )}
            >
              <span>+{hiddenTabs.length}</span>
              {mostUrgentHiddenTone === "failed" ? (
                <Icon
                  name="AlertCircle"
                  aria-hidden="true"
                  className="size-3 shrink-0 text-destructive-text"
                />
              ) : mostUrgentHiddenTone !== null ? (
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
              onKeyDown={(event) => {
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    '[role="menuitem"]:not(:disabled)',
                  ),
                );

                if (items.length === 0) return;

                const index = items.indexOf(
                  document.activeElement as HTMLButtonElement,
                );

                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  items[(index + 1) % items.length]?.focus();
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  items[(index - 1 + items.length) % items.length]?.focus();
                } else if (event.key === "Home") {
                  event.preventDefault();
                  items[0]?.focus();
                } else if (event.key === "End") {
                  event.preventDefault();
                  items[items.length - 1]?.focus();
                }
              }}
            >
              {hiddenTabs.map((tab) => {
                const info = presentations.get(tab.tabId)!;

                return (
                  <div
                    key={tab.tabId}
                    role="none"
                    className="group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs hover:bg-state-hover"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverflowOpen(false);
                        onSelectTab?.(tab.tabId);
                      }}
                      className={cn(
                        "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left text-foreground",
                        INSET_FOCUS_RING_CLASS,
                      )}
                    >
                      {info.leading}
                      <span className="truncate">{info.title}</span>
                      {info.urgency === "failed" ? (
                        <Icon
                          name="AlertCircle"
                          aria-hidden="true"
                          className="ml-auto size-3 shrink-0 text-destructive-text"
                        />
                      ) : info.urgency !== null ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "ml-auto size-1.5 shrink-0 rounded-full",
                            URGENCY_DOT_CLASS[info.urgency],
                          )}
                        />
                      ) : null}
                      {info.urgency !== null ? (
                        <span className="sr-only">
                          {` (${URGENCY_SR_LABEL[info.urgency]})`}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      aria-label={`Close ${info.title}`}
                      onClick={() => onCloseTab?.(tab.tabId)}
                      className={cn(
                        "inline-flex size-5 pointer-coarse:size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground",
                        FOCUS_RING_CLASS,
                      )}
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

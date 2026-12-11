import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useStore } from "jotai";
import { Button } from "@omnyo/shared-ui/button";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  classifyOpenIntent,
  useOptionalRouteNavigation,
} from "@/components/ui/app-route-anchor";
import { useInboxSnapshot } from "@/hooks/queries/use-inbox-snapshot";
import { formatRelativeTime } from "@/lib/relative-time";
import { getThreadRoutePath } from "@/lib/route-paths";
import {
  openPaneContentInSplit,
  openPaneContentInTab,
} from "@/lib/split-layout/openPaneContentInSplit";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { usePaneContentSplitActions } from "./usePaneContentSplitDrag";
import { useProjectRailCatalog } from "./project-rail-catalog";
import {
  SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
  useSetSidebarScope,
} from "./sidebarScope";

const BOT_ORIGIN_PLUGIN_IDS = new Set([
  "automations",
  "state-machines",
  "sentry",
]);

const HOVER_CLOSE_DELAY_MS = 120;

const ELAPSED_TICK_MS = 30_000;

export function RailRunningIndicator() {
  const catalog = useProjectRailCatalog();
  const { snapshot, status, refresh } = useInboxSnapshot({ enabled: true });
  const setSidebarScope = useSetSidebarScope();
  const routeNavigation = useOptionalRouteNavigation();
  const routerNavigate = useNavigate();
  const store = useStore();
  const isCompactViewport = useIsCompactViewport();
  const splitActions = usePaneContentSplitActions();

  const [pinned, setPinned] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draggingRowRef = useRef(false);
  const leftWhileDraggingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const open = pinned || hovering;
  const runningCount = catalog.inbox.running;

  const cancelScheduledClose = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const stopRowDragTracking = () => {
    draggingRowRef.current = false;
    leftWhileDraggingRef.current = false;
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
  };

  useEffect(() => {
    return () => {
      stopRowDragTracking();
      cancelScheduledClose();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);

    return () => window.clearInterval(timer);
  }, [open]);

  const scheduleHoverClose = () => {
    cancelScheduledClose();

    if (draggingRowRef.current) {
      leftWhileDraggingRef.current = true;

      return;
    }

    closeTimerRef.current = setTimeout(() => {
      setHovering(false);
      closeTimerRef.current = null;
    }, HOVER_CLOSE_DELAY_MS);
  };

  const startRowDragTracking = () => {
    stopRowDragTracking();
    cancelScheduledClose();
    draggingRowRef.current = true;

    const finish = () => {
      const shouldScheduleHoverClose = leftWhileDraggingRef.current;
      stopRowDragTracking();

      if (shouldScheduleHoverClose) {
        scheduleHoverClose();
      }
    };

    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    dragCleanupRef.current = () => {
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
    };
  };

  const closeAll = () => {
    stopRowDragTracking();
    cancelScheduledClose();
    setPinned(false);
    setHovering(false);
  };

  const threadsById = useMemo(() => {
    const map = new Map<
      string,
      (typeof catalog.entries)[number]["project"]["threads"][number]
    >();

    for (const entry of catalog.entries) {
      for (const thread of entry.project.threads) {
        map.set(thread.id, thread);
      }
    }

    return map;
  }, [catalog.entries]);

  const groupedRunning = useMemo(() => {
    const entries = snapshot?.running ?? [];

    if (entries.length === 0) return [];

    const byProject = new Map<string, (typeof entries)[number][]>();

    for (const entry of entries) {
      const bucket = byProject.get(entry.projectId);

      if (bucket === undefined) byProject.set(entry.projectId, [entry]);
      else bucket.push(entry);
    }

    const groups: {
      projectId: string;
      projectName: string;
      entries: (typeof entries)[number][];
    }[] = [];

    for (const projectEntry of catalog.entries) {
      const list = byProject.get(projectEntry.project.id);

      if (list !== undefined && list.length > 0) {
        groups.push({
          projectId: projectEntry.project.id,
          projectName: projectEntry.project.name,
          entries: list,
        });
        byProject.delete(projectEntry.project.id);
      }
    }

    for (const [projectId, list] of byProject) {
      if (list.length > 0) {
        groups.push({
          projectId,
          projectName: projectId,
          entries: list,
        });
      }
    }

    return groups;
  }, [catalog.entries, snapshot?.running]);

  const navigateTo = routeNavigation?.navigate ?? routerNavigate;

  const caption =
    runningCount === 0 ? "Idle" : `${String(runningCount)} running`;

  const buttonLabel =
    runningCount === 0 ? "Idle, 0 running" : `${String(runningCount)} running`;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeAll();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="rail-running-indicator"
          aria-label={buttonLabel}
          aria-expanded={open}
          onPointerEnter={() => {
            leftWhileDraggingRef.current = false;
            cancelScheduledClose();
            setHovering(true);
          }}
          onPointerLeave={scheduleHoverClose}
          onClick={() => {
            cancelScheduledClose();
            setPinned((current) => !current);
          }}
          className={cn(
            "flex h-[46px] w-[70px] shrink-0 flex-col items-center justify-center gap-1 rounded-[12px] text-(--chrome-foreground) transition-colors outline-none",
            "hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring",
            pinned && "bg-state-selected text-foreground",
          )}
        >
          {runningCount > 0 ? (
            <span
              aria-hidden="true"
              className="omnyo-working-orb"
              style={{ width: 20, height: 20 }}
            >
              <span className="omnyo-working-orb-halo" />
              <span className="omnyo-working-orb-ring" />
              <span className="omnyo-working-orb-core" />
            </span>
          ) : (
            <span
              aria-hidden="true"
              className="relative flex size-5 items-center justify-center rounded-full border border-muted-foreground/35 bg-muted/40"
            >
              <span className="size-1.5 rounded-full bg-muted-foreground/60" />
            </span>
          )}
          <span
            className={cn(
              "max-w-full truncate px-1 text-(length:--omnyo-rail-caption-size) leading-none tabular-nums",
              runningCount > 0 ? "font-medium text-foreground" : "font-normal",
            )}
          >
            {caption}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="end"
        sideOffset={12}
        aria-label="Running now"
        data-testid="rail-running-popover"
        className="w-[288px] p-0"
        onOpenAutoFocus={(event) => {
          if (!pinned) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (!pinned) event.preventDefault();
        }}
        onPointerEnter={() => {
          leftWhileDraggingRef.current = false;
          cancelScheduledClose();
        }}
        onPointerLeave={scheduleHoverClose}
        onEscapeKeyDown={closeAll}
      >
        <div className="flex items-center justify-between border-b border-border-hairline px-3 py-2">
          <h2 className="text-xs font-semibold text-foreground">Running now</h2>
          <span className="text-[11px] text-muted-foreground">
            All projects
          </span>
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5">
          {groupedRunning.length === 0 ? (
            runningCount === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                No running chats.
              </p>
            ) : status === "error" ? (
              <div
                role="alert"
                className="flex flex-col items-center gap-2 px-2 py-4 text-center text-xs text-destructive-text"
              >
                <p>Couldn’t load running chats.</p>
                <Button
                  type="button"
                  variant="soft"
                  size="xs"
                  onClick={refresh}
                >
                  Retry
                </Button>
              </div>
            ) : (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                Loading running chats…
              </p>
            )
          ) : (
            groupedRunning.map((group) => (
              <div key={group.projectId} className="mb-1.5 last:mb-0">
                <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                  {group.projectName}
                </div>
                {group.entries.map((entry) => {
                  const thread = threadsById.get(entry.threadId);

                  const isBot =
                    thread?.originPluginId != null &&
                    BOT_ORIGIN_PLUGIN_IDS.has(thread.originPluginId);

                  const startedAt =
                    entry.card?.since ??
                    thread?.lastMessageAt ??
                    thread?.createdAt ??
                    entry.sortAt;

                  const elapsed = formatRelativeTime({
                    timestamp: startedAt,
                    now,
                  });

                  const route = getThreadRoutePath({
                    projectId: entry.projectId,
                    threadId: entry.threadId,
                  });

                  const content = {
                    kind: "thread" as const,
                    projectId: entry.projectId,
                    threadId: entry.threadId,
                  };

                  return (
                    <a
                      key={entry.threadId}
                      href={route}
                      onPointerDown={(event) => {
                        if (!isCompactViewport && event.button === 0) {
                          startRowDragTracking();
                        }

                        splitActions.beginDrag(event, {
                          content,
                          enabled: true,
                          label: entry.title,
                          fromContent: true,
                          onEngage: closeAll,
                          onNavigate: closeAll,
                        });
                      }}
                      onClick={(event) => {
                        const intent = classifyOpenIntent(event);

                        if (intent === null) return;
                        event.preventDefault();
                        setSidebarScope({
                          kind: "project",
                          projectId: entry.projectId,
                        });

                        const hasSplitLayout =
                          !isCompactViewport &&
                          store.get(splitLayoutAtom) !== null;

                        if (intent === "beside") {
                          openPaneContentInSplit({
                            store,
                            navigate: navigateTo,
                            content,
                            route,
                            enabled: hasSplitLayout,
                            state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
                          });
                        } else if (intent === "tab" && hasSplitLayout) {
                          openPaneContentInTab({
                            store,
                            navigate: navigateTo,
                            content,
                            route,
                            enabled: true,
                            state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
                          });
                        } else {
                          void navigateTo(route, {
                            state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
                          });
                        }

                        closeAll();
                      }}
                      className={cn(
                        "flex h-8 items-center gap-2 rounded-[8px] px-2 text-xs text-foreground hover:bg-state-hover",
                        INSET_FOCUS_RING_CLASS,
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="omnyo-working-orb shrink-0"
                      >
                        <span className="omnyo-working-orb-halo" />
                        <span className="omnyo-working-orb-ring" />
                        <span className="omnyo-working-orb-core" />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {entry.title}
                      </span>
                      {isBot ? (
                        <Icon
                          name="Bot"
                          aria-label="Started by bot"
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                        {elapsed}
                      </span>
                    </a>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

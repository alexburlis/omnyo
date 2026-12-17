import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SidebarListHeader } from "./SidebarListHeader";
import { WindowLeftColumnTopRow } from "@/components/layout/WindowTopRowControls";
import { PluginSidebarFooterCards } from "@/components/plugin/PluginSidebarFooterCards";
import { PluginSidebarEntry } from "@/components/plugin/PluginSidebarEntry";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { THREAD_JUMP_APP_COMMAND_IDS } from "@omnyo/domain";
import { matchPath, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { OverflowFade } from "@/components/ui/overflow-fade.js";
import {
  Sidebar,
  SidebarCollapsibleBody,
  SidebarContent,
  SidebarMenu,
  useCloseMobileSidebar,
  useIsMobileSidebarOpen,
  useIsSidebarCompactViewport,
  useIsSidebarShowing,
} from "@/components/ui/sidebar.js";
import { ThreadActionSurfaceVisibility } from "@/lib/thread-actions/thread-action-registry";
import { PluginThreadList } from "./PluginThreadList";
import { useThreadListReplacement } from "./threadListProvider";
import {
  PluginSidebarFooterDisclosure,
  PluginSidebarFooterItems,
} from "@/components/plugin/PluginSidebarFooterItems";
import { SidebarPluginAttentionGlyph } from "./SidebarPluginAttentionGlyph";
import { SidebarDesktopUpdate } from "@/components/app-update/DesktopUpdatePromptHost";
import { SidebarUpdatesBadge } from "./SidebarUpdatesBadge";
import { MobileBottomRail } from "./MobileBottomRail";
import { SidebarResizeHandle } from "./SidebarChrome";
import { SIDEBAR_FOOTER_ACTION_CLASS } from "@omnyo/shared-ui/sidebar-row-classes";
import {
  getThreadRoutePath,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
} from "@/lib/route-paths";
import {
  EMPTY_SIDEBAR_THREAD_SHORTCUT_KEYS,
  getSidebarThreadNavigationTargets,
  getSidebarThreadShortcutTargets,
  SidebarThreadShortcutKeysContext,
  type SidebarThreadShortcutPresentation,
  type SidebarThreadShortcutTarget,
} from "./sidebarThreadShortcuts";
import {
  useAppCommandHandler,
  useAppCommandRunner,
  useAppCommandShortcuts,
  useIsAppCommandModifierHeld,
  useIndexedAppCommandHandlers,
} from "@/components/commands/AppCommandProvider";
import { useRouteNavigate } from "@/components/ui/app-route-anchor";
import { lookupCachedThread } from "@/lib/thread-cache-resolution";
import { SidebarNavigationModelProvider } from "./SidebarNavigationModel";
import {
  useSidebarScope,
  useSidebarScopeFollowsLocation,
} from "./sidebarScope";
import { attachListMemoryScroll } from "./listMemory";
import {
  useSidebarFooterBuiltInActions,
  useSidebarFooterState,
} from "./SidebarFooterState";
import { LazySidebarFooterCustomize } from "./LazySidebarFooterCustomize";
import { type NavRailCustomizeState } from "./AppNavRail";
import { useIsChatOnlyMember, useTeamMe } from "@/lib/team";
import { Icon } from "@omnyo/shared-ui/icon";
import { Button } from "@omnyo/shared-ui/button";

interface AppSidebarProps {
  onResizeMouseDown: (event: React.MouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
  isBodyHidden: boolean;
  renderRail: (customize: NavRailCustomizeState) => ReactNode;
  alternateBody: ReactNode;
  railFooter: ReactNode;
}

function getThreadRouteThreadId(pathname: string): string | null {
  return (
    matchPath(PROJECTLESS_THREAD_DETAIL_ROUTE_PATH, pathname)?.params
      .threadId ??
    matchPath(THREAD_DETAIL_ROUTE_PATH, pathname)?.params.threadId ??
    null
  );
}

function addComputerDismissedKey(userId: string): string {
  return `omnyo:dismiss-add-computer-card:${userId}`;
}

function readAddComputerCardDismissed(userId: string | undefined): boolean {
  if (!userId) return false;

  try {
    return window.localStorage.getItem(addComputerDismissedKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function AppSidebar({
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
  isBodyHidden,
  renderRail,
  alternateBody,
  railFooter,
}: AppSidebarProps) {
  const isChatOnlyMember = useIsChatOnlyMember();
  const { data: teamMe, isLoading: teamMeLoading } = useTeamMe();

  const showOwnerBadges =
    teamMe?.role === "owner" && !(teamMe === undefined && teamMeLoading);

  const [addComputerDismissed, setAddComputerDismissed] = useState(() =>
    readAddComputerCardDismissed(teamMe?.userId),
  );

  useEffect(() => {
    setAddComputerDismissed(readAddComputerCardDismissed(teamMe?.userId));
  }, [teamMe?.userId]);
  const threadListReplacement = useThreadListReplacement();
  const navigate = useNavigate();
  const navigateRoute = useRouteNavigate();
  const queryClient = useQueryClient();
  const closeOnMobile = useCloseMobileSidebar();
  const isCompactViewport = useIsSidebarCompactViewport();

  const footer = useSidebarFooterState();

  const {
    disclosure: pluginSidebarFooter,
    isCustomizing: isFooterCustomizing,
    isNavigationCustomizing,
    setNavigationCustomizing,
    closeCustomizing: closeFooterCustomizing,
  } = footer;

  const builtInFooterActions = useSidebarFooterBuiltInActions(closeOnMobile);

  const [threadShortcutKeysById, setThreadShortcutKeysById] = useState<
    ReadonlyMap<string, SidebarThreadShortcutPresentation>
  >(EMPTY_SIDEBAR_THREAD_SHORTCUT_KEYS);

  const sidebarRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const threadShortcutTargetsRef = useRef<
    readonly SidebarThreadShortcutTarget[]
  >([]);

  const threadJumpShortcuts = useAppCommandShortcuts(
    THREAD_JUMP_APP_COMMAND_IDS,
  );

  const isAppCommandModifierHeld = useIsAppCommandModifierHeld();
  const commandRunner = useAppCommandRunner();

  const sidebarScope = useSidebarScope();
  const agentsMemoryKey = `${sidebarScope.kind === "inbox" ? "inbox" : sidebarScope.projectId}:agents`;

  useSidebarScopeFollowsLocation();

  useLayoutEffect(() => {
    if (isBodyHidden) return;

    return attachListMemoryScroll(scrollRef.current, agentsMemoryKey);
  }, [agentsMemoryKey, isBodyHidden]);

  const handleNewChat = useCallback(() => {
    closeOnMobile();
    commandRunner.dispatch("thread.new", null);
  }, [closeOnMobile, commandRunner]);

  const showThreadShortcuts = useCallback(() => {
    const targets = getSidebarThreadShortcutTargets(sidebarRef.current);
    threadShortcutTargetsRef.current = targets;
    setThreadShortcutKeysById(
      new Map(
        targets.flatMap((target, index) => {
          const command = THREAD_JUMP_APP_COMMAND_IDS[index];

          const shortcut = command
            ? threadJumpShortcuts.get(command)
            : undefined;

          return shortcut ? [[target.threadId, shortcut] as const] : [];
        }),
      ),
    );
  }, [threadJumpShortcuts]);

  const hideThreadShortcuts = useCallback(() => {
    threadShortcutTargetsRef.current = [];
    setThreadShortcutKeysById(EMPTY_SIDEBAR_THREAD_SHORTCUT_KEYS);
  }, []);

  const openSidebarThread = useCallback(
    (target: SidebarThreadShortcutTarget): boolean => {
      const projectId =
        target.projectId ??
        lookupCachedThread(queryClient, target.threadId)?.projectId;

      if (projectId === undefined) return false;
      closeOnMobile();
      navigateRoute(
        getThreadRoutePath({
          projectId,
          threadId: target.threadId,
        }),
      );

      return true;
    },
    [closeOnMobile, navigateRoute, queryClient],
  );

  const activateThreadShortcut = useCallback(
    (index: number): boolean => {
      const targets = threadShortcutTargetsRef.current;

      const target =
        targets[index] ??
        getSidebarThreadShortcutTargets(sidebarRef.current)[index];

      return target !== undefined && openSidebarThread(target);
    },
    [openSidebarThread],
  );

  const activateAdjacentThread = useCallback(
    (offset: -1 | 1): boolean => {
      const targets = getSidebarThreadNavigationTargets(sidebarRef.current);

      if (targets.length === 0) return false;

      const activeThreadId = getThreadRouteThreadId(window.location.pathname);

      const activeIndex = targets.findIndex(
        (target) => target.threadId === activeThreadId,
      );

      const nextIndex =
        activeIndex === -1
          ? offset === 1
            ? 0
            : targets.length - 1
          : (activeIndex + offset + targets.length) % targets.length;

      const target = targets[nextIndex];

      return target !== undefined && openSidebarThread(target);
    },
    [openSidebarThread],
  );

  const activateVisibleThreadShortcut = useCallback(
    (index: number) => (isBodyHidden ? false : activateThreadShortcut(index)),
    [activateThreadShortcut, isBodyHidden],
  );

  useIndexedAppCommandHandlers(
    THREAD_JUMP_APP_COMMAND_IDS,
    activateVisibleThreadShortcut,
  );
  useAppCommandHandler("thread.previous", () =>
    isBodyHidden ? false : activateAdjacentThread(-1),
  );
  useAppCommandHandler("thread.next", () =>
    isBodyHidden ? false : activateAdjacentThread(1),
  );

  useEffect(() => {
    if (isAppCommandModifierHeld) {
      showThreadShortcuts();

      return;
    }

    hideThreadShortcuts();
  }, [hideThreadShortcuts, isAppCommandModifierHeld, showThreadShortcuts]);

  const body = (
    <>
      <MobileSidebarCloseSync
        isBodyHidden={isBodyHidden}
        closeFooterCustomizing={closeFooterCustomizing}
        setNavigationCustomizing={setNavigationCustomizing}
      />
      {isCompactViewport ? (
        <SidebarListHeader
          app="agents"
          testId="app-sidebar-top-reserve-row"
          isChatOnlyMember={isChatOnlyMember}
          onNewChat={handleNewChat}
        />
      ) : null}
      {isChatOnlyMember ? null : <PluginSidebarEntry />}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {isChatOnlyMember ? (
          <SidebarContent ref={scrollRef}>
            {addComputerDismissed ? null : (
              <div
                data-testid="member-add-computer-card"
                className="m-2 rounded-xl border border-border bg-card/70 p-3 text-xs text-muted-foreground"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-foreground">
                    Add your computer to run agents
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("size-6 pointer-coarse:size-9 shrink-0")}
                    aria-label="Dismiss add computer card"
                    onClick={() => {
                      setAddComputerDismissed(true);

                      if (!teamMe?.userId) return;

                      try {
                        window.localStorage.setItem(
                          addComputerDismissedKey(teamMe.userId),
                          "1",
                        );
                      } catch {}
                    }}
                  >
                    <Icon name="X" className="size-3.5" aria-hidden />
                  </Button>
                </div>
                <p className="mt-1 leading-relaxed">
                  Team Chat runs on your team&apos;s server. Connect your own
                  computer to run private agent threads and local workspaces.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-2.5 h-7 w-full text-xs"
                  onClick={() => {
                    void navigate("/settings/machines");
                    closeOnMobile();
                  }}
                >
                  Add computer
                </Button>
              </div>
            )}
          </SidebarContent>
        ) : (
          <SidebarContent ref={scrollRef}>
            <SidebarThreadListVisibility isBodyHidden={isBodyHidden}>
              <PluginThreadList
                replacement={threadListReplacement}
                onNavigate={closeOnMobile}
              />
            </SidebarThreadListVisibility>
          </SidebarContent>
        )}
      </div>
      {!isCompactViewport && <SidebarDesktopUpdate />}
      {isChatOnlyMember ? null : (
        <PluginSidebarFooterCards placement="sidebar" />
      )}
      {isCompactViewport ? (
        <div
          className={cn(
            "relative flex flex-col gap-2 has-[[data-sidebar-footer-disclosure]]:px-2 has-[[data-sidebar-footer-disclosure]]:pb-2",
            isFooterCustomizing && "px-2 py-2",
          )}
        >
          <OverflowFade placement="above" tone="sidebar" size="sm" />
          {isFooterCustomizing ? (
            <div className="max-h-[50svh] overflow-y-auto">
              <LazySidebarFooterCustomize onDone={footer.finishCustomizing} />
            </div>
          ) : (
            <PluginSidebarFooterDisclosure
              item={pluginSidebarFooter.activeItem}
              onDismiss={pluginSidebarFooter.dismiss}
            />
          )}
        </div>
      ) : null}
      <SidebarResizeHandle
        testId="app-sidebar-resize-handle"
        isResizing={isResizing}
        onMouseDown={onResizeMouseDown}
        onResetWidth={onResetSidebarWidth}
      />
    </>
  );

  return (
    <SidebarThreadShortcutKeysContext.Provider value={threadShortcutKeysById}>
      <SidebarNavigationModelProvider
        onNavigate={closeOnMobile}
        onNewChat={handleNewChat}
        onSearchThreads={closeOnMobile}
        splitEnabled
      >
        <Sidebar ref={sidebarRef}>
          <div
            className={cn(
              "grid min-h-0 flex-1",
              isCompactViewport
                ? "grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto]"
                : "grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] group-data-[framed]/sidebar-wrapper:pt-(--omnyo-window-frame-lip)",
            )}
          >
            <div className="flex min-h-0 min-w-0 flex-col">
              {renderRail({
                isOpen: isNavigationCustomizing,
                onOpenChange: setNavigationCustomizing,
              })}
            </div>
            <SidebarCollapsibleBody data-testid="nav-rail-sidebar-body">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <WindowLeftColumnTopRow>
                  {isBodyHidden ? null : (
                    <SidebarListHeader
                      app="agents"
                      variant="inline"
                      testId="app-sidebar-top-reserve-row"
                      isChatOnlyMember={isChatOnlyMember}
                      onNewChat={handleNewChat}
                    />
                  )}
                </WindowLeftColumnTopRow>
                <div className="flex min-h-0 flex-1">
                  <div
                    data-testid="app-sidebar-body"
                    hidden={isBodyHidden}
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                  >
                    {body}
                  </div>
                  {alternateBody}
                </div>
              </div>
            </SidebarCollapsibleBody>
            {isCompactViewport ? (
              <MobileBottomRail settings={railFooter}>
                <SidebarMenu
                  aria-label="Footer actions"
                  className={cn(
                    "w-auto shrink-0 flex-row items-center gap-0",
                    isFooterCustomizing && "hidden",
                  )}
                >
                  <PluginSidebarFooterItems
                    onCustomize={footer.startCustomizing}
                    activeDisclosureKey={pluginSidebarFooter.activeKey}
                    onDisclosureCommand={pluginSidebarFooter.handleCommand}
                    onNavigate={closeOnMobile}
                    builtInActions={builtInFooterActions}
                  />
                  {showOwnerBadges ? (
                    <>
                      <SidebarPluginAttentionGlyph
                        className={SIDEBAR_FOOTER_ACTION_CLASS}
                        onNavigate={closeOnMobile}
                      />
                      <SidebarUpdatesBadge onNavigate={closeOnMobile} />
                    </>
                  ) : null}
                </SidebarMenu>
              </MobileBottomRail>
            ) : null}
          </div>
        </Sidebar>
      </SidebarNavigationModelProvider>
    </SidebarThreadShortcutKeysContext.Provider>
  );
}

function MobileSidebarCloseSync({
  isBodyHidden,
  closeFooterCustomizing,
  setNavigationCustomizing,
}: {
  isBodyHidden: boolean;
  closeFooterCustomizing: () => void;
  setNavigationCustomizing: (customizing: boolean) => void;
}) {
  const isCompactViewport = useIsSidebarCompactViewport();
  const openMobile = useIsMobileSidebarOpen();

  useEffect(() => {
    if (!isCompactViewport) return;

    if (!openMobile || isBodyHidden) closeFooterCustomizing();

    if (!openMobile) setNavigationCustomizing(false);
  }, [
    closeFooterCustomizing,
    isBodyHidden,
    isCompactViewport,
    openMobile,
    setNavigationCustomizing,
  ]);

  return null;
}

function SidebarThreadListVisibility({
  isBodyHidden,
  children,
}: {
  isBodyHidden: boolean;
  children: ReactNode;
}) {
  const isSidebarShowing = useIsSidebarShowing();

  return (
    <ThreadActionSurfaceVisibility visible={!isBodyHidden && isSidebarShowing}>
      {children}
    </ThreadActionSurfaceVisibility>
  );
}

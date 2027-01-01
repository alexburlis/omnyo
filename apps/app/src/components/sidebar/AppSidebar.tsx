import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ConversationNavigationContext,
  SidebarOverridesContext,
  type ConversationNavigation,
  type ConversationSpace,
} from "./SidebarOverrides";
import {
  BUNDLED_THREAD_LIST_PROVIDER,
  replacementProviderKey,
} from "@/lib/plugin-replacement-preference";
import { SearchField } from "@omnyo/shared-ui/search-field";
import { SidebarListHeader } from "./SidebarListHeader";
import { PluginSidebarFooterCards } from "@/components/plugin/PluginSidebarFooterCards";
import { PluginSidebarEntry } from "@/components/plugin/PluginSidebarEntry";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { THREAD_JUMP_APP_COMMAND_IDS } from "@omnyo/domain";
import { matchPath, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { OverflowFade } from "@/components/ui/overflow-fade.js";
import {
  Sidebar,
  SidebarContent,
  useCloseMobileSidebar,
  useIsMobileSidebarOpen,
  useIsSidebarCompactViewport,
  useIsSidebarShowing,
  useSidebarActions,
} from "@/components/ui/sidebar.js";
import { ThreadActionSurfaceVisibility } from "@/lib/thread-actions/thread-action-registry";
import { ChatListShownMark, ChatListVisibleContext } from "./chatListShown";
import { PluginThreadList } from "./PluginThreadList";
import { useThreadListReplacement } from "./threadListProvider";
import { PluginSidebarFooterDisclosure } from "@/components/plugin/PluginSidebarFooterItems";
import { SidebarBottomActions, SidebarBottomBar } from "./SidebarBottomBar";
import { SidebarFooterBar } from "./SidebarFooterBar";
import {
  SidebarHeaderActions,
  SidebarHeaderActionsProvider,
} from "./SidebarHeaderActions";
import { useRailFolderDrop } from "./useRailFolderDrop";
import { SidebarResizeHandle } from "./SidebarChrome";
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
  sidebarSpaceRoute,
  useSidebarScope,
  useSidebarScopeFollowsLocation,
} from "./sidebarScope";
import { attachListMemoryScroll } from "./listMemory";
import { useSidebarFooterState } from "./SidebarFooterState";
import { LazySidebarFooterCustomize } from "./LazySidebarFooterCustomize";
import type { NavRailCustomizeState, AppBrowser } from "./AppNavRail";
import { useIsChatOnlyMember, useTeamMe } from "@/lib/team";
import { Icon } from "@omnyo/shared-ui/icon";
import { Button } from "@omnyo/shared-ui/button";

interface AppSidebarProps {
  onResizeMouseDown: (event: React.MouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
  isBodyHidden: boolean;
  renderRail: (
    customize: NavRailCustomizeState,
    browser: AppBrowser,
  ) => ReactNode;
  alternateBody: ReactNode;
  /** Show app actions when the visible list belongs to the app, including the phone drawer in Settings. */
  isAppMode: boolean;
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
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
  isBodyHidden: showingAlternate,
  renderRail,
  alternateBody,
  isAppMode,
  isSettingsActive,
  settingsToggleRoutePath,
}: AppSidebarProps) {
  const overrides = useContext(SidebarOverridesContext);
  const isChatOnlyMember = useIsChatOnlyMember();
  const { data: teamMe } = useTeamMe();
  const folderDrop = useRailFolderDrop(!isChatOnlyMember);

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
  const sidebarActions = useSidebarActions();
  const isCompactViewport = useIsSidebarCompactViewport();

  const [mode, setMode] = useState<AppBrowser["mode"]>("closed");

  const browsingApps =
    mode !== "closed" && !isCompactViewport && !isChatOnlyMember;

  const isBodyHidden = showingAlternate || browsingApps;
  const footer = useSidebarFooterState();

  const {
    disclosure: pluginSidebarFooter,
    isCustomizing: isFooterCustomizing,
    isNavigationCustomizing,
    setNavigationCustomizing,
    closeCustomizing: closeFooterCustomizing,
  } = footer;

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
  const [space, setSpace] = useState<ConversationSpace>("agents");
  const [query, setQuery] = useState<string | null>(null);

  const bundled =
    !isChatOnlyMember &&
    !overrides &&
    threadListReplacement.kind === "plugin" &&
    replacementProviderKey(threadListReplacement.registration) ===
      BUNDLED_THREAD_LIST_PROVIDER;

  const conversations: ConversationNavigation | null = bundled
    ? {
        space,
        openSpace(next) {
          setSpace(next);
          setQuery(null);
        },
        onScopeChange: () => setQuery(null),
        search: () => setQuery((value) => (value === null ? "" : null)),
        manage:
          space === "agents"
            ? undefined
            : () => {
                closeOnMobile();
                navigateRoute(sidebarSpaceRoute(space, {}, sidebarScope));
              },
      }
    : null;

  const navigation = overrides ?? conversations;
  const agentsMemoryKey = `${sidebarScope.kind === "inbox" ? "inbox" : sidebarScope.projectId}:${navigation?.space ?? "agents"}`;

  useSidebarScopeFollowsLocation();

  useLayoutEffect(() => {
    if (showingAlternate) return;

    return attachListMemoryScroll(scrollRef.current, agentsMemoryKey);
  }, [agentsMemoryKey, showingAlternate]);

  useAppCommandHandler(
    "thread.new",
    () => {
      if (!overrides) return false;
      closeOnMobile();
      overrides.newChat();

      return true;
    },
    10,
    Boolean(overrides) && !isChatOnlyMember && !showingAlternate,
  );
  useAppCommandHandler(
    "thread.search",
    () => {
      if (!overrides) return false;

      if (isCompactViewport) sidebarActions.setOpenMobile(true);
      else sidebarActions.setOpen(true);
      overrides.search();

      return true;
    },
    10,
    Boolean(overrides) && !isChatOnlyMember && !showingAlternate,
  );

  const handleNewChat = useCallback(() => {
    closeOnMobile();
    setSpace("agents");
    setQuery(null);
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

  const appStrip = renderRail(
    {
      isOpen: isNavigationCustomizing,
      onOpenChange: setNavigationCustomizing,
    },
    { mode, setMode },
  );

  const headerActions = isCompactViewport ? (
    <SidebarHeaderActions
      isSettingsActive={isSettingsActive}
      settingsToggleRoutePath={settingsToggleRoutePath}
    />
  ) : null;

  const body = (
    <>
      <MobileSidebarCloseSync
        isBodyHidden={isBodyHidden}
        closeFooterCustomizing={closeFooterCustomizing}
        setNavigationCustomizing={setNavigationCustomizing}
      />
      <SidebarListHeader
        app="agents"
        testId="app-sidebar-top-reserve-row"
        onSearch={navigation?.search}
        isChatOnlyMember={isChatOnlyMember}
        onNewChat={handleNewChat}
      />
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
          <SidebarContent
            ref={scrollRef}
            className={navigation ? "gap-0 px-1.5" : undefined}
          >
            {conversations && query !== null && (
              <div className="shrink-0 px-2.5 py-1">
                <SearchField
                  surface="recessed"
                  aria-label="Search chats"
                  placeholder="Search chats"
                  value={query}
                  autoFocus
                  onValueChange={setQuery}
                  clearOnEscape
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !query) {
                      event.stopPropagation();
                      setQuery(null);
                    }
                  }}
                />
              </div>
            )}
            <SidebarThreadListVisibility isBodyHidden={isBodyHidden}>
              {overrides ? (
                <>
                  <ChatListShownMark />
                  {overrides.list}
                </>
              ) : (
                <PluginThreadList
                  replacement={threadListReplacement}
                  searchQuery={conversations ? (query ?? "") : ""}
                  onNavigate={closeOnMobile}
                />
              )}
            </SidebarThreadListVisibility>
          </SidebarContent>
        )}
      </div>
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
    <ConversationNavigationContext.Provider value={conversations}>
      <SidebarThreadShortcutKeysContext.Provider value={threadShortcutKeysById}>
        <SidebarNavigationModelProvider
          onNavigate={closeOnMobile}
          onNewChat={handleNewChat}
          onSearchThreads={closeOnMobile}
          splitEnabled
        >
          <Sidebar ref={sidebarRef}>
            <div
              data-sidebar-overrides={overrides?.space}
              onDragOver={folderDrop.onDragOver}
              onDrop={folderDrop.onDrop}
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col group-data-[framed]/sidebar-wrapper:pt-(--omnyo-window-frame-lip)",
                !isCompactViewport && "omnyo-lit-sidebar",
              )}
            >
              {isCompactViewport ? null : appStrip}
              {browsingApps && (
                <SidebarResizeHandle
                  testId="apps-resize-handle"
                  isResizing={isResizing}
                  onMouseDown={onResizeMouseDown}
                  onResetWidth={onResetSidebarWidth}
                />
              )}
              <div hidden={browsingApps} className="flex min-h-0 flex-1">
                <div
                  data-testid="app-sidebar-body"
                  hidden={isBodyHidden}
                  className="flex min-h-0 min-w-0 flex-1 flex-col"
                >
                  <SidebarHeaderActionsProvider
                    value={isBodyHidden ? null : headerActions}
                  >
                    {body}
                  </SidebarHeaderActionsProvider>
                </div>
                <SidebarHeaderActionsProvider
                  value={isBodyHidden ? headerActions : null}
                >
                  {alternateBody}
                </SidebarHeaderActionsProvider>
              </div>
              {isCompactViewport ? (
                <SidebarBottomBar
                  actions={
                    isAppMode ? (
                      <SidebarBottomActions
                        onSearch={
                          !isBodyHidden ? navigation?.search : undefined
                        }
                        onNewChat={
                          isBodyHidden || isChatOnlyMember
                            ? undefined
                            : handleNewChat
                        }
                      />
                    ) : null
                  }
                >
                  {appStrip}
                </SidebarBottomBar>
              ) : (
                <SidebarFooterBar
                  isSettingsActive={isSettingsActive}
                  settingsToggleRoutePath={settingsToggleRoutePath}
                />
              )}
            </div>
          </Sidebar>
        </SidebarNavigationModelProvider>
      </SidebarThreadShortcutKeysContext.Provider>
    </ConversationNavigationContext.Provider>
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
  const isVisible = !isBodyHidden && isSidebarShowing;

  return (
    <ThreadActionSurfaceVisibility visible={isVisible}>
      <ChatListVisibleContext value={isVisible}>
        {children}
      </ChatListVisibleContext>
    </ThreadActionSurfaceVisibility>
  );
}

import { useLocation, useNavigate } from "react-router-dom";
import { RAIL_JUMP_APP_COMMAND_IDS } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { useCloseMobileSidebar } from "@/components/ui/sidebar";
import {
  useAppCommandRunner,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { ProjectActionsMenuItems } from "@/components/project/ProjectActionsMenu";
import { useOptionalRouteNavigation } from "@/components/ui/app-route-anchor";
import { useOptimisticPathname } from "@/components/ui/app-route-anchor";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { appCommandTarget } from "@/lib/app-command-targets";
import { MACOS_WINDOW_NO_DRAG_CLASS } from "@/lib/omnyo-desktop";
import {
  getPluginPanelRoutePluginId,
  getRootComposeRoutePath,
} from "@/lib/route-paths";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { ProjectIcon } from "./ProjectFace";
import { useScopedProjectMenuProps } from "./ScopedProject";
import { useProjectRailCatalog } from "./project-rail-catalog";
import {
  INBOX_SIDEBAR_SCOPE,
  SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
  sidebarSpaceForPath,
  sidebarSpaceRoute,
  useSetSidebarScope,
  useSidebarProjectRoutes,
  useSidebarScope,
  useSidebarScopedProject,
  useSidebarSpaceRoutes,
  type SidebarScope,
  type SidebarSpace,
} from "./sidebarScope";

const SIDEBAR_LIST_HEADER_ICON_BUTTON_CLASS = cn(
  "size-7 pointer-coarse:size-9 shrink-0 rounded-[8px] hover:bg-state-hover",
  CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
);

const SIDEBAR_NEW_CHAT_BUTTON_CLASS = cn(
  "size-8 pointer-coarse:size-9 shrink-0 rounded-full bg-white text-black",
  "shadow-[0_1px_2px_rgb(0_0_0/0.18),inset_0_0_0_0.5px_rgb(0_0_0/0.12)]",
  "hover:bg-white/90 hover:text-black active:bg-white/80",
);

function RailJumpShortcutHint({ index }: { index: number }) {
  const commandId = RAIL_JUMP_APP_COMMAND_IDS[index];
  const shortcut = useAppCommandShortcut(commandId ?? "rail.jump.1");

  if (commandId === undefined || !shortcut) return null;

  return <DropdownMenuShortcut>{shortcut.label}</DropdownMenuShortcut>;
}

export function SidebarListHeader({
  app,
  testId,
  isChatOnlyMember = false,
  onSearch,
  onNewChat,
  variant = "row",
}: {
  app: SidebarSpace | "plugins";
  testId?: string;
  isChatOnlyMember?: boolean;
  onSearch?: () => void;
  onNewChat?: () => void;
  variant?: "row" | "inline";
}) {
  const inline = variant === "inline";
  const catalog = useProjectRailCatalog();
  const sidebarScope = useSidebarScope();
  const setSidebarScope = useSetSidebarScope();
  const scopedProject = useSidebarScopedProject();
  const scopedMenuProps = useScopedProjectMenuProps(scopedProject);
  const spaceRoutes = useSidebarSpaceRoutes();
  const projectHomeRoute = useSidebarProjectRoutes();
  const setRootComposeProjectId = useSetRootComposeProjectId();
  const commandRunner = useAppCommandRunner();
  const closeOnMobile = useCloseMobileSidebar();
  const searchShortcut = useAppCommandShortcut("thread.search");
  const newChatShortcut = useAppCommandShortcut("thread.new");
  const location = useLocation();
  const optimisticPathname = useOptimisticPathname();
  const routerNavigate = useNavigate();
  const routeNavigation = useOptionalRouteNavigation();

  const currentPathname = optimisticPathname ?? location.pathname;
  const currentRoutePath = `${location.pathname}${location.search}${location.hash}`;
  const navigateTo = routeNavigation?.navigate ?? routerNavigate;

  const selectScope = (nextScope: SidebarScope) => {
    setSidebarScope(nextScope);
    const activeSpace = sidebarSpaceForPath(currentPathname);

    if (nextScope.kind === "project") {
      if (activeSpace !== null && activeSpace !== "agents") {
        const route = sidebarSpaceRoute(activeSpace, spaceRoutes, nextScope);

        if (route !== currentRoutePath) {
          void navigateTo(route, {
            state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
          });
        }

        return;
      }

      if (
        activeSpace === null &&
        getPluginPanelRoutePluginId(currentPathname) !== null
      ) {
        return;
      }

      const route = projectHomeRoute(nextScope.projectId);

      if (route === null) setRootComposeProjectId(nextScope.projectId);
      const target = route ?? getRootComposeRoutePath();

      if (target !== currentRoutePath) {
        void navigateTo(target, {
          state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
        });
      }

      return;
    }

    if (activeSpace !== null && activeSpace !== "agents") {
      const route = sidebarSpaceRoute(
        activeSpace,
        spaceRoutes,
        INBOX_SIDEBAR_SCOPE,
      );

      if (route !== currentRoutePath) {
        void navigateTo(route, {
          state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
        });
      }
    } else if (activeSpace === "agents" && currentPathname !== "/") {
      void navigateTo("/", {
        state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
      });
    }
  };

  const switcherTrigger = (
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        data-testid="sidebar-project-switcher"
        aria-label={
          scopedProject === null
            ? "Switch project, All projects"
            : `Switch project, ${scopedProject.name}`
        }
        className={cn(
          "mr-auto flex h-7 pointer-coarse:h-9 min-w-0 items-center gap-1.5 rounded-[8px] px-1.5 text-left text-[13.5px] font-semibold text-sidebar-foreground transition-colors outline-none",
          "hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          inline && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
      >
        {scopedProject === null ? (
          <Icon
            name="Home"
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        ) : (
          <ProjectIcon
            projectId={scopedProject.id}
            className="size-4 shrink-0 rounded-[4px]"
          />
        )}
        <span className="flex min-w-0 items-center gap-1">
          <span
            data-testid="sidebar-project-title"
            className="min-w-0 truncate"
          >
            {scopedProject?.name ?? "All projects"}
          </span>
          <Icon
            name="ChevronDown"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground",
              inline && "@max-[11rem]/toprow:hidden",
            )}
            aria-hidden="true"
          />
        </span>
      </button>
    </DropdownMenuTrigger>
  );

  const inboxWaiting = catalog.inbox.needs + catalog.inbox.failed;

  const handleSearch = () => {
    closeOnMobile();

    if (onSearch) onSearch();
    else commandRunner.dispatch("thread.search", null);
  };

  const handleNewChat = () => {
    closeOnMobile();

    if (onNewChat) onNewChat();
    else commandRunner.dispatch("thread.new", null);
  };

  return (
    <div
      data-testid={testId ?? "sidebar-list-header"}
      data-sidebar-project-scope={scopedProject?.id}
      data-variant={variant}
      className={cn(
        "flex min-w-0 items-center gap-0.5",
        inline
          ? "flex-1 self-stretch"
          : "h-[42px] pointer-coarse:h-11 shrink-0 px-1.5",
      )}
    >
      <DropdownMenu>
        {scopedMenuProps !== null ? (
          <ContextMenu>
            <ContextMenuTrigger asChild>{switcherTrigger}</ContextMenuTrigger>
            <ContextMenuContent
              size="default"
              aria-label={truncateMenuLabel(
                `${scopedMenuProps.project.name} options`,
              )}
            >
              <ProjectActionsMenuItems
                {...scopedMenuProps}
                onNewChat={handleNewChat}
                surface="context"
              />
            </ContextMenuContent>
          </ContextMenu>
        ) : (
          switcherTrigger
        )}
        <DropdownMenuContent
          align="start"
          sideOffset={4}
          className="w-60"
          aria-label="Projects"
        >
          <DropdownMenuItem
            data-rail-scope-target="inbox"
            onSelect={() => selectScope(INBOX_SIDEBAR_SCOPE)}
          >
            <Icon name="Home" className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">All projects</span>
            {sidebarScope.kind === "inbox" ? (
              <Icon
                name="Check"
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            ) : null}
            {inboxWaiting > 0 ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {inboxWaiting}
              </span>
            ) : null}
          </DropdownMenuItem>
          {catalog.entries.length > 0 ? <DropdownMenuSeparator /> : null}
          {catalog.entries.map((entry, index) => {
            const waiting = entry.counts.needs + entry.counts.failed;

            const isSelected =
              sidebarScope.kind === "project" &&
              sidebarScope.projectId === entry.project.id;

            return (
              <DropdownMenuItem
                key={entry.project.id}
                data-rail-scope-target={entry.project.id}
                onSelect={() =>
                  selectScope({
                    kind: "project",
                    projectId: entry.project.id,
                  })
                }
              >
                <ProjectIcon
                  projectId={entry.project.id}
                  className="size-4 shrink-0 rounded-[4px]"
                />
                <span className="min-w-0 flex-1 truncate">
                  {entry.project.name}
                </span>
                {isSelected ? (
                  <Icon
                    name="Check"
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                ) : null}
                {waiting > 0 ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {waiting}
                  </span>
                ) : null}
                {index < 9 ? <RailJumpShortcutHint index={index} /> : null}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={
              searchShortcut ? `Search (${searchShortcut.label})` : "Search"
            }
            {...appCommandTarget("thread.search")}
            aria-keyshortcuts={searchShortcut?.ariaKeyshortcuts}
            className={cn(
              SIDEBAR_LIST_HEADER_ICON_BUTTON_CLASS,
              inline &&
                cn(MACOS_WINDOW_NO_DRAG_CLASS, "@max-[14rem]/toprow:hidden"),
            )}
            onClick={handleSearch}
          >
            <Icon name="Search" className="size-4" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {searchShortcut ? `Search ${searchShortcut.label}` : "Search"}
        </TooltipContent>
      </Tooltip>

      {app === "agents" && !isChatOnlyMember ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={
                newChatShortcut
                  ? `New chat (${newChatShortcut.label})`
                  : "New chat"
              }
              {...appCommandTarget("thread.new")}
              aria-keyshortcuts={newChatShortcut?.ariaKeyshortcuts}
              className={cn(
                SIDEBAR_NEW_CHAT_BUTTON_CLASS,
                "ml-1",
                inline && MACOS_WINDOW_NO_DRAG_CLASS,
              )}
              onClick={handleNewChat}
            >
              <Icon
                name="MessageSquarePlus"
                className="size-[18px]"
                aria-hidden="true"
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {newChatShortcut ? `New chat ${newChatShortcut.label}` : "New chat"}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  ProjectActionsMenu,
  ProjectActionsMenuItems,
} from "@/components/project/ProjectActionsMenu";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import { useCloseMobileSidebar } from "@/components/ui/sidebar";
import { ProjectIcon } from "./ProjectFace";
import { useScopedProjectMenuProps } from "./ScopedProject";
import { useSidebarScopedProject } from "./sidebarScope";

const HEADER_ICON_BUTTON_CLASS = "size-6 shrink-0 rounded-md";

/** Names the open project at the top of its thread list. */
export function SidebarScopeHeader() {
  const scopedMenuProps = useScopedProjectMenuProps(useSidebarScopedProject());
  const commandRunner = useAppCommandRunner();
  const closeOnMobile = useCloseMobileSidebar();

  if (scopedMenuProps === null) return null;

  const { project } = scopedMenuProps;

  const startNewChat = () => {
    closeOnMobile();
    commandRunner.dispatch("thread.new", null);
  };

  const menuProps = { ...scopedMenuProps, onNewChat: startNewChat };

  return (
    <div
      data-sidebar-project-scope={project.id}
      className="flex h-9 shrink-0 items-center gap-0.5 pr-2 pl-3.5"
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <h2
            data-testid="sidebar-project-title"
            title={project.name}
            className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold text-sidebar-foreground select-none"
          >
            <ProjectIcon projectId={project.id} className="size-5 rounded-md" />
            <span className="truncate">{project.name}</span>
          </h2>
        </ContextMenuTrigger>
        <ContextMenuContent
          size="default"
          aria-label={truncateMenuLabel(`${project.name} options`)}
        >
          <ProjectActionsMenuItems {...menuProps} surface="context" />
        </ContextMenuContent>
      </ContextMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(HEADER_ICON_BUTTON_CLASS, "text-muted-foreground")}
            aria-label={`New chat in ${project.name}`}
            onClick={startNewChat}
          >
            <Icon name="Plus" className="size-4" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{`New chat in ${project.name}`}</TooltipContent>
      </Tooltip>
      <ProjectActionsMenu
        {...menuProps}
        triggerClassName={HEADER_ICON_BUTTON_CLASS}
      />
    </div>
  );
}

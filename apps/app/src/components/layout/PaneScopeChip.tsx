import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { ProjectActionsMenuItems } from "@/components/project/ProjectActionsMenu";
import { useScopedProjectMenuProps } from "@/components/sidebar/ScopedProject";
import { useSidebarScopedProject } from "@/components/sidebar/sidebarScope";
import { sidebarProjectColor } from "@/components/sidebar/useProjectIcon";

/**
 * Names the open project in a split plugin pane. Plugin panes follow the
 * sidebar's project; chat panes name their own project with its icon.
 */
export function PaneScopeChip() {
  const menuProps = useScopedProjectMenuProps(useSidebarScopedProject());

  if (menuProps === null) return null;

  const { project } = menuProps;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span
          data-pane-scope-chip={project.id}
          className="inline-flex max-w-full items-center gap-1 rounded-sm bg-state-hover px-1.5 py-0.5 text-[10px] leading-3 font-medium text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className="size-1 shrink-0 rounded-full"
            style={{
              backgroundColor: sidebarProjectColor(project.id),
            }}
          />
          <span className="truncate">{project.name}</span>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${project.name} options`)}
      >
        <ProjectActionsMenuItems {...menuProps} surface="context" />
      </ContextMenuContent>
    </ContextMenu>
  );
}

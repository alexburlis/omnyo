import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import type { ProjectResponse } from "@omnyo/server-contract";
import {
  CopyProjectNameMenuItem,
  ProjectActionsMenuItems,
  type ProjectActionsMenuSurface,
} from "@/components/project/ProjectActionsMenu";
import { useProjectRailCatalog } from "./project-rail-catalog";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
  useSidebarScope,
} from "./sidebarScope";

/** Menu props shared by every place that names the open project. */
export function useScopedProjectMenuProps(
  project: ProjectResponse | null | undefined,
) {
  const setScope = useSetSidebarScope();

  if (!project) return null;

  return {
    project,
    onClearScope: () => setScope(INBOX_SIDEBAR_SCOPE),
    showManagementActions: false,
    extraActions: (surface: ProjectActionsMenuSurface) => (
      <CopyProjectNameMenuItem project={project} surface={surface} />
    ),
  };
}

function useScopedProjectEntry() {
  const scope = useSidebarScope();
  const { entries } = useProjectRailCatalog();

  return scope.kind === "project"
    ? entries.find(({ project }) => project.id === scope.projectId)
    : undefined;
}

export function ScopedProjectTitle({ className }: { className?: string }) {
  const menuProps = useScopedProjectMenuProps(useScopedProjectEntry()?.project);

  if (menuProps === null) return null;

  const { project } = menuProps;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span
          data-testid="window-title-project"
          title={project.name}
          className={cn(
            "min-w-0 truncate text-sm font-semibold text-sidebar-foreground select-none",
            className,
          )}
        >
          {project.name}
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

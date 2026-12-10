import type { ProjectResponse } from "@omnyo/server-contract";
import {
  CopyProjectNameMenuItem,
  type ProjectActionsMenuSurface,
} from "@/components/project/ProjectActionsMenu";
import { INBOX_SIDEBAR_SCOPE, useSetSidebarScope } from "./sidebarScope";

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

import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { projectMonogramHue } from "./useProjectIcon";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
  useSidebarScopedProject,
} from "./sidebarScope";

export function sidebarProjectColor(projectId: string) {
  return `oklch(0.62 0.12 ${projectMonogramHue(projectId)})`;
}

export function SidebarScopeHeader() {
  const project = useSidebarScopedProject();
  const setScope = useSetSidebarScope();

  if (!project) return null;
  const color = sidebarProjectColor(project.id);

  return (
    <div
      data-sidebar-project-scope={project.id}
      className="shrink-0 border-t-2 px-2 pt-1 pb-1.5"
      style={{ borderTopColor: color }}
    >
      <Button
        variant="ghost"
        size="sm"
        className="h-6 max-w-full gap-1.5 rounded-md px-2 text-xs"
        onClick={() => setScope(INBOX_SIDEBAR_SCOPE)}
        aria-label={`Clear project scope: ${project.name}`}
      >
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
        <span className="truncate">{project.name}</span>
        <Icon name="X" className="size-3 shrink-0" aria-hidden="true" />
      </Button>
    </div>
  );
}

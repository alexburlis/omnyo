import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { ProjectActionsMenuItems } from "@/components/project/ProjectActionsMenu";
import { copyToClipboardWithToast } from "@/lib/clipboard";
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
      <ContextMenu>
        <ContextMenuTrigger asChild>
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
        </ContextMenuTrigger>
        <ContextMenuContent
          size="default"
          aria-label={truncateMenuLabel(`${project.name} scope options`)}
        >
          <ProjectActionsMenuItems
            project={project}
            surface="context"
            isScoped
            onClearScope={() => setScope(INBOX_SIDEBAR_SCOPE)}
            showManagementActions={false}
            extraActions={() => (
              <ContextMenuItem
                onSelect={() => {
                  void copyToClipboardWithToast(project.name, {
                    successMessage: "Copied project name",
                  });
                }}
              >
                <Icon name="Copy" aria-hidden="true" />
                Copy project name
              </ContextMenuItem>
            )}
          />
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { ProjectActionsMenuItems } from "@/components/project/ProjectActionsMenu";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
  useSidebarScopedProject,
} from "@/components/sidebar/sidebarScope";
import { sidebarProjectColor } from "@/components/sidebar/SidebarScopeHeader";
import { copyToClipboardWithToast } from "@/lib/clipboard";

export function PaneScopeChip() {
  const project = useSidebarScopedProject();
  const setScope = useSetSidebarScope();

  if (!project) return null;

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
  );
}

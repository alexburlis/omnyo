import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { ProjectActionsMenuItems } from "@/components/project/ProjectActionsMenu";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { useProjectRailCatalog } from "./project-rail-catalog";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
  useSidebarScope,
} from "./sidebarScope";

function useScopedProjectEntry() {
  const scope = useSidebarScope();
  const { entries } = useProjectRailCatalog();

  return scope.kind === "project"
    ? entries.find(({ project }) => project.id === scope.projectId)
    : undefined;
}

export function ScopedProjectTitle({ className }: { className?: string }) {
  const entry = useScopedProjectEntry();
  const setScope = useSetSidebarScope();

  if (entry === undefined) return null;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span
          data-testid="window-title-project"
          title={entry.project.name}
          className={cn(
            "min-w-0 truncate text-sm font-semibold text-sidebar-foreground select-none",
            className,
          )}
        >
          {entry.project.name}
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${entry.project.name} scope options`)}
      >
        <ProjectActionsMenuItems
          project={entry.project}
          surface="context"
          isScoped
          onClearScope={() => setScope(INBOX_SIDEBAR_SCOPE)}
          showManagementActions={false}
          extraActions={() => (
            <ContextMenuItem
              onSelect={() => {
                void copyToClipboardWithToast(entry.project.name, {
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

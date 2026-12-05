import type { MouseEvent, ReactNode } from "react";
import {
  ActionMenuItem,
  ActionMenuSeparator,
} from "@/components/ui/action-menu-items";
import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";
import type { SidebarProject } from "../model/use-sidebar-data.js";

export type ProjectActionsMenuSurface = "context" | "dropdown";

interface ProjectActionsMenuBaseProps {
  project: SidebarProject;
  onRename: () => void;
  onRemove: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  extraActions?: (surface: ProjectActionsMenuSurface) => ReactNode;
}

interface ProjectActionsContextMenuProps extends ProjectActionsMenuBaseProps {
  disabled?: boolean;
  children: ReactNode;
  onOpenChange?: (open: boolean) => void;
}

interface ProjectActionsMenuItemsProps extends ProjectActionsMenuBaseProps {
  surface: ProjectActionsMenuSurface;
}

function stopProjectActionsMenuClickPropagation(event: MouseEvent) {
  event.stopPropagation();
}

export function ProjectActionsMenuItems({
  project,
  surface,
  onRename,
  onRemove,
  extraActions,
}: ProjectActionsMenuItemsProps) {
  return (
    <>
      <ActionMenuItem
        surface={surface}
        icon="Settings"
        href={project.settingsHref}
      >
        Project settings
      </ActionMenuItem>
      <ActionMenuItem surface={surface} icon="Edit" onSelect={onRename}>
        Rename
      </ActionMenuItem>
      {extraActions?.(surface)}
      <ActionMenuSeparator surface={surface} />
      <ActionMenuItem
        surface={surface}
        icon="Trash2"
        variant="destructive"
        onSelect={onRemove}
      >
        Remove
      </ActionMenuItem>
    </>
  );
}

export function ProjectActionsContextMenu({
  children,
  disabled,
  project,
  onOpenChange,
  onRename,
  onRemove,
  onCloseAutoFocus,
  extraActions,
}: ProjectActionsContextMenuProps) {
  return (
    <ResponsiveContextMenu
      label={`${project.name} actions`}
      disabled={disabled}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      onContentClick={stopProjectActionsMenuClickPropagation}
      renderItems={({ surface }) => (
        <ProjectActionsMenuItems
          project={project}
          surface={surface}
          onRename={onRename}
          onRemove={onRemove}
          extraActions={extraActions}
        />
      )}
    >
      {children}
    </ResponsiveContextMenu>
  );
}

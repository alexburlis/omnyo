import { Icon } from "@omnyo/shared-ui/icon";
import {
  ActionMenuItem,
  ActionMenuSeparator,
} from "@omnyo/shared-ui/action-menu-items";
import { findLocalPathProjectSourceForHost } from "@omnyo/domain";
import type { ProjectResponse } from "@omnyo/server-contract";
import type { MouseEvent, ReactNode } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";

import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { usePathPickerHost } from "@/hooks/useLocalPathPicker";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getSettingsProjectRoutePath } from "@/lib/route-paths";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useOptionalProjectActions } from "./ProjectActionsProvider";

interface ProjectActionsMenuBaseProps {
  project: ProjectResponse;
  onNewChat?: () => void;
  newChatLabel?: string;
  showProjectSettings?: boolean;
  showManagementActions?: boolean;
  /** Set where the project is open; offers to show all projects again. */
  onClearScope?: () => void;
  onRename?: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  extraActions?: (surface: ProjectActionsMenuSurface) => ReactNode;
}

interface ProjectActionsMenuProps extends ProjectActionsMenuBaseProps {
  triggerClassName?: string;
}

export type ProjectActionsMenuSurface = "context" | "dropdown";

interface ProjectActionsMenuItemsProps extends ProjectActionsMenuBaseProps {
  surface: ProjectActionsMenuSurface;
}

function stopProjectActionsMenuClickPropagation(event: MouseEvent) {
  event.stopPropagation();
}

function ProjectEditMenuItems({
  project,
  surface,
  onRename,
}: {
  project: ProjectResponse;
  surface: ProjectActionsMenuSurface;
  onRename?: () => void;
}) {
  const { hostId: pickerHostId } = usePathPickerHost();
  const actions = useOptionalProjectActions();

  if (actions === null) return null;

  const showAddLocalPath =
    pickerHostId != null &&
    !findLocalPathProjectSourceForHost(project.sources, pickerHostId);

  return (
    <>
      <ActionMenuItem
        surface={surface}
        icon="Edit"
        onSelect={() => {
          if (onRename) onRename();
          else actions.requestRename(project);
        }}
      >
        Rename
      </ActionMenuItem>
      {showAddLocalPath ? (
        <ActionMenuItem
          surface={surface}
          icon="FolderPlus"
          onSelect={() => {
            actions.requestAddLocalPath(project);
          }}
        >
          Add local path
        </ActionMenuItem>
      ) : null}
    </>
  );
}

function ProjectRemoveMenuItem({
  project,
  surface,
}: {
  project: ProjectResponse;
  surface: ProjectActionsMenuSurface;
}) {
  const actions = useOptionalProjectActions();

  if (actions === null || project.kind === "personal") return null;

  return (
    <>
      <ActionMenuSeparator surface={surface} />
      <ActionMenuItem
        surface={surface}
        icon="Trash2"
        variant="destructive"
        onSelect={() => {
          actions.requestDelete(project);
        }}
      >
        Remove
      </ActionMenuItem>
    </>
  );
}

function ProjectSettingsMenuItem({
  projectId,
  surface,
}: {
  projectId: string;
  surface: ProjectActionsMenuSurface;
}) {
  const navigate = useNavigate();

  return (
    <ActionMenuItem
      surface={surface}
      icon="Settings"
      onSelect={() => {
        void navigate(getSettingsProjectRoutePath(projectId));
      }}
    >
      Project settings
    </ActionMenuItem>
  );
}

export function ProjectActionsMenuItems({
  project,
  surface,
  onNewChat,
  newChatLabel,
  showProjectSettings = project.kind !== "personal",
  showManagementActions = true,
  onClearScope,
  onRename,
  extraActions,
}: ProjectActionsMenuItemsProps) {
  const inRouter = useInRouterContext();

  return (
    <>
      {onNewChat ? (
        <ActionMenuItem
          surface={surface}
          icon="MessageSquarePlus"
          onSelect={onNewChat}
        >
          {newChatLabel ?? `New chat in ${project.name}`}
        </ActionMenuItem>
      ) : null}
      {onClearScope ? (
        <ActionMenuItem surface={surface} icon="Inbox" onSelect={onClearScope}>
          Show all projects
        </ActionMenuItem>
      ) : null}
      {showProjectSettings && inRouter ? (
        <ProjectSettingsMenuItem projectId={project.id} surface={surface} />
      ) : null}
      {showManagementActions ? (
        <ProjectEditMenuItems
          project={project}
          surface={surface}
          onRename={onRename}
        />
      ) : null}
      {extraActions ? (
        <>
          {onNewChat || showProjectSettings || showManagementActions ? (
            <ActionMenuSeparator surface={surface} />
          ) : null}
          {extraActions(surface)}
        </>
      ) : null}
      {showManagementActions ? (
        <ProjectRemoveMenuItem project={project} surface={surface} />
      ) : null}
    </>
  );
}

export function CopyProjectNameMenuItem({
  project,
  surface,
}: {
  project: Pick<ProjectResponse, "name">;
  surface: ProjectActionsMenuSurface;
}) {
  return (
    <ActionMenuItem
      surface={surface}
      icon="Copy"
      onSelect={() => {
        void copyToClipboardWithToast(project.name, {
          successMessage: "Copied project name",
        });
      }}
    >
      Copy project name
    </ActionMenuItem>
  );
}

export function ProjectActionsMenu({
  triggerClassName,
  onCloseAutoFocus,
  ...menuProps
}: ProjectActionsMenuProps) {
  const { project } = menuProps;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            "rounded-md p-0 text-muted-foreground",
            triggerClassName,
            "data-[state=open]:bg-state-active data-[state=open]:text-foreground",
          )}
          aria-label={`${project.name} actions`}
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          <Icon
            name="MoreHorizontal"
            className={COARSE_POINTER_ICON_SIZE_CLASS}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={onCloseAutoFocus}
        onClick={stopProjectActionsMenuClickPropagation}
      >
        <ProjectActionsMenuItems {...menuProps} surface="dropdown" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { useCallback, useState } from "react";
import type {
  WorkspaceOpenTarget,
  WorkspaceOpenTargetId,
} from "@omnyo/host-daemon-contract";
import {
  SplitButton,
  type SplitButtonAction,
} from "@/components/ui/split-button.js";
import { WorkspaceOpenTargetIcon } from "@/components/workspace-open-target/WorkspaceOpenTargetIcon";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";

interface ThreadWorkspaceOpenButtonProps {
  onOpenPreferredTarget: () => Promise<void>;
  onOpenTarget: (targetId: WorkspaceOpenTargetId) => Promise<void>;
  preferredTarget: WorkspaceOpenTarget | null;
  targets: WorkspaceOpenTarget[];
}

export function ThreadWorkspaceOpenButton({
  onOpenPreferredTarget,
  onOpenTarget,
  preferredTarget,
  targets,
}: ThreadWorkspaceOpenButtonProps) {
  const [pendingTargetId, setPendingTargetId] =
    useState<WorkspaceOpenTargetId | null>(null);

  const shortcut = useAppCommandShortcut("workspace.openPreferred");
  const isPending = pendingTargetId !== null;

  const openTarget = useCallback(
    async (target: WorkspaceOpenTarget, action: () => Promise<void>) => {
      if (pendingTargetId !== null) {
        return;
      }

      setPendingTargetId(target.id);

      try {
        await action();
      } finally {
        setPendingTargetId(null);
      }
    },
    [pendingTargetId],
  );

  if (!preferredTarget) {
    return null;
  }

  const primaryAction: SplitButtonAction = {
    ariaKeyshortcuts: shortcut?.ariaKeyshortcuts,
    command: "workspace.openPreferred",
    label: shortcut
      ? `Open workspace in ${preferredTarget.label} (${shortcut.label})`
      : `Open workspace in ${preferredTarget.label}`,
    onSelect: () => {
      void openTarget(preferredTarget, onOpenPreferredTarget);
    },
    content: (
      <WorkspaceOpenTargetIcon
        target={preferredTarget}
        className={cn("size-4", isPending && "animate-shine-icon")}
      />
    ),
  };

  const secondaryActions: SplitButtonAction[] = targets.map((target) => ({
    label: target.label,
    onSelect: () => {
      void openTarget(target, () => onOpenTarget(target.id));
    },
    content: (
      <>
        <WorkspaceOpenTargetIcon target={target} className="size-5" />
        <span className="min-w-0 flex-1">{target.label}</span>
      </>
    ),
  }));

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="inline-flex items-center gap-1.5">
          <AppCommandShortcutHint shortcut={shortcut} />
          <SplitButton
            disabled={isPending}
            groupClassName={cn(
              "group/open-in rounded-md transition-colors has-[[data-state=open]]:bg-state-active",
              !isPending && "hover:bg-state-hover",
            )}
            className={cn(
              "border-0 border-transparent bg-transparent shadow-none hover:border-transparent hover:bg-transparent",
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
              !isPending && "group-hover/open-in:text-muted-foreground",
            )}
            primaryClassName="pl-1.5 pr-0"
            triggerClassName="pl-0.5 pr-1 data-[state=open]:bg-transparent"
            primaryAction={primaryAction}
            primaryTooltip={`Open in ${preferredTarget.label}`}
            secondaryActions={secondaryActions}
            triggerLabel="Choose another app to open workspace"
            triggerTooltip="Choose another app"
            mobileTitle="Open Workspace"
          />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label="Open workspace options">
        <ContextMenuItem
          disabled={isPending}
          onSelect={() => {
            void openTarget(preferredTarget, onOpenPreferredTarget);
          }}
        >
          <WorkspaceOpenTargetIcon
            target={preferredTarget}
            className="size-4 shrink-0"
          />
          {truncateMenuLabel(`Open in ${preferredTarget.label}`)}
        </ContextMenuItem>
        {targets.length > 0 ? <ContextMenuSeparator /> : null}
        {targets.map((target) => (
          <ContextMenuItem
            key={target.id}
            disabled={isPending}
            onSelect={() => {
              void openTarget(target, () => onOpenTarget(target.id));
            }}
          >
            <WorkspaceOpenTargetIcon
              target={target}
              className="size-4 shrink-0"
            />
            {truncateMenuLabel(target.label)}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

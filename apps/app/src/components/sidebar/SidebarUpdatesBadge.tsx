import { Link, useNavigate } from "react-router-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { relaunchIntoDesktopUpdate } from "@/components/app-update/DesktopUpdatePromptHost";
import { formatAppUpdateTarget } from "@/components/app-update/app-update-presentation";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import { providerCliJobKey } from "@/components/provider-cli/provider-cli-install-store";
import { SidebarMenuItem } from "@/components/ui/sidebar.js";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getSettingsRoutePath } from "@/lib/route-paths";
import { useUpdateAttention } from "./accountAttention";

interface SidebarUpdatesBadgeProps {
  onNavigate?: () => void;
}

const CHIP_FOCUS_CLASS =
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring";

const COMPACT_CHIP_CLASS = cn(
  "flex h-6 shrink-0 items-center rounded-md px-1.5",
  "max-md:pointer-coarse:h-9 max-md:pointer-coarse:min-w-8 max-md:pointer-coarse:justify-center max-md:pointer-coarse:px-1.5",
  "text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-sidebar-foreground focus-visible:text-sidebar-foreground",
  CONTROL_PRESS_TRANSITION,
  CONTROL_PRESS_FEEDBACK,
  CHIP_FOCUS_CLASS,
);

const COMPACT_WARNING_CLASS = cn(
  "flex size-6 shrink-0 items-center justify-center rounded-md text-warning-text",
  "hover:bg-state-hover hover:text-warning-text",
  "max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-8 max-md:pointer-coarse:[&_[data-icon-root]]:size-5",
  CONTROL_PRESS_TRANSITION,
  CONTROL_PRESS_FEEDBACK,
  CHIP_FOCUS_CLASS,
);

function UpdateChipContent({
  icon,
}: {
  icon: "Download" | "ArrowReloadHorizontal";
}) {
  return (
    <span className="relative flex size-3.5 shrink-0 items-center justify-center max-md:pointer-coarse:size-5">
      <Icon name={icon} className="size-3.5 max-md:pointer-coarse:size-5" />
      <span
        aria-hidden
        data-testid="update-chip-dot"
        className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary"
      />
    </span>
  );
}

function joinNames(names: string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "";
  }

  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function SidebarUpdatesBadge({ onNavigate }: SidebarUpdatesBadgeProps) {
  const navigate = useNavigate();
  const { runningJobKey } = useProviderCliInstallRunner();

  const {
    inventory,
    appUpdate,
    updateNowState,
    failure,
    progressLabel,
    omnyoUpdateAvailable,
    desktopUpdateReady,
    staleProviders,
    machineAttention,
  } = useUpdateAttention();

  const providerUpdateRunning = inventory.machines.some((machine) =>
    machine.issues.some(
      (issue) =>
        issue.status.installed &&
        runningJobKey === providerCliJobKey(machine.host.id, issue.provider),
    ),
  );

  if (
    !omnyoUpdateAvailable &&
    !desktopUpdateReady &&
    staleProviders.length === 0 &&
    machineAttention.label === null
  ) {
    return null;
  }

  const updatesRoutePath = getSettingsRoutePath("updates");

  const serverVersion =
    appUpdate?.available === null || appUpdate?.available === undefined
      ? null
      : formatAppUpdateTarget(appUpdate.available);

  const desktopVersion =
    inventory.desktopInfo?.pendingVersion ??
    inventory.desktopInfo?.latestVersion ??
    null;

  const providerLabel = `${joinNames(
    staleProviders.map((stale) => stale.displayName),
  )} ${staleProviders.length === 1 ? "update" : "updates"} available`;

  const hasAnyUpdate =
    omnyoUpdateAvailable || desktopUpdateReady || staleProviders.length > 0;

  const updateSummaryItems: string[] = [];

  if (desktopUpdateReady) {
    updateSummaryItems.push(
      desktopVersion === null
        ? "Desktop ready to relaunch"
        : `Desktop ${desktopVersion} ready to relaunch`,
    );
  }

  if (omnyoUpdateAvailable) {
    if (failure !== null) {
      updateSummaryItems.push("Server update failed");
    } else if (appUpdate?.blocked) {
      updateSummaryItems.push("Server update blocked");
    } else if (updateNowState === "updating") {
      updateSummaryItems.push(progressLabel ?? "Updating Server");
    } else {
      updateSummaryItems.push(
        serverVersion === null
          ? "Server update available"
          : `Server ${serverVersion} available`,
      );
    }
  }

  if (staleProviders.length > 0) {
    updateSummaryItems.push(
      providerUpdateRunning
        ? `Updating ${joinNames(staleProviders.map((stale) => stale.displayName))}`
        : providerLabel,
    );
  }

  const unifiedTooltip =
    updateSummaryItems.length <= 1
      ? (updateSummaryItems[0] ?? "Updates")
      : `${String(updateSummaryItems.length)} updates: ${updateSummaryItems.join(" · ")}`;

  const isServerUpdating =
    updateNowState === "updating" &&
    failure === null &&
    (appUpdate?.blocked === null || appUpdate?.blocked === undefined);

  const unifiedIsUpdating = isServerUpdating || providerUpdateRunning;

  const unifiedHasError =
    failure !== null ||
    (appUpdate?.blocked !== null && appUpdate?.blocked !== undefined);

  const openUpdatesSettings = () => {
    onNavigate?.();
    void navigate(updatesRoutePath);
  };

  return (
    <SidebarMenuItem className="flex min-w-0 items-center gap-1 max-md:pointer-coarse:gap-0">
      {machineAttention.label !== null ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <span className="inline-flex">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to={
                      machineAttention.targetPath ??
                      getSettingsRoutePath("machines")
                    }
                    onClick={() => {
                      machineAttention.acknowledge();
                      onNavigate?.();
                    }}
                    aria-label={machineAttention.label}
                    data-testid="sidebar-machines-attention-badge"
                    className={COMPACT_WARNING_CLASS}
                  >
                    <span className="relative flex size-3.5 shrink-0 items-center justify-center max-md:pointer-coarse:size-5">
                      <Icon
                        name="Laptop"
                        className="size-3.5 max-md:pointer-coarse:size-5"
                      />
                      <span
                        aria-hidden
                        data-testid="machine-attention-dot"
                        className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning"
                      />
                    </span>
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {machineAttention.label}
                </TooltipContent>
              </Tooltip>
            </span>
          </ContextMenuTrigger>
          <ContextMenuContent
            size="default"
            aria-label="Machine warning actions"
          >
            <ContextMenuItem
              onSelect={() => {
                machineAttention.acknowledge();
                onNavigate?.();
                void navigate(
                  machineAttention.targetPath ??
                    getSettingsRoutePath("machines"),
                );
              }}
            >
              <Icon name="Laptop" aria-hidden />
              Machines settings
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => machineAttention.acknowledge()}>
              <Icon name="Check" aria-hidden />
              Dismiss warning
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : null}
      {hasAnyUpdate ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <span className="inline-flex">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to={updatesRoutePath}
                    onClick={onNavigate}
                    aria-label={unifiedTooltip}
                    data-testid="sidebar-updates-badge"
                    className={
                      unifiedHasError && !unifiedIsUpdating
                        ? COMPACT_WARNING_CLASS
                        : COMPACT_CHIP_CLASS
                    }
                  >
                    {unifiedIsUpdating ? (
                      <Icon
                        name="Loading"
                        className="size-3.5 animate-spin text-muted-foreground max-md:pointer-coarse:size-5"
                      />
                    ) : unifiedHasError ? (
                      <Icon name="AlertTriangle" className="size-3.5" />
                    ) : (
                      <UpdateChipContent
                        icon={
                          desktopUpdateReady &&
                          !omnyoUpdateAvailable &&
                          staleProviders.length === 0
                            ? "ArrowReloadHorizontal"
                            : "Download"
                        }
                      />
                    )}
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="top">{unifiedTooltip}</TooltipContent>
              </Tooltip>
            </span>
          </ContextMenuTrigger>
          <ContextMenuContent
            size="default"
            aria-label={truncateMenuLabel("Update actions")}
          >
            <ContextMenuItem onSelect={openUpdatesSettings}>
              <Icon name="Download" aria-hidden />
              Update details
            </ContextMenuItem>
            {desktopUpdateReady ? (
              <ContextMenuItem
                onSelect={() => {
                  const desktopApi = getOmnyoDesktopInfo();

                  if (desktopApi !== null)
                    relaunchIntoDesktopUpdate(desktopApi);
                }}
              >
                <Icon name="ArrowReloadHorizontal" aria-hidden />
                Relaunch Desktop
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem
              onSelect={() => {
                void copyToClipboardWithToast(unifiedTooltip, {
                  successMessage: "Update summary copied",
                  errorMessage: "Failed to copy update summary",
                });
              }}
            >
              <Icon name="Copy" aria-hidden />
              Copy update summary
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : null}
    </SidebarMenuItem>
  );
}

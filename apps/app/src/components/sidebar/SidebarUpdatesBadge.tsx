import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ProviderCliKey } from "@omnyo/host-daemon-contract";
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
import { UpdateOmnyoNowDialog } from "@/components/app-update/UpdateOmnyoNowDialog";
import {
  appUpdateProgressLabel,
  omnyoUpdateNowState,
  currentAppUpdateFailure,
} from "@/components/app-update/app-update-presentation";
import { formatAppUpdateTarget } from "@/components/app-update/app-update-presentation";
import { openAppUpdateResultDetails } from "@/components/app-update/app-update-details-store";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import { providerCliJobKey } from "@/components/provider-cli/provider-cli-install-store";
import { SidebarMenuItem } from "@/components/ui/sidebar.js";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { useUpdateInventory } from "@/hooks/useUpdateInventory";
import { useMachineAttention } from "@/hooks/useMachineAttention";
import { nativeShellServerSummary } from "@/lib/native-shell";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { ProviderIconMark } from "@/components/settings/ProviderIconMark";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getProviderIconInfo } from "@/lib/provider-icon";
import { getSettingsRoutePath } from "@/lib/route-paths";

interface SidebarUpdatesBadgeProps {
  onNavigate?: () => void;
  compact?: boolean;
}

const CHIP_FOCUS_CLASS =
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring";

const CHIP_CLASS = cn(
  "flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-sidebar-border px-2",
  "text-xs font-medium text-sidebar-foreground hover:bg-sidebar-accent",
  CONTROL_PRESS_TRANSITION,
  CONTROL_PRESS_FEEDBACK,
  CHIP_FOCUS_CLASS,
);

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
  compact,
  icon,
  label,
}: {
  compact: boolean;
  icon: "Download" | "ArrowReloadHorizontal";
  label: string;
}) {
  if (!compact) {
    return (
      <>
        <Icon name={icon} className="size-3 text-muted-foreground" />
        {label}
      </>
    );
  }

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

interface StaleProvider {
  provider: ProviderCliKey;
  displayName: string;
}

export function SidebarUpdatesBadge({
  onNavigate,
  compact = false,
}: SidebarUpdatesBadgeProps) {
  const navigate = useNavigate();
  const inventory = useUpdateInventory();
  const providers = useSystemProviders().data;
  const [confirmingUpdateNow, setConfirmingUpdateNow] = useState(false);
  const { runningJobKey } = useProviderCliInstallRunner();

  const machineAttention = useMachineAttention(
    inventory.machines.map((machine) => machine.host),
    inventory.isLoading,
  );

  const appUpdate = inventory.appUpdate;
  const updateNowState = omnyoUpdateNowState(appUpdate);
  const failure = currentAppUpdateFailure(appUpdate);

  const progressLabel =
    appUpdate === undefined ? null : appUpdateProgressLabel(appUpdate);

  const omnyoUpdateAvailable =
    inventory.appUpdateAvailable ||
    updateNowState === "updating" ||
    failure !== null ||
    (appUpdate?.blocked !== null && appUpdate?.blocked !== undefined);

  const desktopUpdateReady = inventory.desktopUpdateReady;

  const staleProvidersByKey = new Map<ProviderCliKey, StaleProvider>();

  for (const machine of inventory.machines) {
    for (const issue of machine.issues) {
      if (!issue.status.installed) {
        continue;
      }

      if (!staleProvidersByKey.has(issue.provider)) {
        staleProvidersByKey.set(issue.provider, {
          provider: issue.provider,
          displayName: issue.status.displayName,
        });
      }
    }
  }

  const staleProviders = [...staleProvidersByKey.values()];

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

  const omnyoLabel =
    serverVersion === null
      ? "Server update available"
      : `Server ${serverVersion} update available`;

  const updateNowLabel =
    failure !== null
      ? "Retry Server update"
      : appUpdate?.installsWhenIdle
        ? `Server update waits for idle chats${
            appUpdate.activity.phase === "draining" ? ` (or force now)` : ""
          }. Click to force update`
        : omnyoLabel;

  const relaunchLabel =
    desktopVersion === null
      ? "Relaunch Omnyo Desktop"
      : `Relaunch Omnyo Desktop ${desktopVersion}`;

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

  const unifiedIsUpdating =
    updateNowState === "updating" || providerUpdateRunning;

  const unifiedHasError =
    failure !== null ||
    (appUpdate?.blocked !== null && appUpdate?.blocked !== undefined);

  const openUpdatesSettings = () => {
    onNavigate?.();
    void navigate(updatesRoutePath);
  };

  const openServerUpdate = () => {
    if (nativeShellServerSummary()?.mode === "connect") openUpdatesSettings();
    else setConfirmingUpdateNow(true);
  };

  if (compact) {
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
                          compact
                          icon={
                            desktopUpdateReady &&
                            !omnyoUpdateAvailable &&
                            staleProviders.length === 0
                              ? "ArrowReloadHorizontal"
                              : "Download"
                          }
                          label="Updates"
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

  const categoryCount =
    (desktopUpdateReady ? 1 : 0) +
    (omnyoUpdateAvailable ? 1 : 0) +
    (staleProviders.length > 0 ? 1 : 0);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <SidebarMenuItem className="flex min-w-0 items-center gap-1">
          {machineAttention.label !== null ? (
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
                  className={cn(CHIP_CLASS, "text-warning-text")}
                >
                  <Icon name="AlertTriangle" className="size-3" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="top">
                {machineAttention.label}
              </TooltipContent>
            </Tooltip>
          ) : null}
          {categoryCount > 1 ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  to={updatesRoutePath}
                  onClick={onNavigate}
                  aria-label={unifiedTooltip}
                  data-testid="sidebar-updates-badge"
                  className={cn(
                    CHIP_CLASS,
                    unifiedHasError &&
                      !unifiedIsUpdating &&
                      "text-warning-text",
                  )}
                >
                  <Icon
                    name={
                      unifiedIsUpdating
                        ? "Loading"
                        : unifiedHasError
                          ? "AlertTriangle"
                          : "Download"
                    }
                    className={cn(
                      "size-3",
                      !unifiedHasError && "text-muted-foreground",
                      unifiedIsUpdating && "animate-spin",
                    )}
                  />
                  {unifiedIsUpdating
                    ? (progressLabel ?? "Updating…")
                    : unifiedHasError
                      ? "Update attention"
                      : `${String(updateSummaryItems.length)} updates`}
                </Link>
              </TooltipTrigger>
              <TooltipContent side="top">{unifiedTooltip}</TooltipContent>
            </Tooltip>
          ) : (
            <>
              {desktopUpdateReady ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => {
                        const desktopApi = getOmnyoDesktopInfo();

                        if (desktopApi !== null)
                          relaunchIntoDesktopUpdate(desktopApi);
                      }}
                      aria-label={relaunchLabel}
                      data-testid="sidebar-updates-badge-relaunch"
                      className={CHIP_CLASS}
                    >
                      <UpdateChipContent
                        compact={false}
                        icon="ArrowReloadHorizontal"
                        label="Relaunch Desktop"
                      />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{relaunchLabel}</TooltipContent>
                </Tooltip>
              ) : null}
              {omnyoUpdateAvailable &&
              updateNowState === "offer" &&
              appUpdate ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={openServerUpdate}
                        aria-label={updateNowLabel}
                        data-testid="sidebar-updates-badge-omnyo"
                        className={CHIP_CLASS}
                      >
                        <UpdateChipContent
                          compact={false}
                          icon="Download"
                          label={
                            failure === null ? "Update Server" : "Retry Server"
                          }
                        />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">{updateNowLabel}</TooltipContent>
                  </Tooltip>
                  <UpdateOmnyoNowDialog
                    open={confirmingUpdateNow}
                    status={appUpdate}
                    onOpenChange={setConfirmingUpdateNow}
                  />
                </>
              ) : omnyoUpdateAvailable &&
                updateNowState === "updating" &&
                appUpdate ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Link
                      to={updatesRoutePath}
                      onClick={onNavigate}
                      aria-label={progressLabel ?? undefined}
                      data-testid="sidebar-updates-badge-omnyo"
                      className={CHIP_CLASS}
                    >
                      <Icon
                        name={
                          progressLabel === "Update blocked"
                            ? "AlertTriangle"
                            : "Loading"
                        }
                        className={cn(
                          "size-3 text-muted-foreground",
                          progressLabel !== "Update blocked" && "animate-spin",
                        )}
                      />
                      <span
                        role="status"
                        aria-label={progressLabel ?? undefined}
                      >
                        {progressLabel}
                      </span>
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {progressLabel}. View update details
                  </TooltipContent>
                </Tooltip>
              ) : omnyoUpdateAvailable ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Link
                      to={updatesRoutePath}
                      onClick={onNavigate}
                      aria-label={omnyoLabel}
                      data-testid="sidebar-updates-badge-omnyo"
                      className={CHIP_CLASS}
                    >
                      <UpdateChipContent
                        compact={false}
                        icon="Download"
                        label="Update Server"
                      />
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="top">{omnyoLabel}</TooltipContent>
                </Tooltip>
              ) : null}
              {failure === null ? null : (
                <button
                  type="button"
                  aria-label="Show Omnyo update failure details"
                  onClick={() => openAppUpdateResultDetails(failure)}
                  className={cn(CHIP_CLASS, "text-warning-text")}
                >
                  <Icon name="AlertTriangle" className="size-3" />
                  Server failed
                </button>
              )}
              {staleProviders.length > 0 ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Link
                      to={updatesRoutePath}
                      onClick={onNavigate}
                      aria-label={providerLabel}
                      data-testid="sidebar-updates-badge-providers"
                      className={cn(CHIP_CLASS, "min-w-0 shrink")}
                    >
                      <Icon
                        name={providerUpdateRunning ? "Loading" : "Download"}
                        className={cn(
                          "size-3 shrink-0 text-muted-foreground",
                          providerUpdateRunning && "animate-spin",
                        )}
                      />
                      <span className="flex min-w-0 items-center gap-1 overflow-hidden @max-[30rem]/app-footer:hidden">
                        {staleProviders.map((stale) => {
                          const providerId = stale.provider;

                          const provider = providers?.find(
                            (candidate) => candidate.id === providerId,
                          );

                          const iconInfo = getProviderIconInfo(
                            "agent",
                            providerId,
                            provider ?? null,
                          );

                          if (iconInfo === undefined) {
                            return null;
                          }

                          return (
                            <span
                              key={stale.provider}
                              data-provider-icon={providerId}
                              aria-hidden
                              className="flex size-3 shrink-0 items-center justify-center"
                            >
                              {provider === undefined ? (
                                <iconInfo.icon className="size-3" />
                              ) : (
                                <ProviderIconMark
                                  provider={provider}
                                  icon={iconInfo.icon}
                                  className="size-3"
                                />
                              )}
                            </span>
                          );
                        })}
                      </span>
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="top">{providerLabel}</TooltipContent>
                </Tooltip>
              ) : null}
            </>
          )}
        </SidebarMenuItem>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel("Updates actions")}
      >
        <ContextMenuItem onSelect={openUpdatesSettings}>
          <Icon name="Download" aria-hidden />
          Update details
        </ContextMenuItem>
        {omnyoUpdateAvailable && updateNowState === "offer" && appUpdate ? (
          <ContextMenuItem onSelect={openServerUpdate}>
            <Icon name="Download" aria-hidden />
            {failure === null ? "Update Server" : "Retry Server"}
          </ContextMenuItem>
        ) : null}
        {desktopUpdateReady ? (
          <ContextMenuItem
            onSelect={() => {
              const desktopApi = getOmnyoDesktopInfo();

              if (desktopApi !== null) relaunchIntoDesktopUpdate(desktopApi);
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
  );
}

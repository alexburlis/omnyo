import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import type {
  Host,
  HostAvailability,
  PermissionMode,
  ProviderInfo,
} from "@omnyo/domain";
import type {
  HostPlatform,
  ProviderCliStatusResponse,
} from "@omnyo/host-daemon-contract";
import type {
  HostMacosPermissionsResponse,
  SystemMachineProvider,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import { Card } from "@omnyo/shared-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@omnyo/shared-ui/collapsible";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { MetaChip } from "@omnyo/shared-ui/meta-chip";
import {
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
  LIST_HOVER_TRANSITION,
  REVEALED_CONTENT_MOTION,
} from "@omnyo/shared-ui/motion";
import {
  ResourceContextMenu,
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  targetsResourceAction,
  type ResourceOverflowMenuItem,
} from "@omnyo/shared-ui/resource-list";
import { Switch } from "@omnyo/shared-ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { AddMachineDialog } from "@/components/dialogs/AddMachineDialog";
import {
  MachineHardwareGraphic,
  inferMachineHardwareKind,
} from "@/components/machines/MachineHardwareGraphic";
import { MachineAccessPermissions } from "@/components/machines/MachineAccessPermissions";
import { MachineHealthMonitor } from "@/components/machines/MachineHealthMonitor";
import { MachineIcon, MachineLabel } from "@/components/machines/MachineLabel";
import { machineLifecycleAction } from "@/components/machines/MachineLifecycleActions";
import { MachineReconnectDialog } from "@/components/machines/MachineReconnectDialog";
import { MachineRemoveDialog } from "@/components/machines/MachineRemoveDialog";
import { MachineStatusDot } from "@/components/machines/MachineStatusDot";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { MoveServerDialog } from "@/components/machines/MoveServerDialog";
import {
  machineActions,
  type MachineAction,
} from "@/components/machines/machine-actions";
import {
  machinePhaseLabel,
  machineStatusLabel,
  machineStatusSummary,
  machineStatusTone,
} from "@/components/machines/machine-status";
import { canMoveServerHere } from "@/components/machines/server-move";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import {
  MachineAccessInline,
  machineSharingSummary,
} from "@/components/settings/MachineAccessSettings";
import { MachineRenameDialog } from "@/components/settings/MachineRenameDialog";
import { ProviderIconMark } from "@/components/settings/ProviderIconMark";
import { ShowMoreToggle } from "@/components/settings/ShowMoreToggle";
import { appToast } from "@/components/ui/app-toast";
import {
  SettingsBadge,
  SettingsSection,
} from "@/components/ui/settings-section";
import {
  useRenameHost,
  useResumeHost,
  useRetryHostCleanup,
  useRetryHostUpdate,
  useSetHostAvailability,
  useSuspendHost,
  useUpdateHostPermissionCeiling,
} from "@/hooks/mutations/host-mutations";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useHosts } from "@/hooks/queries/host-queries";
import { useHostsMacosPermissions } from "@/hooks/queries/macos-permissions-queries";
import { macosPermissionsAttentionIssue } from "@/hooks/useMachineAttention";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { useServerMoveStatus } from "@/hooks/queries/server-move-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import {
  useHostProviderCliStatus,
  useSystemConfig,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { getProviderIconInfo } from "@/lib/provider-icon";
import {
  getSettingsMachineRoutePath,
  getSettingsRoutePath,
} from "@/lib/route-paths";
import { useTeamMe } from "@/lib/team";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";

const PERMISSION_MODE_PRESENTATION: Record<
  PermissionMode,
  (typeof PERMISSION_MODE_OPTIONS)[number]
> = Object.fromEntries(
  PERMISSION_MODE_OPTIONS.map((option) => [option.value, option]),
) as Record<PermissionMode, (typeof PERMISSION_MODE_OPTIONS)[number]>;

const PLATFORM_LABELS: Record<HostPlatform, string | null> = {
  darwin: "macOS",
  linux: "Linux",
  wsl: "WSL",
  win32: "Windows",
  unknown: null,
};

const INFERRED_PLATFORM_LABELS: Record<string, HostPlatform> = {
  macOS: "darwin",
  Linux: "linux",
  WSL: "wsl",
  Windows: "win32",
};

interface HostThreadSummary {
  runningCount: number;
  waitingCount: number;
  waitingForHostCount: number;
}

interface MachineConnectorBranch {
  isOnline: boolean;
  isLast: boolean;
}

export interface MachineDisplaySharedProps {
  host: Host;
  isPrimary: boolean;
  isThisMachine: boolean;
  isDefaultTarget?: boolean;
  showTeammateAccess?: boolean;
  platformLabel: string | null;
  projectCount: number;
  runningThreadCount?: number;
  waitingThreadCount?: number;
  waitingForHostCount?: number;
  providerStatus?: ProviderCliStatusResponse;
  providerRoster?: readonly ProviderInfo[];
  macosPermissions?: HostMacosPermissionsResponse | null;
  now: number;
  onRename: () => void;
  onRemove: () => void;
  onReconnect: () => void;
  onRetryUpdate: () => void;
  onSuspend: () => void;
  onResume: () => void;
  onRetryCleanup: () => void;
  onUpdatePermission?: (mode: PermissionMode) => void;
  onSetDefault?: () => void;
  canMoveServerHere: boolean;
  onMoveServerHere: () => void;
  serverMoveEnabled: boolean;
  lifecycleActionPending: boolean;
  retryUpdatePending: boolean;
  permissionPending?: boolean;
  machineProvider: SystemMachineProvider | null;
}

export interface MachineServerCardProps extends MachineDisplaySharedProps {
  onToggleAvailability?: (availability: HostAvailability) => void;
  availabilityPending?: boolean;
  footer?: ReactNode;
}

export interface MachineRowProps extends MachineDisplaySharedProps {
  connectorBranch?: MachineConnectorBranch;
}

function selectPrimaryRowAction(
  actions: readonly MachineAction[],
  host: Host,
  machineProvider: SystemMachineProvider | null,
): MachineAction | null {
  const retryUpdate = actions.find((action) => action.id === "retry-update");

  if (retryUpdate !== undefined) return retryUpdate;

  const reconnect = actions.find((action) => action.id === "reconnect");

  if (reconnect !== undefined) return reconnect;

  const lifecycleKind = machineLifecycleAction(host, machineProvider)?.kind;

  if (lifecycleKind === "retry-cleanup" || lifecycleKind === "resume") {
    const lifecycle = actions.find((action) => action.id === "lifecycle");

    if (lifecycle !== undefined) return lifecycle;
  }

  return null;
}

function resolveHardwareKind(host: Host, platformLabel: string | null) {
  const inferredPlatform =
    platformLabel === null
      ? null
      : (INFERRED_PLATFORM_LABELS[platformLabel] ?? null);

  return inferMachineHardwareKind({
    name: host.name,
    platform: inferredPlatform,
    type: host.type,
  });
}

function MachineErrorDetails({ message }: { message: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="text-xs text-muted-foreground"
    >
      <CollapsibleTrigger
        className={cn(
          "-ml-1 inline-flex cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
          CONTROL_HOVER_TRANSITION,
        )}
      >
        <Icon
          name="ChevronRight"
          aria-hidden
          className={cn(
            "size-3 shrink-0",
            DISCLOSURE_CHEVRON_TRANSITION,
            open && "rotate-90",
          )}
        />
        Error details
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="whitespace-pre-wrap py-1">{message}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function MachinePermissionPicker({
  hostName,
  value,
  disabled,
  onChange,
}: {
  hostName: string;
  value: PermissionMode;
  disabled: boolean;
  onChange?: (mode: PermissionMode) => void;
}) {
  const permission = PERMISSION_MODE_PRESENTATION[value];

  return (
    <OptionPicker
      modal={false}
      align="end"
      label={`Permission limit for ${hostName}`}
      value={value}
      disabled={disabled || onChange === undefined}
      onChange={(next) => onChange?.(next)}
      options={PERMISSION_MODE_OPTIONS.map((option) => ({
        value: option.value,
        label: option.label,
        description: option.description,
        tone: option.tone,
        menuIconName: option.iconName,
      }))}
      trigger={
        <button
          type="button"
          aria-label={`Permission limit for ${hostName}: ${permission.label}`}
          disabled={disabled || onChange === undefined}
          className={cn(
            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded-full px-1.5 text-xs font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
            CONTROL_HOVER_TRANSITION,
            permission.tone === "warning"
              ? "bg-warning/15 text-warning-text hover:bg-warning/25"
              : "bg-state-hover text-muted-foreground hover:bg-state-active hover:text-foreground",
          )}
        >
          <Icon
            name={permission.iconName}
            aria-hidden
            className="size-3 shrink-0"
          />
          <Icon name="ChevronDown" aria-hidden className="size-3 shrink-0" />
        </button>
      }
    />
  );
}

function MachineAgentClis({
  detailPath,
  providerStatus,
  providerRoster,
}: {
  detailPath: string;
  providerStatus: ProviderCliStatusResponse | undefined;
  providerRoster: readonly ProviderInfo[] | undefined;
}) {
  const isOwner = useTeamMe().data?.role === "owner";

  if (providerStatus === undefined) return null;

  const installedEntries = Object.entries(providerStatus).filter(
    ([, status]) => status.installed,
  );

  if (installedEntries.length === 0) {
    return (
      <Link
        to={detailPath}
        data-row-action
        className={cn(
          "rounded-sm text-subtle-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring",
          CONTROL_HOVER_TRANSITION,
        )}
      >
        No agents installed
      </Link>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {installedEntries.map(([providerId, entry]) => {
        const provider = providerRoster?.find(
          (candidate) => candidate.id === providerId,
        );

        const iconInfo = getProviderIconInfo(
          "agent",
          providerId,
          provider ?? null,
        );

        const iconNode = iconInfo ? (
          <span
            data-provider-icon={providerId}
            aria-hidden="true"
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
        ) : null;

        if (isOwner && (entry.needsUpdate || entry.versionUnsupported)) {
          const tooltipText =
            entry.currentVersion && entry.latestVersion
              ? `Installed ${entry.currentVersion}, latest ${entry.latestVersion}`
              : "Update available in Updates";

          return (
            <Tooltip key={providerId}>
              <TooltipTrigger asChild>
                <Link
                  to={getSettingsRoutePath("updates")}
                  data-row-action
                  className={cn(
                    "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-surface-attention px-1.5 text-xs font-medium text-warning-text outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
                    CONTROL_HOVER_TRANSITION,
                  )}
                >
                  {iconNode}
                  <span>{entry.displayName} needs update</span>
                </Link>
              </TooltipTrigger>
              <TooltipContent side="top">{tooltipText}</TooltipContent>
            </Tooltip>
          );
        }

        return (
          <MetaChip
            key={providerId}
            tone="neutral"
            description={
              entry.currentVersion
                ? `${entry.displayName} ${entry.currentVersion}`
                : entry.displayName
            }
            label={
              <span className="inline-flex items-center gap-1">
                {iconNode}
                <span>{entry.displayName}</span>
              </span>
            }
          />
        );
      })}
    </span>
  );
}

function MachineSharingBadge({ host }: { host: Host }) {
  const summary = machineSharingSummary(host);

  if (summary === null || !summary.shared) return null;

  return <SettingsBadge>{summary.label.toLowerCase()}</SettingsBadge>;
}

function MachineSecondaryLine({
  host,
  detailPath,
  projectCount,
  runningThreadCount,
  waitingThreadCount,
  waitingForHostCount,
  providerStatus,
  providerRoster,
}: {
  host: Host;
  detailPath: string;
  projectCount: number;
  runningThreadCount: number;
  waitingThreadCount: number;
  waitingForHostCount: number;
  providerStatus: ProviderCliStatusResponse | undefined;
  providerRoster: readonly ProviderInfo[] | undefined;
}) {
  const isOnline = host.status === "connected";

  const isCleanupFailed =
    machinePhaseLabel(host.lifecycle) === "Cleanup failed";

  const projectLabel = `${projectCount} ${projectCount === 1 ? "project" : "projects"}`;

  if (isCleanupFailed) {
    return (
      <div className="space-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-destructive-text">Cleanup failed</span>
          {projectCount > 0 ? (
            <span className="text-subtle-foreground">{projectLabel}</span>
          ) : null}
        </div>
        {host.lifecycle.message ? (
          <div data-row-action>
            <MachineErrorDetails message={host.lifecycle.message} />
          </div>
        ) : null}
      </div>
    );
  }

  if (isOnline) {
    const cliElement =
      host.type === "persistent" && providerStatus !== undefined ? (
        <MachineAgentClis
          detailPath={detailPath}
          providerStatus={providerStatus}
          providerRoster={providerRoster}
        />
      ) : null;

    const workloadItems: ReactNode[] = [];

    if (runningThreadCount > 0) {
      workloadItems.push(
        <span
          key="running"
          className="inline-flex items-center gap-1 text-foreground tabular-nums"
        >
          <StatusDot tone="active" />
          {runningThreadCount} running
        </span>,
      );
    }

    if (waitingThreadCount > 0) {
      workloadItems.push(
        <span key="waiting" className="tabular-nums">
          {waitingThreadCount} waiting
        </span>,
      );
    }

    if (projectCount > 0) {
      workloadItems.push(<span key="projects">{projectLabel}</span>);
    } else if (runningThreadCount === 0 && waitingThreadCount === 0) {
      workloadItems.push(<span key="idle">idle</span>);
    }

    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle-foreground">
        {cliElement}
        {cliElement !== null && workloadItems.length > 0 ? (
          <span aria-hidden="true">·</span>
        ) : null}
        {workloadItems.map((item, index) => (
          <span key={index} className="inline-flex items-center gap-2">
            {index > 0 ? <span aria-hidden="true">·</span> : null}
            {item}
          </span>
        ))}
      </div>
    );
  }

  if (waitingForHostCount === 0 && projectCount === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-subtle-foreground">
      {waitingForHostCount > 0 ? (
        <span className="text-warning-text tabular-nums">
          {waitingForHostCount} {waitingForHostCount === 1 ? "chat" : "chats"}{" "}
          waiting for this machine
        </span>
      ) : null}
      {waitingForHostCount > 0 && projectCount > 0 ? (
        <span aria-hidden="true">·</span>
      ) : null}
      {projectCount > 0 ? <span>{projectLabel}</span> : null}
    </div>
  );
}

export function MachineServerCard({
  host,
  isPrimary,
  isThisMachine,
  isDefaultTarget = false,
  showTeammateAccess = false,
  platformLabel,
  projectCount,
  runningThreadCount = 0,
  waitingThreadCount = 0,
  waitingForHostCount = 0,
  providerStatus,
  providerRoster,
  macosPermissions,
  now,
  onRename,
  onRemove,
  onReconnect,
  onRetryUpdate,
  onSuspend,
  onResume,
  onRetryCleanup,
  onUpdatePermission,
  onSetDefault,
  canMoveServerHere,
  onMoveServerHere,
  serverMoveEnabled,
  lifecycleActionPending,
  retryUpdatePending,
  permissionPending = false,
  onToggleAvailability,
  availabilityPending = false,
  machineProvider,
  footer,
}: MachineServerCardProps) {
  const navigate = useNavigate();
  const detailPath = getSettingsMachineRoutePath(host.id);
  const isOnline = host.status === "connected";
  const hardwareKind = resolveHardwareKind(host, platformLabel);

  const actions = machineActions({
    host,
    machineProvider,
    isPrimary,
    canMoveServerHere,
    serverMoveEnabled,
    lifecycleActionPending,
    retryUpdatePending,
    onRename,
    onReconnect,
    onRetryUpdate,
    onSuspend,
    onResume,
    onRetryCleanup,
    onMoveServerHere,
    onSetDefault,
    onRemove,
  });

  const primaryAction = selectPrimaryRowAction(actions, host, machineProvider);

  const permissionsAttention = macosPermissionsAttentionIssue(
    host,
    macosPermissions,
  );

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: `Open ${host.name}`,
      icon: "ExternalLink",
      onSelect: () => navigate(detailPath),
    },
    ...(onToggleAvailability !== undefined
      ? [
          {
            label:
              host.availability !== "away"
                ? "Stop running agents"
                : "Allow running agents",
            icon: "Power" as const,
            disabled: availabilityPending,
            onSelect: () =>
              onToggleAvailability(
                host.availability !== "away" ? "away" : "available",
              ),
          },
        ]
      : []),
    ...(actions.length > 0 ? [{ kind: "separator" as const }, ...actions] : []),
  ];

  return (
    <Card
      variant="default"
      data-server-card="true"
      className="overflow-hidden rounded-xl"
    >
      <ResourceContextMenu label={host.name} items={contextMenuItems}>
        <div
          data-machine-row
          onClick={(event) => {
            if (targetsResourceAction(event)) return;
            navigate(detailPath);
          }}
          className="group grid cursor-pointer grid-cols-1 gap-3 p-3.5 @min-[36rem]/settings:grid-cols-[3.5rem_minmax(0,1fr)_auto] @min-[36rem]/settings:items-start"
        >
          <div className="flex h-12 w-14 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/30">
            <MachineHardwareGraphic
              kind={hardwareKind}
              size="card"
              online={isOnline}
              active={runningThreadCount > 0}
              isServer
            />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="text-[11px] leading-none text-subtle-foreground">
              Server
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <Link
                to={detailPath}
                {...getSettingsRouteIntent(detailPath)}
                aria-label={`Open ${host.name}`}
                className="min-w-0 truncate rounded-sm text-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
              >
                <MachineLabel
                  host={host}
                  machineProvider={machineProvider}
                  showIcon={false}
                />
              </Link>
              {isThisMachine ? (
                <SettingsBadge>this machine</SettingsBadge>
              ) : null}
              {isDefaultTarget ? <SettingsBadge>default</SettingsBadge> : null}
              {showTeammateAccess ? <MachineSharingBadge host={host} /> : null}
              <MachineStatusDot
                tone={machineStatusTone(host)}
                label={machineStatusSummary(host)}
                className="ml-1"
                decorative
              />
              <span className="text-xs text-subtle-foreground">
                {machineStatusLabel({ host, now })}
              </span>
              {platformLabel !== null ? (
                <>
                  <span
                    aria-hidden="true"
                    className="text-xs text-subtle-foreground"
                  >
                    ·
                  </span>
                  <span className="text-xs text-subtle-foreground">
                    {platformLabel}
                  </span>
                </>
              ) : null}
            </div>
            <MachineSecondaryLine
              host={host}
              detailPath={detailPath}
              projectCount={projectCount}
              runningThreadCount={runningThreadCount}
              waitingThreadCount={waitingThreadCount}
              waitingForHostCount={waitingForHostCount}
              providerStatus={providerStatus}
              providerRoster={providerRoster}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 @min-[36rem]/settings:flex-nowrap @min-[36rem]/settings:justify-end">
            <div
              data-row-action
              className="flex flex-wrap items-center gap-2 @min-[36rem]/settings:flex-nowrap"
            >
              {primaryAction ? (
                <Button
                  type="button"
                  size="xs"
                  variant="soft"
                  disabled={primaryAction.disabled}
                  onClick={primaryAction.onSelect}
                >
                  {primaryAction.label}
                </Button>
              ) : null}
              <label className="flex w-full cursor-pointer items-center gap-1.5 text-xs text-subtle-foreground @min-[36rem]/settings:w-auto">
                <span>Runs agents</span>
                <Switch
                  aria-label={`Run agents on ${host.name}`}
                  checked={host.availability !== "away"}
                  disabled={
                    availabilityPending || onToggleAvailability === undefined
                  }
                  onCheckedChange={(checked) =>
                    onToggleAvailability?.(checked ? "available" : "away")
                  }
                />
              </label>
              <MachinePermissionPicker
                hostName={host.name}
                value={host.maxPermissionMode}
                disabled={permissionPending}
                onChange={onUpdatePermission}
              />
              <ResourceOverflowMenu
                label={`${host.name} actions`}
                items={actions}
              />
            </div>
            <span className="flex size-5 shrink-0 items-center justify-center">
              <ResourceRowDetailChevron />
            </span>
          </div>
        </div>
      </ResourceContextMenu>
      {permissionsAttention !== null ? (
        <div
          data-row-action
          className="border-t border-border/70 px-3.5 py-2 text-xs"
        >
          <Notice
            variant="bare"
            tone="warning"
            actions={
              <Button asChild size="xs" variant="soft">
                <Link to={permissionsAttention.targetPath ?? detailPath}>
                  Review permissions
                  <Icon name="ArrowRight" />
                </Link>
              </Button>
            }
          >
            {permissionsAttention.label}
          </Notice>
        </div>
      ) : null}
      <div
        data-row-action
        className="border-t border-border/70 px-3.5 py-2 text-xs"
      >
        {footer ?? <MachineAccessInline />}
      </div>
    </Card>
  );
}

export function MachineRowContent({
  host,
  isPrimary,
  isThisMachine,
  isDefaultTarget = false,
  showTeammateAccess = false,
  platformLabel,
  projectCount,
  runningThreadCount = 0,
  waitingThreadCount = 0,
  waitingForHostCount = 0,
  providerStatus,
  providerRoster,
  macosPermissions,
  now,
  onRename,
  onRemove,
  onReconnect,
  onRetryUpdate,
  onSuspend,
  onResume,
  onRetryCleanup,
  onUpdatePermission,
  onSetDefault,
  canMoveServerHere,
  onMoveServerHere,
  serverMoveEnabled,
  lifecycleActionPending,
  retryUpdatePending,
  permissionPending = false,
  machineProvider,
  connectorBranch,
}: MachineRowProps) {
  const navigate = useNavigate();
  const detailPath = getSettingsMachineRoutePath(host.id);
  const isOnline = host.status === "connected";
  const hardwareKind = resolveHardwareKind(host, platformLabel);

  const actions = machineActions({
    host,
    machineProvider,
    isPrimary,
    canMoveServerHere,
    serverMoveEnabled,
    lifecycleActionPending,
    retryUpdatePending,
    onRename,
    onReconnect,
    onRetryUpdate,
    onSuspend,
    onResume,
    onRetryCleanup,
    onMoveServerHere,
    onSetDefault,
    onRemove,
  });

  const primaryAction = selectPrimaryRowAction(actions, host, machineProvider);

  const permissionsAttention = macosPermissionsAttentionIssue(
    host,
    macosPermissions,
  );

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: `Open ${host.name}`,
      icon: "ExternalLink",
      onSelect: () => navigate(detailPath),
    },
    ...(actions.length > 0 ? [{ kind: "separator" as const }, ...actions] : []),
  ];

  return (
    <ResourceContextMenu label={host.name} items={contextMenuItems}>
      <div
        data-machine-row
        onClick={(event) => {
          if (targetsResourceAction(event)) return;
          navigate(detailPath);
        }}
        className={cn(
          "group relative grid cursor-pointer grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-x-2 gap-y-2 px-3 py-2.5 first:rounded-t-xl last:rounded-b-xl hover:bg-state-hover @min-[36rem]/settings:grid-cols-[2rem_minmax(0,1fr)_auto] @min-[36rem]/settings:items-center @min-[36rem]/settings:gap-x-2.5",
          LIST_HOVER_TRANSITION,
        )}
      >
        {connectorBranch ? (
          <>
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute top-0 -left-4 hidden border-l border-border @min-[36rem]/settings:block",
                connectorBranch.isLast ? "bottom-1/2" : "bottom-0",
              )}
            />
            <span
              aria-hidden="true"
              data-connector-branch={
                connectorBranch.isOnline ? "solid" : "dashed"
              }
              className={cn(
                "pointer-events-none absolute -left-4 top-1/2 hidden w-4 border-t border-border @min-[36rem]/settings:block",
                !connectorBranch.isOnline && "border-dashed",
              )}
            />
          </>
        ) : null}

        <div className="flex size-7 shrink-0 items-center justify-center @min-[36rem]/settings:size-8">
          {host.type === "ephemeral" ? (
            <MachineIcon
              host={host}
              machineProvider={machineProvider}
              className={cn("size-4", !isOnline && "text-subtle-foreground")}
            />
          ) : (
            <MachineHardwareGraphic
              kind={hardwareKind}
              size="row"
              online={isOnline}
              active={runningThreadCount > 0}
            />
          )}
        </div>

        <div className="min-w-0 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <Link
              to={detailPath}
              {...getSettingsRouteIntent(detailPath)}
              aria-label={`Open ${host.name}`}
              className="min-w-0 truncate rounded-sm text-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
            >
              <MachineLabel
                host={host}
                machineProvider={machineProvider}
                showIcon={false}
              />
            </Link>
            {isThisMachine ? <SettingsBadge>this machine</SettingsBadge> : null}
            {isDefaultTarget ? <SettingsBadge>default</SettingsBadge> : null}
            {host.type === "persistent" && host.availability === "away" ? (
              <SettingsBadge>away</SettingsBadge>
            ) : null}
            {showTeammateAccess ? <MachineSharingBadge host={host} /> : null}
            <MachineStatusDot
              tone={machineStatusTone(host)}
              label={machineStatusSummary(host)}
              className="ml-1"
              decorative
            />
            <span className="text-xs text-subtle-foreground">
              {machineStatusLabel({ host, now })}
            </span>
            {platformLabel !== null ? (
              <>
                <span
                  aria-hidden="true"
                  className="text-xs text-subtle-foreground"
                >
                  ·
                </span>
                <span className="text-xs text-subtle-foreground">
                  {platformLabel}
                </span>
              </>
            ) : null}
          </div>
          <MachineSecondaryLine
            host={host}
            detailPath={detailPath}
            projectCount={projectCount}
            runningThreadCount={runningThreadCount}
            waitingThreadCount={waitingThreadCount}
            waitingForHostCount={waitingForHostCount}
            providerStatus={providerStatus}
            providerRoster={providerRoster}
          />
        </div>

        <div className="col-start-2 flex flex-wrap items-center justify-between gap-1.5 @min-[36rem]/settings:col-start-3 @min-[36rem]/settings:flex-nowrap @min-[36rem]/settings:justify-end">
          <div
            data-row-action
            className="flex flex-wrap items-center gap-1.5 @min-[36rem]/settings:flex-nowrap"
          >
            {primaryAction ? (
              <Button
                type="button"
                size="xs"
                variant="soft"
                disabled={primaryAction.disabled}
                onClick={primaryAction.onSelect}
              >
                {primaryAction.label}
              </Button>
            ) : null}
            {host.type === "persistent" ? (
              <MachinePermissionPicker
                hostName={host.name}
                value={host.maxPermissionMode}
                disabled={permissionPending}
                onChange={onUpdatePermission}
              />
            ) : null}
            <ResourceOverflowMenu
              label={`${host.name} actions`}
              items={actions}
            />
          </div>
          <span className="flex size-5 shrink-0 items-center justify-center">
            <ResourceRowDetailChevron />
          </span>
        </div>
        {permissionsAttention !== null ? (
          <div
            data-row-action
            className="col-span-full border-t border-border/60 pt-2"
          >
            <Notice
              variant="bare"
              tone="warning"
              actions={
                <Button asChild size="xs" variant="soft">
                  <Link to={permissionsAttention.targetPath ?? detailPath}>
                    Review permissions
                    <Icon name="ArrowRight" />
                  </Link>
                </Button>
              }
            >
              {permissionsAttention.label}
            </Notice>
          </div>
        ) : null}
      </div>
    </ResourceContextMenu>
  );
}

function ServerCardWithCliStatus(
  props: Omit<MachineServerCardProps, "providerStatus">,
) {
  const canCheck =
    props.host.status === "connected" && props.host.type === "persistent";

  const cliQuery = useHostProviderCliStatus({
    hostId: props.host.id,
    enabled: canCheck,
  });

  return (
    <MachineServerCard
      {...props}
      providerStatus={canCheck ? cliQuery.data : undefined}
    />
  );
}

function MachineRowWithCliStatus(
  props: Omit<MachineRowProps, "providerStatus">,
) {
  const canCheck =
    props.host.status === "connected" && props.host.type === "persistent";

  const cliQuery = useHostProviderCliStatus({
    hostId: props.host.id,
    enabled: canCheck,
  });

  return (
    <MachineRowContent
      {...props}
      providerStatus={canCheck ? cliQuery.data : undefined}
    />
  );
}

function isAttentionHost(host: Host): boolean {
  const tone = machineStatusTone(host);

  return tone === "failed" || tone === "attention";
}

function isOfflineNonAttentionHost(host: Host): boolean {
  return host.status !== "connected" && !isAttentionHost(host);
}

export function MachinesSettingsSection() {
  const teamMeQuery = useTeamMe();
  const teamMe = teamMeQuery.data;
  const isOwner = teamMe?.role === "owner" && !teamMeQuery.isLoading;
  const systemConfig = useSystemConfig();
  const updateGeneralSettings = useUpdateGeneralSettings();
  const hostsQuery = useHosts({ includeCreating: true });
  const { providers: machineProviders } = useSystemMachineProviders();
  const { localDaemonHostId, platform: localDaemonPlatform } = useHostDaemon();
  const sidebarNavigationQuery = useSidebarNavigation();
  const providerRosterQuery = useSystemProviders();
  const renameHost = useRenameHost();
  const retryHostUpdate = useRetryHostUpdate();
  const suspendHost = useSuspendHost();
  const resumeHost = useResumeHost();
  const retryHostCleanup = useRetryHostCleanup();
  const setHostAvailability = useSetHostAvailability();
  const updateHostPermissionCeiling = useUpdateHostPermissionCeiling();
  const serverMoveStatus = useServerMoveStatus({ enabled: isOwner });
  usePageBackgroundRefresh(
    "settings-machines",
    hostsQuery.isFetching ||
      providerRosterQuery.isFetching ||
      serverMoveStatus.isFetching,
  );
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [showOfflineMachines, setShowOfflineMachines] = useState(false);
  const [showSandboxes, setShowSandboxes] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Host | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Host | null>(null);

  const [reconnectTargetId, setReconnectTargetId] = useState<string | null>(
    null,
  );

  const [moveServerTarget, setMoveServerTarget] = useState<Host | null>(null);

  const hosts = hostsQuery.data;

  const macosPermissionsByHost = useHostsMacosPermissions(hosts ?? [], {
    enabled: !hostsQuery.isLoading,
  });

  const serverPrimaryHostId = systemConfig.data?.primaryHostId ?? null;
  const serverMoveEnabled = systemConfig.data?.experiments.serverMove ?? false;
  const serverMove = serverMoveStatus.data?.move ?? null;

  const defaultThreadMachineId =
    systemConfig.data?.generalSettings.defaultThreadMachineId ?? null;

  const projects = sidebarNavigationQuery.data?.projects;
  const personalProject = sidebarNavigationQuery.data?.personalProject;
  const providerRoster = providerRosterQuery.data;

  const projectCountByHostId = useMemo(() => {
    const counts = new Map<string, number>();

    for (const project of projects ?? []) {
      const hostIds = new Set(project.sources.map((source) => source.hostId));

      for (const hostId of hostIds) {
        counts.set(hostId, (counts.get(hostId) ?? 0) + 1);
      }
    }

    return counts;
  }, [projects]);

  const activeThreadsByHostId = useMemo(() => {
    const summaries = new Map<string, HostThreadSummary>();

    const allProjects = [
      ...(projects ?? []),
      ...(personalProject ? [personalProject] : []),
    ];

    const ensureSummary = (hostId: string): HostThreadSummary => {
      const existing = summaries.get(hostId);

      if (existing) return existing;

      const created: HostThreadSummary = {
        runningCount: 0,
        waitingCount: 0,
        waitingForHostCount: 0,
      };

      summaries.set(hostId, created);

      return created;
    };

    for (const project of allProjects) {
      for (const thread of project.threads) {
        if (!thread.environmentHostId) continue;

        const isWaitingForHost =
          thread.runtime.displayStatus === "waiting-for-host";

        const isWaitingForUser =
          thread.hasPendingInteraction ||
          thread.attention?.kind === "required-answer";

        const isRunning =
          thread.status === "active" ||
          thread.runtime.displayStatus === "active";

        if (!isWaitingForHost && !isWaitingForUser && !isRunning) continue;

        const summary = ensureSummary(thread.environmentHostId);

        if (isWaitingForHost) {
          summary.waitingForHostCount += 1;
        } else if (isWaitingForUser) {
          summary.waitingCount += 1;
        } else if (isRunning) {
          summary.runningCount += 1;
        }
      }
    }

    return summaries;
  }, [projects, personalProject]);

  const now = Date.now();
  const primaryHostPlatform = systemConfig.data?.primaryHostPlatform ?? null;

  const persistentHosts = useMemo(
    () => hosts?.filter((host) => host.type === "persistent"),
    [hosts],
  );

  const primaryHost =
    serverPrimaryHostId !== null
      ? (persistentHosts?.find((host) => host.id === serverPrimaryHostId) ??
        null)
      : null;

  const connectedPersistentHosts = useMemo(() => {
    if (!persistentHosts) return [];

    const others = primaryHost
      ? persistentHosts.filter((host) => host.id !== primaryHost.id)
      : persistentHosts;

    return [...others].sort((a, b) => {
      const rank = (candidate: Host): number => {
        if (isAttentionHost(candidate)) return 0;

        if (candidate.status === "connected") return 1;

        return 2;
      };

      const rankDiff = rank(a) - rank(b);

      if (rankDiff !== 0) return rankDiff;

      if (a.status === "connected" && b.status === "connected") {
        const runDiff =
          (activeThreadsByHostId.get(b.id)?.runningCount ?? 0) -
          (activeThreadsByHostId.get(a.id)?.runningCount ?? 0);

        if (runDiff !== 0) return runDiff;
      }

      if (a.status !== "connected" && b.status !== "connected") {
        const seenDiff = (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0);

        if (seenDiff !== 0) return seenDiff;
      }

      return a.name.localeCompare(b.name);
    });
  }, [persistentHosts, primaryHost, activeThreadsByHostId]);

  const collapsedOfflineHosts = useMemo(
    () => connectedPersistentHosts.filter(isOfflineNonAttentionHost),
    [connectedPersistentHosts],
  );

  const shouldCollapseOffline =
    (persistentHosts?.length ?? 0) > 6 && collapsedOfflineHosts.length >= 3;

  const displayedConnectedHosts = useMemo(() => {
    if (!shouldCollapseOffline || showOfflineMachines) {
      return connectedPersistentHosts;
    }

    return connectedPersistentHosts.filter(
      (host) => !isOfflineNonAttentionHost(host),
    );
  }, [shouldCollapseOffline, showOfflineMachines, connectedPersistentHosts]);

  const sandboxHosts = hosts?.filter((host) => host.type === "ephemeral");
  const showThisMachineBadge = (persistentHosts?.length ?? 0) > 1;

  const machineProviderById = useMemo(
    () =>
      new Map(
        (machineProviders ?? []).map((provider) => [provider.id, provider]),
      ),
    [machineProviders],
  );

  const buildSharedProps = (
    host: Host,
  ): Omit<MachineDisplaySharedProps, "providerStatus"> => {
    const isPrimary = host.id === serverPrimaryHostId;
    const threadSummary = activeThreadsByHostId.get(host.id);

    return {
      host,
      isPrimary,
      isThisMachine: showThisMachineBadge && host.id === localDaemonHostId,
      isDefaultTarget: defaultThreadMachineId === host.id,
      showTeammateAccess:
        teamMe !== undefined && (teamMe.hasTeam || teamMe.connectPaired),
      platformLabel:
        host.id === localDaemonHostId && localDaemonPlatform !== null
          ? PLATFORM_LABELS[localDaemonPlatform]
          : isPrimary && primaryHostPlatform !== null
            ? PLATFORM_LABELS[primaryHostPlatform]
            : null,
      projectCount: projectCountByHostId.get(host.id) ?? 0,
      macosPermissions: macosPermissionsByHost.get(host.id) ?? null,
      runningThreadCount: threadSummary?.runningCount ?? 0,
      waitingThreadCount: threadSummary?.waitingCount ?? 0,
      waitingForHostCount: threadSummary?.waitingForHostCount ?? 0,
      providerRoster,
      now,
      onRename: () => {
        renameHost.reset();
        setRenameTarget(host);
      },
      onRemove: () => {
        setRemoveTarget(host);
      },
      onReconnect: () => {
        setReconnectTargetId(host.id);
      },
      onRetryUpdate: () =>
        retryHostUpdate.mutate(host.id, {
          onSuccess: () => {
            appToast.success(`Update retry requested for ${host.name}`);
          },
        }),
      retryUpdatePending:
        retryHostUpdate.isPending && retryHostUpdate.variables === host.id,
      onSuspend: () =>
        suspendHost.mutate(host.id, {
          onSuccess: () => appToast.success(`${host.name} suspended`),
        }),
      onResume: () =>
        resumeHost.mutate(host.id, {
          onSuccess: () => appToast.success(`${host.name} resumed`),
        }),
      onRetryCleanup: () =>
        retryHostCleanup.mutate(host.id, {
          onSuccess: () => appToast.success(`Cleanup retried for ${host.name}`),
        }),
      onUpdatePermission:
        host.type === "persistent"
          ? (maxPermissionMode) =>
              updateHostPermissionCeiling.mutate(
                { hostId: host.id, maxPermissionMode },
                {
                  onError: (error) => {
                    showMutationErrorToast({
                      error,
                      fallbackMessage: `Couldn't change the permission limit for ${host.name}.`,
                    });
                  },
                },
              )
          : undefined,
      permissionPending: false,
      onSetDefault:
        isOwner &&
        host.type === "persistent" &&
        systemConfig.data !== undefined &&
        defaultThreadMachineId !== host.id
          ? () =>
              updateGeneralSettings.mutate({
                defaultThreadMachineId: host.id,
              })
          : undefined,
      canMoveServerHere:
        isOwner &&
        systemConfig.data !== undefined &&
        canMoveServerHere({
          host,
          primaryHostId: serverPrimaryHostId,
          move: serverMove,
          serverMoveEnabled,
        }),
      onMoveServerHere: () => setMoveServerTarget(host),
      serverMoveEnabled,
      lifecycleActionPending:
        (suspendHost.isPending && suspendHost.variables === host.id) ||
        (resumeHost.isPending && resumeHost.variables === host.id) ||
        (retryHostCleanup.isPending && retryHostCleanup.variables === host.id),
      machineProvider:
        host.machineProviderId === null
          ? null
          : (machineProviderById.get(host.machineProviderId) ?? null),
    };
  };

  return (
    <>
      <SettingsSection
        title="Machines"
        description="Your chats and settings are stored on the server. Your other machines connect to it to run agents."
        bodyClassName="space-y-3 border-0 bg-transparent p-0"
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => setAddDialogOpen(true)}
          >
            <Icon name="Plus" className="size-3.5" />
            Add a machine
          </Button>
        }
      >
        {isOwner && hosts && hosts.length > 0 ? (
          <MachineHealthMonitor hosts={hosts} />
        ) : null}
        {hosts === undefined ? (
          <div className="min-h-5">
            <DelayedLoading>
              <p className="text-sm text-muted-foreground">Loading…</p>
            </DelayedLoading>
          </div>
        ) : persistentHosts === undefined || persistentHosts.length === 0 ? (
          <p className="text-sm text-subtle-foreground">No machines yet.</p>
        ) : (
          <div className="space-y-3">
            {primaryHost !== null ? (
              <ServerCardWithCliStatus
                {...buildSharedProps(primaryHost)}
                availabilityPending={false}
                onToggleAvailability={(availability) =>
                  setHostAvailability.mutate(
                    { hostId: primaryHost.id, availability },
                    {
                      onError: (error) => {
                        showMutationErrorToast({
                          error,
                          fallbackMessage: `Couldn't change ${primaryHost.name}'s availability.`,
                        });
                      },
                    },
                  )
                }
              />
            ) : isOwner ? (
              <Card variant="flat" className="px-3.5 py-2 text-xs">
                <MachineAccessInline />
              </Card>
            ) : null}

            {primaryHost !== null && connectedPersistentHosts.length === 0 ? (
              <p className="px-1 text-xs text-subtle-foreground">
                Only this machine is connected. Add a Mac or Linux machine to
                run agents on it too.
              </p>
            ) : null}

            {connectedPersistentHosts.length > 0 ? (
              <div className="space-y-1.5">
                <div
                  className={cn(
                    "relative flex flex-wrap items-center justify-between gap-2 text-xs text-subtle-foreground",
                    primaryHost !== null && "@min-[36rem]/settings:ml-7",
                  )}
                >
                  {primaryHost !== null &&
                  displayedConnectedHosts.length > 0 ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-3 -bottom-2 -left-[15px] hidden border-l border-border @min-[36rem]/settings:block"
                    />
                  ) : null}
                  <span className="text-[11px] text-subtle-foreground">
                    Connected machines
                  </span>
                  {isOwner && persistentHosts.length > 1 ? (
                    <div className="flex items-center gap-1.5">
                      <span>New chats start on</span>
                      <OptionPicker
                        modal={false}
                        align="end"
                        label="New chats start on"
                        value={defaultThreadMachineId ?? "automatic"}
                        options={[
                          { value: "automatic", label: "Automatic" },
                          ...persistentHosts.map((host) => ({
                            value: host.id,
                            label: host.name,
                          })),
                        ]}
                        disabled={!systemConfig.data}
                        onChange={(value) =>
                          updateGeneralSettings.mutate({
                            defaultThreadMachineId:
                              value === "automatic" ? null : value,
                          })
                        }
                        className="h-6 px-1.5 text-xs font-medium text-foreground"
                      />
                    </div>
                  ) : null}
                </div>

                <div
                  className={cn(
                    "space-y-2",
                    primaryHost !== null && "@min-[36rem]/settings:pl-7",
                  )}
                >
                  {displayedConnectedHosts.length > 0 ? (
                    <Card
                      variant="flat"
                      className="divide-y divide-border/60 rounded-xl"
                    >
                      {displayedConnectedHosts.map((host, index) => (
                        <MachineRowWithCliStatus
                          key={host.id}
                          {...buildSharedProps(host)}
                          connectorBranch={
                            primaryHost !== null
                              ? {
                                  isOnline: host.status === "connected",
                                  isLast:
                                    index ===
                                    displayedConnectedHosts.length - 1,
                                }
                              : undefined
                          }
                        />
                      ))}
                    </Card>
                  ) : null}

                  {shouldCollapseOffline ? (
                    <ShowMoreToggle
                      expanded={showOfflineMachines}
                      onExpandedChange={setShowOfflineMachines}
                      collapsedLabel={`Show ${collapsedOfflineHosts.length} offline machines`}
                      expandedLabel="Hide offline machines"
                    />
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        )}

        {sandboxHosts !== undefined && sandboxHosts.length > 0 ? (
          <div className="space-y-2">
            <ShowMoreToggle
              expanded={showSandboxes}
              onExpandedChange={setShowSandboxes}
              collapsedLabel={`Show cloud sandboxes (${sandboxHosts.length})`}
              expandedLabel="Hide cloud sandboxes"
            />
            {showSandboxes ? (
              <Card
                variant="flat"
                className={cn(
                  "divide-y divide-border/60 rounded-xl",
                  REVEALED_CONTENT_MOTION,
                )}
              >
                {sandboxHosts.map((host) => (
                  <MachineRowWithCliStatus
                    key={host.id}
                    {...buildSharedProps(host)}
                  />
                ))}
              </Card>
            ) : null}
          </div>
        ) : null}
      </SettingsSection>

      {isOwner && teamMeQuery.isSuccess ? (
        <MachineAccessPermissions
          key={teamMe.userId}
          ownerId={teamMe.userId}
          hosts={hosts ?? []}
        />
      ) : null}

      <AddMachineDialog open={addDialogOpen} onOpenChange={setAddDialogOpen} />

      <MachineRenameDialog
        target={renameTarget}
        pending={false}
        errorMessage={null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        onRename={(host, name) => {
          setRenameTarget(null);
          renameHost.mutate({ hostId: host.id, name });
        }}
      />

      <MachineReconnectDialog
        target={hosts?.find((host) => host.id === reconnectTargetId) ?? null}
        onOpenChange={(open) => {
          if (!open) setReconnectTargetId(null);
        }}
      />

      <MachineRemoveDialog
        target={removeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
      />

      <MoveServerDialog
        target={moveServerTarget}
        onOpenChange={(open) => {
          if (!open) setMoveServerTarget(null);
        }}
      />
    </>
  );
}

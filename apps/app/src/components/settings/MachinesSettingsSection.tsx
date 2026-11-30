import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Host, PermissionMode } from "@omnyo/domain";
import type { SystemMachineProvider } from "@omnyo/server-contract";
import type { HostPlatform } from "@omnyo/host-daemon-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@omnyo/shared-ui/collapsible";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import {
  CARD_LIFT_CLASS,
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
  REVEALED_CONTENT_MOTION,
} from "@omnyo/shared-ui/motion";
import { ShowMoreToggle } from "@/components/settings/ShowMoreToggle";
import {
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  targetsResourceAction,
} from "@omnyo/shared-ui/resource-list";
import { AddMachineDialog } from "@/components/dialogs/AddMachineDialog";
import { AttentionBanner } from "@/components/ui/attention-banner";
import { appToast } from "@/components/ui/app-toast";
import { machineActions } from "@/components/machines/machine-actions";
import {
  ControlSurfacesStrip,
  MachineHardwareGraphic,
  inferMachineHardwareKind,
} from "@/components/machines/MachineHardwareGraphic";
import { MachineReconnectDialog } from "@/components/machines/MachineReconnectDialog";
import { MachineRemoveDialog } from "@/components/machines/MachineRemoveDialog";
import { MachineRenameDialog } from "@/components/settings/MachineRenameDialog";
import { MachineStatusDot } from "@/components/machines/MachineStatusDot";
import { MoveServerDialog } from "@/components/machines/MoveServerDialog";
import {
  machineStatusLabel,
  machineStatusSummary,
  machineStatusTone,
} from "@/components/machines/machine-status";
import { canMoveServerHere } from "@/components/machines/server-move";
import { MachineLabel } from "@/components/machines/MachineLabel";
import { OnboardingMark } from "@/components/onboarding/OnboardingMark";
import {
  SettingsBadge,
  SettingsSection,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import {
  useRenameHost,
  useResumeHost,
  useRetryHostCleanup,
  useRetryHostUpdate,
  useSuspendHost,
} from "@/hooks/mutations/host-mutations";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { useServerMoveStatus } from "@/hooks/queries/server-move-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { machineAttentionIssue } from "@/hooks/useMachineAttention";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { getSettingsMachineRoutePath } from "@/lib/route-paths";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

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
  activeTitle: string | null;
}

function resolveConnectionRouteLabel(
  serverAccess:
    | NonNullable<ReturnType<typeof useSystemConfig>["data"]>["serverAccess"]
    | undefined,
): string {
  if (!serverAccess) return "Direct link";

  const active = serverAccess.providers.find(
    (provider) => provider.id === serverAccess.defaultProviderId,
  );

  if (active && active.id !== "direct") {
    const serverUrl =
      active.availability?.status === "available"
        ? active.availability.serverUrl
        : undefined;

    if (serverUrl) {
      try {
        const host = new URL(serverUrl).host;

        return `${active.displayName} · ${host}`;
      } catch {
        return active.displayName;
      }
    }

    return active.displayName;
  }

  return active?.displayName ?? "Direct";
}

function machineRoleSubtitle(args: { host: Host; isPrimary: boolean }): string {
  if (args.host.type === "ephemeral") return "Cloud sandbox";

  if (args.isPrimary && args.host.availability === "away") return "Server only";

  if (args.isPrimary) return "Server + runs agents";

  if (args.host.status === "connected") return "Runs agents";

  return "Execution machine";
}

interface MachineRowProps {
  host: Host;
  isPrimary: boolean;
  isThisMachine: boolean;
  showServerBadge: boolean;
  platformLabel: string | null;
  projectCount: number;
  runningThreadCount?: number;
  activeThreadTitle?: string | null;
  now: number;
  onRename: () => void;
  onRemove: () => void;
  onReconnect: () => void;
  onRetryUpdate: () => void;
  onSuspend: () => void;
  onResume: () => void;
  onRetryCleanup: () => void;
  canMoveServerHere: boolean;
  onMoveServerHere: () => void;
  serverMoveEnabled: boolean;
  lifecycleActionPending: boolean;
  retryUpdatePending: boolean;
  machineProvider: SystemMachineProvider | null;
}

export function MachineRowContent({
  host,
  isPrimary,
  isThisMachine,
  showServerBadge,
  platformLabel,
  projectCount,
  runningThreadCount = 0,
  activeThreadTitle = null,
  now,
  onRename,
  onRemove,
  onReconnect,
  onRetryUpdate,
  onSuspend,
  onResume,
  onRetryCleanup,
  canMoveServerHere,
  onMoveServerHere,
  serverMoveEnabled,
  lifecycleActionPending,
  retryUpdatePending,
  machineProvider,
}: MachineRowProps) {
  const navigate = useNavigate();
  const detailPath = getSettingsMachineRoutePath(host.id);
  const permission = PERMISSION_MODE_PRESENTATION[host.maxPermissionMode];
  const projectLabel = `${projectCount} ${projectCount === 1 ? "project" : "projects"}`;
  const connectionLabel = machineStatusLabel({ host, now });
  const isOnline = host.status === "connected";

  const inferredPlatform =
    platformLabel === null
      ? null
      : (INFERRED_PLATFORM_LABELS[platformLabel] ?? null);

  const hardwareKind = inferMachineHardwareKind({
    name: host.name,
    platform: inferredPlatform,
    type: host.type,
  });

  const roleLabel = machineRoleSubtitle({ host, isPrimary });

  return (
    <div
      data-machine-row
      data-server-card={isPrimary ? "true" : undefined}
      className={cn(
        "group group/machine relative flex min-w-0 cursor-pointer flex-col rounded-xl border bg-card p-3.5 hover:border-input focus-within:border-input",
        CARD_LIFT_CLASS,
        isPrimary ? "border-foreground/25 shadow-card" : "border-border",
        host.type === "ephemeral" && REVEALED_CONTENT_MOTION,
      )}
      onClick={(event) => {
        if (targetsResourceAction(event)) return;
        navigate(detailPath);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-subtle-foreground">
          {showServerBadge ? (
            <OnboardingMark className="size-3.5 shrink-0 text-foreground" />
          ) : null}
          <span className="truncate">{roleLabel}</span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <ResourceOverflowMenu
            label={`${host.name} actions`}
            items={machineActions({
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
              onRemove,
            })}
          />
          <ResourceRowDetailChevron />
        </div>
      </div>

      <div
        className={cn(
          "relative my-2.5 flex h-24 items-center justify-center overflow-hidden rounded-lg border px-4",
          isPrimary && isOnline
            ? "border-foreground/15 bg-muted/35"
            : "border-border/60 bg-muted/20",
        )}
      >
        <MachineHardwareGraphic
          kind={hardwareKind}
          online={isOnline}
          active={runningThreadCount > 0}
          isServer={isPrimary}
        />
      </div>

      <Link
        to={detailPath}
        {...getSettingsRouteIntent(detailPath)}
        aria-label={`Open ${host.name}`}
        className="block min-w-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="min-w-0 space-y-1.5">
          <MachineLabel
            host={host}
            machineProvider={machineProvider}
            nameClassName="text-sm font-medium text-foreground"
          />
          {isThisMachine || showServerBadge || host.availability === "away" ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {isThisMachine ? (
                <SettingsBadge>this machine</SettingsBadge>
              ) : null}
              {showServerBadge ? <SettingsBadge>server</SettingsBadge> : null}
              {host.availability === "away" ? (
                <SettingsBadge>away</SettingsBadge>
              ) : null}
            </div>
          ) : null}
        </div>
      </Link>

      <div className="mt-2.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <MachineStatusDot
            tone={machineStatusTone(host)}
            label={machineStatusSummary(host)}
            decorative
          />
          <span className="min-w-0 truncate text-subtle-foreground">
            {connectionLabel}
          </span>
        </div>
        {runningThreadCount > 0 ? (
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-success"
            />
            <span className="min-w-0 truncate">
              {runningThreadCount === 1 && activeThreadTitle
                ? activeThreadTitle
                : `${runningThreadCount} ${runningThreadCount === 1 ? "running chat" : "running chats"}`}
            </span>
          </div>
        ) : null}
      </div>

      <div className="mt-auto pt-2.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-border/60 pt-2.5 text-xs text-subtle-foreground">
          <div className="flex min-w-0 items-center gap-2">
            {platformLabel === null ? null : (
              <span className="truncate">{platformLabel}</span>
            )}
            <span className="shrink-0">{projectLabel}</span>
          </div>
          <span
            title={`Highest permission agents can use on this machine. ${permission.description}`}
            className={cn(
              "inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-1.5 font-medium",
              permission.tone === "warning"
                ? "bg-warning/15 text-warning-text"
                : "bg-state-hover text-muted-foreground",
            )}
          >
            <Icon
              name={permission.iconName}
              aria-hidden
              className="size-3 shrink-0"
            />
            <span className="sr-only">Up to </span>
            <span>{permission.label}</span>
          </span>
        </div>
      </div>
    </div>
  );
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

export function MachinesSettingsSection() {
  const systemConfig = useSystemConfig();
  const updateGeneralSettings = useUpdateGeneralSettings();
  const hostsQuery = useHosts({ includeCreating: true });
  const { providers: machineProviders } = useSystemMachineProviders();
  const { localDaemonHostId, platform: localDaemonPlatform } = useHostDaemon();
  const sidebarNavigationQuery = useSidebarNavigation();
  const renameHost = useRenameHost();
  const retryHostUpdate = useRetryHostUpdate();
  const suspendHost = useSuspendHost();
  const resumeHost = useResumeHost();
  const retryHostCleanup = useRetryHostCleanup();
  const serverMoveStatus = useServerMoveStatus();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [showAllMachines, setShowAllMachines] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Host | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Host | null>(null);

  const [reconnectTargetId, setReconnectTargetId] = useState<string | null>(
    null,
  );

  const [moveServerTarget, setMoveServerTarget] = useState<Host | null>(null);

  const hosts = hostsQuery.data;
  const serverPrimaryHostId = systemConfig.data?.primaryHostId ?? null;
  const serverMoveEnabled = systemConfig.data?.experiments.serverMove ?? false;
  const serverMove = serverMoveStatus.data?.move ?? null;
  const projects = sidebarNavigationQuery.data?.projects;
  const personalProject = sidebarNavigationQuery.data?.personalProject;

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

    for (const project of allProjects) {
      for (const thread of project.threads) {
        if (!thread.environmentHostId) continue;

        const isRunning =
          thread.status === "active" ||
          thread.runtime.displayStatus === "active";

        if (!isRunning) continue;

        const existing = summaries.get(thread.environmentHostId);
        const title = thread.title ?? thread.titleFallback ?? null;

        if (existing) {
          existing.runningCount += 1;

          if (!existing.activeTitle && title) existing.activeTitle = title;
        } else {
          summaries.set(thread.environmentHostId, {
            runningCount: 1,
            activeTitle: title,
          });
        }
      }
    }

    return summaries;
  }, [projects, personalProject]);

  const now = Date.now();
  const primaryHostPlatform = systemConfig.data?.primaryHostPlatform ?? null;

  const persistentHosts = useMemo(() => {
    const list = hosts?.filter((host) => host.type === "persistent");

    if (!list || serverPrimaryHostId === null) return list;

    return [...list].sort((a, b) => {
      if (a.id === serverPrimaryHostId && b.id !== serverPrimaryHostId) {
        return -1;
      }

      if (b.id === serverPrimaryHostId && a.id !== serverPrimaryHostId) {
        return 1;
      }

      return 0;
    });
  }, [hosts, serverPrimaryHostId]);

  const primaryHost =
    persistentHosts?.find((host) => host.id === serverPrimaryHostId) ?? null;

  const attentionHosts = (hosts ?? []).flatMap((host) => {
    const issue = machineAttentionIssue(host);

    return issue === null ? [] : [{ host, issue }];
  });

  const allAttentionHostsOffline = attentionHosts.every(
    ({ issue }) => issue.offline,
  );

  const [firstAttentionHost] = attentionHosts;

  const singleOfflineHost =
    attentionHosts.length === 1 && firstAttentionHost?.issue.offline
      ? firstAttentionHost.host
      : null;

  const sandboxHosts = hosts?.filter((host) => host.type === "ephemeral");
  const showThisMachineBadge = (persistentHosts?.length ?? 0) > 1;

  const machineProviderById = useMemo(
    () =>
      new Map(
        (machineProviders ?? []).map((provider) => [provider.id, provider]),
      ),
    [machineProviders],
  );

  const connectionRouteLabel = resolveConnectionRouteLabel(
    systemConfig.data?.serverAccess,
  );

  const renderMachineCard = (host: Host) => {
    const isPrimary = host.id === serverPrimaryHostId;
    const threadSummary = activeThreadsByHostId.get(host.id);

    return (
      <MachineRowContent
        key={host.id}
        host={host}
        isPrimary={isPrimary}
        isThisMachine={showThisMachineBadge && host.id === localDaemonHostId}
        showServerBadge={isPrimary}
        platformLabel={
          host.id === localDaemonHostId && localDaemonPlatform !== null
            ? PLATFORM_LABELS[localDaemonPlatform]
            : isPrimary && primaryHostPlatform !== null
              ? PLATFORM_LABELS[primaryHostPlatform]
              : null
        }
        projectCount={projectCountByHostId.get(host.id) ?? 0}
        runningThreadCount={threadSummary?.runningCount ?? 0}
        activeThreadTitle={threadSummary?.activeTitle ?? null}
        now={now}
        onRename={() => {
          renameHost.reset();
          setRenameTarget(host);
        }}
        onRemove={() => {
          setRemoveTarget(host);
        }}
        onReconnect={() => {
          setReconnectTargetId(host.id);
        }}
        onRetryUpdate={() =>
          retryHostUpdate.mutate(host.id, {
            onSuccess: () => {
              appToast.success(`Update retry requested for ${host.name}`);
            },
          })
        }
        retryUpdatePending={
          retryHostUpdate.isPending && retryHostUpdate.variables === host.id
        }
        onSuspend={() =>
          suspendHost.mutate(host.id, {
            onSuccess: () => appToast.success(`${host.name} suspended`),
          })
        }
        onResume={() =>
          resumeHost.mutate(host.id, {
            onSuccess: () => appToast.success(`${host.name} resumed`),
          })
        }
        onRetryCleanup={() =>
          retryHostCleanup.mutate(host.id, {
            onSuccess: () =>
              appToast.success(`Cleanup retried for ${host.name}`),
          })
        }
        canMoveServerHere={
          systemConfig.data !== undefined &&
          canMoveServerHere({
            host,
            primaryHostId: serverPrimaryHostId,
            move: serverMove,
            serverMoveEnabled,
          })
        }
        onMoveServerHere={() => setMoveServerTarget(host)}
        serverMoveEnabled={serverMoveEnabled}
        lifecycleActionPending={
          (suspendHost.isPending && suspendHost.variables === host.id) ||
          (resumeHost.isPending && resumeHost.variables === host.id) ||
          (retryHostCleanup.isPending && retryHostCleanup.variables === host.id)
        }
        machineProvider={
          host.machineProviderId === null
            ? null
            : (machineProviderById.get(host.machineProviderId) ?? null)
        }
      />
    );
  };

  return (
    <>
      <SettingsSection
        title="Machines"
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
        <SettingsWithControl label="Default machine for new chats">
          <OptionPicker
            label="Default machine for new chats"
            value={
              systemConfig.data?.generalSettings.defaultThreadMachineId ??
              "automatic"
            }
            options={[
              { value: "automatic", label: "Automatic" },
              ...(persistentHosts ?? []).map((host) => ({
                value: host.id,
                label: host.name,
              })),
            ]}
            disabled={!systemConfig.data || updateGeneralSettings.isPending}
            onChange={(value) =>
              updateGeneralSettings.mutate({
                defaultThreadMachineId: value === "automatic" ? null : value,
              })
            }
          />
        </SettingsWithControl>

        {attentionHosts.length > 0 ? (
          <AttentionBanner
            title={
              singleOfflineHost !== null
                ? `${singleOfflineHost.name} is offline`
                : allAttentionHostsOffline
                  ? `${attentionHosts.length} machines are offline`
                  : "Machines need attention"
            }
          >
            {singleOfflineHost === null ? (
              <ul className="space-y-2">
                {attentionHosts.map(({ host, issue }) => (
                  <li key={host.id} className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {allAttentionHostsOffline ? host.name : issue.label}
                      </p>
                      {!issue.offline && host.lifecycle.message ? (
                        <MachineErrorDetails message={host.lifecycle.message} />
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </AttentionBanner>
        ) : null}

        <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
          {hosts !== undefined &&
          persistentHosts !== undefined &&
          persistentHosts.length > 0 ? (
            <div
              data-machine-topology
              className="flex flex-wrap items-center justify-between gap-2.5 @min-[36rem]/settings:flex-nowrap"
            >
              <ControlSurfacesStrip />
              <div className="hidden min-w-6 flex-1 items-center gap-1.5 @min-[36rem]/settings:flex">
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                <span className="inline-flex max-w-52 items-center gap-1.5 truncate rounded-full border border-border bg-card px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {connectionRouteLabel}
                </span>
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </div>
              <div className="inline-flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
                <OnboardingMark className="size-3.5 shrink-0 text-foreground" />
                <span className="min-w-0 truncate font-medium text-foreground">
                  {primaryHost ? `Server: ${primaryHost.name}` : "Omnyo server"}
                </span>
                {primaryHost ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      primaryHost.status === "connected"
                        ? "bg-success"
                        : "bg-muted-foreground/45",
                    )}
                  />
                ) : null}
              </div>
            </div>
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
            <div className="grid grid-cols-1 gap-3 @min-[32rem]/settings:grid-cols-2 @min-[44rem]/settings:grid-cols-3">
              {persistentHosts.map(renderMachineCard)}
              <button
                type="button"
                aria-label="Add another machine"
                onClick={() => setAddDialogOpen(true)}
                className={cn(
                  "flex min-h-[212px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/40 p-4 text-center text-muted-foreground outline-none hover:border-foreground/30 hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  CONTROL_HOVER_TRANSITION,
                )}
              >
                <span
                  aria-hidden="true"
                  className="flex size-9 items-center justify-center rounded-full border border-border bg-card text-foreground"
                >
                  <Icon name="Plus" className="size-4" />
                </span>
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-foreground">
                    Add another
                  </span>
                  <span className="block text-xs text-subtle-foreground">
                    Mac or Linux machine
                  </span>
                </span>
              </button>
            </div>
          )}

          <div
            role="note"
            aria-label="About the Omnyo server"
            className="flex items-start gap-2.5 border-t border-border/70 pt-3 text-xs leading-relaxed text-subtle-foreground"
          >
            <OnboardingMark className="mt-0.5 size-3.5 shrink-0 text-foreground" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-foreground">
                {primaryHost
                  ? `Server on ${primaryHost.name}`
                  : "How machines connect"}
              </p>
              <p>
                All your machines connect to one central Omnyo server, where
                your threads and settings are stored. Choose a machine that can
                stay awake and online to run the server.
              </p>
              {serverMoveEnabled ? (
                <p>
                  To change which machine runs the server, open the ⋯ menu on
                  another machine below and choose{" "}
                  <span className="font-medium text-foreground">
                    Move server here
                  </span>
                  .
                </p>
              ) : null}
            </div>
          </div>
        </div>

        {sandboxHosts !== undefined && sandboxHosts.length > 0 ? (
          <div className="rounded-xl border border-border bg-card px-4 py-3.5">
            {showAllMachines ? (
              <div className="mb-3 grid grid-cols-1 gap-3 @min-[32rem]/settings:grid-cols-2">
                {sandboxHosts.map(renderMachineCard)}
              </div>
            ) : null}
            <ShowMoreToggle
              expanded={showAllMachines}
              onExpandedChange={setShowAllMachines}
              collapsedLabel="Show all machines"
              expandedLabel="Show fewer machines"
            />
          </div>
        ) : null}
      </SettingsSection>

      <AddMachineDialog open={addDialogOpen} onOpenChange={setAddDialogOpen} />

      <MachineRenameDialog
        target={renameTarget}
        pending={renameHost.isPending}
        errorMessage={
          renameHost.isError
            ? getMutationErrorMessage({
                error: renameHost.error,
                fallbackMessage: "Couldn't rename the machine.",
              })
            : null
        }
        onOpenChange={(open) => {
          if (!open && !renameHost.isPending) setRenameTarget(null);
        }}
        onRename={(host, name) =>
          renameHost.mutate(
            { hostId: host.id, name },
            { onSuccess: () => setRenameTarget(null) },
          )
        }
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

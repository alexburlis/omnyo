import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useMacosPermissionsActions } from "@/hooks/queries/macos-permissions-queries";
import { isLaunchAgentRepairBusy } from "@/components/permissions/macos-permissions-presentation";
import { getMacosPermissionsRoutePath } from "@/lib/route-paths";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { ProviderInfo } from "@omnyo/domain";
import type { ProviderCliInstallPhase } from "@omnyo/host-daemon-contract";
import type {
  SystemAppUpdateResult,
  SystemAppUpdateStatus,
  SystemVersionResponse,
} from "@omnyo/server-contract";
import {
  RETRY_ACTION_ICON,
  UPDATE_ACTION_ICON,
  UPDATE_STATE_PRESENTATION,
  type UpdateState,
} from "@omnyo/domain/update-state";
import { MobileUpdateLogin } from "./MobileUpdateLogin";
import { Button, type ButtonProps } from "@omnyo/shared-ui/button";
import { Collapsible, CollapsibleContent } from "@omnyo/shared-ui/collapsible";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  DISCLOSURE_CHEVRON_TRANSITION,
  REVEALED_CONTENT_MOTION,
} from "@omnyo/shared-ui/motion";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  ResourceActionButton,
  ResourceListState,
} from "@omnyo/shared-ui/resource-list";
import {
  hasProviderCliAction,
  isProviderCliUpdateIssue,
  providerCliEntries,
  useProviderCliInstallRunner,
  type ProviderCliActionableIssue,
  type ProviderCliIssue,
  type ProviderCliStatusEntry,
} from "@/components/provider-cli/provider-cli-install";
import {
  openProviderCliInstallLog,
  PROVIDER_CLI_FAILURE_SUMMARIES,
  PROVIDER_CLI_INSTALL_PHASE_LABELS,
  providerCliJobKey,
  type ProviderCliInstallFailure,
} from "@/components/provider-cli/provider-cli-install-store";
import {
  checkErrorDescription,
  getAppUpdateCheckSnapshot,
  startAppUpdateCheck,
  subscribeAppUpdateCheck,
} from "@/components/settings/app-update-check-store";
import { UpstreamCredit } from "@/components/settings/UpstreamCredit";
import { openAppUpdateResultDetails } from "@/components/app-update/app-update-details-store";
import { relaunchIntoDesktopUpdate } from "@/components/app-update/DesktopUpdatePromptHost";
import {
  formatAppUpdateRevision,
  formatAppUpdateTarget,
  appUpdateProgressLabel,
  currentAppUpdateFailure,
  isDesktopOwnedServer,
  pendingAppUpdateResult,
  runningThreadCountFromError,
  runningThreadsWarning,
  updateNowDescription,
} from "@/components/app-update/app-update-presentation";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { appToast } from "@/components/ui/app-toast";
import { ErrorDetail } from "@/components/ui/error-detail";
import { OmnyoLogo } from "@/components/ui/omnyo-logo";
import {
  SettingsSection,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import { Switch } from "@omnyo/shared-ui/switch";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { invalidateHostProviderCliStatus } from "@/hooks/cache-owners/provider-cli-status-cache-owner";
import { hydrateAppUpdateStatus } from "@/hooks/cache-owners/app-update-cache-owner";
import { hydrateSystemVersionCache } from "@/hooks/cache-owners/system-version-cache-owner";
import {
  useApplyAppUpdate,
  useCancelAppUpdate,
} from "@/hooks/mutations/app-update-mutations";
import { useRetryHostUpdate } from "@/hooks/mutations/host-mutations";
import {
  useUpdateInventory,
  type UpdateInventoryMachine,
  type ServiceRestart,
} from "@/hooks/useUpdateInventory";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  hostCanRetryUpdate,
  hostNeedsUpdate,
  hostUpdateIsStalled,
} from "@/lib/host-update-status";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";
import {
  useSystemConfig,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import { sdk } from "@/lib/sdk";

const BULK_RETRY_THRESHOLD = 1;

export function UpdateActionButton({
  label,
  tooltipLabel,
  icon,
  iconPosition = "start",
  visibleLabel,
  className,
  variant,
  loading = false,
  onClick,
}: {
  label: string;
  tooltipLabel?: string;
  icon: IconName;
  iconPosition?: "start" | "end";
  visibleLabel?: string;
  className?: string;
  variant?: ButtonProps["variant"];
  loading?: boolean;
  onClick?: () => void;
}) {
  if (visibleLabel === undefined) {
    return (
      <ResourceActionButton
        label={label}
        tooltipLabel={tooltipLabel}
        icon={icon}
        loading={loading}
        disabled={loading}
        className={cn(
          "size-7",
          variant === "default" &&
            "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground",
          className,
        )}
        onClick={() => onClick?.()}
      />
    );
  }

  const isQuiet = variant === undefined || variant === "ghost";

  return (
    <Button
      type="button"
      variant={variant ?? "ghost"}
      size="sm"
      aria-label={label}
      aria-busy={loading}
      className={cn(
        "h-7 gap-1.5 px-2.5 font-normal",
        isQuiet && "text-subtle-foreground hover:text-foreground",
        className,
      )}
      onClick={onClick}
    >
      {iconPosition === "end" ? visibleLabel : null}
      <Icon
        aria-hidden
        name={loading ? "Spinner" : icon}
        className={cn("size-3.5", loading && "animate-spin")}
      />
      {iconPosition === "start" ? visibleLabel : null}
    </Button>
  );
}

function UpdatesRow({
  leading,
  children,
  actions,
}: {
  leading: ReactNode;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="@container/update-row px-4 py-3.5 text-sm">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2.5 @min-[34rem]/update-row:grid @min-[34rem]/update-row:grid-cols-[minmax(0,1fr)_auto] @min-[34rem]/update-row:gap-3">
        <span className="flex min-w-[min(100%,11rem)] flex-1 items-start gap-3 @min-[34rem]/update-row:min-w-0">
          <span className="flex h-5 w-6 shrink-0 items-center justify-center">
            {leading}
          </span>
          {children}
        </span>
        {actions}
      </div>
    </div>
  );
}

function RowVersions({
  current,
  latest,
}: {
  current: string | null;
  latest: string | null;
}) {
  if (current === null) {
    return null;
  }

  return (
    <span
      data-version-metadata
      className="min-w-0 shrink text-2xs text-muted-foreground"
    >
      {current}
      {latest !== null && latest !== current ? (
        <>
          <span className="px-1">→</span>
          <span className="font-semibold text-version-upgrade">{latest}</span>
        </>
      ) : null}
    </span>
  );
}

function RowName({
  name,
  detail,
  current,
  latest,
}: {
  name: string;
  detail?: ReactNode;
  current: string | null;
  latest: string | null;
}) {
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="w-16 shrink-0 truncate text-sm font-medium text-foreground">
        {name}
      </span>
      {current === null ? null : (
        <span className="min-w-0 basis-full @min-[28rem]/update-row:basis-auto">
          <RowVersions current={current} latest={latest} />
        </span>
      )}
      {detail}
    </span>
  );
}

function stateTextClass(state: UpdateState): string {
  return UPDATE_STATE_PRESENTATION[state].tone === "error"
    ? "bg-destructive/10 text-destructive-text"
    : "bg-state-hover text-muted-foreground";
}

function RowStateCaption({
  state,
  children,
}: {
  state: UpdateState;
  children: ReactNode;
}) {
  const error = UPDATE_STATE_PRESENTATION[state].tone === "error";

  return (
    <span
      className={cn(
        "inline-flex min-h-5 min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs leading-4 font-medium break-words",
        stateTextClass(state),
      )}
    >
      {error ? (
        <Icon aria-hidden name="AlertCircle" className="size-3 shrink-0" />
      ) : null}
      {children}
    </span>
  );
}

function FailureIndicator({
  reason,
  openLabel,
  openTooltip,
  onOpen,
}: {
  reason: string;
  openLabel?: string;
  openTooltip?: string;
  onOpen?: () => void;
}) {
  const iconClassName =
    "flex size-6 shrink-0 items-center justify-center rounded-sm text-destructive-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

  const icon = <Icon aria-hidden name="AlertTriangle" className="size-3.5" />;

  return (
    <span
      data-row-action
      className="-my-1 flex shrink-0 items-center self-center"
    >
      {onOpen === undefined ? null : <span className="sr-only">{reason}</span>}

      <Tooltip>
        <TooltipTrigger asChild>
          {onOpen === undefined ? (
            <span
              role="img"
              aria-label={reason}
              tabIndex={0}
              className={iconClassName}
            >
              {icon}
            </span>
          ) : (
            <button
              type="button"
              aria-label={openLabel}
              className={cn(
                iconClassName,
                "cursor-pointer hover:bg-state-hover",
              )}
              onClick={onOpen}
            >
              {icon}
            </button>
          )}
        </TooltipTrigger>
        <TooltipContent>
          {onOpen === undefined ? reason : openTooltip}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}

function RowStateControl({
  state,
  actionIcon,
  actionLabel,
  actionTooltip,
  buttonLeading,
  buttonLabel,
  loading = false,
  live = false,
  onClick,
}: {
  state: UpdateState;
  actionIcon?: IconName;
  actionLabel?: string;
  actionTooltip?: string;
  buttonLeading?: ReactNode;
  buttonLabel?: string;
  loading?: boolean;
  live?: boolean;
  onClick?: () => void;
}) {
  const presentation = UPDATE_STATE_PRESENTATION[state];
  const icon = actionIcon ?? (presentation.icon as IconName | null);
  const spin = loading || presentation.inFlight === true;
  const srLabel = presentation.label;
  const explainOnHover = presentation.inFlight !== true;

  const content =
    onClick !== undefined && buttonLabel !== undefined ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={[srLabel, actionLabel].filter(Boolean).join(" · ")}
        aria-busy={loading}
        disabled={loading}
        className="h-6 shrink-0 gap-1.5 px-2 text-xs"
        onClick={onClick}
      >
        {loading ? (
          <Icon aria-hidden name="Loading" className="size-3 animate-spin" />
        ) : (
          buttonLeading
        )}
        {buttonLabel}
      </Button>
    ) : onClick !== undefined && icon !== null ? (
      <UpdateActionButton
        label={[srLabel, actionLabel].filter(Boolean).join(" · ")}
        tooltipLabel={actionTooltip ?? actionLabel ?? presentation.label}
        icon={icon}
        loading={loading}
        onClick={onClick}
      />
    ) : icon === null ? null : (
      (() => {
        const mark = (
          <span
            role={live ? "status" : undefined}
            aria-live={live ? "polite" : undefined}
            data-update-state={state}
            className="flex size-7 shrink-0 items-center justify-center"
          >
            <Icon
              aria-hidden
              name={icon}
              className={cn(
                "size-4",
                spin && "animate-spin",
                presentation.tone === "muted" &&
                  (state === "up-to-date"
                    ? "text-input"
                    : "text-subtle-foreground"),
                presentation.tone === "error" && "text-destructive-text",
              )}
            />
            <span className="sr-only">{srLabel}</span>
          </span>
        );

        if (!explainOnHover) return mark;

        return (
          <Tooltip>
            <TooltipTrigger asChild>{mark}</TooltipTrigger>
            <TooltipContent>{presentation.label}</TooltipContent>
          </Tooltip>
        );
      })()
    );

  if (content === null) {
    return <span className="flex h-7 shrink-0 items-center" />;
  }

  return <span className="flex min-w-0 items-center gap-1.5">{content}</span>;
}

function RowActions({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto flex min-h-5 max-w-full flex-wrap items-center justify-end gap-1.5 @min-[34rem]/update-row:h-5 @min-[34rem]/update-row:shrink-0 @min-[34rem]/update-row:flex-nowrap @min-[34rem]/update-row:gap-1">
      {children}
    </span>
  );
}

type AppUpdateIntent = "default" | "now" | "drain";

interface OmnyoAppUpdateRowsProps {
  name?: string;
  systemVersion: SystemVersionResponse | undefined;
  appUpdate?: SystemAppUpdateStatus | undefined;
  applyPending?: boolean;
  desktopInfo: OmnyoDesktopInfo | null;
  desktopRelaunchError?: string | null;
  isDesktop: boolean;
  onApplyAppUpdate?: ((intent: AppUpdateIntent) => void) | null;
  onCancelAppUpdate?: (() => void) | null;
  cancelPending?: boolean;
  onRetryAppCheck?: (() => void) | null;
  onRelaunchDesktop: (() => void) | null;
  onForceRelaunchDesktop?: (() => void) | null;
  onRetryDesktop: (() => void) | null;
  onShowAppUpdateResult?: ((result: SystemAppUpdateResult) => void) | null;
  isChecking?: boolean;
}

export function OmnyoAppUpdateRows({
  name: rowName = "Server",
  systemVersion,
  appUpdate,
  applyPending = false,
  desktopInfo,
  desktopRelaunchError = null,
  isDesktop,
  onApplyAppUpdate = null,
  onCancelAppUpdate = null,
  cancelPending = false,
  onRetryAppCheck = null,
  onRelaunchDesktop,
  onForceRelaunchDesktop = null,
  onRetryDesktop,
  onShowAppUpdateResult = null,
  isChecking = false,
}: OmnyoAppUpdateRowsProps) {
  const settledStatus = isChecking ? (
    <RowStateControl live state="in-progress" />
  ) : (
    <RowStateControl state="up-to-date" />
  );

  const unavailableCheckControl =
    onRetryAppCheck === null ? null : (
      <RowStateControl
        state="latest-unknown"
        buttonLabel="Retry"
        actionLabel="Retry the release check"
        loading={isChecking}
        onClick={onRetryAppCheck}
      />
    );

  const row: OmnyoAppRowRenderer = (name, indicator, caption, description) => (
    <UpdatesRow
      leading={
        <span data-omnyo-update-role="app" aria-hidden>
          <OmnyoLogo className="size-4 -translate-y-px" />
        </span>
      }
      actions={<RowActions>{indicator}</RowActions>}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 flex-col gap-1 @min-[28rem]/update-row:flex-row @min-[28rem]/update-row:items-baseline @min-[28rem]/update-row:gap-2">
          {name}
          {caption}
        </span>
        {description === undefined ? null : (
          <span className="mt-0.5 text-xs leading-snug text-muted-foreground">
            {description}
          </span>
        )}
      </span>
    </UpdatesRow>
  );

  if (isDesktop && desktopInfo === null) {
    return row(
      <RowName name={rowName} current={null} latest={null} />,
      <RowStateControl live state="in-progress" />,
    );
  }

  if (desktopInfo !== null) {
    const pendingVersion =
      desktopInfo.pendingVersion ?? desktopInfo.latestVersion;

    const latest = desktopInfo.updateAvailable ? pendingVersion : null;

    const name = (
      <RowName name={rowName} current={desktopInfo.version} latest={latest} />
    );

    if (desktopInfo.updateDownloaded) {
      return row(
        name,
        <>
          <RowStateControl
            state="restart-required"
            buttonLeading={<OmnyoLogo className="size-3" />}
            buttonLabel="Relaunch"
            actionLabel="Relaunch Omnyo Desktop to finish updating"
            onClick={() => onRelaunchDesktop?.()}
          />
          {desktopRelaunchError !== null && onForceRelaunchDesktop !== null ? (
            <RowStateControl
              state="restart-required"
              buttonLabel="Force relaunch"
              actionLabel="Force relaunch Omnyo Desktop"
              onClick={onForceRelaunchDesktop}
            />
          ) : null}
        </>,
        desktopRelaunchError === null ? undefined : (
          <FailureIndicator reason={desktopRelaunchError} />
        ),
        desktopRelaunchError ?? undefined,
      );
    }

    if (desktopInfo.downloadState === "downloading") {
      return row(name, <RowStateControl live state="in-progress" />);
    }

    if (desktopInfo.downloadState === "failed") {
      return row(
        name,
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Retry"
          actionLabel="Retry the download"
          onClick={() => onRetryDesktop?.()}
        />,
        <FailureIndicator reason="Download failed" />,
      );
    }

    if (desktopInfo.updateAvailable) {
      return row(name, <RowStateControl state="update-available" />);
    }

    if (desktopInfo.latestVersion === null) {
      const checkDesktop = onRetryAppCheck ?? onRetryDesktop;
      const unchecked = desktopInfo.lastCheckedAt === null;

      return row(
        name,
        checkDesktop === null ? (
          isChecking ? (
            settledStatus
          ) : null
        ) : (
          <RowStateControl
            state="latest-unknown"
            buttonLabel={unchecked ? "Check" : "Retry"}
            actionLabel={
              unchecked
                ? "Check for desktop releases"
                : "Retry the desktop release check"
            }
            loading={isChecking}
            onClick={checkDesktop}
          />
        ),
        undefined,
        isChecking
          ? "Checking for a newer desktop release…"
          : unchecked
            ? "Desktop updates haven't been checked yet."
            : "Couldn't determine the latest desktop release.",
      );
    }

    return row(name, settledStatus);
  }

  if (appUpdate !== undefined && appUpdate.support.kind === "supported") {
    return (
      <InAppUpdateRow
        name={rowName}
        installKind={systemVersion?.installKind ?? null}
        status={appUpdate}
        applyPending={applyPending}
        isChecking={isChecking}
        settledStatus={settledStatus}
        row={row}
        onApply={onApplyAppUpdate}
        onCancel={onCancelAppUpdate}
        onRetryAppCheck={onRetryAppCheck}
        cancelPending={cancelPending}
        onShowResult={onShowAppUpdateResult}
      />
    );
  }

  if (systemVersion === undefined) {
    return row(
      <RowName name={rowName} current={null} latest={null} />,
      <RowStateControl state="in-progress" />,
    );
  }

  if (systemVersion.installKind === "source") {
    return row(
      <RowName
        name={rowName}
        detail={
          <span className="shrink-0 text-2xs text-muted-foreground">
            Source checkout
          </span>
        }
        current={
          systemVersion.currentCommit === null
            ? `Build ${systemVersion.currentVersion}`
            : systemVersion.currentCommit.slice(0, 7)
        }
        latest={null}
      />,
      null,
    );
  }

  if (systemVersion.source === "private" || systemVersion.source === "public") {
    return row(
      <RowName
        name={rowName}
        detail={
          <span className="shrink-0 text-2xs text-muted-foreground">
            {systemVersion.source === "public"
              ? "Public release"
              : "Private release"}
          </span>
        }
        current={systemVersion.currentVersion}
        latest={null}
      />,
      null,
      undefined,
      systemVersion.upgradeCommand,
    );
  }

  const name = (
    <RowName
      name={rowName}
      detail={
        systemVersion.updateAvailable ? (
          <span className="hidden truncate font-mono text-2xs text-muted-foreground sm:inline">
            {systemVersion.upgradeCommand}
          </span>
        ) : undefined
      }
      current={systemVersion.currentVersion}
      latest={
        systemVersion.updateAvailable ? systemVersion.latestVersion : null
      }
    />
  );

  if (systemVersion.updateAvailable) {
    return row(
      name,
      <RowStateControl
        state="update-available"
        actionIcon="Copy"
        actionLabel="Copy the upgrade command"
        actionTooltip="Copy command"
        onClick={() => {
          void copyToClipboardWithToast(systemVersion.upgradeCommand, {
            successMessage: "Upgrade command copied",
            errorMessage: "Couldn't copy upgrade command",
          });
        }}
      />,
    );
  }

  if (systemVersion.latestVersion === null) {
    return row(
      name,
      unavailableCheckControl,
      undefined,
      isChecking
        ? "Checking npm for a newer release…"
        : "Couldn't check npm for a newer release.",
    );
  }

  return row(name, settledStatus);
}

type OmnyoAppRowRenderer = (
  name: ReactNode,
  indicator: ReactNode,
  caption?: ReactNode,
  description?: ReactNode,
) => ReactNode;

function InAppUpdateRow({
  name: rowName,
  status,
  installKind,
  applyPending,
  isChecking,
  settledStatus,
  row,
  onApply,
  onCancel,
  onRetryAppCheck,
  cancelPending,
  onShowResult,
}: {
  name: string;
  status: SystemAppUpdateStatus;
  installKind: SystemVersionResponse["installKind"];
  applyPending: boolean;
  isChecking: boolean;
  settledStatus: ReactNode;
  row: OmnyoAppRowRenderer;
  onApply: ((intent: AppUpdateIntent) => void) | null;
  onCancel: (() => void) | null;
  onRetryAppCheck: (() => void) | null;
  cancelPending: boolean;
  onShowResult: ((result: SystemAppUpdateResult) => void) | null;
}) {
  const available = status.available;

  const name = (
    <RowName
      name={rowName}
      detail={
        installKind === "source" ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            Source checkout
          </span>
        ) : undefined
      }
      current={formatAppUpdateRevision(status.current)}
      latest={available === null ? null : formatAppUpdateTarget(available)}
    />
  );

  const activity = status.activity;

  const isManagedRelease =
    status.support.kind === "supported" &&
    (status.support.mode === "private" || status.support.mode === "public");

  const hasRunningChats = status.runningThreadCount > 0;

  const waitingForIdle =
    activity.phase === "draining" ||
    (activity.phase === "preparing" &&
      status.installsWhenIdle &&
      (activity.step === "Waiting for idle" ||
        activity.step === "Draining for restart"));

  const cancelButton =
    onCancel === null ? null : (
      <RowStateControl
        state={status.blocked === null ? "in-progress" : "failed"}
        actionIcon="X"
        actionTooltip="Cancel the update"
        actionLabel="Cancel the update"
        loading={cancelPending}
        onClick={onCancel}
      />
    );

  if (
    isManagedRelease &&
    status.blocked !== null &&
    status.newTurnsPausedForUpdate &&
    (status.blocked.code === "app_update_recovery_required" || waitingForIdle)
  ) {
    return row(
      name,
      cancelButton,
      <RowStateCaption state="failed">Update blocked</RowStateCaption>,
      <div className="space-y-1.5">
        <span>{status.blocked.message}</span>
        {status.blocked.code ? (
          <ErrorDetail text={status.blocked.code} />
        ) : null}
      </div>,
    );
  }

  const updateNowButton =
    available === null || status.blocked !== null || onApply === null ? null : (
      <RowStateControl
        state="restart-required"
        buttonLabel="Force update"
        actionLabel="Pause chats, update Server now and resume them"
        loading={applyPending}
        onClick={() => onApply("now")}
      />
    );

  if (
    activity.phase === "preparing" &&
    (!waitingForIdle || status.blocked !== null)
  ) {
    if (status.blocked?.reason === "update-unreadable")
      return row(
        name,
        <RowStateControl live state="failed" />,
        <RowStateCaption state="failed">Update blocked</RowStateCaption>,
        <div className="space-y-1.5">
          <span>{status.blocked.message}</span>
          {status.blocked.code ? (
            <ErrorDetail text={status.blocked.code} />
          ) : null}
        </div>,
      );

    return row(
      name,
      <RowStateControl live state="in-progress" />,
      <RowStateCaption state="in-progress">
        {appUpdateProgressLabel(status)}
      </RowStateCaption>,
      activity.code ? (
        <div className="space-y-1.5">
          {activity.output.at(-1) ? (
            <span>{activity.output.at(-1)}</span>
          ) : null}
          <ErrorDetail text={activity.code} />
        </div>
      ) : activity.step === appUpdateProgressLabel(status) ? undefined : (
        activity.step
      ),
    );
  }

  if (activity.phase === "restarting") {
    return row(
      name,
      <RowStateControl live state="in-progress" />,
      <RowStateCaption state="in-progress">Restarting</RowStateCaption>,
    );
  }

  if (waitingForIdle && status.blocked === null) {
    const count = status.runningThreadCount;

    const isDraining =
      (activity.phase === "preparing" &&
        activity.step === "Draining for restart") ||
      status.newTurnsPausedForUpdate;

    const rawIdleWaitReason = status.idleWaitReason?.trim() ?? "";

    const idleWaitDetail =
      rawIdleWaitReason.length === 0
        ? undefined
        : `${rawIdleWaitReason.replace(/\.+$/u, "")}. Use Force update to restart immediately.`;

    const drainButton =
      isManagedRelease &&
      status.installsWhenIdle &&
      !status.newTurnsPausedForUpdate &&
      count > 0 &&
      onApply !== null ? (
        <RowStateControl
          state="in-progress"
          buttonLabel="Drain after current turns"
          actionLabel="Pause new turns and restart once running chats finish"
          loading={applyPending}
          onClick={() => onApply("drain")}
        />
      ) : null;

    return row(
      name,
      <>
        {drainButton}
        {updateNowButton}
        {cancelButton}
      </>,
      <RowStateCaption state="in-progress">
        {isDraining
          ? count > 0
            ? `Draining ${String(count)} running chat${count === 1 ? "" : "s"}; new turns paused`
            : "Draining for restart"
          : count > 0
            ? `Waiting for ${String(count)} running chat${count === 1 ? "" : "s"}`
            : "Waiting for idle"}
      </RowStateCaption>,
      idleWaitDetail,
    );
  }

  const failure = currentAppUpdateFailure(status);

  const updateButton =
    available === null || status.blocked !== null || onApply === null ? null : (
      <RowStateControl
        state={failure === null ? "update-available" : "failed"}
        buttonLabel={
          failure === null
            ? isManagedRelease && hasRunningChats
              ? "Update when idle"
              : "Update"
            : undefined
        }
        actionIcon={
          failure === null ? undefined : (RETRY_ACTION_ICON as IconName)
        }
        actionTooltip={failure === null ? undefined : "Retry"}
        actionLabel={
          isManagedRelease
            ? hasRunningChats
              ? "Schedule the update for idle chats"
              : "Update Server and restart"
            : "Download the update and restart Omnyo"
        }
        loading={applyPending}
        onClick={() => onApply("default")}
      />
    );

  const availableActions = (
    <>
      {updateButton}
      {isManagedRelease && hasRunningChats ? updateNowButton : null}
    </>
  );

  if (failure !== null) {
    return row(
      name,
      availableActions,
      <FailureIndicator
        reason="Last update failed"
        openLabel="View the failed Omnyo update"
        openTooltip="View details"
        onOpen={onShowResult === null ? undefined : () => onShowResult(failure)}
      />,
    );
  }

  if (status.blocked !== null) {
    return row(
      name,
      status.blocked.reason === "fetch-failed" && onRetryAppCheck !== null ? (
        <RowStateControl
          state="failed"
          buttonLabel="Retry"
          actionLabel="Retry the release check"
          loading={isChecking}
          onClick={onRetryAppCheck}
        />
      ) : null,
      undefined,
      <div className="space-y-1.5">
        <span>{status.blocked.message}</span>
        {status.blocked.code ? (
          <ErrorDetail text={status.blocked.code} />
        ) : null}
      </div>,
    );
  }

  if (updateButton !== null) {
    return row(name, availableActions);
  }

  return row(
    name,
    available === null ? (
      settledStatus
    ) : (
      <RowStateControl state="update-available" />
    ),
  );
}

function machineHasRelevantHealthStatus(
  machine: UpdateInventoryMachine,
): boolean {
  return (
    machine.statusError ||
    machine.canRetryDaemonUpdate ||
    machine.host.status !== "connected"
  );
}

function providerStatusIsVisible(machine: UpdateInventoryMachine): boolean {
  return !(
    machine.canRetryDaemonUpdate ||
    machine.host.status !== "connected" ||
    machine.statusError ||
    machine.statusPending ||
    machine.providerStatus === null
  );
}

function visibleProviderUpdateIssues(
  machine: UpdateInventoryMachine,
): ProviderCliIssue[] {
  if (!providerStatusIsVisible(machine)) {
    return [];
  }

  return machine.issues.filter(isProviderCliUpdateIssue);
}

function visibleInstalledProviderEntries(
  machine: UpdateInventoryMachine,
): ProviderCliStatusEntry[] {
  if (!providerStatusIsVisible(machine) || machine.providerStatus === null) {
    return [];
  }

  return providerCliEntries(machine.providerStatus).filter(
    (entry) => entry.status.installed,
  );
}

type MachineDaemonState = "updating" | "stalled" | "ahead" | "offline";

function machineDaemonState(
  machine: UpdateInventoryMachine,
  now: number,
): MachineDaemonState | null {
  const { host } = machine;

  if (machine.canRetryDaemonUpdate) {
    return hostUpdateIsStalled(host, now) ? "stalled" : "updating";
  }

  if (hostNeedsUpdate(host) && !hostCanRetryUpdate(host)) {
    return "ahead";
  }

  return host.status === "connected" ? null : "offline";
}

function machineNeedsAttention(
  machine: UpdateInventoryMachine,
  now: number,
): boolean {
  const daemon = machineDaemonState(machine, now);

  return (
    (daemon !== null && daemon !== "offline") ||
    machine.statusError ||
    Object.values(machine.providerStatus ?? {}).some(
      (status) => status.startupUpdateError !== undefined,
    ) ||
    visibleProviderUpdateIssues(machine).length > 0
  );
}

interface ProviderCliJobState {
  runningJobKey: string | null;
  runningPhase?: ProviderCliInstallPhase | null;
  queuedJobKeys: ReadonlySet<string>;
  failuresByJobKey: ReadonlyMap<string, ProviderCliInstallFailure>;
}

interface MachineProviderItem {
  provider: ProviderCliStatusEntry["provider"];
  status: ProviderCliStatusEntry["status"];
  issue: ProviderCliIssue | null;
  activity: "running" | "queued" | null;
  phase: ProviderCliInstallPhase | null;
  failure: ProviderCliInstallFailure | null;
}

function machineProviderItems(
  machine: UpdateInventoryMachine,
  jobs: ProviderCliJobState,
): MachineProviderItem[] {
  const issuesByProvider = new Map(
    visibleProviderUpdateIssues(machine).map((issue) => [
      issue.provider,
      issue,
    ]),
  );

  return visibleInstalledProviderEntries(machine).map(
    ({ provider, status }) => {
      const issue = issuesByProvider.get(provider) ?? null;
      const jobKey = providerCliJobKey(machine.host.id, provider);
      const storedFailure = jobs.failuresByJobKey.get(jobKey) ?? null;

      return {
        provider,
        status,
        issue,
        activity:
          jobs.runningJobKey === jobKey
            ? "running"
            : jobs.queuedJobKeys.has(jobKey)
              ? "queued"
              : null,
        failure:
          issue !== null &&
          storedFailure?.issueFingerprint === issue.fingerprint
            ? storedFailure
            : null,
        phase:
          jobs.runningJobKey === jobKey ? (jobs.runningPhase ?? null) : null,
      };
    },
  );
}

function itemIsStartable(
  item: MachineProviderItem,
): item is MachineProviderItem & {
  issue: ProviderCliActionableIssue;
} {
  return (
    item.issue !== null &&
    hasProviderCliAction(item.issue) &&
    item.activity === null
  );
}

const UPDATER_NAMES: Record<string, string> = {
  brew: "Homebrew",
  bun: "Bun",
  mise: "mise",
  npm: "npm",
  pnpm: "pnpm",
};

function providerCliUpdaterName(
  status: ProviderCliStatusEntry["status"],
): string | null {
  const command = status.installAction?.command.trim().split(/\s+/u)[0];

  if (command === undefined || command.length === 0) {
    return null;
  }

  const executable = (command.split(/[\\/]/u).pop() ?? command).replace(
    /\.(?:exe|cmd|bat)$/iu,
    "",
  );

  if (executable === status.executableName) {
    return "Built-in updater";
  }

  return UPDATER_NAMES[executable] ?? executable;
}

function providerItemState(item: MachineProviderItem): UpdateState {
  if (item.issue === null) {
    return item.status.latestVersion === null ? "latest-unknown" : "up-to-date";
  }

  return item.issue.action === null ? "update-manually" : "update-available";
}

function ProviderAvatar({
  item,
  providerInfo,
  onToggle,
}: {
  item: MachineProviderItem;
  providerInfo: ProviderInfo | undefined;
  onToggle: () => void;
}) {
  const manual = item.issue?.action === null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Show ${item.status.displayName} update details`}
          data-provider-avatar={item.provider}
          data-provider-activity={
            item.failure !== null ? "failed" : (item.activity ?? undefined)
          }
          data-provider-manual={manual ? "" : undefined}
          className={cn(
            "relative z-10 -ml-1.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full ring-2 ring-card first:ml-0",
            FOCUS_RING_CLASS,
            manual
              ? "bg-card outline-1 -outline-offset-1 outline-subtle-foreground outline-dashed"
              : "bg-muted",
          )}
          onClick={onToggle}
        >
          <ProviderIcon
            providerKind="agent"
            provider={providerInfo ?? { id: item.provider }}
            className={cn("size-3.5", manual && "opacity-60")}
          />
          {item.activity === "running" ? (
            <span
              aria-hidden
              className="absolute -inset-0.5 animate-spin rounded-full border-2 border-transparent border-t-foreground"
            />
          ) : null}
          {item.failure !== null ? (
            <span
              aria-hidden
              className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-destructive ring-2 ring-card"
            />
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {item.status.displayName}
        {item.status.currentVersion === null
          ? null
          : ` ${item.status.currentVersion}`}
        {item.status.latestVersion === null ||
        item.status.latestVersion === item.status.currentVersion
          ? null
          : ` → ${item.status.latestVersion}`}
      </TooltipContent>
    </Tooltip>
  );
}

function ProviderDetailRow({
  hostName,
  item,
  providerInfo,
  onStart,
}: {
  hostName: string;
  item: MachineProviderItem;
  providerInfo: ProviderInfo | undefined;
  onStart: (issue: ProviderCliActionableIssue) => void;
}) {
  const { status, issue, failure } = item;
  const state = providerItemState(item);
  const updater = issue === null ? null : providerCliUpdaterName(status);

  const retryIssue =
    failure !== null && itemIsStartable(item) ? item.issue : null;

  return (
    <div
      data-provider-row={item.provider}
      className="grid min-h-8 min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2.5 text-sm"
    >
      <span
        data-provider-icon={item.provider}
        aria-hidden
        className="flex size-3.5 shrink-0 items-center justify-center"
      >
        <ProviderIcon
          providerKind="agent"
          provider={providerInfo ?? { id: item.provider }}
          className="size-3.5 text-muted-foreground"
        />
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="w-28 shrink-0 truncate text-foreground">
          {status.displayName}
        </span>
        {status.startupUpdateError === undefined ? null : (
          <span role="alert" className="text-xs text-destructive-text">
            {status.startupUpdateError}
          </span>
        )}
        <RowVersions
          current={status.currentVersion}
          latest={issue !== null ? status.latestVersion : null}
        />
      </span>
      <span className="flex shrink-0 items-center justify-end gap-1.5">
        {state === "update-manually" ? (
          <span className="text-xs text-subtle-foreground">
            {UPDATE_STATE_PRESENTATION["update-manually"].label}
          </span>
        ) : updater === null || status.installAction === null ? null : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                data-provider-updater
                tabIndex={0}
                className="rounded-sm text-xs text-subtle-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                {updater}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              <code className="font-mono">{status.installAction.command}</code>
            </TooltipContent>
          </Tooltip>
        )}
        {failure === null ? null : (
          <FailureIndicator
            reason={PROVIDER_CLI_FAILURE_SUMMARIES[failure.kind]}
            openLabel={`View ${status.displayName} update log`}
            openTooltip="View log"
            onOpen={() => openProviderCliInstallLog(failure.logDialogState)}
          />
        )}
        {item.activity !== null ? (
          <span
            role="status"
            className="flex items-center gap-1.5 text-xs text-subtle-foreground"
          >
            {item.activity === "queued"
              ? "Queued"
              : item.phase === null
                ? "Starting update"
                : PROVIDER_CLI_INSTALL_PHASE_LABELS[item.phase]}
            <RowStateControl live state="in-progress" />
          </span>
        ) : retryIssue !== null ? (
          <RowStateControl
            state="failed"
            actionIcon={RETRY_ACTION_ICON as IconName}
            actionLabel={`Retry ${status.displayName} on ${hostName}`}
            actionTooltip="Retry"
            onClick={() => onStart(retryIssue)}
          />
        ) : state === "up-to-date" || state === "latest-unknown" ? (
          <RowStateControl state={state} />
        ) : null}
      </span>
    </div>
  );
}

interface MachineUpdateRowProps extends ProviderCliJobState {
  machine: UpdateInventoryMachine;
  now: number;
  tags: readonly string[];
  expanded: boolean;
  revealed?: boolean;
  retryUpdatePending: boolean;
  onToggle: () => void;
  onStartInstall: (hostId: string, issue: ProviderCliActionableIssue) => void;
  onRetryDaemonUpdate: (hostId: string) => void;
  onRecheckClis: (hostId: string) => void;
}

function MachineRowNote({
  machine,
  daemon,
  items,
  retryUpdatePending,
  onStartInstall,
  onRetryDaemonUpdate,
  onRecheckClis,
}: Pick<
  MachineUpdateRowProps,
  | "machine"
  | "retryUpdatePending"
  | "onStartInstall"
  | "onRetryDaemonUpdate"
  | "onRecheckClis"
> & {
  daemon: MachineDaemonState | null;
  items: MachineProviderItem[];
}) {
  const { host } = machine;

  if (daemon === "updating") {
    return (
      <>
        <RowStateCaption state="in-progress">Updating Omnyo</RowStateCaption>
        <RowStateControl live state="in-progress" />
      </>
    );
  }

  if (daemon === "stalled") {
    return (
      <>
        <RowStateCaption state="failed">Update didn't finish</RowStateCaption>
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Retry"
          actionLabel={`Retry on ${host.name} now`}
          loading={retryUpdatePending}
          onClick={() => onRetryDaemonUpdate(host.id)}
        />
      </>
    );
  }

  if (daemon === "ahead") {
    return (
      <RowStateCaption state="offline">
        Update this app to reconnect
      </RowStateCaption>
    );
  }

  if (daemon === "offline") {
    return <RowStateCaption state="offline">Offline</RowStateCaption>;
  }

  if (machine.statusError) {
    return (
      <>
        <RowStateCaption state="failed">
          Couldn't check for updates
        </RowStateCaption>
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Retry"
          actionLabel={`Check ${host.name}'s CLIs again`}
          loading={machine.statusFetching}
          onClick={() => onRecheckClis(host.id)}
        />
      </>
    );
  }

  if (items.some((item) => item.status.startupUpdateError !== undefined)) {
    return (
      <>
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Check current versions"
          actionLabel={`Check ${host.name}'s CLIs again`}
          loading={machine.statusFetching}
          onClick={() => onRecheckClis(host.id)}
        />
      </>
    );
  }

  const failed = items.filter((item) => item.failure !== null);

  if (failed.length > 0) {
    const retryable = failed.filter(itemIsStartable);

    return (
      <>
        <RowStateCaption state="failed">
          {failed.length === 1
            ? `${failed[0]?.status.displayName} failed`
            : `${failed.length} failed`}
        </RowStateCaption>
        {retryable.length === 0 ? null : (
          <RowStateControl
            state="failed"
            actionIcon={RETRY_ACTION_ICON as IconName}
            actionTooltip="Retry"
            actionLabel={`Retry failed updates on ${host.name}`}
            onClick={() => {
              for (const item of retryable) {
                onStartInstall(host.id, item.issue);
              }
            }}
          />
        )}
      </>
    );
  }

  const manual = items.filter((item) => item.issue?.action === null).length;

  if (manual > 0) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="inline-flex min-h-5 items-center gap-1 rounded-md bg-state-hover px-1.5 py-0.5 text-xs leading-4 font-medium text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            <Icon aria-hidden name="Terminal" className="size-3 shrink-0" />
            {manual} {manual === 1 ? "CLI" : "CLIs"} to update in terminal
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {UPDATE_STATE_PRESENTATION["update-manually"].label}
        </TooltipContent>
      </Tooltip>
    );
  }

  return null;
}

export function MachineUpdateRow({
  machine,
  now,
  tags,
  expanded,
  revealed = false,
  retryUpdatePending,
  runningJobKey,
  runningPhase,
  queuedJobKeys,
  failuresByJobKey,
  onToggle,
  onStartInstall,
  onRetryDaemonUpdate,
  onRecheckClis,
}: MachineUpdateRowProps) {
  const { host } = machine;
  const providerRoster = useSystemProviders().data;

  const items = machineProviderItems(machine, {
    runningJobKey,
    runningPhase,
    queuedJobKeys,
    failuresByJobKey,
  });

  const outdated = items.filter((item) => item.issue !== null);
  const startable = items.filter(itemIsStartable);
  const daemon = machineDaemonState(machine, now);
  const expandable = items.length > 0;
  const detailId = `updates-machine-detail-${host.id}`;

  const startupError = machine.statusError
    ? machine.startupCheckError
    : items.find((item) => item.status.startupUpdateError)?.status
        .startupUpdateError;

  const providerInfoFor = (provider: string) =>
    providerRoster?.find((candidate) => candidate.id === provider);

  return (
    <Collapsible
      open={expanded && expandable}
      data-updates-machine={host.id}
      className={revealed ? REVEALED_CONTENT_MOTION : undefined}
    >
      <div
        className={cn(
          "relative grid min-h-12 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2 text-sm",
          expandable && "hover:bg-state-hover",
        )}
      >
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex h-5 w-6 shrink-0 items-center justify-center">
            <Icon
              aria-hidden
              name="Laptop"
              className="size-4 text-muted-foreground"
            />
          </span>
          <span className="flex min-w-0 items-baseline gap-2">
            {expandable ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={detailId}
                className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left font-medium text-foreground after:absolute after:inset-0 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                onClick={onToggle}
              >
                <span className="min-w-0 truncate">{host.name}</span>
                <Icon
                  aria-hidden
                  name="ChevronDown"
                  className={cn(
                    "size-3.5 shrink-0 text-subtle-foreground",
                    DISCLOSURE_CHEVRON_TRANSITION,
                    expanded && "rotate-180",
                  )}
                />
              </button>
            ) : (
              <span className="min-w-0 truncate font-medium text-foreground">
                {host.name}
              </span>
            )}
            {tags.map((tag) => (
              <span
                key={tag}
                data-machine-tag
                className="shrink-0 text-xs text-subtle-foreground"
              >
                {tag}
              </span>
            ))}
          </span>
        </span>
        <span className="relative z-10 flex min-w-0 items-center justify-end gap-2">
          <MachineRowNote
            machine={machine}
            daemon={daemon}
            items={items}
            retryUpdatePending={retryUpdatePending}
            onStartInstall={onStartInstall}
            onRetryDaemonUpdate={onRetryDaemonUpdate}
            onRecheckClis={onRecheckClis}
          />
          {outdated.length === 0 ? null : (
            <span
              data-provider-pile
              className="flex shrink-0 items-center pl-1"
            >
              {outdated.map((item) => (
                <ProviderAvatar
                  key={item.provider}
                  item={item}
                  providerInfo={providerInfoFor(item.provider)}
                  onToggle={onToggle}
                />
              ))}
            </span>
          )}
        </span>
        {daemon === null &&
        startupError &&
        (!expanded || machine.statusError) ? (
          <span
            role="alert"
            className="col-span-2 min-w-0 pl-9 text-xs text-destructive-text [overflow-wrap:anywhere]"
          >
            {startupError}
          </span>
        ) : null}
      </div>
      <CollapsibleContent id={detailId} data-updates-machine-detail>
        <div className="border-t border-border-seam bg-muted/25 py-2 pr-4 pl-13">
          {items.map((item) => (
            <ProviderDetailRow
              key={item.provider}
              hostName={host.name}
              item={item}
              providerInfo={providerInfoFor(item.provider)}
              onStart={(issue) => onStartInstall(host.id, issue)}
            />
          ))}
          {startable.length === 0 ? null : (
            <div className="flex justify-end pt-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => {
                  for (const item of startable) {
                    onStartInstall(host.id, item.issue);
                  }
                }}
              >
                Update {host.name}
              </Button>
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ServiceRestartRow({ host, permissions }: ServiceRestart) {
  const { actionError, canRepairLaunchAgent, repairLaunchAgent, repairPhase } =
    useMacosPermissionsActions({
      hostId: host.id,
      settingsTarget: "machine",
      attribution: permissions.launchAgentAttribution,
      pendingWhenIdle: permissions.launchAgentRepair.pendingWhenIdle,
    });

  const queued = repairPhase === "scheduled_when_idle";
  const busy = isLaunchAgentRepairBusy(repairPhase);

  return (
    <UpdatesRow
      leading={
        <Icon
          name={queued ? "Clock" : "ArrowReloadHorizontal"}
          className="size-4"
          aria-hidden
        />
      }
      actions={
        queued ? (
          <RowStateCaption state="in-progress">Restart queued</RowStateCaption>
        ) : canRepairLaunchAgent && !permissions.workerSetup ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={`Restart background service on ${host.name}`}
            onClick={() => void repairLaunchAgent("auto")}
          >
            {busy ? "Restarting…" : "Restart service"}
          </Button>
        ) : (
          <Button asChild size="sm" variant="outline">
            <Link to={getMacosPermissionsRoutePath(host.id)}>Review setup</Link>
          </Button>
        )
      }
    >
      <span className="min-w-0">
        <span className="block truncate font-medium">{host.name}</span>
        <span className="block text-xs text-muted-foreground">
          {queued
            ? "The Omnyo service will restart when chats finish."
            : "Restart the background service to finish updating Omnyo."}
        </span>
        {actionError ? (
          <span role="alert" className="block text-xs text-destructive-text">
            {actionError}
          </span>
        ) : null}
      </span>
    </UpdatesRow>
  );
}

export function OmnyoUpdatesCard({
  children,
  headerAction,
}: {
  children: ReactNode;
  headerAction?: ReactNode;
}) {
  return (
    <div data-updates-domain="omnyo">
      <SettingsSection
        action={headerAction}
        actionPlacement="inline"
        bodyClassName="overflow-hidden p-0"
        title="Omnyo"
      >
        <div className="divide-y divide-border">{children}</div>
      </SettingsSection>
    </div>
  );
}

function pluralMachines(count: number): string {
  return `${count} machine${count === 1 ? "" : "s"}`;
}

function quietFleetSummary(machines: readonly UpdateInventoryMachine[]): {
  message: string;
  checking: boolean;
} {
  const connected = machines.filter(
    (machine) => machine.host.status === "connected",
  );

  const offline = machines.length - connected.length;

  if (connected.some((machine) => machine.statusPending)) {
    return { message: "Checking for updates…", checking: true };
  }

  if (connected.length === 0) {
    return {
      message:
        machines.length === 1
          ? `${machines[0]?.host.name} is offline.`
          : `All ${pluralMachines(machines.length)} are offline.`,
      checking: false,
    };
  }

  const scope =
    machines.length === 1
      ? `on ${connected[0]?.host.name}`
      : offline === 0
        ? `on all ${pluralMachines(connected.length)}`
        : `on ${pluralMachines(connected.length)}`;

  return {
    message: `Nothing to update ${scope}.${offline === 0 ? "" : ` ${offline} offline.`}`,
    checking: false,
  };
}

interface ProviderCliUpdatesSectionProps extends ProviderCliJobState {
  machines: readonly UpdateInventoryMachine[];
  now: number;
  localDaemonHostId: string | null;
  serverHostId: string | null;
  retryPendingHostId: string | null;
  onStartInstall: (hostId: string, issue: ProviderCliActionableIssue) => void;
  onRetryDaemonUpdate: (hostId: string) => void;
  onRetryAllDaemonUpdates: (hostIds: string[]) => void;
  onRecheckClis: (hostId: string) => void;
}

export function ProviderCliUpdatesSection({
  machines,
  now,
  localDaemonHostId,
  serverHostId,
  retryPendingHostId,
  runningJobKey,
  runningPhase,
  queuedJobKeys,
  failuresByJobKey,
  onStartInstall,
  onRetryDaemonUpdate,
  onRetryAllDaemonUpdates,
  onRecheckClis,
}: ProviderCliUpdatesSectionProps) {
  const [expandedHostIds, setExpandedHostIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [showAll, setShowAll] = useState(false);

  const [revealedHostIds, setRevealedHostIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const jobs = { runningJobKey, runningPhase, queuedJobKeys, failuresByJobKey };

  const remainingJobs = (runningJobKey === null ? 0 : 1) + queuedJobKeys.size;
  const [batch, setBatch] = useState({ total: 0, remaining: 0 });

  if (batch.remaining !== remainingJobs) {
    setBatch({
      total:
        remainingJobs === 0
          ? 0
          : batch.remaining === 0
            ? remainingJobs
            : batch.total + Math.max(0, remainingJobs - batch.remaining),
      remaining: remainingJobs,
    });
  }

  const attention = machines.filter((machine) =>
    machineNeedsAttention(machine, now),
  );

  const quiet = machines.filter(
    (machine) => !machineNeedsAttention(machine, now),
  );

  const listed = showAll ? [...attention, ...quiet] : attention;

  const startable = machines.flatMap((machine) =>
    machineProviderItems(machine, jobs)
      .filter(itemIsStartable)
      .map((item) => ({ hostId: machine.host.id, issue: item.issue })),
  );

  const stalledHostIds = machines
    .filter((machine) => machineDaemonState(machine, now) === "stalled")
    .map((machine) => machine.host.id);

  const updateAllButton =
    remainingJobs === 0 && startable.length > 0 ? (
      <UpdateActionButton
        label={`Update all ${startable.length} CLI tool${startable.length === 1 ? "" : "s"}`}
        tooltipLabel="Update CLIs without interrupting chats"
        icon={UPDATE_ACTION_ICON}
        visibleLabel="Update all"
        variant="default"
        onClick={() => {
          for (const { hostId, issue } of startable) {
            onStartInstall(hostId, issue);
          }
        }}
      />
    ) : null;

  const progress =
    remainingJobs > 0 ? (
      <span
        role="status"
        data-updates-progress
        className="flex h-7 items-center gap-1.5 text-xs text-subtle-foreground"
      >
        <Icon aria-hidden name="Loading" className="size-3.5 animate-spin" />
        {runningPhase == null
          ? "Updating"
          : PROVIDER_CLI_INSTALL_PHASE_LABELS[runningPhase]}
        {batch.total > 1 && batch.remaining === remainingJobs
          ? ` ${batch.total - remainingJobs + 1} of ${batch.total}`
          : ""}
      </span>
    ) : null;

  const retryAllButton =
    stalledHostIds.length > BULK_RETRY_THRESHOLD ? (
      <UpdateActionButton
        label={`Update all ${stalledHostIds.length} machines now`}
        visibleLabel="Retry all"
        icon="RotateCcw"
        iconPosition="end"
        variant="default"
        className="font-medium"
        onClick={() => onRetryAllDaemonUpdates(stalledHostIds)}
      />
    ) : null;

  const bulkActions =
    retryAllButton !== null || updateAllButton !== null || progress !== null ? (
      <div
        role="toolbar"
        aria-label="Bulk update actions"
        className="flex flex-wrap items-center justify-end gap-2"
      >
        {progress}
        {retryAllButton}
        {updateAllButton}
      </div>
    ) : null;

  const summary = quietFleetSummary(quiet);

  return (
    <div data-updates-domain="provider-clis" className="space-y-2">
      <SettingsSection
        action={bulkActions}
        actionPlacement="inline"
        bodyClassName="overflow-hidden p-0"
        title="Provider CLIs"
        description="Updates run immediately when a machine is idle and never interrupt running chats unless you force an update."
      >
        {machines.length === 0 ? (
          <ResourceListState state="empty" message="No machines available." />
        ) : listed.length === 0 ? (
          <div
            data-updates-summary
            className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm text-muted-foreground"
          >
            <span className="flex h-5 w-6 shrink-0 items-center justify-center">
              <Icon
                aria-hidden
                name={summary.checking ? "Loading" : "CircleCheck"}
                className={cn(
                  "size-4 text-input",
                  summary.checking && "animate-spin",
                )}
              />
            </span>
            {summary.message}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {listed.map((machine) => {
              const hostId = machine.host.id;

              const tags = [
                hostId === serverHostId ? "Server" : null,
                machines.length > 1 && hostId === localDaemonHostId
                  ? "This machine"
                  : null,
              ].filter((tag): tag is string => tag !== null);

              return (
                <MachineUpdateRow
                  key={hostId}
                  machine={machine}
                  now={now}
                  tags={tags}
                  expanded={expandedHostIds.has(hostId)}
                  revealed={revealedHostIds.has(hostId)}
                  retryUpdatePending={retryPendingHostId === hostId}
                  runningJobKey={runningJobKey}
                  runningPhase={runningPhase}
                  queuedJobKeys={queuedJobKeys}
                  failuresByJobKey={failuresByJobKey}
                  onToggle={() => {
                    setExpandedHostIds((current) => {
                      const next = new Set(current);

                      if (!next.delete(hostId)) {
                        next.add(hostId);
                      }

                      return next;
                    });
                  }}
                  onStartInstall={onStartInstall}
                  onRetryDaemonUpdate={onRetryDaemonUpdate}
                  onRecheckClis={onRecheckClis}
                />
              );
            })}
          </div>
        )}
      </SettingsSection>
      {quiet.length === 0 ? null : (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-subtle-foreground">
          {attention.length === 0 ? null : (
            <span>
              {quiet.length === 1
                ? "1 other machine has nothing to update"
                : `${quiet.length} other machines have nothing to update`}
            </span>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={showAll}
            className="text-muted-foreground hover:text-foreground"
            onClick={() => {
              setRevealedHostIds(
                showAll
                  ? new Set()
                  : new Set(quiet.map((machine) => machine.host.id)),
              );
              setShowAll(!showAll);
            }}
          >
            <Icon
              aria-hidden
              name="ChevronDown"
              className={cn(
                DISCLOSURE_CHEVRON_TRANSITION,
                showAll && "rotate-180",
              )}
            />
            {showAll
              ? attention.length === 0
                ? "Hide machines"
                : "Hide"
              : attention.length === 0
                ? "Show machines"
                : "Show all"}
          </Button>
        </p>
      )}
    </div>
  );
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}

const AUTO_UPDATE_CHECK_COOLDOWN_MS = 5 * 60_000;

const lastAutoUpdateCheckAtByClient = new WeakMap<object, number>();

export function UpdatesSettingsSection() {
  const queryClient = useQueryClient();
  const inventory = useUpdateInventory();
  const { localDaemonHostId } = useHostDaemon();
  const systemConfig = useSystemConfig();
  const serverPrimaryHostId = systemConfig.data?.primaryHostId ?? null;
  const updateGeneralSettings = useUpdateGeneralSettings();
  const { desktopApi, desktopInfo, isDesktop, appUpdate } = inventory;
  const retryHostUpdate = useRetryHostUpdate();

  const isChecking = useSyncExternalStore(
    subscribeAppUpdateCheck,
    getAppUpdateCheckSnapshot,
  );

  usePageBackgroundRefresh(
    "settings-updates",
    inventory.isLoading ||
      isChecking ||
      inventory.machines.some((machine) => machine.statusFetching),
  );

  const now = useNow(30_000);

  const {
    failuresByJobKey,
    queuedJobKeys,
    runningJobKey,
    runningPhase,
    startInstall,
  } = useProviderCliInstallRunner();

  const applyAppUpdate = useApplyAppUpdate();
  const cancelAppUpdate = useCancelAppUpdate();

  const [confirmingAppUpdateThreads, setConfirmingAppUpdateThreads] = useState<
    number | null
  >(null);

  const [desktopRelaunchError, setDesktopRelaunchError] = useState<
    string | null
  >(null);

  const [confirmingForceDesktopRelaunch, setConfirmingForceDesktopRelaunch] =
    useState<{ runningThreads: number } | null>(null);

  function startAppUpdate(intent: AppUpdateIntent): void {
    const runningThreadCount = appUpdate?.runningThreadCount ?? 0;

    if (
      intent === "now" ||
      (intent === "default" &&
        runningThreadCount > 0 &&
        !(
          appUpdate?.support.kind === "supported" &&
          (appUpdate.support.mode === "private" ||
            appUpdate.support.mode === "public")
        ))
    ) {
      setConfirmingAppUpdateThreads(runningThreadCount);

      return;
    }

    applyAppUpdate.mutate(
      {
        confirmInterruptingThreads: false,
        ...(intent === "drain" ? { drainNewTurns: true } : {}),
      },
      {
        onError: (error) => {
          const count = runningThreadCountFromError(error);

          if (count !== null) setConfirmingAppUpdateThreads(count);
        },
      },
    );
  }

  const connectedHostIds = inventory.machines
    .filter((machine) => machine.host.status === "connected")
    .map((machine) => machine.host.id);

  function handleCheckForUpdates(): void {
    startAppUpdateCheck(async () => {
      const [appCheck, appUpdateCheck] = await Promise.allSettled([
        desktopApi !== null
          ? desktopApi.checkForUpdates().then(() => null)
          : sdk.system.version({ force: true }),
        sdk.system.appUpdate({ force: true }),
      ]);

      if (appUpdateCheck.status === "fulfilled") {
        hydrateAppUpdateStatus({ queryClient, status: appUpdateCheck.value });
      }

      if (appCheck.status === "rejected") {
        throw appCheck.reason;
      }

      if (appCheck.value !== null) {
        hydrateSystemVersionCache({ queryClient, version: appCheck.value });
      }

      for (const hostId of connectedHostIds) {
        void invalidateHostProviderCliStatus({ queryClient, hostId });
      }
    });
  }

  const hostsSettled = !inventory.isLoading;
  useEffect(() => {
    const nowMs = Date.now();
    const last = lastAutoUpdateCheckAtByClient.get(queryClient);

    if (
      !hostsSettled ||
      (last !== undefined &&
        last <= nowMs &&
        nowMs - last < AUTO_UPDATE_CHECK_COOLDOWN_MS)
    ) {
      return;
    }

    lastAutoUpdateCheckAtByClient.set(queryClient, nowMs);
    handleCheckForUpdates();
    // oxlint-disable-next-line react/exhaustive-deps
  }, [hostsSettled, queryClient]);

  const appUpdateVisible =
    desktopInfo?.updateAvailable === true ||
    inventory.systemVersion?.updateAvailable === true ||
    inventory.appUpdateAvailable ||
    (appUpdate?.support.kind === "supported" &&
      (appUpdate.available !== null ||
        appUpdate.activity.phase !== "idle" ||
        appUpdate.newTurnsPausedForUpdate ||
        pendingAppUpdateResult(appUpdate) !== null));

  const relevantFleetMachines = inventory.machines.filter(
    machineHasRelevantHealthStatus,
  );

  const hasStalledMachine = relevantFleetMachines.some(
    (machine) => machineDaemonState(machine, now) === "stalled",
  );

  const hasProviderUpdates = inventory.machines.some(
    (machine) => visibleProviderUpdateIssues(machine).length > 0,
  );

  const serverRunsSeparately =
    isDesktop && appUpdate !== undefined && !isDesktopOwnedServer(appUpdate);

  const hasUpdateWork =
    appUpdateVisible ||
    inventory.serviceRestarts.length > 0 ||
    hasProviderUpdates ||
    hasStalledMachine;

  const fleetIsHealthy = relevantFleetMachines.length === 0;

  const showFallbackOmnyoStatus =
    !hasUpdateWork && !fleetIsHealthy && isDesktop && desktopInfo === null;

  const relaunchDesktop =
    desktopApi === null || showFallbackOmnyoStatus
      ? null
      : (force = false) => {
          setDesktopRelaunchError(null);
          relaunchIntoDesktopUpdate(desktopApi, {
            force,
            onBusy: ({ runningThreads }) =>
              setConfirmingForceDesktopRelaunch({ runningThreads }),
            onError: setDesktopRelaunchError,
          });
        };

  const forceRelaunchDesktop =
    relaunchDesktop === null ? null : () => relaunchDesktop(true);

  const retryDesktop =
    desktopApi === null || showFallbackOmnyoStatus
      ? null
      : () => {
          void desktopApi.checkForUpdates().catch((error) => {
            appToast.error("Update retry failed", {
              description: checkErrorDescription(error),
            });
          });
        };

  const appRow = (
    <OmnyoAppUpdateRows
      name={isDesktop ? "Desktop" : "Server"}
      systemVersion={inventory.systemVersion}
      appUpdate={desktopInfo === null ? appUpdate : undefined}
      applyPending={applyAppUpdate.isPending}
      desktopInfo={desktopInfo}
      desktopRelaunchError={desktopRelaunchError}
      isDesktop={isDesktop}
      isChecking={isChecking}
      onApplyAppUpdate={startAppUpdate}
      onCancelAppUpdate={() => cancelAppUpdate.mutate()}
      cancelPending={cancelAppUpdate.isPending}
      onRetryAppCheck={handleCheckForUpdates}
      onShowAppUpdateResult={openAppUpdateResultDetails}
      onRelaunchDesktop={relaunchDesktop}
      onForceRelaunchDesktop={forceRelaunchDesktop}
      onRetryDesktop={retryDesktop}
    />
  );

  const serverAppRow = (
    <OmnyoAppUpdateRows
      name="Server"
      systemVersion={inventory.systemVersion}
      appUpdate={appUpdate}
      applyPending={applyAppUpdate.isPending}
      desktopInfo={null}
      isDesktop={false}
      isChecking={isChecking}
      onApplyAppUpdate={startAppUpdate}
      onCancelAppUpdate={() => cancelAppUpdate.mutate()}
      cancelPending={cancelAppUpdate.isPending}
      onRetryAppCheck={handleCheckForUpdates}
      onShowAppUpdateResult={openAppUpdateResultDetails}
      onRelaunchDesktop={null}
      onRetryDesktop={null}
    />
  );

  const desktopClientRow = (
    <OmnyoAppUpdateRows
      name="Desktop"
      systemVersion={undefined}
      desktopInfo={desktopInfo}
      desktopRelaunchError={desktopRelaunchError}
      isDesktop={isDesktop}
      isChecking={isChecking}
      onRetryAppCheck={handleCheckForUpdates}
      onRelaunchDesktop={relaunchDesktop}
      onForceRelaunchDesktop={forceRelaunchDesktop}
      onRetryDesktop={retryDesktop}
    />
  );

  function retryDaemonUpdate(hostId: string): void {
    retryHostUpdate.mutate(hostId, {
      onSuccess: () => {
        const machine = inventory.machines.find(
          (candidate) => candidate.host.id === hostId,
        );

        appToast.success(
          `Retrying the update on ${machine?.host.name ?? "the requested machine"}`,
        );
      },
    });
  }

  function retryAllStalledDaemonUpdates(hostIds: string[]): void {
    for (const hostId of hostIds) {
      retryHostUpdate.mutate(hostId);
    }

    appToast.success(`Retrying the update on ${hostIds.length} machines`);
  }

  const checkForUpdatesButton = (
    <UpdateActionButton
      label="Check for updates"
      visibleLabel="Check for updates"
      icon={RETRY_ACTION_ICON as IconName}
      loading={isChecking}
      onClick={handleCheckForUpdates}
    />
  );

  return (
    <div className="space-y-6">
      <OmnyoUpdatesCard headerAction={checkForUpdatesButton}>
        <MobileUpdateLogin needsUpdateAccess={appUpdateVisible}>
          {serverRunsSeparately ? serverAppRow : appRow}
        </MobileUpdateLogin>
        {serverRunsSeparately ? desktopClientRow : null}
        {inventory.serviceRestarts.map((restart) => (
          <ServiceRestartRow key={restart.host.id} {...restart} />
        ))}
      </OmnyoUpdatesCard>

      <SettingsWithControl
        label="Update provider CLIs on startup"
        description="Automatically install missing enabled CLIs and update installed CLIs when machines are idle."
      >
        <Switch
          aria-label="Update provider CLIs on startup"
          checked={
            systemConfig.data?.generalSettings
              .autoUpdateProviderClisOnStartup ?? true
          }
          disabled={systemConfig.data === undefined}
          onCheckedChange={(autoUpdateProviderClisOnStartup) =>
            updateGeneralSettings.mutate({ autoUpdateProviderClisOnStartup })
          }
        />
      </SettingsWithControl>

      <ProviderCliUpdatesSection
        machines={inventory.machines}
        now={now}
        localDaemonHostId={localDaemonHostId}
        serverHostId={serverPrimaryHostId}
        retryPendingHostId={
          retryHostUpdate.isPending ? (retryHostUpdate.variables ?? null) : null
        }
        runningJobKey={runningJobKey}
        runningPhase={runningPhase}
        queuedJobKeys={queuedJobKeys}
        failuresByJobKey={failuresByJobKey}
        onStartInstall={(hostId, issue) => {
          const machine = inventory.machines.find(
            (candidate) => candidate.host.id === hostId,
          );

          startInstall({
            hostId,
            ...(machine === undefined ? {} : { hostName: machine.host.name }),
            issue,
            confirmInterruptingThreads: false,
          });
        }}
        onRetryDaemonUpdate={retryDaemonUpdate}
        onRetryAllDaemonUpdates={retryAllStalledDaemonUpdates}
        onRecheckClis={(hostId) => {
          void invalidateHostProviderCliStatus({ queryClient, hostId });
        }}
      />
      <UpstreamCredit />
      <ConfirmDeleteDialog
        open={confirmingAppUpdateThreads !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmingAppUpdateThreads(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title="Force update Server?"
          description={
            appUpdate === undefined
              ? runningThreadsWarning(confirmingAppUpdateThreads ?? 0)
              : updateNowDescription({
                  ...appUpdate,
                  runningThreadCount:
                    confirmingAppUpdateThreads ?? appUpdate.runningThreadCount,
                })
          }
          confirmLabel="Force update"
          pending={applyAppUpdate.isPending}
          onCancel={() => setConfirmingAppUpdateThreads(null)}
          onConfirm={() => {
            applyAppUpdate.mutate(
              { confirmInterruptingThreads: true },
              { onSettled: () => setConfirmingAppUpdateThreads(null) },
            );
          }}
        />
      </ConfirmDeleteDialog>
      <ConfirmDeleteDialog
        open={confirmingForceDesktopRelaunch !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmingForceDesktopRelaunch(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title="Pause chats to relaunch Desktop?"
          description={
            confirmingForceDesktopRelaunch === null
              ? ""
              : `${String(confirmingForceDesktopRelaunch.runningThreads)} running chat${
                  confirmingForceDesktopRelaunch.runningThreads === 1
                    ? " is"
                    : "s are"
                } active on your built-in server. Force relaunch pauses ${
                  confirmingForceDesktopRelaunch.runningThreads === 1
                    ? "it"
                    : "them"
                }, restarts Desktop, and resumes afterward.`
          }
          confirmLabel="Force relaunch"
          pending={false}
          onCancel={() => setConfirmingForceDesktopRelaunch(null)}
          onConfirm={() => {
            setConfirmingForceDesktopRelaunch(null);
            forceRelaunchDesktop?.();
          }}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import type {
  HostMacosSpotlightResponse,
  MacosSpotlightFolderCategory,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import { SettingsSection } from "@/components/ui/settings-section";
import {
  type MacosSpotlightActionClient,
  type MacosSpotlightActionState,
  useMacosSpotlightActions,
} from "@/hooks/queries/macos-spotlight-queries";

const CATEGORY_LABELS: Record<MacosSpotlightFolderCategory, string> = {
  code: "Code",
  worktrees: "Worktrees",
  omnyo: "Omnyo",
  agents: "Agents",
  caches: "Caches",
  toolchains: "Toolchains",
};

function spotlightRowPresentation({
  spotlight,
  checking,
  actionState,
}: {
  spotlight: HostMacosSpotlightResponse | null;
  checking: boolean;
  actionState: MacosSpotlightActionState;
}): { tone: StatusTone; status: string; detail: string } {
  if (actionState.status === "applying") {
    return {
      tone: "pending",
      status: "Updating…",
      detail:
        "Approve the macOS administrator prompt to back up Spotlight settings and apply exclusions.",
    };
  }

  if (actionState.status === "restoring") {
    return {
      tone: "pending",
      status: "Restoring…",
      detail: "Approve the macOS administrator prompt to restore your backup.",
    };
  }

  if (spotlight === null && checking) {
    return {
      tone: "pending",
      status: "Checking…",
      detail: "Checking Spotlight indexing status and dev folders on this Mac.",
    };
  }

  if (spotlight === null) {
    return {
      tone: "neutral",
      status: "Unavailable",
      detail: "Spotlight status could not be checked on this Mac.",
    };
  }

  const totalRecommended = spotlight.recommendedFolders.length;
  const pendingCount = spotlight.pendingCount;

  if (spotlight.indexingState === "disabled") {
    return {
      tone: "warning",
      status: "Indexing off",
      detail:
        totalRecommended > 0
          ? `Spotlight search is disabled. Re-enable it and exclude ${totalRecommended} code, cache, and Omnyo folders (backs up Spotlight settings first).`
          : "Spotlight search is disabled on this Mac. Re-enable it with one click.",
    };
  }

  if (pendingCount > 0) {
    return {
      tone: "neutral",
      status: `${pendingCount} ${pendingCount === 1 ? "folder" : "folders"}`,
      detail:
        "Exclude code, worktrees, caches, and Omnyo folders so Spotlight stays fast (backs up Spotlight settings first).",
    };
  }

  return {
    tone: "success",
    status: "Optimized",
    detail:
      totalRecommended > 0
        ? `Excluded ${totalRecommended} dev and Omnyo folders from Spotlight.`
        : "No extra dev or cache folders need Spotlight exclusions.",
  };
}

export interface MacosSpotlightDragTileProps {
  folderPaths: readonly string[];
  onStartDrag: (paths: readonly string[]) => void;
  className?: string;
}

export function MacosSpotlightDragTile({
  folderPaths,
  onStartDrag,
  className,
}: MacosSpotlightDragTileProps) {
  const [dragPulse, setDragPulse] = useState(false);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  if (folderPaths.length === 0) {
    return null;
  }

  const triggerDragPulse = () => {
    setDragPulse(true);

    if (pulseTimerRef.current !== null) {
      clearTimeout(pulseTimerRef.current);
    }

    pulseTimerRef.current = setTimeout(() => {
      setDragPulse(false);
    }, 350);
  };

  const countLabel = `${folderPaths.length} ${folderPaths.length === 1 ? "folder" : "folders"}`;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5",
        className,
      )}
    >
      <div className="min-w-[min(100%,14rem)] flex-1 space-y-1">
        <p className="text-xs font-medium text-foreground">
          Drag all {countLabel} into Spotlight Privacy
        </p>
        <p className="text-[11px] leading-4 text-muted-foreground">
          Drop this tile onto System Settings → Spotlight → Search Privacy to
          add every folder at once.
        </p>
      </div>

      <div
        draggable
        role="img"
        data-testid="macos-spotlight-drag-tile"
        aria-label={`Drag ${countLabel} into Spotlight Privacy`}
        onDragStart={(event) => {
          event.preventDefault();
          triggerDragPulse();
          onStartDrag(folderPaths);
        }}
        className={cn(
          "flex h-13 w-48 shrink-0 cursor-grab select-none items-center gap-2.5 rounded-lg border border-primary/40 bg-primary/8 px-3 transition active:scale-[0.985] active:cursor-grabbing hover:bg-primary/14",
          dragPulse && "scale-[0.985] bg-primary/18",
        )}
      >
        <Icon
          name="Folder"
          aria-hidden
          className="size-5 shrink-0 text-primary"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold leading-4 text-foreground">
            {countLabel}
          </div>
          <div className="truncate text-[11px] leading-3.5 text-muted-foreground">
            Drag all at once
          </div>
        </div>
        <svg
          width="10"
          height="14"
          viewBox="0 0 10 14"
          aria-hidden="true"
          className="shrink-0 stroke-muted-foreground/70"
        >
          <line
            x1="1"
            y1="2"
            x2="9"
            y2="2"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="1"
            y1="7"
            x2="9"
            y2="7"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="1"
            y1="12"
            x2="9"
            y2="12"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
}

export interface MacosSpotlightControlProps {
  hostId: string | null;
  spotlight: HostMacosSpotlightResponse | null;
  checking?: boolean;
  onRefresh?: () => void;
  hostsApi?: MacosSpotlightActionClient;
  listLabel?: string;
}

export function MacosSpotlightControl({
  hostId,
  spotlight,
  checking = false,
  onRefresh,
  hostsApi,
  listLabel = "macOS Spotlight indexing",
}: MacosSpotlightControlProps) {
  const [showFolders, setShowFolders] = useState(false);

  const {
    actionState,
    applyExclusions,
    canApply,
    canDragSpotlightFolders,
    canOpenSpotlightSettings,
    canRestore,
    openSpotlightSettings,
    restoreBackup,
    startSpotlightFoldersDrag,
  } = useMacosSpotlightActions({
    hostId,
    onRefresh,
    hostsApi,
  });

  const foldersExpanded =
    showFolders || actionState.status === "requires_system_settings";

  const presentation = spotlightRowPresentation({
    spotlight,
    checking,
    actionState,
  });

  const isBusy =
    actionState.status === "applying" || actionState.status === "restoring";

  const isDisabled = spotlight?.indexingState === "disabled";
  const pendingCount = spotlight?.pendingCount ?? 0;
  const recommendedFolders = spotlight?.recommendedFolders ?? [];

  const pendingFolderPaths = recommendedFolders
    .filter((folder) => !folder.excluded)
    .map((folder) => folder.path);

  const dragPaths =
    actionState.status === "requires_system_settings" &&
    actionState.result.addedPaths.length > 0
      ? actionState.result.addedPaths
      : pendingFolderPaths;

  const needsSetup = isDisabled || pendingCount > 0;
  const canRunSetup = canApply && (spotlight?.canApplyInApp ?? false);

  const hasBackup =
    spotlight?.latestBackup !== null && spotlight?.latestBackup !== undefined;

  const primaryActionLabel = isDisabled
    ? recommendedFolders.length > 0
      ? "Fix & exclude"
      : "Re-enable Spotlight"
    : "Exclude folders";

  return (
    <div className="space-y-2">
      <StatusList label={listLabel}>
        <StatusRow
          tone={presentation.tone}
          title="Spotlight indexing"
          status={presentation.status}
          detail={presentation.detail}
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              {needsSetup && canRunSetup ? (
                <Button
                  type="button"
                  size="xs"
                  variant={isDisabled ? "default" : "outline"}
                  disabled={isBusy}
                  onClick={() =>
                    void applyExclusions({
                      enableIndexing: true,
                      rebuildIndex: false,
                    })
                  }
                >
                  {actionState.status === "applying" ? (
                    <Icon
                      name="Loading"
                      aria-hidden
                      className="size-3 animate-spin"
                    />
                  ) : null}
                  {actionState.status === "applying"
                    ? "Updating…"
                    : primaryActionLabel}
                </Button>
              ) : null}
              {hasBackup && canRestore ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() =>
                    void restoreBackup(spotlight?.latestBackup?.backupPath)
                  }
                >
                  {actionState.status === "restoring" ? (
                    <Icon
                      name="Loading"
                      aria-hidden
                      className="size-3 animate-spin"
                    />
                  ) : null}
                  {actionState.status === "restoring"
                    ? "Restoring…"
                    : "Restore backup"}
                </Button>
              ) : null}
              {recommendedFolders.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-expanded={foldersExpanded}
                  onClick={() => setShowFolders((current) => !current)}
                >
                  <Icon
                    name={foldersExpanded ? "ChevronDown" : "ChevronRight"}
                    aria-hidden
                    className="size-3"
                  />
                  {foldersExpanded
                    ? "Hide folders"
                    : `${recommendedFolders.length} folders`}
                </Button>
              ) : null}
            </div>
          }
        />
      </StatusList>

      {actionState.status === "requires_system_settings" ? (
        <Notice
          tone="warning"
          heading="Add folders in Spotlight Privacy."
          actions={
            canOpenSpotlightSettings ? (
              <Button
                type="button"
                size="xs"
                variant="soft"
                onClick={() => void openSpotlightSettings()}
              >
                Open Spotlight Privacy
              </Button>
            ) : undefined
          }
        >
          {actionState.openError ? (
            <p role="alert" className="text-destructive-text">
              {actionState.openError}
            </p>
          ) : null}
          {actionState.result.indexingEnabled
            ? canDragSpotlightFolders
              ? "Spotlight indexing is enabled and a config snapshot was backed up. Open Spotlight Privacy, then drag the tile below onto the list to add every folder at once."
              : "Spotlight indexing is enabled and a config snapshot was backed up. macOS restricts direct plist writes, so add the folders below in System Settings → Spotlight → Search Privacy (press ⌘⇧. to select hidden folders)."
            : canDragSpotlightFolders
              ? "Open Spotlight Privacy, then drag the tile below onto the list to exclude every folder at once."
              : "macOS restricts direct Spotlight plist writes. Open System Settings → Spotlight → Search Privacy and add the folders below (press ⌘⇧. to select hidden folders)."}
        </Notice>
      ) : null}

      {actionState.status === "requires_system_settings" &&
      canDragSpotlightFolders &&
      dragPaths.length > 0 ? (
        <MacosSpotlightDragTile
          folderPaths={dragPaths}
          onStartDrag={startSpotlightFoldersDrag}
        />
      ) : null}

      {foldersExpanded && recommendedFolders.length > 0 ? (
        <div
          className="max-h-48 overflow-y-auto rounded-lg border border-border/70 bg-muted/25 px-3 py-2"
          aria-label="Spotlight excluded folder list"
        >
          <ul className="space-y-1 text-xs">
            {recommendedFolders.map((folder) => (
              <li
                key={folder.path}
                className="flex items-center justify-between gap-2 text-muted-foreground"
              >
                <span className="truncate font-mono text-[11px] text-foreground">
                  {folder.label}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-[11px]">
                  <span>{CATEGORY_LABELS[folder.category]}</span>
                  {folder.excluded ? (
                    <Icon
                      name="Check"
                      aria-label="Excluded"
                      className="size-3 text-success-foreground"
                    />
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {actionState.status === "applied" ? (
        <p className="text-xs text-muted-foreground">
          {actionState.result.addedPaths.length > 0
            ? `Excluded ${actionState.result.addedPaths.length} folder${actionState.result.addedPaths.length === 1 ? "" : "s"} and saved a backup.`
            : "Spotlight exclusions are already up to date."}
        </p>
      ) : null}

      {actionState.status === "restored" ? (
        <p className="text-xs text-muted-foreground">
          Restored previous Spotlight exclusions from backup.
        </p>
      ) : null}

      {actionState.status === "cancelled" ? (
        <p className="text-xs text-muted-foreground">
          Cancelled before making changes.
        </p>
      ) : null}

      {actionState.status === "failed" ? (
        <p role="alert" className="text-xs text-destructive-text">
          {actionState.message}
        </p>
      ) : null}
    </div>
  );
}

export interface MacosSpotlightSectionProps {
  hostId: string | null;
  hostName: string;
  spotlight: HostMacosSpotlightResponse;
  checking?: boolean;
  onRecheck?: () => void;
  hostsApi?: MacosSpotlightActionClient;
}

export function MacosSpotlightSection({
  hostId,
  hostName,
  spotlight,
  checking = false,
  onRecheck,
  hostsApi,
}: MacosSpotlightSectionProps) {
  return (
    <SettingsSection
      title="Spotlight exclusions"
      description="Exclude code, worktree, cache, and Omnyo directories from macOS Spotlight with automatic backup."
      bodyClassName="space-y-3 border-0 bg-transparent p-0"
      action={
        onRecheck ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checking}
            onClick={onRecheck}
          >
            <Icon
              name={checking ? "Loading" : "ArrowReloadHorizontal"}
              aria-hidden
              className={checking ? "size-3.5 animate-spin" : "size-3.5"}
            />
            {checking ? "Checking…" : "Check again"}
          </Button>
        ) : undefined
      }
    >
      <MacosSpotlightControl
        hostId={hostId}
        spotlight={spotlight}
        checking={checking}
        onRefresh={onRecheck}
        hostsApi={hostsApi}
        listLabel={`macOS Spotlight indexing for ${hostName}`}
      />
    </SettingsSection>
  );
}

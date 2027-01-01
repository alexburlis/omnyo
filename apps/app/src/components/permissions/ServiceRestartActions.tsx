import { useState } from "react";
import type {
  HostMacosLaunchAgentRepairRequest,
  HostMacosPermissionsResponse,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import {
  isLaunchAgentRepairBusy,
  isLaunchAgentRepairQueued,
  type LaunchAgentRepairPhase,
} from "./macos-permissions-presentation";

interface ServiceRestartActionsProps {
  hostName: string;
  permissions: HostMacosPermissionsResponse;
  repairPhase: LaunchAgentRepairPhase;
  repairLaunchAgent: (
    mode: HostMacosLaunchAgentRepairRequest["mode"],
  ) => Promise<void>;
  inUpdates?: boolean;
}

export function ServiceRestartActions({
  hostName,
  permissions,
  repairPhase,
  repairLaunchAgent,
  inUpdates = false,
}: ServiceRestartActionsProps) {
  const [confirming, setConfirming] = useState(false);
  const { activeThreadCount: count, queue } = permissions.launchAgentRepair;
  const updatingQueue = repairPhase === "updating_queue";
  const queued = isLaunchAgentRepairQueued(repairPhase);
  const busy = isLaunchAgentRepairBusy(repairPhase);
  const showForce = queued || count > 0 || confirming;

  const label =
    count > 0
      ? "Restart when idle"
      : permissions.launchAgentAttribution.plistUpdatedPendingRestart
        ? "Restart background service"
        : "Fix background service";

  const size = inUpdates ? "sm" : "xs";

  const affected =
    count > 0
      ? `${count} active chat${count === 1 ? "" : "s"}`
      : "active chats";

  if (busy && !updatingQueue)
    return (
      <Button type="button" size={size} variant="outline" disabled>
        Restarting…
      </Button>
    );

  return (
    <span className="inline-flex max-w-full flex-wrap items-center justify-end gap-1.5 @max-[32rem]/settings:flex-col @max-[32rem]/settings:items-end">
      {!queued ? (
        <Button
          type="button"
          size={size}
          variant="outline"
          aria-label={inUpdates ? `${label} on ${hostName}` : undefined}
          onClick={() => void repairLaunchAgent("auto")}
        >
          {label}
        </Button>
      ) : null}
      {queued && queue && (
        <>
          {!queue.paused && count > 0 && (
            <Button
              type="button"
              size={size}
              variant="outline"
              disabled={busy}
              onClick={() => void repairLaunchAgent("drain")}
            >
              {queue.scope === "coordinator"
                ? "Pause all new turns"
                : "Pause new turns here"}
            </Button>
          )}
          {queue.paused && (
            <span role="status" className="text-xs text-muted-foreground">
              {queue.scope === "coordinator"
                ? "New turns paused on all machines"
                : "New turns paused here"}
            </span>
          )}
          <Button
            type="button"
            size={size}
            variant="ghost"
            disabled={busy}
            aria-label={inUpdates ? `Cancel restart on ${hostName}` : undefined}
            onClick={() => void repairLaunchAgent("cancel")}
          >
            Cancel restart
          </Button>
        </>
      )}
      {showForce ? (
        <>
          <Button
            type="button"
            size={size}
            variant="outline"
            disabled={busy}
            aria-label={inUpdates ? `Force restart on ${hostName}` : undefined}
            onClick={() => setConfirming(true)}
          >
            Force restart
          </Button>
          <ConfirmDeleteDialog open={confirming} onOpenChange={setConfirming}>
            <ConfirmDeleteDialogContent
              title={`Force restart on ${hostName}?`}
              description={`Restarting the Omnyo background service now may interrupt ${affected}.`}
              confirmLabel="Restart now"
              pending={false}
              onCancel={() => setConfirming(false)}
              onConfirm={() => {
                setConfirming(false);
                void repairLaunchAgent("now");
              }}
            />
          </ConfirmDeleteDialog>
        </>
      ) : null}
    </span>
  );
}

import { useState } from "react";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import {
  isLaunchAgentRepairBusy,
  type LaunchAgentRepairPhase,
} from "./macos-permissions-presentation";

interface ServiceRestartActionsProps {
  hostName: string;
  permissions: HostMacosPermissionsResponse;
  repairPhase: LaunchAgentRepairPhase;
  repairLaunchAgent: (mode: "auto" | "now") => Promise<void>;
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
  const count = permissions.launchAgentRepair.activeThreadCount;
  const queued = repairPhase === "scheduled_when_idle";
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

  if (busy)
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
      {showForce ? (
        <>
          <Button
            type="button"
            size={size}
            variant="outline"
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

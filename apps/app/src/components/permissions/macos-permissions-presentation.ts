import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import type { StatusTone } from "@omnyo/shared-ui/status-row";

import type { MacosLaunchAgentRepairPhase as LaunchAgentRepairPhase } from "@/hooks/queries/macos-permissions-queries";

export type { LaunchAgentRepairPhase };

type LaunchAgentAttribution =
  HostMacosPermissionsResponse["launchAgentAttribution"];

export function usesWorkerBundle(attribution: LaunchAgentAttribution): boolean {
  return (
    attribution.appBundlePath ===
    "/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo"
  );
}

export function isLaunchAgentRepairBusy(
  repairPhase: LaunchAgentRepairPhase,
): boolean {
  return repairPhase === "submitting" || repairPhase === "restarting";
}

export function launchAgentRepairMode(
  repairPhase: LaunchAgentRepairPhase,
): "now" | "auto" {
  return repairPhase === "scheduled_when_idle" ? "now" : "auto";
}

export function launchAgentRepairLabel(args: {
  repairPhase: LaunchAgentRepairPhase;
  plistUpdatedPendingRestart: boolean;
}): string {
  if (isLaunchAgentRepairBusy(args.repairPhase)) return "Restarting…";

  if (args.repairPhase === "scheduled_when_idle") return "Restart now";

  return args.plistUpdatedPendingRestart
    ? "Restart background service"
    : "Fix background service";
}

export function attributionPresentation(
  attribution: LaunchAgentAttribution,
  hostName: string,
  repairPhase: LaunchAgentRepairPhase,
  activeThreadCount: number,
  options?: { isLocalOnboarding?: boolean },
): { tone: StatusTone; statusLabel: string; detail: string } {
  const app = usesWorkerBundle(attribution) ? "Omnyo Worker" : "Omnyo.app";
  const local = options?.isLocalOnboarding === true;

  switch (attribution.status) {
    case "appBundle":
    case "standaloneNode":
      if (
        attribution.status === "appBundle" &&
        !attribution.plistUpdatedPendingRestart
      ) {
        return {
          tone: "success",
          statusLabel: "Signed app",
          detail: local
            ? `The background service runs through ${app}.`
            : `The background service runs through ${app}. Each Mac has its own permissions.`,
        };
      }

      if (!attribution.appBundleInstalled) {
        return {
          tone: "warning",
          statusLabel: "App missing",
          detail: local
            ? `Install Omnyo in /Applications/${app === "Omnyo Worker" ? "OmnyoWorker.app" : "Omnyo.app"} so background agents inherit Full Disk Access.`
            : `Install Omnyo in Applications on ${hostName}, then check again to switch the service.`,
        };
      }

      if (repairPhase === "scheduled_when_idle") {
        return {
          tone: "pending",
          statusLabel: "Queued for idle",
          detail:
            activeThreadCount > 0
              ? `Restart is queued and will run automatically once ${activeThreadCount} active chat${activeThreadCount === 1 ? "" : "s"} finish.`
              : local
                ? `Waiting to reload the background service under ${app} once active chats finish.`
                : `Waiting to reload the ${hostName} background service under ${app}.`,
        };
      }

      if (isLaunchAgentRepairBusy(repairPhase)) {
        return {
          tone: "pending",
          statusLabel: "Restarting…",
          detail: `Reloading the background service under ${app} and waiting for reconnection.`,
        };
      }

      return {
        tone: "warning",
        statusLabel: attribution.plistUpdatedPendingRestart
          ? "Restart required"
          : "Needs switch",
        detail: attribution.plistUpdatedPendingRestart
          ? local
            ? `Restart the service to use the installed ${app}.`
            : `Restart the service on ${hostName} to use the installed ${app}.`
          : local
            ? `The background service runs standalone Node directly, so macOS ignores ${app}’s grant for agent commands.`
            : `Run the background service through ${app} on ${hostName} to use its permissions.`,
      };
    case "directProcess":
    case "notApplicable":
      return {
        tone: "neutral",
        statusLabel: "Direct process",
        detail:
          "Running without a background service configuration; child commands inherit permissions from the launching app.",
      };
  }
}

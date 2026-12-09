import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import { SettingsSection } from "@/components/ui/settings-section";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";

export interface MacosPermissionsSectionProps {
  hostName: string;
  isThisMachine: boolean;
  permissions: HostMacosPermissionsResponse;
  checking?: boolean;
  onRecheck?: () => void;
}

function fullDiskAccessPresentation(
  status: HostMacosPermissionsResponse["fullDiskAccess"]["status"],
  attributionStatus: HostMacosPermissionsResponse["launchAgentAttribution"]["status"],
): { tone: StatusTone; statusLabel: string; detail: string } {
  switch (status) {
    case "granted":
      return {
        tone: "success",
        statusLabel: "Granted",
        detail:
          attributionStatus === "standaloneNode"
            ? "Granted to this process, though child agent processes still need the LaunchAgent switch."
            : "Omnyo can access protected macOS folders without extra prompts.",
      };
    case "denied":
      return {
        tone: "warning",
        statusLabel: "Required",
        detail:
          "Turn on Full Disk Access for Omnyo in System Settings → Privacy & Security so agents can read protected folders.",
      };
    case "unknown":
    case "notApplicable":
      return {
        tone: "pending",
        statusLabel: "Unverified",
        detail:
          "No protected macOS folder existed locally to verify Full Disk Access automatically.",
      };
  }
}

function attributionPresentation(
  attribution: HostMacosPermissionsResponse["launchAgentAttribution"],
  hostName: string,
): { tone: StatusTone; statusLabel: string; detail: string } {
  switch (attribution.status) {
    case "appBundle":
      return {
        tone: "success",
        statusLabel: "Signed app",
        detail:
          "Background service launches under Omnyo.app so macOS TCC permissions inherit properly.",
      };
    case "standaloneNode":
      return {
        tone: "warning",
        statusLabel: attribution.plistUpdatedPendingRestart
          ? "Restart required"
          : "Needs switch",
        detail: attribution.plistUpdatedPendingRestart
          ? `The LaunchAgent plist for ${hostName} is updated; restart it when chats are idle to apply Omnyo.app attribution.`
          : "LaunchAgent runs standalone node directly, so macOS ignores Omnyo's Full Disk Access for spawned commands.",
      };
    case "directProcess":
    case "notApplicable":
      return {
        tone: "neutral",
        statusLabel: "Direct process",
        detail:
          "Running without a LaunchAgent plist; child commands inherit grants from the launching app.",
      };
  }
}

export function MacosPermissionsSection({
  hostName,
  isThisMachine,
  permissions,
  checking = false,
  onRecheck,
}: MacosPermissionsSectionProps) {
  const desktopBrowser = getDesktopBrowserApi();
  const fdaStatus = permissions.fullDiskAccess.status;
  const attribution = permissions.launchAgentAttribution;
  const fda = fullDiskAccessPresentation(fdaStatus, attribution.status);
  const attributionView = attributionPresentation(attribution, hostName);
  const openSystemSettings = desktopBrowser?.openFullDiskAccessSettings;
  const migrationCommand = attribution.migrationCommand;

  return (
    <SettingsSection
      title="macOS permissions"
      description="Ongoing Full Disk Access and LaunchAgent identity check for protected macOS folders."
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
      <StatusList label={`macOS permissions for ${hostName}`}>
        <StatusRow
          tone={fda.tone}
          title="Full Disk Access"
          status={fda.statusLabel}
          detail={fda.detail}
          actions={
            isThisMachine && openSystemSettings ? (
              <Button
                type="button"
                size="xs"
                variant={fdaStatus === "denied" ? "default" : "outline"}
                onClick={() => openSystemSettings()}
              >
                Open System Settings
              </Button>
            ) : undefined
          }
        />
        <StatusRow
          tone={attributionView.tone}
          title="Background service identity"
          status={attributionView.statusLabel}
          detail={attributionView.detail}
          actions={
            attribution.status === "standaloneNode" &&
            migrationCommand !== null ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  void copyToClipboardWithToast(migrationCommand, {
                    successMessage: "Switch command copied",
                    errorMessage: "Couldn't copy switch command",
                  })
                }
              >
                <Icon name="Copy" aria-hidden className="size-3" />
                Copy switch command
              </Button>
            ) : undefined
          }
        />
      </StatusList>

      {attribution.status === "standaloneNode" ? (
        <Notice
          tone="warning"
          heading={
            attribution.plistUpdatedPendingRestart
              ? "Coordinator restart needed"
              : "LaunchAgent switch needed"
          }
          actions={
            migrationCommand !== null ? (
              <Button
                type="button"
                size="xs"
                variant="soft"
                onClick={() =>
                  void copyToClipboardWithToast(migrationCommand, {
                    successMessage: "Switch command copied",
                    errorMessage: "Couldn't copy switch command",
                  })
                }
              >
                Copy command
              </Button>
            ) : undefined
          }
        >
          {migrationCommand !== null ? (
            <>
              Run{" "}
              <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[11px]">
                {migrationCommand}
              </code>{" "}
              in Terminal without sudo when chats are idle.
            </>
          ) : (
            "Restart this macOS LaunchAgent under Omnyo.app so agents inherit Full Disk Access."
          )}
        </Notice>
      ) : null}
    </SettingsSection>
  );
}

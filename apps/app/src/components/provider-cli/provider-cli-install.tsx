import { useSyncExternalStore } from "react";
import type {
  ProviderCliInstallAction,
  ProviderCliKey,
} from "@omnyo/host-daemon-contract";
import type { HostProviderCliStatusResponse as ProviderCliStatusResponse } from "@omnyo/server-contract";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";

type ProviderCliStatus = ProviderCliStatusResponse[string];

import { defineSplit } from "@/lib/define-split";

import {
  closeProviderCliInstallLog,
  dismissPendingForceConfirmation,
  getProviderCliInstallSnapshot,
  startProviderCliInstall,
  subscribeProviderCliInstalls,
  type PendingProviderCliForceConfirmation,
} from "@/components/provider-cli/provider-cli-install-store";

const ProviderCliInstallLogDialog = defineSplit<
  import("@/components/dialogs/ProviderCliInstallLogDialog").ProviderCliInstallLogDialogProps
>({
  id: "provider-cli-install-log-dialog",
  load: () =>
    import("@/components/dialogs/ProviderCliInstallLogDialog").then(
      (module) => module.ProviderCliInstallLogDialog,
    ),
  loading: () => null,
  mountWhen: (props) => props.state !== null,
  keepMounted: true,
});

export interface ProviderCliStatusEntry {
  provider: ProviderCliKey;
  status: ProviderCliStatus;
}

export interface ProviderCliIssue {
  provider: ProviderCliKey;
  status: ProviderCliStatus;
  action: ProviderCliStatus["installAction"];
  title: string;
  description: string;
  fingerprint: string;
}

export interface ProviderCliActionableIssue extends ProviderCliIssue {
  action: ProviderCliInstallAction;
}

export function providerCliEntries(
  status: ProviderCliStatusResponse,
): ProviderCliStatusEntry[] {
  return Object.entries(status).map(([provider, providerStatus]) => ({
    provider,
    status: providerStatus,
  }));
}

export function isProviderCliUpdateIssue(issue: ProviderCliIssue): boolean {
  return issue.status.installed;
}

export function buildProviderCliIssue(
  entry: ProviderCliStatusEntry,
): ProviderCliIssue | null {
  const { provider, status } = entry;

  if (!status.installed) {
    return {
      provider,
      status,
      action: status.installAction,
      title: `${status.displayName} CLI not installed`,
      description: `Install ${status.displayName} so Omnyo can start ${status.displayName} sessions.`,
      fingerprint: `${provider}:missing:${status.latestVersion ?? "latest"}`,
    };
  }

  if (status.versionUnsupported) {
    const currentVersion = status.currentVersion ?? "Installed version unknown";
    const minimumVersion = status.minimumSupportedVersion ?? "a newer version";

    const requiredDescription = status.minimumSupportedVersion
      ? `required ${status.minimumSupportedVersion}+`
      : "requires a newer version";

    return {
      provider,
      status,
      action: status.installAction,
      title: `${status.displayName} update needed`,
      description: `${currentVersion}; ${requiredDescription}`,
      fingerprint: [
        provider,
        "unsupported",
        status.installSource,
        status.currentVersion ?? "unknown",
        minimumVersion,
        status.executablePath ?? status.executableName,
      ].join(":"),
    };
  }

  if (status.needsUpdate) {
    const currentVersion = status.currentVersion ?? "Installed version unknown";

    const description =
      status.latestVersion === null
        ? `${currentVersion}; newer release available`
        : `${currentVersion} -> ${status.latestVersion}`;

    const fingerprint = [
      provider,
      "outdated",
      status.installSource,
      status.currentVersion ?? "unknown",
      status.latestVersion ?? "unknown",
      status.executablePath ?? status.executableName,
    ].join(":");

    return {
      provider,
      status,
      action: status.installAction,
      title: `${status.displayName} update available`,
      description,
      fingerprint,
    };
  }

  return null;
}

export function isProviderCliIssue(
  issue: ProviderCliIssue | null,
): issue is ProviderCliIssue {
  return issue !== null;
}

export function hasProviderCliAction(
  issue: ProviderCliIssue,
): issue is ProviderCliActionableIssue {
  return issue.action !== null;
}

export function useProviderCliInstallRunner() {
  const snapshot = useSyncExternalStore(
    subscribeProviderCliInstalls,
    getProviderCliInstallSnapshot,
  );

  return {
    failuresByJobKey: snapshot.failuresByJobKey,
    queuedJobKeys: snapshot.queuedJobKeys,
    runningJobKey: snapshot.runningJobKey,
    runningPhase: snapshot.runningPhase,
    pendingForceConfirmation: snapshot.pendingForceConfirmation,
    dismissForceConfirmation: dismissPendingForceConfirmation,
    startInstall: startProviderCliInstall,
  };
}

function forceConfirmationDescription(
  confirmation: PendingProviderCliForceConfirmation,
): string {
  const isInstall = confirmation.issue.action.kind === "install";
  const displayName = confirmation.issue.status.displayName;
  const machineName = confirmation.hostName ?? "this machine";
  const actionGerund = isInstall ? "Force installing" : "Force updating";
  const actionVerb = isInstall ? "installs" : "updates";

  if (confirmation.runningThreadCount === null) {
    return `Active work is running on ${machineName}. ${actionGerund} pauses running chats, ${actionVerb} ${displayName}, and resumes them afterward.`;
  }

  const count = confirmation.runningThreadCount;

  return `${String(count)} chat${count === 1 ? " is" : "s are"} running on ${machineName}. ${actionGerund} pauses them, ${actionVerb} ${displayName}, and resumes them afterward.`;
}

function ProviderCliForceConfirmationDialog({
  confirmation,
}: {
  confirmation: PendingProviderCliForceConfirmation | null;
}) {
  const isInstall = confirmation?.issue.action.kind === "install";
  const displayName = confirmation?.issue.status.displayName ?? "CLI";

  return (
    <ConfirmDeleteDialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        if (!open) dismissPendingForceConfirmation();
      }}
    >
      {confirmation === null ? null : (
        <ConfirmDeleteDialogContent
          title={
            isInstall
              ? `Pause chats to install ${displayName}?`
              : `Pause chats to update ${displayName}?`
          }
          description={forceConfirmationDescription(confirmation)}
          confirmLabel={isInstall ? "Force install" : "Force update"}
          pending={false}
          onCancel={() => dismissPendingForceConfirmation()}
          onConfirm={() => {
            dismissPendingForceConfirmation();
            startProviderCliInstall({
              hostId: confirmation.hostId,
              ...(confirmation.hostName === null
                ? {}
                : { hostName: confirmation.hostName }),
              issue: confirmation.issue,
              confirmInterruptingThreads: true,
            });
          }}
        />
      )}
    </ConfirmDeleteDialog>
  );
}

export function ProviderCliInstallLogDialogHost() {
  const snapshot = useSyncExternalStore(
    subscribeProviderCliInstalls,
    getProviderCliInstallSnapshot,
  );

  return (
    <>
      <ProviderCliInstallLogDialog
        state={snapshot.logDialogState}
        onClose={closeProviderCliInstallLog}
      />
      <ProviderCliForceConfirmationDialog
        confirmation={snapshot.pendingForceConfirmation}
      />
    </>
  );
}

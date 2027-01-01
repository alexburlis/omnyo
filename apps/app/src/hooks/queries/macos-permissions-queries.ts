import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { atom, useAtomValue, useStore } from "jotai";
import {
  QueryClientContext,
  queryOptions,
  skipToken,
  useQueries,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { Host } from "@omnyo/domain";
import type {
  HostMacosDismissPermissionArgs,
  HostMacosLaunchAgentRepairArgs,
  HostMacosOpenPrivacySettingsArgs,
} from "@omnyo/sdk";
import type {
  HostMacosDismissPermissionResponse,
  HostMacosLaunchAgentRepairResponse,
  HostMacosOpenPrivacySettingsResponse,
  HostMacosPermissionsResponse,
  MacosPermissionCaughtIssue,
  MacosPermissionKind,
} from "@omnyo/server-contract";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { useMacosSettingsRequest } from "@/hooks/useMacosSettingsRequest";
import { sdk } from "@/lib/sdk";
import type { QueryOptions } from "./query-helpers";
import { hostMacosPermissionsQueryKey } from "./query-keys";

export const MACOS_PERMISSIONS_REFETCH_INTERVAL_MS = 5 * 60_000;

export const MACOS_PERMISSIONS_STALE_TIME_MS = 60_000;

const LAUNCH_AGENT_REPAIR_POLL_INTERVAL_MS = 1_500;

const LAUNCH_AGENT_REPAIR_TIMEOUT_MS = 65_000;

export const SETTINGS_RECOVERY_POLL_INTERVAL_MS = 1_000;

const SETTINGS_RECOVERY_MAX_POLLS = 120;

const EMPTY_MACOS_PERMISSIONS_LIST: readonly (
  | HostMacosPermissionsResponse
  | null
  | undefined
)[] = Object.freeze([]);

const PERMISSION_DISPLAY_LABELS: Record<MacosPermissionKind, string> = {
  fullDiskAccess: "Full Disk Access",
  filesAndFolders: "Files and Folders",
  accessibility: "Accessibility",
  screenRecording: "Screen Recording",
  microphone: "Microphone",
  automation: "Automation",
};

export interface MacosPermissionsActionClient {
  repairMacosLaunchAgent?: (
    args: HostMacosLaunchAgentRepairArgs,
  ) => Promise<HostMacosLaunchAgentRepairResponse>;
  openMacosPrivacySettings?: (
    args: HostMacosOpenPrivacySettingsArgs,
  ) => Promise<HostMacosOpenPrivacySettingsResponse>;
  dismissMacosPermissionIssue?: (
    args: HostMacosDismissPermissionArgs,
  ) => Promise<HostMacosDismissPermissionResponse>;
}

export type MacosLaunchAgentRepairPhase =
  | "idle"
  | "submitting"
  | "updating_queue"
  | "restarting"
  | "scheduled_when_idle";

export interface UseMacosPermissionsActionsArgs {
  hostId: string | null;
  settingsTarget: "machine" | "localSetup";
  fullDiskAccessStatus?:
    | HostMacosPermissionsResponse["fullDiskAccess"]["status"]
    | null;
  screenRecordingStatus?:
    | NonNullable<HostMacosPermissionsResponse["screenRecording"]>["status"]
    | null;
  attribution?: HostMacosPermissionsResponse["launchAgentAttribution"] | null;
  pendingWhenIdle?: boolean;
  onRecheck?: () => void;
  hostsApi?: MacosPermissionsActionClient;
}

export function macosPermissionDisplayLabel(
  permission: MacosPermissionKind,
): string {
  return PERMISSION_DISPLAY_LABELS[permission];
}

/** The banner, Settings and machine indicator share a dismissal per occurrence. */
const dismissedIssuesAtom = atom<ReadonlyMap<string, string>>(new Map());

function issueKey(hostId: string | null, permission: MacosPermissionKind) {
  return JSON.stringify([hostId, permission]);
}

function issueVersion(issue: MacosPermissionCaughtIssue) {
  return JSON.stringify([
    issue.threadId,
    issue.detectedAt,
    issue.occurrenceCount,
  ]);
}

export function useMacosIssueDismissed() {
  const dismissed = useAtomValue(dismissedIssuesAtom);

  return useCallback(
    (hostId: string | null, issue: MacosPermissionCaughtIssue) =>
      dismissed.get(issueKey(hostId, issue.permission)) === issueVersion(issue),
    [dismissed],
  );
}

function hasMacosPermissionsApi(): boolean {
  return typeof sdk?.hosts?.macosPermissions === "function";
}

function combineMacosPermissionsResults(
  results: UseQueryResult<HostMacosPermissionsResponse | null>[],
) {
  return results.length === 0
    ? EMPTY_MACOS_PERMISSIONS_LIST
    : results.map((result) => result.data);
}

export type WorkerSetupPhase = NonNullable<
  HostMacosPermissionsResponse["workerSetup"]
>;

export function workerSetupProgress(phase: WorkerSetupPhase, name: string) {
  switch (phase) {
    case "available":
      return {
        label: "Connected",
        detail: `Choose Worker only or Full Desktop on ${name}, then review access.`,
        busy: false,
      };
    case "confirm":
      return {
        label: "Waiting for you",
        detail: `Choose Worker only or Full Desktop on ${name}.`,
        busy: true,
      };
    case "installing":
      return {
        label: "Installing",
        detail: `Downloading and verifying the signed Mac app on ${name}.`,
        busy: true,
      };
    case "waitingForIdle":
      return {
        label: "Waiting for idle",
        detail:
          "The service will switch automatically when chats, terminals and previews are idle.",
        busy: true,
      };
    case "switching":
      return {
        label: "Reconnecting",
        detail: `Checking that ${name} reconnects with its existing pairing.`,
        busy: true,
      };
    case "permissions":
      return {
        label: "Folder access",
        detail: `Choose whether to allow access to protected folders on ${name}.`,
        busy: true,
      };
    case "spotlight":
      return {
        label: "Spotlight",
        detail: `Choose which folders to hide from search on ${name}, or skip this step.`,
        busy: true,
      };
    case "complete":
      return {
        label: "Finished",
        detail:
          "Setup finished. Review current permissions and Spotlight exclusions below.",
        busy: false,
      };
    case "unverified":
      return {
        label: "Check settings",
        detail: `The service is running. Check optional folder access and Spotlight on ${name}.`,
        busy: false,
      };
    case "limited":
      return {
        label: "Setup paused",
        detail: `${name} is still paired. Choose Finish setup to resume.`,
        busy: false,
      };
    case "repairNeeded":
      return {
        label: "Needs attention",
        detail: `Setup stopped on ${name}. Check the app and background items on that Mac, then retry with the same pairing.`,
        busy: false,
      };
  }
}

export function hostMacosPermissionsQueryOptions(
  hostId: string | null,
  enabled = true,
) {
  const canQuery = enabled && hostId !== null && hasMacosPermissionsApi();

  return queryOptions<HostMacosPermissionsResponse | null>({
    queryKey: hostMacosPermissionsQueryKey(hostId),
    queryFn: canQuery
      ? ({ signal }) => sdk.hosts.macosPermissions({ hostId, signal })
      : skipToken,
    staleTime: MACOS_PERMISSIONS_STALE_TIME_MS,
    refetchInterval: canQuery
      ? (query) => {
          if (query.state.data?.launchAgentRepair?.pendingWhenIdle) return 5000;
          const phase = query.state.data?.workerSetup;

          return phase && workerSetupProgress(phase, "").busy
            ? 3000
            : MACOS_PERMISSIONS_REFETCH_INTERVAL_MS;
        }
      : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useHostMacosPermissions(
  hostId: string | null,
  options?: QueryOptions,
) {
  return useQuery(hostMacosPermissionsQueryOptions(hostId, options?.enabled));
}

export function useHostsMacosPermissions(
  hosts: readonly Host[],
  options?: QueryOptions,
): ReadonlyMap<string, HostMacosPermissionsResponse> {
  const apiAvailable = hasMacosPermissionsApi();
  const enabled = (options?.enabled ?? true) && apiAvailable;

  const connectedHosts = useMemo(
    () =>
      enabled
        ? hosts.filter(
            (host) => host.type !== "ephemeral" && host.status === "connected",
          )
        : [],
    [enabled, hosts],
  );

  const permissionsList = useQueries({
    queries: connectedHosts.map((host) =>
      hostMacosPermissionsQueryOptions(host.id),
    ),
    combine: combineMacosPermissionsResults,
  });

  return useMemo(() => {
    const byHostId = new Map<string, HostMacosPermissionsResponse>();

    for (let index = 0; index < connectedHosts.length; index += 1) {
      const host = connectedHosts[index];
      const data = permissionsList[index];

      if (host !== undefined && data !== undefined && data !== null) {
        byHostId.set(host.id, data);
      }
    }

    return byHostId;
  }, [connectedHosts, permissionsList]);
}

export function useMacosPermissionsActions({
  hostId,
  settingsTarget,
  fullDiskAccessStatus = null,
  screenRecordingStatus = null,
  attribution = null,
  pendingWhenIdle = false,
  onRecheck,
  hostsApi,
}: UseMacosPermissionsActionsArgs) {
  const queryClient = useContext(QueryClientContext);

  const replacedApp =
    attribution?.status === "appBundle" &&
    attribution.plistUpdatedPendingRestart;

  const serviceCurrent = attribution?.status === "appBundle" && !replacedApp;

  const missingApp =
    attribution?.status === "standaloneNode" && !attribution.appBundleInstalled;

  const desktopBrowser =
    settingsTarget === "localSetup" ? getDesktopBrowserApi() : null;

  const api = hostsApi ?? sdk?.hosts;
  const requestSettings = useMacosSettingsRequest(hostId);

  const [repairPhase, setRepairPhase] = useState<
    MacosLaunchAgentRepairPhase | "confirmed" | "unconfirmed"
  >("idle");

  const store = useStore();
  const dismissed = useMacosIssueDismissed();

  const isIssueDismissed = (issue: MacosPermissionCaughtIssue) =>
    dismissed(hostId, issue);

  const [actionError, setActionError] = useState<string | null>(null);

  const settingsPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );

  const settingsPollPermissionRef = useRef<MacosPermissionKind | null>(null);

  const stopSettingsPolling = useCallback(() => {
    if (settingsPollTimerRef.current !== null) {
      clearInterval(settingsPollTimerRef.current);
      settingsPollTimerRef.current = null;
    }

    settingsPollPermissionRef.current = null;
  }, []);

  useEffect(() => stopSettingsPolling, [hostId, stopSettingsPolling]);

  useEffect(() => {
    const polledPermission = settingsPollPermissionRef.current;

    if (
      (polledPermission === "fullDiskAccess" &&
        fullDiskAccessStatus === "granted") ||
      (polledPermission === "screenRecording" &&
        screenRecordingStatus === "granted")
    ) {
      stopSettingsPolling();
      desktopBrowser?.dismissMacosPermissionHelper?.();
    }
  }, [
    desktopBrowser,
    fullDiskAccessStatus,
    screenRecordingStatus,
    stopSettingsPolling,
  ]);

  const effectiveRepairPhase: MacosLaunchAgentRepairPhase = serviceCurrent
    ? "idle"
    : repairPhase === "submitting" ||
        repairPhase === "restarting" ||
        repairPhase === "updating_queue"
      ? repairPhase
      : pendingWhenIdle || repairPhase === "scheduled_when_idle"
        ? "scheduled_when_idle"
        : "idle";

  const refreshHostPermissions = useCallback(() => {
    if (onRecheck) {
      onRecheck();
    } else if (hostId !== null) {
      void queryClient?.invalidateQueries({
        queryKey: hostMacosPermissionsQueryKey(hostId),
      });
    }
  }, [hostId, onRecheck, queryClient]);

  const checkRestart = useEffectEvent(refreshHostPermissions);

  useEffect(() => {
    if (serviceCurrent) {
      if (repairPhase === "restarting" || repairPhase === "unconfirmed") {
        setRepairPhase("confirmed");
      } else if (repairPhase === "scheduled_when_idle") {
        setRepairPhase("idle");
      }

      return;
    }

    if (
      (repairPhase === "scheduled_when_idle" && pendingWhenIdle) ||
      repairPhase === "confirmed"
    ) {
      setRepairPhase("idle");
    }
  }, [pendingWhenIdle, repairPhase, serviceCurrent]);

  useEffect(() => {
    if (repairPhase !== "restarting" || serviceCurrent) return;

    const poll = setInterval(
      checkRestart,
      LAUNCH_AGENT_REPAIR_POLL_INTERVAL_MS,
    );

    const timeout = setTimeout(
      () => setRepairPhase("unconfirmed"),
      LAUNCH_AGENT_REPAIR_TIMEOUT_MS,
    );

    return () => {
      clearInterval(poll);
      clearTimeout(timeout);
    };
  }, [hostId, repairPhase, serviceCurrent]);

  const canOpenSettingsForPermission = useCallback(
    (permission: MacosPermissionKind): boolean => {
      if (missingApp || (replacedApp && permission === "fullDiskAccess"))
        return false;

      if (desktopBrowser?.openMacosPrivacySettings !== undefined) {
        return true;
      }

      if (
        permission === "fullDiskAccess" &&
        desktopBrowser?.openFullDiskAccessSettings !== undefined
      ) {
        return true;
      }

      return (
        hostId !== null && typeof api?.openMacosPrivacySettings === "function"
      );
    },
    [api, desktopBrowser, hostId, missingApp, replacedApp],
  );

  const startSettingsRecoveryPoll = useCallback(
    (permission: MacosPermissionKind): void => {
      stopSettingsPolling();
      settingsPollPermissionRef.current = permission;

      let attempts = 0;

      settingsPollTimerRef.current = setInterval(() => {
        attempts += 1;
        refreshHostPermissions();

        if (attempts >= SETTINGS_RECOVERY_MAX_POLLS) {
          stopSettingsPolling();
        }
      }, SETTINGS_RECOVERY_POLL_INTERVAL_MS);
    },
    [refreshHostPermissions, stopSettingsPolling],
  );

  const openPrivacySettings = useCallback(
    (
      permission: MacosPermissionKind,
      options?: {
        originRect?: { x: number; y: number; width: number; height: number };
        reduceMotion?: boolean;
      },
    ): void => {
      if (!canOpenSettingsForPermission(permission)) {
        return;
      }

      setActionError(null);

      if (desktopBrowser?.openMacosPrivacySettings !== undefined) {
        desktopBrowser.openMacosPrivacySettings(permission, options);
        startSettingsRecoveryPoll(permission);

        return;
      }

      if (
        permission === "fullDiskAccess" &&
        desktopBrowser?.openFullDiskAccessSettings !== undefined
      ) {
        desktopBrowser.openFullDiskAccessSettings();
        startSettingsRecoveryPoll(permission);

        return;
      }

      if (
        hostId !== null &&
        typeof api?.openMacosPrivacySettings === "function"
      ) {
        const open = api.openMacosPrivacySettings.bind(api);
        void requestSettings(permission, () => {
          startSettingsRecoveryPoll(permission);

          return open({ hostId, permission });
        })
          .then((result) => {
            if (result?.opened !== false) return;

            if (settingsPollPermissionRef.current === permission)
              stopSettingsPolling();
            setActionError("Could not open System Settings on this Mac.");
          })
          .catch((error) => {
            if (settingsPollPermissionRef.current === permission)
              stopSettingsPolling();
            setActionError(
              error instanceof Error
                ? error.message
                : "Could not open System Settings.",
            );
          });
      }
    },
    [
      api,
      canOpenSettingsForPermission,
      desktopBrowser,
      hostId,
      requestSettings,
      startSettingsRecoveryPoll,
      stopSettingsPolling,
    ],
  );

  const finishWorkerSetup = useCallback(async () => {
    if (!hostId || !api?.openMacosPrivacySettings) return;
    setActionError(null);

    try {
      const open = api.openMacosPrivacySettings.bind(api);

      const result = await requestSettings("workerSetup", () =>
        open({ hostId, permission: "workerSetup" }),
      );

      if (!result) return;

      if (!result.opened)
        throw new Error(
          "Sign in on the paired Mac and check that its worker is up to date.",
        );
      refreshHostPermissions();
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : "Couldn’t open setup on this Mac.",
      );
    }
  }, [api, hostId, refreshHostPermissions, requestSettings]);

  const canRepairLaunchAgent =
    attribution?.canRepairInApp === true &&
    !missingApp &&
    hostId !== null &&
    typeof api?.repairMacosLaunchAgent === "function";

  const repairLaunchAgent = useCallback(
    async (
      mode: HostMacosLaunchAgentRepairArgs["mode"] = "auto",
    ): Promise<void> => {
      if (
        hostId === null ||
        typeof api?.repairMacosLaunchAgent !== "function"
      ) {
        return;
      }

      setActionError(null);
      setRepairPhase(
        mode === "drain" || mode === "cancel" ? "updating_queue" : "submitting",
      );

      try {
        const result = await api.repairMacosLaunchAgent({ hostId, mode });

        switch (result.status) {
          case "scheduled_when_idle":
            setRepairPhase("scheduled_when_idle");
            break;
          case "draining":
          case "cancelled":
            queryClient?.setQueryData<HostMacosPermissionsResponse | null>(
              hostMacosPermissionsQueryKey(hostId),
              (previous) =>
                previous
                  ? { ...previous, launchAgentRepair: result.launchAgentRepair }
                  : previous,
            );
            setRepairPhase("idle");
            break;
          case "restarting":
          case "already_configured":
            setRepairPhase("restarting");
        }

        refreshHostPermissions();
      } catch (error) {
        setRepairPhase(effectiveRepairPhase);
        setActionError(
          error instanceof Error
            ? error.message
            : "Could not restart the background service.",
        );
      }
    },
    [api, effectiveRepairPhase, hostId, queryClient, refreshHostPermissions],
  );

  const canDismissCaughtIssue =
    hostId !== null && typeof api?.dismissMacosPermissionIssue === "function";

  const canDragMacosAppBundle =
    !replacedApp &&
    !missingApp &&
    desktopBrowser?.startMacosAppBundleDrag !== undefined;

  const startMacosAppBundleDrag = useCallback((): void => {
    if (!canDragMacosAppBundle) {
      return;
    }

    desktopBrowser?.startMacosAppBundleDrag?.();
    startSettingsRecoveryPoll("fullDiskAccess");
  }, [canDragMacosAppBundle, desktopBrowser, startSettingsRecoveryPoll]);

  useEffect(() => {
    const unsubscribe = desktopBrowser?.onMacosFullDiskAccessGranted?.(() => {
      refreshHostPermissions();
      stopSettingsPolling();
    });

    return () => {
      unsubscribe?.();
    };
  }, [desktopBrowser, refreshHostPermissions, stopSettingsPolling]);

  const canRevealMacosAppBundle =
    desktopBrowser?.revealMacosAppBundle !== undefined;

  const revealMacosAppBundle = useCallback((): void => {
    if (!canRevealMacosAppBundle) {
      return;
    }

    desktopBrowser?.revealMacosAppBundle?.();
  }, [canRevealMacosAppBundle, desktopBrowser]);

  const dismissMacosPermissionHelper = useCallback((): void => {
    desktopBrowser?.dismissMacosPermissionHelper?.();
  }, [desktopBrowser]);

  const dismissCaughtIssue = useCallback(
    async (issue: MacosPermissionCaughtIssue): Promise<void> => {
      if (
        hostId === null ||
        typeof api?.dismissMacosPermissionIssue !== "function"
      ) {
        return;
      }

      const { permission } = issue;
      const key = issueKey(hostId, permission);
      const version = issueVersion(issue);
      const current = store.get(dismissedIssuesAtom);

      if (current.get(key) === version) return;
      setActionError(null);
      store.set(dismissedIssuesAtom, new Map(current).set(key, version));

      try {
        await api.dismissMacosPermissionIssue({ hostId, permission });
        refreshHostPermissions();
      } catch (error) {
        const latest = store.get(dismissedIssuesAtom);

        if (latest.get(key) !== version) return;
        const next = new Map(latest);
        next.delete(key);
        store.set(dismissedIssuesAtom, next);
        setActionError(
          error instanceof Error
            ? error.message
            : "Could not dismiss permission alert.",
        );
      }
    },
    [api, hostId, refreshHostPermissions, store],
  );

  return {
    actionError:
      actionError ??
      (repairPhase === "unconfirmed" && !serviceCurrent
        ? "Omnyo couldn’t confirm the restart. Check the connection and try again."
        : null),
    repairConfirmed: serviceCurrent && repairPhase === "confirmed",
    serviceCurrent,
    replacedApp,
    missingApp,
    canDismissCaughtIssue,
    canDragMacosAppBundle,
    canOpenSettingsForPermission,
    canRepairLaunchAgent,
    finishWorkerSetup,
    canRevealMacosAppBundle,
    dismissCaughtIssue,
    dismissMacosPermissionHelper,
    isIssueDismissed,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase: effectiveRepairPhase,
    revealMacosAppBundle,
    startMacosAppBundleDrag,
  };
}

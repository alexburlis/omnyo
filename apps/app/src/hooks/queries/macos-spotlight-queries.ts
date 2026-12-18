import { useCallback, useContext, useState } from "react";
import {
  QueryClientContext,
  queryOptions,
  skipToken,
  useQuery,
} from "@tanstack/react-query";
import type {
  HostGetArgs,
  HostMacosSpotlightApplyArgs,
  HostMacosSpotlightRestoreArgs,
} from "@omnyo/sdk";
import type {
  HostMacosOpenSpotlightSettingsResponse,
  HostMacosSpotlightApplyResponse,
  HostMacosSpotlightResponse,
  HostMacosSpotlightRestoreResponse,
} from "@omnyo/server-contract";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { useMacosSettingsRequest } from "@/hooks/useMacosSettingsRequest";
import { sdk } from "@/lib/sdk";
import type { QueryOptions } from "./query-helpers";
import { hostMacosSpotlightQueryKey } from "./query-keys";

const MACOS_SPOTLIGHT_STALE_TIME_MS = 60_000;

export interface MacosSpotlightActionClient {
  applyMacosSpotlight?: (
    args: HostMacosSpotlightApplyArgs,
  ) => Promise<HostMacosSpotlightApplyResponse>;
  restoreMacosSpotlight?: (
    args: HostMacosSpotlightRestoreArgs,
  ) => Promise<HostMacosSpotlightRestoreResponse>;
  openMacosSpotlightSettings?: (
    args: HostGetArgs,
  ) => Promise<HostMacosOpenSpotlightSettingsResponse>;
}

export type MacosSpotlightActionState =
  | { status: "idle" }
  | { status: "applying" }
  | { status: "restoring" }
  | { status: "applied"; result: HostMacosSpotlightApplyResponse }
  | {
      status: "requires_system_settings";
      result: HostMacosSpotlightApplyResponse;
      openError?: string;
    }
  | { status: "restored"; result: HostMacosSpotlightRestoreResponse }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

function hasMacosSpotlightApi(): boolean {
  return typeof sdk?.hosts?.macosSpotlight === "function";
}

export function hostMacosSpotlightQueryOptions(
  hostId: string | null,
  enabled = true,
  onboarding = false,
) {
  const canQuery = enabled && hostId !== null && hasMacosSpotlightApi();

  return queryOptions<HostMacosSpotlightResponse | null>({
    queryKey: onboarding
      ? [...hostMacosSpotlightQueryKey(hostId), "onboarding"]
      : hostMacosSpotlightQueryKey(hostId),
    ...(onboarding ? { refetchOnMount: "always" as const } : {}),
    queryFn: canQuery
      ? ({ signal }) =>
          sdk.hosts.macosSpotlight({
            hostId,
            signal,
            ...(onboarding ? { onboarding } : {}),
          })
      : skipToken,
    staleTime: MACOS_SPOTLIGHT_STALE_TIME_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useHostMacosSpotlight(
  hostId: string | null,
  options?: QueryOptions & { onboarding?: boolean },
) {
  return useQuery(
    hostMacosSpotlightQueryOptions(
      hostId,
      options?.enabled,
      options?.onboarding,
    ),
  );
}

export function useMacosSpotlightActions({
  hostId,
  onRefresh,
  hostsApi,
}: {
  hostId: string | null;
  onRefresh?: () => void;
  hostsApi?: MacosSpotlightActionClient;
}) {
  const queryClient = useContext(QueryClientContext);
  const desktopBrowser = getDesktopBrowserApi();
  const api = hostsApi ?? sdk?.hosts;
  const requestSettings = useMacosSettingsRequest(hostId);

  const [actionState, setActionState] = useState<MacosSpotlightActionState>({
    status: "idle",
  });

  const refreshSpotlight = useCallback(() => {
    if (hostId !== null) {
      void queryClient?.invalidateQueries({
        queryKey: hostMacosSpotlightQueryKey(hostId),
      });
    }

    onRefresh?.();
  }, [hostId, onRefresh, queryClient]);

  const canApply =
    hostId !== null && typeof api?.applyMacosSpotlight === "function";

  const canRestore =
    hostId !== null && typeof api?.restoreMacosSpotlight === "function";

  const canOpenSpotlightSettings =
    desktopBrowser?.openMacosSpotlightSettings !== undefined ||
    (hostId !== null && typeof api?.openMacosSpotlightSettings === "function");

  const canDragSpotlightFolders =
    desktopBrowser?.startMacosSpotlightFoldersDrag !== undefined;

  const applyExclusions = useCallback(
    async (options?: {
      paths?: string[];
      enableIndexing?: boolean;
      rebuildIndex?: boolean;
    }): Promise<void> => {
      if (hostId === null || typeof api?.applyMacosSpotlight !== "function") {
        return;
      }

      setActionState({ status: "applying" });

      try {
        const result = await api.applyMacosSpotlight({
          hostId,
          ...(options?.paths === undefined ? {} : { paths: options.paths }),
          enableIndexing: options?.enableIndexing ?? true,
          rebuildIndex: options?.rebuildIndex ?? false,
        });

        if (result.status === "cancelled") {
          setActionState({ status: "cancelled" });

          return;
        }

        if (result.status === "requires_system_settings") {
          setActionState({ status: "requires_system_settings", result });
          refreshSpotlight();

          return;
        }

        setActionState({ status: "applied", result });
        refreshSpotlight();
      } catch (error) {
        setActionState({
          status: "failed",
          message:
            error instanceof Error
              ? error.message
              : "Could not update Spotlight exclusions.",
        });
      }
    },
    [api, hostId, refreshSpotlight],
  );

  const restoreBackup = useCallback(
    async (backupPath?: string): Promise<void> => {
      if (hostId === null || typeof api?.restoreMacosSpotlight !== "function") {
        return;
      }

      setActionState({ status: "restoring" });

      try {
        const result = await api.restoreMacosSpotlight({
          hostId,
          ...(backupPath === undefined ? {} : { backupPath }),
        });

        if (result.status === "cancelled") {
          setActionState({ status: "cancelled" });

          return;
        }

        setActionState({ status: "restored", result });
        refreshSpotlight();
      } catch (error) {
        setActionState({
          status: "failed",
          message:
            error instanceof Error
              ? error.message
              : "Could not restore the Spotlight backup.",
        });
      }
    },
    [api, hostId, refreshSpotlight],
  );

  const openSpotlightSettings = useCallback(
    async (paths?: string[]): Promise<void> => {
      if (desktopBrowser?.openMacosSpotlightSettings !== undefined) {
        if (paths?.length) desktopBrowser.openMacosSpotlightSettings({ paths });
        else desktopBrowser.openMacosSpotlightSettings();

        return;
      }

      if (
        hostId === null ||
        typeof api?.openMacosSpotlightSettings !== "function"
      ) {
        return;
      }

      try {
        const open = api.openMacosSpotlightSettings.bind(api);

        const result = await requestSettings("spotlight", () => {
          setActionState((current) =>
            current.status === "requires_system_settings"
              ? { status: current.status, result: current.result }
              : current,
          );

          return open({ hostId });
        });

        if (result?.opened === false)
          throw new Error("Could not open Spotlight Privacy.");
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Could not open Spotlight settings.";

        setActionState((current) => {
          if (current.status === "requires_system_settings")
            return { ...current, openError: message };

          if (current.status === "idle") return { status: "failed", message };

          return current;
        });
      }
    },
    [api, desktopBrowser, hostId, requestSettings],
  );

  const startSpotlightFoldersDrag = useCallback(
    (paths: readonly string[]): void => {
      if (paths.length === 0) {
        return;
      }

      desktopBrowser?.startMacosSpotlightFoldersDrag?.(paths);
    },
    [desktopBrowser],
  );

  return {
    actionState,
    applyExclusions,
    canApply,
    canDragSpotlightFolders,
    canOpenSpotlightSettings,
    canRestore,
    openSpotlightSettings,
    verifySpotlight: desktopBrowser?.verifyMacosSpotlight,
    dismissHelper: desktopBrowser?.dismissMacosPermissionHelper,
    restoreBackup,
    startSpotlightFoldersDrag,
  };
}

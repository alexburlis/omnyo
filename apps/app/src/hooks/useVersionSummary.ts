import { useEffect, useMemo } from "react";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { useSystemVersion } from "@/hooks/queries/system-queries";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { getNativeShell } from "@/lib/native-shell/native-shell";
import {
  buildVersionSummary,
  readInterfaceSourceCommit,
  type VersionSummary,
} from "@/lib/version-summary";

const interfaceCommit = readInterfaceSourceCommit();

export function useVersionSummary(
  options: { enabled?: boolean } = {},
): VersionSummary {
  const enabled = options.enabled ?? true;
  const systemVersion = useSystemVersion({ enabled });
  const appUpdate = useAppUpdateStatus({ enabled });
  const { desktopInfo } = useDesktopUpdateInfo();
  const nativeShell = getNativeShell()?.handshake ?? null;

  return useMemo(
    () =>
      buildVersionSummary({
        systemVersion: systemVersion.data,
        appUpdate: appUpdate.data,
        statusFailed: systemVersion.isError && appUpdate.isError,
        interfaceCommit,
        desktopInfo,
        nativeShell,
      }),
    [
      systemVersion.data,
      systemVersion.isError,
      appUpdate.data,
      appUpdate.isError,
      desktopInfo,
      nativeShell,
    ],
  );
}

/**
 * Keeps the desktop Help menu's server, interface and update lines current.
 * The desktop app lists its own version and build, so its row is left out.
 */
export function useDesktopVersionMenuSync(): void {
  const { desktopApi } = useDesktopUpdateInfo();
  const setVersionSummary = desktopApi?.setVersionSummary;

  const summary = useVersionSummary({
    enabled: setVersionSummary !== undefined,
  });

  useEffect(() => {
    if (setVersionSummary === undefined) return;

    setVersionSummary({
      headline: summary.headline,
      rows: summary.rows.filter((row) => row.label !== "Desktop app"),
    });
  }, [setVersionSummary, summary]);
}

import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { appToast } from "@/components/ui/app-toast";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";

export function useServerDaemonLogsCommand(): void {
  const { desktopApi, desktopInfo } = useDesktopUpdateInfo();
  const openLogs = desktopApi?.openServerDaemonLogs;

  const enabled =
    openLogs !== undefined && desktopInfo?.serverDaemonLogsAvailable === true;

  useAppCommandHandler(
    "logs.openServerDaemon",
    () => {
      if (openLogs === undefined) {
        return false;
      }

      void openLogs.call(desktopApi).catch((error: unknown) => {
        appToast.error("Failed to open server daemon logs", {
          description: error instanceof Error ? error.message : String(error),
        });
      });

      return true;
    },
    0,
    enabled,
  );
}

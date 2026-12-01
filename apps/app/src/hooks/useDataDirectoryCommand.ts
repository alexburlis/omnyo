import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { appToast } from "@/components/ui/app-toast";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

export function useDataDirectoryCommand(): void {
  const desktopApi = getOmnyoDesktopInfo();
  const openDataDirectory = desktopApi?.openDataDirectory;

  useAppCommandHandler(
    "dataDirectory.open",
    () => {
      if (openDataDirectory === undefined) {
        return false;
      }

      void openDataDirectory.call(desktopApi).catch((error: unknown) => {
        appToast.error("Failed to open data directory", {
          description: error instanceof Error ? error.message : String(error),
        });
      });

      return true;
    },
    0,
    openDataDirectory !== undefined,
  );
}

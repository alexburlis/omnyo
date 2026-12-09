import { useEffect } from "react";
import type { ExperimentalFileOpenOptions } from "@omnyo/plugin-sdk";
import {
  FileContextMenuItems,
  matchingFileOpeners,
} from "@/components/ui/file-context-menu-items";
import { useLocalOpenTargets } from "@/hooks/useLocalOpenTargets";
import { useResolvedLiveFileTarget } from "@/hooks/useResolvedLiveFileTarget";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { getExperimentalFileLocationStart } from "@/lib/live-file-navigation";
import { usePluginSlots } from "@/lib/plugin-slots";
import { activatePluginDeferredSurface } from "@/lib/plugin-frontend-lazy";

export function ExperimentalFileLinkMenu({
  intent,
}: {
  intent: ExperimentalFileOpenOptions;
}) {
  const navigation = useAppNavigationHost();
  const resolved = useResolvedLiveFileTarget(intent.target, { enabled: true });

  const localTargets = useLocalOpenTargets({
    enabled: resolved.status === "available",
    ...(resolved.status === "available"
      ? { openContext: resolved.openContext }
      : {}),
  });

  const { fileOpeners } = usePluginSlots();
  useEffect(() => {
    activatePluginDeferredSurface("file-opener");
  }, []);

  const matchingOpeners = matchingFileOpeners(fileOpeners, intent.target.path);
  const location = getExperimentalFileLocationStart(intent.location);

  return (
    <FileContextMenuItems
      path={intent.target.path}
      copyPath={
        resolved.status === "available"
          ? resolved.absolutePath
          : intent.target.path
      }
      onOpenPreview={() => navigation.openFilePreview(intent)}
      matchingOpeners={matchingOpeners}
      onOpenWithBuiltinPreview={() =>
        navigation.openFilePreview({ ...intent, viewer: "builtin" })
      }
      onOpenWithOpener={(opener) =>
        navigation.openFilePreview({
          ...intent,
          viewer: { pluginId: opener.pluginId, openerId: opener.id },
        })
      }
      openExternally={{
        disabled:
          resolved.status !== "available" ||
          localTargets.isLoading ||
          !localTargets.canOpenPreferredFileTarget,
        run: () => navigation.openFileExternally(intent),
      }}
      fileOpenTargets={
        resolved.status === "available" ? localTargets.fileOpenTargets : []
      }
      onOpenInTarget={(target) => {
        if (resolved.status !== "available") return;
        void localTargets.openPathInFileTarget({
          columnNumber: location.columnNumber,
          lineNumber: location.lineNumber,
          path: resolved.absolutePath,
          rememberTarget: false,
          targetId: target.id,
        });
      }}
    />
  );
}

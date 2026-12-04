import { useEffect } from "react";
import type { ExperimentalFileOpenOptions } from "@omnyo/plugin-sdk";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { WorkspaceOpenTargetIcon } from "@/components/workspace-open-target/WorkspaceOpenTargetIcon";
import { useLocalOpenTargets } from "@/hooks/useLocalOpenTargets";
import { useResolvedLiveFileTarget } from "@/hooks/useResolvedLiveFileTarget";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import {
  copyFileNameToClipboard,
  copyFilePathToClipboard,
} from "@/lib/file-link-clipboard";
import {
  getFileBasename,
  getExperimentalFileLocationStart,
} from "@/lib/live-file-navigation";
import { usePluginSlots } from "@/lib/plugin-slots";
import { activatePluginDeferredSurface } from "@/lib/plugin-frontend-lazy";

function getFileExtension(path: string): string | null {
  const name = getFileBasename(path);
  const dotIndex = name.lastIndexOf(".");

  return dotIndex > 0 && dotIndex < name.length - 1
    ? name.slice(dotIndex + 1).toLowerCase()
    : null;
}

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
  const extension = getFileExtension(intent.target.path);

  const matchingOpeners =
    extension === null
      ? []
      : fileOpeners.filter((opener) => opener.extensions.includes(extension));

  const location = getExperimentalFileLocationStart(intent.location);

  return (
    <>
      <ContextMenuItem onSelect={() => navigation.openFilePreview(intent)}>
        <Icon name="Eye" className="size-4" />
        Open preview
      </ContextMenuItem>
      {matchingOpeners.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Icon name="AppWindow" className="size-4" />
            Open with
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-52">
            <ContextMenuItem
              onSelect={() =>
                navigation.openFilePreview({ ...intent, viewer: "builtin" })
              }
            >
              <Icon name="Eye" className="size-4" />
              Omnyo preview
            </ContextMenuItem>
            {matchingOpeners.map((opener) => (
              <ContextMenuItem
                key={`${opener.pluginId}:${opener.id}`}
                onSelect={() =>
                  navigation.openFilePreview({
                    ...intent,
                    viewer: {
                      pluginId: opener.pluginId,
                      openerId: opener.id,
                    },
                  })
                }
              >
                <Icon name="FileText" className="size-4" />
                {opener.title}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuItem
        disabled={
          resolved.status !== "available" ||
          localTargets.isLoading ||
          !localTargets.canOpenPreferredFileTarget
        }
        onSelect={() => navigation.openFileExternally(intent)}
      >
        <Icon name="ExternalLink" className="size-4" />
        Open externally
      </ContextMenuItem>
      {resolved.status === "available" &&
      localTargets.fileOpenTargets.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Icon name="AppWindow" className="size-4" />
            Open in
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-52">
            {localTargets.fileOpenTargets.map((target) => (
              <ContextMenuItem
                key={target.id}
                onSelect={() => {
                  void localTargets.openPathInFileTarget({
                    columnNumber: location.columnNumber,
                    lineNumber: location.lineNumber,
                    path: resolved.absolutePath,
                    rememberTarget: false,
                    targetId: target.id,
                  });
                }}
              >
                <WorkspaceOpenTargetIcon target={target} className="size-4" />
                {target.label}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem
        onSelect={() => {
          void copyFilePathToClipboard(
            resolved.status === "available"
              ? resolved.absolutePath
              : intent.target.path,
          );
        }}
      >
        <Icon name="Copy" className="size-4" />
        Copy file path
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => {
          void copyFileNameToClipboard(getFileBasename(intent.target.path));
        }}
      >
        <Icon name="FileText" className="size-4" />
        Copy file name
      </ContextMenuItem>
    </>
  );
}

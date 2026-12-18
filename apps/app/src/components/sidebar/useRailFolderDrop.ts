import type { DragEvent } from "react";
import { appToast } from "@/components/ui/app-toast";
import { useQuickCreateProjectController } from "@/hooks/useQuickCreateProject";
import {
  clearFileDropHighlight,
  isFileDrag,
  showFileDropHighlight,
} from "@/lib/chat-file-drop";
import {
  getNativeFileResolver,
  partitionNativeFiles,
} from "@/lib/native-files";

/**
 * Drop handlers for the sidebar: a folder dropped anywhere on it opens the Add
 * project dialog with that folder chosen, unless something inside it, such as a
 * reply box, already took the drop. Only the desktop app can
 * read a dropped folder's path; elsewhere the dialog opens for the user to
 * choose the folder.
 */
export function useRailFolderDrop(enabled: boolean) {
  const { isAvailable, openCreateDialog, openCreateDialogForLocalFolder } =
    useQuickCreateProjectController();

  const active = enabled && isAvailable;

  const accepts = (event: DragEvent<HTMLElement>) =>
    active && !event.defaultPrevented && isFileDrag(event.dataTransfer);

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    showFileDropHighlight(event.currentTarget);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!accepts(event)) return;
    event.preventDefault();
    clearFileDropHighlight();
    const files = Array.from(event.dataTransfer.files);

    if (files.length === 0) return;
    const resolver = getNativeFileResolver();

    if (resolver === null) {
      openCreateDialog();

      return;
    }

    void resolver.resolve(files).then(
      (classifications) => {
        const [path] = partitionNativeFiles(files, classifications).directories;

        if (path === undefined) {
          appToast.error("Drop a folder to add it as a project.");

          return;
        }

        if (!openCreateDialogForLocalFolder(path)) openCreateDialog();
      },
      () => {
        appToast.error("The folder could not be read. Drop it again.");
      },
    );
  };

  return { onDragOver, onDrop };
}

import {
  ActionMenuItem,
  ActionMenuSeparator,
  ActionMenuSub,
  ActionMenuSubContent,
  ActionMenuSubTrigger,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import { Icon } from "@omnyo/shared-ui/icon";
import type { MarkdownLocalFileContextMenuItem } from "@/components/ui/markdown-link-routing";
import { WorkspaceOpenTargetIcon } from "@/components/workspace-open-target/WorkspaceOpenTargetIcon";
import {
  copyFileNameToClipboard,
  copyFilePathToClipboard,
} from "@/lib/file-link-clipboard";
import { getFileBasename } from "@/lib/live-file-navigation";
import type { WorkspaceOpenTarget } from "@omnyo/host-daemon-contract";

export interface FileOpenerMenuEntry {
  id: string;
  pluginId: string;
  title: string;
  extensions: readonly string[];
}

export function getFileExtension(path: string): string | null {
  const name = getFileBasename(path);
  const dotIndex = name.lastIndexOf(".");

  return dotIndex > 0 && dotIndex < name.length - 1
    ? name.slice(dotIndex + 1).toLowerCase()
    : null;
}

export function matchingFileOpeners<T extends { extensions: readonly string[] }>(
  openers: readonly T[],
  path: string,
): T[] {
  const extension = getFileExtension(path);

  return extension === null
    ? []
    : openers.filter((opener) => opener.extensions.includes(extension));
}

export interface FileContextMenuItemsProps<
  TOpener extends FileOpenerMenuEntry = FileOpenerMenuEntry,
  TTarget extends WorkspaceOpenTarget = WorkspaceOpenTarget,
> {
  surface?: ActionMenuSurface;
  path: string;
  copyPath?: string;
  copyPathLabel?: string;
  showCopyFileName?: boolean;
  onOpenPreview?: () => void;
  openPreviewLabel?: string;
  matchingOpeners?: readonly TOpener[];
  onOpenWithOpener?: (opener: TOpener) => void;
  onOpenWithBuiltinPreview?: () => void;
  openExternally?: {
    disabled?: boolean;
    run: () => void;
  };
  fileOpenTargets?: readonly TTarget[];
  onOpenInTarget?: (target: TTarget) => void;
  onAddToChat?: () => void;
  separatorAfter?: boolean;
}

export function FileContextMenuItems<
  TOpener extends FileOpenerMenuEntry = FileOpenerMenuEntry,
  TTarget extends WorkspaceOpenTarget = WorkspaceOpenTarget,
>({
  surface = "context",
  path,
  copyPath = path,
  copyPathLabel = "Copy file path",
  showCopyFileName = true,
  onOpenPreview,
  openPreviewLabel = "Open preview",
  matchingOpeners = [],
  onOpenWithOpener,
  onOpenWithBuiltinPreview,
  openExternally,
  fileOpenTargets = [],
  onOpenInTarget,
  onAddToChat,
  separatorAfter = false,
}: FileContextMenuItemsProps<TOpener, TTarget>) {
  const showOpenWithSubmenu =
    matchingOpeners.length > 0 &&
    onOpenWithBuiltinPreview !== undefined &&
    onOpenWithOpener !== undefined;

  const showOpenInSubmenu =
    fileOpenTargets.length > 0 && onOpenInTarget !== undefined;

  const hasOpenActions =
    onOpenPreview !== undefined ||
    showOpenWithSubmenu ||
    openExternally !== undefined ||
    showOpenInSubmenu ||
    onAddToChat !== undefined;

  return (
    <>
      {onOpenPreview ? (
        <ActionMenuItem surface={surface} icon="Eye" onSelect={onOpenPreview}>
          {openPreviewLabel}
        </ActionMenuItem>
      ) : null}
      {showOpenWithSubmenu ? (
        <ActionMenuSub surface={surface}>
          <ActionMenuSubTrigger surface={surface} icon="AppWindow">
            Open with
          </ActionMenuSubTrigger>
          <ActionMenuSubContent surface={surface} size="wide">
            <ActionMenuItem
              surface={surface}
              icon="Eye"
              onSelect={onOpenWithBuiltinPreview}
            >
              Omnyo preview
            </ActionMenuItem>
            {matchingOpeners.map((opener) => (
              <ActionMenuItem
                key={`${opener.pluginId}:${opener.id}`}
                surface={surface}
                icon="FileText"
                onSelect={() => onOpenWithOpener(opener)}
              >
                {opener.title}
              </ActionMenuItem>
            ))}
          </ActionMenuSubContent>
        </ActionMenuSub>
      ) : null}
      {openExternally ? (
        <ActionMenuItem
          surface={surface}
          icon="ExternalLink"
          disabled={openExternally.disabled}
          onSelect={openExternally.run}
        >
          Open externally
        </ActionMenuItem>
      ) : null}
      {showOpenInSubmenu ? (
        <ActionMenuSub surface={surface}>
          <ActionMenuSubTrigger surface={surface} icon="AppWindow">
            Open in
          </ActionMenuSubTrigger>
          <ActionMenuSubContent surface={surface} size="wide">
            {fileOpenTargets.map((target) => (
              <ActionMenuItem
                key={target.id}
                surface={surface}
                onSelect={() => onOpenInTarget(target)}
              >
                <WorkspaceOpenTargetIcon
                  target={target}
                  className="size-4 shrink-0"
                />
                {target.label}
              </ActionMenuItem>
            ))}
          </ActionMenuSubContent>
        </ActionMenuSub>
      ) : null}
      {onAddToChat ? (
        <ActionMenuItem
          surface={surface}
          icon="MessageSquarePlus"
          onSelect={onAddToChat}
        >
          Add to chat
        </ActionMenuItem>
      ) : null}
      {hasOpenActions ? <ActionMenuSeparator surface={surface} /> : null}
      <ActionMenuItem
        surface={surface}
        icon="Copy"
        onSelect={() => {
          void copyFilePathToClipboard(copyPath);
        }}
      >
        {copyPathLabel}
      </ActionMenuItem>
      {showCopyFileName ? (
        <ActionMenuItem
          surface={surface}
          icon="FileText"
          onSelect={() => {
            void copyFileNameToClipboard(getFileBasename(path));
          }}
        >
          Copy file name
        </ActionMenuItem>
      ) : null}
      {separatorAfter ? <ActionMenuSeparator surface={surface} /> : null}
    </>
  );
}

export function buildLocalFileContextMenuItems<
  TOpener extends FileOpenerMenuEntry,
>({
  path,
  copyPath = path,
  directory = false,
  fileOpenTargets,
  matchingOpeners,
  onOpenInTarget,
  onOpenBuiltinPreview,
  onOpenWithOpener,
}: {
  path: string;
  copyPath?: string;
  directory?: boolean;
  fileOpenTargets: readonly WorkspaceOpenTarget[];
  matchingOpeners: readonly TOpener[];
  onOpenInTarget: (target: WorkspaceOpenTarget) => void;
  onOpenBuiltinPreview: () => void;
  onOpenWithOpener: (opener: TOpener) => void;
}): MarkdownLocalFileContextMenuItem[] {
  const items: MarkdownLocalFileContextMenuItem[] = [];

  if (fileOpenTargets.length > 0) {
    items.push({
      icon: <Icon name="AppWindow" className="size-4" />,
      id: "open-in",
      items: fileOpenTargets.map((target) => ({
        icon: <WorkspaceOpenTargetIcon target={target} className="size-4" />,
        id: `open-target:${target.id}`,
        label: target.label,
        onSelect: () => onOpenInTarget(target),
      })),
      label: "Open in",
      type: "submenu",
    });
  }

  if (matchingOpeners.length > 0) {
    if (items.length > 0) {
      items.push({ id: "open-with-separator", type: "separator" });
    }

    items.push(
      {
        icon: <Icon name="Eye" className="size-4" />,
        id: "builtin",
        label: "Open in Omnyo preview",
        onSelect: onOpenBuiltinPreview,
      },
      ...matchingOpeners.map((opener) => ({
        icon: <Icon name="FileText" className="size-4" />,
        id: `${opener.pluginId}:${opener.id}`,
        label: `Open with ${opener.title}`,
        onSelect: () => onOpenWithOpener(opener),
      })),
    );
  }

  if (items.length > 0) {
    items.push({ id: "copy-separator", type: "separator" });
  }

  items.push(
    {
      icon: <Icon name="Copy" className="size-4" />,
      id: "copy-path",
      label: directory ? "Copy folder path" : "Copy file path",
      onSelect: () => {
        void copyFilePathToClipboard(copyPath);
      },
    },
    {
      icon: <Icon name="FileText" className="size-4" />,
      id: "copy-name",
      label: directory ? "Copy folder name" : "Copy file name",
      onSelect: () => {
        void copyFileNameToClipboard(getFileBasename(path));
      },
    },
  );

  return items;
}

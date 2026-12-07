import type { WorkspaceStatus } from "@omnyo/domain";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { DiffStatsTally } from "@/components/ui/diff-stats-tally.js";
import { EmptyState } from "@omnyo/shared-ui/empty-state";
import { FilePathLink } from "@/components/ui/file-path-link.js";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { LIST_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  formatOmittedChangedFilesLabel,
  formatWorkspaceFileStatus,
} from "@/components/workspace/workspace-change-summary";

export type WorkspaceChangedFile =
  WorkspaceStatus["workingTree"]["files"][number];

type WorkspaceChangedFileClickHandler = (file: WorkspaceChangedFile) => void;

interface WorkspaceChangesListProps {
  files: WorkspaceChangedFile[];
  fileCount: number;
  className?: string;
  onFileClick?: WorkspaceChangedFileClickHandler;
}

interface WorkspaceChangesListItemProps {
  file: WorkspaceChangedFile;
  onFileClick?: WorkspaceChangedFileClickHandler;
}

const WORKSPACE_CHANGE_ROW_CLASS =
  "grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-start gap-x-3";

function fileKey(file: WorkspaceChangedFile): string {
  return `${file.status}:${file.path}`;
}

function WorkspaceChangesListItem({
  file,
  onFileClick,
}: WorkspaceChangesListItemProps) {
  const rowContent = (
    <>
      <span className="text-xs leading-5 text-subtle-foreground">
        {formatWorkspaceFileStatus(file.status)}
      </span>
      <FilePathLink
        path={file.path}
        className={onFileClick ? "group-hover:underline" : undefined}
      />
      {file.insertions !== null && file.deletions !== null ? (
        <DiffStatsTally
          insertions={file.insertions}
          deletions={file.deletions}
          hideZero
          className="text-xs leading-5"
        />
      ) : null}
    </>
  );

  const item = !onFileClick ? (
    <div className={WORKSPACE_CHANGE_ROW_CLASS}>{rowContent}</div>
  ) : (
    <button
      type="button"
      className={cn(
        WORKSPACE_CHANGE_ROW_CLASS,
        "group w-full rounded px-1 text-left hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        LIST_HOVER_TRANSITION,
      )}
      aria-label={`Open ${file.path}`}
      onClick={() => onFileClick(file)}
    >
      {rowContent}
    </button>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{item}</ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${file.path} options`)}
      >
        {onFileClick ? (
          <ContextMenuItem onSelect={() => onFileClick(file)}>
            <Icon name="File" aria-hidden="true" />
            Open file
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(file.path, {
              successMessage: "Copied path",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy path
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function WorkspaceChangesList({
  files,
  fileCount,
  className = "max-h-32",
  onFileClick,
}: WorkspaceChangesListProps) {
  if (files.length === 0) {
    return <EmptyState message="No changed files detected." />;
  }

  const omittedFilesLabel = formatOmittedChangedFilesLabel({
    fileCount,
    files,
  });

  return (
    <ul className={cn("space-y-1 overflow-auto", className)}>
      {files.map((file) => (
        <li key={fileKey(file)}>
          <WorkspaceChangesListItem file={file} onFileClick={onFileClick} />
        </li>
      ))}
      {omittedFilesLabel ? (
        <li className="px-1 text-xs leading-5 text-muted-foreground">
          {omittedFilesLabel}
        </li>
      ) : null}
    </ul>
  );
}

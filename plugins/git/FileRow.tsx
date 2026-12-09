import { experimental_copyToClipboard } from "@omnyo/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { DiffTally } from "./DiffTally";
import { GIT_TONE_TEXT_CLASS, type GitFileRow } from "./model";

export function FileRow({
  file,
  onOpen,
}: {
  file: GitFileRow;
  onOpen: (file: GitFileRow) => void;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          title={`${file.status.label} · ${file.path}`}
          aria-label={`${file.status.label}: ${file.path}`}
          onClick={() => onOpen(file)}
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
        >
          <span
            aria-hidden="true"
            className={cn(
              "grid size-4 shrink-0 place-items-center rounded bg-state-hover font-mono text-2xs font-semibold",
              GIT_TONE_TEXT_CLASS[file.status.tone],
            )}
          >
            {file.status.letter}
          </span>
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="max-w-full shrink-0 truncate text-foreground">
              {file.basename}
            </span>
            {file.directory ? (
              <span className="min-w-0 truncate text-subtle-foreground">
                {file.directory}
              </span>
            ) : null}
          </span>
          {file.insertions !== null && file.deletions !== null ? (
            <DiffTally
              tally={{
                insertions: file.insertions,
                deletions: file.deletions,
                complete: true,
              }}
            />
          ) : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={`${file.basename} actions`} size="compact">
        <ContextMenuItem onSelect={() => onOpen(file)}>
          <Icon name="ArrowUpRight" aria-hidden="true" />
          Open diff
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => void experimental_copyToClipboard({ text: file.path })}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy path
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void experimental_copyToClipboard({ text: file.basename })
          }
        >
          <Icon name="FileText" aria-hidden="true" />
          Copy file name
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

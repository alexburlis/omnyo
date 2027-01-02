import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { ReadingList } from "@omnyo/shared-ui/resource-list";
import { Button } from "@omnyo/shared-ui/button";
import { hostDirectoryQueryOptions } from "@/hooks/queries/host-queries";
import { isAbsoluteFilePathWithinRoot } from "@/lib/absolute-file-path";
import type { MarkdownPreviewLocalFileLinkHandler } from "@/components/ui/markdown-local-file-link";

interface FolderPreviewProps {
  hostId: string;
  path: string;
  rootPath: string;
  onOpen: MarkdownPreviewLocalFileLinkHandler;
}

const PAGE_SIZE = 100;

export function FolderPreview({
  hostId,
  path,
  rootPath,
  onOpen,
}: FolderPreviewProps) {
  const [limit, setLimit] = useState(PAGE_SIZE);

  const { data, isError, refetch } = useQuery(
    hostDirectoryQueryOptions(hostId, path),
  );

  if (isError)
    return (
      <div className="p-3 text-sm">
        Couldn’t load folder.{" "}
        <Button variant="ghost" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    );

  if (!data)
    return (
      <div role="status" className="p-3 text-sm text-muted-foreground">
        Loading folder…
      </div>
    );

  if (
    !isAbsoluteFilePathWithinRoot({ candidatePath: data.directory, rootPath })
  )
    return (
      <div className="p-3 text-sm">This folder is outside the workspace.</div>
    );

  return (
    <div className="flex h-full flex-col gap-2 p-3 text-sm">
      <div className="shrink-0 break-all text-xs text-muted-foreground">
        {data.directory}
      </div>
      <ReadingList
        name={"folder:" + hostId + ":" + path}
        className="min-h-0 overflow-y-auto"
      >
        {data.entries.length === 0 ? <p>This folder is empty.</p> : null}
        {data.entries.slice(0, limit).map((entry) => {
          const directory = entry.kind === "directory";

          return (
            <button
              type="button"
              key={entry.path}
              data-reading-row={entry.path}
              className="flex w-full items-center gap-2 rounded-md p-1.5 text-left hover:bg-state-hover disabled:opacity-50"
              disabled={
                !isAbsoluteFilePathWithinRoot({
                  candidatePath: entry.path,
                  rootPath,
                })
              }
              onClick={() =>
                onOpen(
                  {
                    kind: entry.kind,
                    path: entry.path,
                    openTargetId: null,
                    lineRange: null,
                  },
                  { viewer: "builtin" },
                )
              }
            >
              <Icon
                name={directory ? "FolderOpen" : "FileText"}
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="truncate">{entry.name}</span>
            </button>
          );
        })}
        {data.entries.length > limit ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLimit((n) => n + PAGE_SIZE)}
          >
            Show more
          </Button>
        ) : null}
      </ReadingList>
    </div>
  );
}

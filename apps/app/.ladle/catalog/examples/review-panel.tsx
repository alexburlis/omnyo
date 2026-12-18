import { useRef, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { ListRow } from "@omnyo/shared-ui/list-row";
import { Notice } from "@omnyo/shared-ui/notice";
import { StatusBadge } from "@omnyo/shared-ui/status-row";

const VERDICT = {
  approved: { tone: "success", label: "Approved" },
  changes: { tone: "warning", label: "Changes" },
} as const;

const NOT_LOADED = { tone: "error", label: "Not loaded" } as const;

type Verdict = keyof typeof VERDICT;

export function ReviewPanelExample({
  files,
  onRetry,
}: {
  files: readonly { path: string; failed?: boolean }[];
  onRetry: () => void;
}) {
  const [current, setCurrent] = useState(0);
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const failed = files.filter((file) => file.failed === true).length;
  const reviewed = files.filter((file) => file.path in verdicts).length;

  const show = (index: number) => {
    setCurrent((index + files.length) % files.length);
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector("[aria-current=true]");
      row?.scrollIntoView({ block: "nearest" });
    });
  };

  const decide = (verdict: Verdict) => {
    const next = { ...verdicts, [files[current].path]: verdict };
    const open = files.findIndex((f, at) => at > current && !(f.path in next));
    setVerdicts(next);
    show(open >= 0 ? open : current);
  };

  // INVARIANT: The notice and its Retry go away, so focus moves to the current file first.
  const retry = () => {
    listRef.current?.querySelector<HTMLElement>("[aria-current=true]")?.focus();
    onRetry();
  };

  return (
    <div className="flex max-h-96 w-full max-w-90 flex-col overflow-hidden rounded-2xl border border-border bg-background">
      <header className="flex shrink-0 items-center gap-1 border-b border-border py-1.5 pr-1.5 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">Changes</h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {reviewed} of {files.length} reviewed
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Previous file"
          onClick={() => show(current - 1)}
        >
          <Icon name="ChevronLeft" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Next file"
          onClick={() => show(current + 1)}
        >
          <Icon name="ChevronRight" aria-hidden="true" />
        </Button>
      </header>
      {failed === 0 ? null : (
        <Notice
          tone="error"
          heading={`${failed} ${failed === 1 ? "file" : "files"} did not load.`}
          actions={
            <Button variant="outline" size="xs" onClick={retry}>
              Retry
            </Button>
          }
          className="m-2 mb-0"
        >
          You can still approve or request changes.
        </Notice>
      )}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1">
        {files.map((file, index) => {
          const verdict = verdicts[file.path];
          const badge = verdict ? VERDICT[verdict] : file.failed && NOT_LOADED;
          const slash = file.path.lastIndexOf("/") + 1;
          const dir = file.path.slice(0, slash);
          const name = file.path.slice(slash);

          return (
            <ListRow
              key={file.path}
              selected={index === current}
              onClick={() => setCurrent(index)}
            >
              <span className="flex min-w-0 flex-1">
                <span className="truncate text-muted-foreground">{dir}</span>
                <span className="max-w-full shrink-0 truncate">{name}</span>
              </span>
              {badge ? (
                <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
              ) : null}
            </ListRow>
          );
        })}
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-border p-2">
        <Button variant="outline" onClick={() => decide("changes")}>
          Request changes
        </Button>
        <Button onClick={() => decide("approved")}>Approve</Button>
      </footer>
    </div>
  );
}

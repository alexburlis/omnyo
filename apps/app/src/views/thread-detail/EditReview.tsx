import { useEffect, useState } from "react";
import type { WorkspaceStatus } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { editReview, type EditWarning } from "./edit-review";

const dismissed = new Set<string>();

export function EditReview({ status }: { status: WorkspaceStatus }) {
  const [results, setResults] = useState<readonly EditWarning[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    const review = editReview(status);

    if (!review) return;
    const controller = new AbortController();
    void review(controller.signal).then(
      (warnings) => {
        if (!controller.signal.aborted)
          setResults(
            warnings.filter((warning) => !dismissed.has(warning.revision)),
          );
      },
      () => {
        if (!controller.signal.aborted) {
          setResults([]);
          console.warn("Edit review unavailable");
        }
      },
    );

    return () => controller.abort();
  }, [status]);
  const warning = results[0];

  if (!warning) return null;
  const { path, line, revision, comparison } = warning;
  const open = expanded === revision;
  const shared = comparison.peer === undefined;

  const sections =
    comparison.peer === undefined
      ? [
          ["Working tree", comparison.local],
          ["Last commit", comparison.base],
        ]
      : [
          ["This worktree", comparison.local],
          ["Other worktree", comparison.peer],
          ["Common base", comparison.base],
        ];

  return (
    <section
      aria-label="Overlapping edits"
      className="mx-2 my-1 max-h-[45%] shrink-0 overflow-y-auto rounded-md bg-state-hover px-2 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1">
        <p className="min-w-0 flex-1 truncate font-medium" title={path}>
          {path} · Line {line}
        </p>
        <Button
          size="xs"
          variant="ghost"
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(open ? null : revision)}
        >
          {open ? "Hide comparison" : "Compare"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          type="button"
          onClick={() => {
            dismissed.add(revision);

            if (dismissed.size > 128)
              dismissed.delete(dismissed.values().next().value!);
            setResults(results.slice(1));
          }}
        >
          Dismiss
        </Button>
      </div>
      <p className="text-muted-foreground">
        {shared
          ? "Two chats changed this line. Check the current diff."
          : "Two worktrees changed this line differently."}
      </p>
      {open &&
        sections.map(([label, content]) => (
          <div key={label} className="mt-1">
            <span className="text-muted-foreground">{label}</span>
            <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all">
              {content || "∅"}
            </pre>
          </div>
        ))}
    </section>
  );
}

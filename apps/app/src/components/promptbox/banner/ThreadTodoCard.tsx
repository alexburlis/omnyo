import type {
  ThreadTimelinePendingTodoItemStatus,
  ThreadTimelinePendingTodos,
} from "@omnyo/domain";
import { ComposerPanel } from "../ComposerPanels";
import { Icon } from "@omnyo/shared-ui/icon";
import { WorkingTodoChecklist } from "@/components/thread/timeline/TimelineWorkingIndicator";

const STATUS_SORT_RANK: Record<ThreadTimelinePendingTodoItemStatus, number> = {
  in_progress: 0,
  pending: 1,
  completed: 2,
};

interface ThreadTodoCardProps {
  pendingTodos: ThreadTimelinePendingTodos | null;
}

export function ThreadTodoCard({ pendingTodos }: ThreadTodoCardProps) {
  const items = pendingTodos?.items;

  if (!items?.length) return null;
  const completed = items.filter((item) => item.status === "completed").length;

  const ordered = [...items].sort(
    (a, b) => STATUS_SORT_RANK[a.status] - STATUS_SORT_RANK[b.status],
  );

  const summary =
    completed === items.length ? "All tasks done" : ordered[0]!.text;

  return (
    <ComposerPanel
      panelKey="todos"
      title="To-dos"
      label={`To-do list: ${completed} of ${items.length} ${items.length === 1 ? "item" : "items"} complete. ${summary}`}
      icon={<Icon name="ListTodo" className="size-3.5 shrink-0" aria-hidden />}
      summary={summary}
      status={
        <>
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            stroke="currentColor"
            fill="none"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" opacity=".3" />
            <circle
              cx="8"
              cy="8"
              r="6"
              pathLength="1"
              strokeDasharray={`${completed / items.length} 1`}
              transform="rotate(-90 8 8)"
              className="text-success-foreground"
            />
          </svg>
          <span className="truncate tabular-nums">
            {completed}/{items.length}
          </span>
        </>
      }
    >
      <WorkingTodoChecklist
        items={ordered}
        expanded
        className="mt-0 px-3 py-2"
      />
    </ComposerPanel>
  );
}

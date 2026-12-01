import { useCallback } from "react";
import type {
  PluginMessageDirectiveProps,
  PluginThreadPanelProps,
} from "@omnyo/plugin-sdk";
import {
  experimental_useAppNavigate,
  usePluginResource,
  useRealtime,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import type { Task } from "../../shared/contract.js";
import { useTasksRpc } from "../../shell/data.js";
import { TasksRefreshProvider } from "../../shell/refresh.js";
import { PANEL_PATH, tasksRouteToSubPath } from "../../shell/routes.js";
import { DetailView } from "../detail/index.js";
import { PRIORITY_LABELS, STATUS_LABELS } from "../list/lib.js";
import { PriorityIcon, StatusIcon } from "../../shared/icons.js";
import { Hint } from "../../components/hint.js";

const TASK_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,9}-\d+$/;

type TaskEmbedState =
  | { kind: "loading" }
  | { kind: "found"; task: Task }
  | { kind: "not_found" }
  | { kind: "error" };

function useTaskEmbed(taskKey: string): {
  state: TaskEmbedState;
  retry: () => void;
} {
  const rpc = useTasksRpc();

  const resource = usePluginResource<Task | null>({
    key: ["task-embed", taskKey],
    enabled: taskKey !== "",
    staleTime: 60_000,
    load: async () => (await rpc.call("getTaskByKey", { taskKey })).task,
  });

  const { refresh: refreshResource } = resource;

  const refresh = useCallback(() => {
    if (taskKey === "") return;
    void refreshResource().catch(() => undefined);
  }, [refreshResource, taskKey]);

  const currentTask = resource.data ?? null;

  const onEvent = useCallback(
    (matches: (task: Task) => boolean) => {
      if (currentTask === null || matches(currentTask)) refresh();
    },
    [currentTask, refresh],
  );

  useRealtime("tasks:changed", (payload) => {
    const taskId = isRecord(payload) ? payload.taskId : undefined;
    onEvent((task) => typeof taskId !== "string" || taskId === task.id);
  });
  useRealtime("projects:changed", (payload) => {
    const projectId = isRecord(payload) ? payload.projectId : undefined;
    onEvent(
      (task) => typeof projectId !== "string" || projectId === task.projectId,
    );
  });

  const state: TaskEmbedState =
    resource.status === "loading" ||
    (resource.isRefreshing && resource.data === undefined)
      ? { kind: "loading" }
      : resource.status === "error" && resource.data === undefined
        ? { kind: "error" }
        : resource.data
          ? { kind: "found", task: resource.data }
          : { kind: "not_found" };

  return { state, retry: refresh };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function taskDetailSubPath(taskKey: string): string {
  return tasksRouteToSubPath({ kind: "task", taskKey });
}

function OpenInTasksButton({
  label,
  subPath,
}: {
  label: string;
  subPath?: string;
}) {
  const navigate = experimental_useAppNavigate();

  return (
    <Hint label={label}>
      <Button
        className="relative z-10 shrink-0 text-muted-foreground"
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        onClick={() =>
          navigate.toPluginPanel(
            PANEL_PATH,
            subPath === undefined ? {} : { subPath },
          )
        }
      >
        <Icon name="ArrowUpRight" className="size-4" />
      </Button>
    </Hint>
  );
}

function CardShell({
  dashed = false,
  interactive = false,
  children,
}: {
  dashed?: boolean;
  interactive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={
        dashed
          ? "my-3 flex h-11 items-center gap-1 rounded-lg border border-dashed border-border bg-surface-recessed-solid px-2"
          : `@container relative my-3 flex h-11 items-center gap-1 rounded-lg border border-border bg-card px-2 shadow-sm${interactive ? " select-none transition-colors hover:bg-state-hover" : ""}`
      }
    >
      {children}
    </div>
  );
}

function embedAriaLabel(task: Task): string {
  const parts = [
    `${task.key} — ${task.title}`,
    STATUS_LABELS[task.status].toLowerCase(),
  ];

  if (task.priority !== "none") {
    parts.push(`${PRIORITY_LABELS[task.priority].toLowerCase()} priority`);
  }

  return `${parts.join(", ")} — open in side panel`;
}

export function TaskDirectiveCard({ attributes }: PluginMessageDirectiveProps) {
  const navigate = experimental_useAppNavigate();
  const taskKey = attributes.key?.trim() ?? "";
  const fallbackTitle = attributes.title?.trim() || null;
  const validKey = TASK_KEY_PATTERN.test(taskKey);
  const { state, retry } = useTaskEmbed(validKey ? taskKey : "");

  if (!validKey) {
    return (
      <div
        role="note"
        className="my-3 flex h-11 items-center gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive px-3 text-sm text-destructive-text"
      >
        <Icon name="AlertCircle" className="size-4 shrink-0" />
        <span className="min-w-0 truncate">
          This task link is broken. Task keys look like TSK-4.
        </span>
      </div>
    );
  }

  if (state.kind === "loading") {
    return (
      <CardShell>
        <div
          role="status"
          aria-label={`Loading task ${taskKey}`}
          className="flex min-w-0 flex-1 items-center gap-2 px-1"
        >
          <Skeleton className="size-3.5 shrink-0 rounded-full" />
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {taskKey}
          </span>
          {fallbackTitle ? (
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground">
              {fallbackTitle}
            </span>
          ) : (
            <Skeleton className="h-3.5 w-1/2" />
          )}
        </div>
      </CardShell>
    );
  }

  if (state.kind === "not_found") {
    return (
      <CardShell dashed>
        <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
          <StatusIcon status="backlog" />
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {taskKey}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {fallbackTitle
              ? `${fallbackTitle} · not found`
              : "Task not found — deleted, or its key changed"}
          </span>
        </div>
        <OpenInTasksButton label="Open Tasks" />
      </CardShell>
    );
  }

  if (state.kind === "error") {
    return (
      <CardShell dashed>
        <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
          <Icon
            name="AlertCircle"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {taskKey}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            Couldn't load this task
          </span>
        </div>
        <Button variant="ghost" size="sm" className="shrink-0" onClick={retry}>
          Retry
        </Button>
      </CardShell>
    );
  }

  const { task } = state;

  const openInSidePanel = () => {
    const opened = navigate.openThreadPanel({
      actionId: "task",
      title: task.key,
      params: { taskKey: task.key },
    });

    if (!opened) {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: taskDetailSubPath(task.key),
      });
    }
  };

  return (
    <CardShell interactive>
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-1 focus-visible:after:ring-ring"
        aria-label={embedAriaLabel(task)}
        onClick={openInSidePanel}
      >
        <span aria-hidden>
          <StatusIcon status={task.status} />
        </span>
        <span
          aria-hidden
          className="shrink-0 font-mono text-xs text-muted-foreground"
        >
          {task.key}
        </span>
        <span
          aria-hidden
          className="min-w-0 flex-1 truncate text-sm font-medium"
        >
          {task.title}
        </span>
        {task.priority !== "none" ? (
          <span
            aria-hidden
            className="shrink-0"
            title={`${PRIORITY_LABELS[task.priority]} priority`}
          >
            <PriorityIcon priority={task.priority} />
          </span>
        ) : null}
        <span
          aria-hidden
          className="hidden shrink-0 rounded-full bg-state-hover px-2 py-0.5 text-xs font-medium text-muted-foreground @sm:inline"
        >
          {STATUS_LABELS[task.status]}
        </span>
      </button>
      <OpenInTasksButton
        label={`Open ${task.key} in Tasks`}
        subPath={taskDetailSubPath(task.key)}
      />
    </CardShell>
  );
}

function TaskEmbedPanelContent({ params }: PluginThreadPanelProps) {
  const taskKey =
    isRecord(params) && typeof params.taskKey === "string"
      ? params.taskKey
      : null;

  if (taskKey === null || !TASK_KEY_PATTERN.test(taskKey.trim())) {
    return (
      <div className="p-3 text-sm text-muted-foreground">
        Open a task card from a message to view it here.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pb-2">
        <div className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {taskKey.trim()}
        </div>
        <OpenInTasksButton
          label={`Open ${taskKey.trim()} in Tasks`}
          subPath={taskDetailSubPath(taskKey.trim())}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <DetailView taskKey={taskKey.trim()} />
      </div>
    </div>
  );
}

export function TaskEmbedPanel(props: PluginThreadPanelProps) {
  return (
    <TasksRefreshProvider>
      <TaskEmbedPanelContent {...props} />
    </TasksRefreshProvider>
  );
}

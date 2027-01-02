import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { TimelineRow } from "@omnyo/server-contract";
import type { TimelineViewDelegationWorkRow } from "@omnyo/thread-view";
import { useThread, useThreadTimeline } from "@/hooks/queries/thread-queries";
import {
  useSendThreadMessage,
  useStopThread,
} from "@/hooks/mutations/thread-runtime-mutations";
import { getThreadRoutePath } from "@/lib/route-paths";
import { ConversationMessageContent } from "./ConversationMessageContent";
import type { ThreadTimelineLinkHandler } from "./types";
import {
  isManagedTask,
  managedTaskKey,
  managedTask,
  nativeTask,
  taskGroups,
  type ManagedTasks,
  type ParallelTask,
} from "./parallel-tasks";

type Draft = {
  title: string;
  text: string;
  state:
    | "editing"
    | "sending"
    | "failed"
    | "sent"
    | "queued"
    | "waiting"
    | "stored";
};

function latestAnswer(rows: readonly TimelineRow[], threadId: string) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;

    if (
      row.kind === "conversation" &&
      row.role === "assistant" &&
      row.threadId === threadId
    )
      return row;
  }

  return null;
}

function ManagedTaskDetail({
  task,
  draft,
  update,
  writable,
  onOpenLink,
}: {
  task: Extract<ParallelTask, { kind: "managed" }>;
  draft?: Draft;
  update: (draft: Draft) => void;
  writable: boolean;
  onOpenLink?: ThreadTimelineLinkHandler;
}) {
  const { child, title } = task;
  const detail = useThread(child.id);
  const target = detail.data;

  const matches =
    target &&
    child.parentThreadId !== null &&
    isManagedTask(target, child.parentThreadId) &&
    managedTaskKey(target) === task.key;

  const timeline = useThreadTimeline(child.id, { enabled: Boolean(matches) });
  const send = useSendThreadMessage();
  const stop = useStopThread();
  const text = draft?.text ?? "";
  const busy = draft?.state === "sending" || stop.isPending;

  const running =
    matches && target.status === "active" && child.status === "active";

  const canAct =
    writable &&
    matches &&
    !detail.isError &&
    !detail.isPlaceholderData &&
    !busy &&
    target.status !== "stopping" &&
    child.status !== "stopping";

  const acceptsMessage =
    writable &&
    task.tone !== "success" &&
    task.tone !== "neutral" &&
    !child.hasPendingInteraction &&
    !target?.work?.requiredInput.length;

  const canSend = canAct && acceptsMessage;

  async function submit() {
    if (!canSend || !text.trim()) return;
    update({ title, text, state: "sending" });

    try {
      const result = await send.mutateAsync({
        id: child.id,
        expectedEnvironmentId: child.environmentId ?? undefined,
        mode: "steer-if-active",
        input: [{ type: "text", text, mentions: [] }],
      });

      update({ title, text: "", state: result.delivery });
    } catch {
      update({ title, text, state: "failed" });
    }
  }

  const answer = latestAnswer(timeline.data?.rows ?? [], child.id);

  const notice =
    draft &&
    {
      editing: "",
      sending: "Sending…",
      failed: "Couldn’t send. Your draft is still here.",
      sent: "Sent",
      queued: "Queued",
      waiting: "Waiting for delivery",
      stored: "Stored",
    }[draft.state];

  return (
    <>
      {matches &&
      child.environmentBranchName &&
      child.environmentBranchName !== task.location ? (
        <p className="wrap-anywhere">{child.environmentBranchName}</p>
      ) : null}
      {matches && answer ? (
        <div className="max-h-52 overflow-y-auto overscroll-contain">
          <ConversationMessageContent
            role="assistant"
            id={answer.id}
            threadId={child.id}
            turnId={answer.turnId}
            text={answer.text}
            timestamp={answer.startedAt}
            projectId={child.projectId}
            attachments={answer.attachments}
            showActions={false}
            showTimestamp={false}
            turnGit={null}
            streaming={answer.status === "streaming"}
            onOpenLink={onOpenLink}
          />
        </div>
      ) : null}
      {detail.isError || (!matches && !detail.isPending) ? (
        <p role="alert">
          This task is unavailable. Check its chat before sending.
        </p>
      ) : timeline.isError ? (
        <p role="alert">Couldn’t refresh task activity.</p>
      ) : null}
      {acceptsMessage || text ? (
        <form
          className="flex items-end gap-1 rounded-xl border border-border bg-background p-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <textarea
            className="min-w-0 flex-1 resize-none bg-transparent px-1 py-1 text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
            rows={2}
            aria-label={`Message ${title}`}
            placeholder={`Message ${title}…`}
            value={text}
            readOnly={!canSend}
            onChange={(event) =>
              update({ title, text: event.target.value, state: "editing" })
            }
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <Button
            type="submit"
            className="size-8 rounded-full"
            size="icon"
            aria-label={`Send to ${title}`}
            disabled={!canSend || !text.trim()}
          >
            <Icon name="ArrowUp" aria-hidden />
          </Button>
        </form>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {matches ? (
          <Link
            className="font-medium text-foreground hover:underline"
            to={getThreadRoutePath({
              projectId: child.projectId,
              threadId: child.id,
            })}
          >
            Open task chat
          </Link>
        ) : null}
        <span role="status" className="min-w-0 flex-1">
          {notice}
        </span>
        {writable && running ? (
          <Button
            type="button"
            size="xs"
            variant="soft"
            disabled={!canAct}
            aria-label={`Stop ${title}`}
            onClick={() => {
              if (canAct) stop.mutate(child.id);
            }}
          >
            <Icon name="Square" aria-hidden className="size-3" /> Stop
          </Button>
        ) : null}
      </div>
    </>
  );
}

export function ParallelTasks({
  managed,
  native,
  renderNative,
  onOpenLink,
}: {
  managed: ManagedTasks;
  native: readonly TimelineViewDelegationWorkRow[];
  renderNative: (row: TimelineViewDelegationWorkRow) => ReactNode;
  onOpenLink?: ThreadTimelineLinkHandler;
}) {
  const [selected, select] = useState<string>();
  const [hovered, hover] = useState<string>();
  const [folded, fold] = useState(false);
  const [all, showAll] = useState(false);
  const [history, showHistory] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});

  const tasks = [
    ...managed.children.map((child) =>
      managedTask(child, managed.progress.get(child.id)),
    ),
    ...native.map(nativeTask),
  ];

  const { shown, more, finished, counts } = taskGroups(tasks, selected);

  const orphaned = Object.entries(drafts).filter(
    ([key, draft]) => draft.text && !tasks.some((task) => task.key === key),
  );

  if (!tasks.length && !orphaned.length) return null;
  const visible = all ? [...shown, ...more] : shown;
  const historyOpen = history || finished.some((task) => task.key === selected);
  const rows = historyOpen ? [...visible, ...finished] : visible;

  const active =
    rows.find((task) => task.key === hovered) ??
    rows.find((task) => task.key === selected) ??
    rows.find((task) => task.tone === "warning");

  const activeIndex = active ? rows.indexOf(active) : -1;

  const accent =
    active?.tone === "warning"
      ? "text-status-needs-you"
      : active?.tone === "error"
        ? "text-destructive-text"
        : "text-timeline-accent";

  const names = new Set<string>();
  const repeated = new Set<string>();

  for (const { title } of tasks) {
    if (names.has(title)) repeated.add(title);
    names.add(title);
  }

  return (
    <section
      aria-label="Parallel tasks"
      className="my-3 min-w-0 text-sm text-foreground"
    >
      {tasks.length ? (
        <button
          type="button"
          className="flex min-h-9 w-full items-center gap-2 text-left"
          aria-expanded={!folded}
          onClick={() => fold(!folded)}
        >
          <Icon name="Workflow" aria-hidden className="size-4 shrink-0" />
          <span className="shrink-0 font-semibold">
            {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {counts}
          </span>
          <Icon
            name="ChevronRight"
            aria-hidden
            className={cn("size-3 shrink-0", !folded && "rotate-90")}
          />
        </button>
      ) : null}
      {!folded ? (
        <>
          {rows.map((task, index) => {
            const open = selected === task.key;

            const id =
              task.kind === "managed" ? task.child.id : task.row.callId;

            const location = repeated.has(task.title)
              ? `${task.location} · ${id.slice(-6)}`
              : task.location;

            return (
              <div
                key={task.key}
                data-task-id={id}
                className="relative min-w-0 pl-8"
              >
                {index < rows.length - 1 ? (
                  <span
                    aria-hidden
                    className="absolute inset-y-0 left-2 border-l border-border"
                  />
                ) : null}
                <button
                  type="button"
                  aria-expanded={open}
                  className={cn(
                    "relative flex w-full min-w-0 items-center gap-2.5 rounded-xl px-2 py-2 text-left hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring",
                    active === task && "bg-state-hover",
                  )}
                  onClick={() => select(open ? undefined : task.key)}
                  onPointerEnter={() => hover(task.key)}
                  onPointerLeave={() => hover(undefined)}
                  onFocus={() => hover(task.key)}
                  onBlur={() => hover(undefined)}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute top-0 right-[calc(100%+4px)] h-1/2 w-5 rounded-bl-xl border-b border-l",
                      active === task
                        ? cn(accent, "border-current")
                        : "border-border",
                    )}
                  />
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-state-hover",
                      active === task && accent,
                    )}
                  >
                    <Icon
                      name={task.kind === "native" ? "Bot" : "GitBranch"}
                      className="size-4"
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block font-medium",
                        open ? "wrap-anywhere" : "truncate",
                      )}
                    >
                      {task.title}
                    </span>
                    <span
                      className={cn(
                        "block text-xs text-muted-foreground",
                        open ? "wrap-anywhere" : "truncate",
                      )}
                    >
                      {location}
                      {task.detail && task.detail !== task.title
                        ? ` · ${task.detail}`
                        : ""}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "flex shrink-0 items-center gap-1 text-xs",
                      task.tone === "warning"
                        ? "text-status-needs-you-text"
                        : task.tone === "error"
                          ? "text-destructive-text"
                          : task.tone === "active"
                            ? "text-status-running-text"
                            : "text-muted-foreground",
                    )}
                  >
                    <StatusDot tone={task.tone} spin={task.tone === "active"} />
                    {task.label}
                  </span>
                </button>
                {index < activeIndex ? (
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute inset-y-0 left-2 border-l border-current",
                      accent,
                    )}
                  />
                ) : null}
                {open ? (
                  <div className="min-w-0 space-y-2 px-2 py-2 text-xs text-muted-foreground">
                    {task.kind === "native" ? (
                      <>
                        <p>
                          The provider controls this task. Send changes to the
                          main chat.
                        </p>
                        {renderNative(task.row)}
                      </>
                    ) : (
                      <ManagedTaskDetail
                        task={{
                          ...task,
                          title: repeated.has(task.title)
                            ? `${task.title} · ${location}`
                            : task.title,
                        }}
                        draft={drafts[task.key]}
                        update={(next) =>
                          setDrafts((prev) => ({ ...prev, [task.key]: next }))
                        }
                        writable={managed.writable}
                        onOpenLink={onOpenLink}
                      />
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
          <div className="ml-8 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {more.length ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={all}
                onClick={() => showAll(!all)}
              >
                {all ? "Show fewer" : `+${more.length} more`}
              </Button>
            ) : null}
            {finished.length ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={historyOpen}
                onClick={() => {
                  if (finished.some((task) => task.key === selected))
                    select(undefined);
                  showHistory(!historyOpen);
                }}
              >
                {finished.length}{" "}
                {finished.every((task) => task.tone === "success")
                  ? "finished"
                  : "inactive"}
                {!historyOpen && finished.length === 1 ? (
                  <span className="max-w-32 truncate font-normal">
                    {finished[0]?.title}
                  </span>
                ) : null}
                <Icon
                  name="ChevronRight"
                  aria-hidden
                  className={cn("size-3", historyOpen && "rotate-90")}
                />
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
      {orphaned.map(([key, draft]) => (
        <div key={key} className="mt-2 text-xs text-muted-foreground">
          {draft.title} is unavailable. Your draft is here.
          <textarea
            className="mt-1 w-full bg-transparent"
            aria-label={`Draft for ${draft.title}`}
            readOnly
            value={draft.text}
          />
        </div>
      ))}
    </section>
  );
}

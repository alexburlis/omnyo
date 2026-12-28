import { useId, useState } from "react";
import "./queue-preview.css";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { TimelineWorkingDot } from "@/components/thread/timeline/TimelineStatusIndicator";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { QueuedMessagesList } from "@/components/promptbox/banner/QueuedMessagesList";
import { makeThreadQueuedMessage } from "@omnyo/test-helpers/domain-fixtures";
import type { ThreadQueuedMessage } from "@omnyo/domain";
import {
  applyQueuedMessageReorder,
  collectLeadQueuedMessageGroupIds,
  preserveLeadQueuedMessageGroupAfterReorder,
} from "@/lib/queued-message-reorder";
import { followUps, longQueue } from "./scenarios";
import { ComposerStripButton } from "@/components/promptbox/chrome/ComposerStripRow";
import {
  useRegisterComposerError,
  useRegisterComposerStripItem,
} from "@/components/promptbox/chrome/composer-chrome-registry";

const step = "Checking keyboard shortcuts on the map";

export function SampleActivity() {
  useRegisterComposerStripItem({
    id: "tests",
    category: "live",
    priority: 1,
    drawerGroup: "live",
    tone: "active",
    renderStrip: ({ drawerOpen, toggleDrawer }) => (
      <ComposerStripButton
        aria-label={step + ", 2 of 3 steps complete"}
        drawerOpen={drawerOpen}
        onClick={() => toggleDrawer()}
      >
        <TimelineWorkingDot />
        <span data-preview-step="" className="truncate">
          {step}
        </span>
        <span data-preview-short="" className="truncate">
          Checking shortcuts
        </span>
        <span
          data-preview-progress=""
          className="shrink-0 text-muted-foreground tabular-nums"
        >
          2/3
        </span>
      </ComposerStripButton>
    ),
    renderDrawerSection: () => (
      <ol className="space-y-2">
        {["Index stations", "Add search shortcuts", step].map((task, index) => (
          <li key={task} className="flex items-center gap-2">
            {index < 2 ? <StatusDot tone="success" /> : <TimelineWorkingDot />}
            {task}
          </li>
        ))}
      </ol>
    ),
  });
  useRegisterComposerStripItem({
    id: "waiting",
    category: "wait",
    priority: 2,
    drawerGroup: "waits",
    badgeCount: 2,
    renderStrip: () => "2 checks pending",
    renderDrawerSection: () => (
      <div className="space-y-2">
        <p>Waiting for the desktop screenshot</p>
        <p>Waiting for the mobile screenshot</p>
      </div>
    ),
  });

  return null;
}

export function SampleRecovery() {
  const [failed, setFailed] = useState(true);
  const heading = "Preview failed to start";
  useRegisterComposerError(
    failed
      ? {
          id: "preview",
          priority: 1,
          tone: "error",
          heading,
          renderPrimary: () => (
            <div role="alert" className="flex items-center gap-2 text-xs">
              <Icon
                name="AlertCircle"
                className="size-4 shrink-0 text-destructive-text"
              />
              <span className="flex-1">{heading}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setFailed(false)}
              >
                Retry
              </Button>
            </div>
          ),
          renderCompactRow: () => heading,
        }
      : null,
  );

  return null;
}

function makeQueue(long: boolean) {
  return (long ? longQueue : followUps).map((text, index) =>
    makeThreadQueuedMessage({
      id: "qmsg_scene_" + index,
      threadId: "thr_scene",
      content: [{ type: "text", text, mentions: [] }],
      ...(long && index === 1
        ? {
            waitingOn: { kind: "time" as const },
            sendAt: Date.now() + 3_600_000,
          }
        : { waitingOn: { kind: "thread-busy" as const } }),
      groupWithNext: long && index === 0,
    }),
  );
}

function groupThrough(messages: ThreadQueuedMessage[], id: string) {
  const end = messages.findIndex((message) => message.id === id);

  return messages.map((message, index) => ({
    ...message,
    groupWithNext: index < end,
  }));
}

export function SampleQueue({
  compact,
  long,
  onSend,
}: {
  compact: boolean;
  long: boolean;
  onSend: (text: string) => void;
}) {
  const listId = useId();
  const [queue, setQueue] = useState(() => makeQueue(long));
  const [expanded, setExpanded] = useState(long);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);

  function textOf(item: ThreadQueuedMessage) {
    const first = item.content[0];

    return first?.type === "text" ? first.text : "";
  }

  function remove(ids: string[]) {
    setQueue((current) => {
      const remaining = current.filter((item) => !ids.includes(item.id));

      const group = collectLeadQueuedMessageGroupIds(current).filter(
        (id) => !ids.includes(id),
      );

      return groupThrough(remaining, group.at(-1) ?? "");
    });
  }

  function setGroupEnd(id: string) {
    setQueue((current) => groupThrough(current, id));
  }

  const list = (
    <QueuedMessagesList
      attachedToComposer
      queuedMessages={queue}
      sendAction="send-now"
      sendDisabled={false}
      actionDisabled={false}
      processingMessageId={null}
      processingAction={null}
      onSend={(id) => {
        const ids =
          id === queue[0]?.id ? collectLeadQueuedMessageGroupIds(queue) : [id];

        onSend(
          queue
            .filter((item) => ids.includes(item.id))
            .map(textOf)
            .join("\n\n"),
        );
        remove(ids);
      }}
      onReorder={(request) =>
        setQueue((current) => {
          const next = applyQueuedMessageReorder({
            queuedMessages: current,
            request,
          });

          return request.groupBoundaryQueuedMessageId !== undefined
            ? groupThrough(next, request.groupBoundaryQueuedMessageId)
            : preserveLeadQueuedMessageGroupAfterReorder({
                queuedMessages: next,
                originalLeadGroupIds: collectLeadQueuedMessageGroupIds(current),
              });
        })
      }
      onSetGroupBoundary={({ groupBoundaryQueuedMessageId }) =>
        setGroupEnd(groupBoundaryQueuedMessageId)
      }
      onEdit={({ queuedMessageId, queuedMessageIndex }) => {
        const item = queue[queuedMessageIndex];

        if (item) setEdit({ id: queuedMessageId, text: textOf(item) });
      }}
      inlineEditor={
        edit
          ? {
              queuedMessageId: edit.id,
              queuedMessageIndex: queue.findIndex(
                (item) => item.id === edit.id,
              ),
              onDismiss: () => setEdit(null),
              content: (
                <div className="space-y-1 px-3 py-2">
                  <textarea
                    aria-label="Queued message"
                    autoFocus
                    className="block h-16 w-full resize-none overflow-y-auto text-sm"
                    value={edit.text}
                    onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                  />
                  <div className="flex justify-end gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEdit(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      disabled={!edit.text.trim()}
                      onClick={() => {
                        setQueue((current) =>
                          current.map((item) =>
                            item.id === edit.id
                              ? {
                                  ...item,
                                  content: [
                                    {
                                      type: "text",
                                      text: edit.text.trim(),
                                      mentions: [],
                                    },
                                  ],
                                }
                              : item,
                          ),
                        );
                        setEdit(null);
                      }}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              ),
            }
          : undefined
      }
      onDelete={(id) => remove([id])}
      expanded={expanded}
      onExpandedChange={setExpanded}
    />
  );

  if (!compact || queue.length === 0) return list;

  const canToggle = !edit && queue.length > 1;
  const grouped = collectLeadQueuedMessageGroupIds(queue).length;

  const mode = edit
    ? "editing"
    : !canToggle
      ? "single"
      : expanded
        ? "open"
        : "closed";

  return (
    <div
      data-composer-queue=""
      data-preview-queue={mode}
      data-grouped={grouped > 1 && mode === "open" ? "" : undefined}
    >
      {canToggle && (
        <div
          data-preview-queue-tools=""
          className="flex items-center justify-between"
        >
          <Button
            data-preview-queue-toggle=""
            variant="ghost"
            size="sm"
            aria-label={
              (expanded ? "Collapse " : "Show all ") +
              queue.length +
              " queued messages"
            }
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded(!expanded)}
          >
            {queue.length} queued
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              className="size-3.5"
              aria-hidden
            />
          </Button>
          {expanded && (
            <div
              role="group"
              aria-label="Messages to send together"
              className="flex items-center gap-1 pr-1 text-xs text-muted-foreground"
            >
              <span>Next send</span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Remove last message from next send"
                disabled={grouped <= 1}
                onClick={() => setGroupEnd(queue[grouped - 2]!.id)}
              >
                <Icon name="Minus" className="size-3.5" aria-hidden />
              </Button>
              <output
                className="min-w-4 text-center font-medium text-foreground tabular-nums"
                aria-label="Messages in next send"
              >
                {grouped}
              </output>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Include one more message in next send"
                disabled={grouped === queue.length}
                onClick={() => setGroupEnd(queue[grouped]!.id)}
              >
                <Icon name="Plus" className="size-3.5" aria-hidden />
              </Button>
            </div>
          )}
        </div>
      )}
      <div id={listId} data-preview-queue-list="">
        {list}
      </div>
    </div>
  );
}

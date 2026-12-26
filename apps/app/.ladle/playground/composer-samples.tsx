import { useId, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { QueuedMessagesCountPill } from "@/components/promptbox/banner/QueuedMessagesCountPill";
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
        <StatusDot tone="active" />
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
            <StatusDot tone={index < 2 ? "success" : "active"} />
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

const messages = [
  "Check the search field with a screen reader",
  "Try a station with a long name",
  "Test Escape with the sidebar open",
];

export function SampleQueue() {
  const [queue, setQueue] = useState(messages);
  const [expanded, setExpanded] = useState(false);
  const id = useId();

  if (!queue.length) return null;

  return (
    <section
      data-composer-queue-section=""
      aria-label="Queued messages"
      className="text-xs"
    >
      <ul id={id} className="divide-y divide-border-hairline">
        {(expanded ? queue : queue.slice(0, 1)).map((message, index) => (
          <li
            key={message}
            className="flex min-h-8 items-center gap-2 pr-1.5 pl-3 max-md:min-h-10"
          >
            <Icon
              name="ListEnd"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span
              className={
                expanded
                  ? "min-w-0 flex-1 py-2 wrap-anywhere"
                  : "min-w-0 flex-1 truncate"
              }
              title={message}
            >
              {message}
            </span>
            {index === 0 && queue.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={expanded}
                aria-controls={id}
                aria-label={expanded ? "Collapse queue" : "Expand queue"}
                onClick={() => setExpanded(!expanded)}
              >
                <span data-preview-count="">{queue.length} queued</span>
                <QueuedMessagesCountPill
                  count={queue.length - 1}
                  prefix="+"
                  arrivals={0}
                />
                <Icon name={expanded ? "ChevronUp" : "ChevronDown"} />
              </Button>
            )}
            <Button
              size="icon-xs"
              className="max-md:size-9"
              variant="ghost"
              aria-label={"Remove from queue: " + message}
              onClick={() => setQueue(queue.filter((item) => item !== message))}
            >
              <Icon name="X" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

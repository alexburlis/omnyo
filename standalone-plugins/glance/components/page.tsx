import {
  ReadingList,
  isReadingPosition,
  useListPreference,
  type ReadingPosition,
} from "@omnyo/shared-ui/resource-list";
import { z } from "zod";
import {
  experimental_Icon as Icon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_usePluginId,
  experimental_useViewStateSlot,
  experimental_useSidebarThreads,
  experimental_useAppNavigate,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { useIndex } from "./data";
import { archiveReadiness, useReadinessMap } from "./readiness";
import {
  nextLines,
  phaseLabels,
  readyLabel,
  statusLabels,
  statusTones,
  SummaryRows,
} from "./shared";
import { useInboxStates } from "./inbox-views";
import { cardPresentation, type PresentationStatus } from "./presentation";
import { ProjectImagePreview } from "./project-image";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";

const groups: PresentationStatus[] = [
  "needs-you",
  "blocked",
  "failed",
  "working",
  "waiting",
  "open",
  "unassessed",
  "idle",
  "unknown",
  "finished",
  "done",
];

const groupDescriptions: Partial<Record<PresentationStatus, string>> = {
  "needs-you": "Waiting for your answer or approval",
  blocked: "Stuck until something outside the chat changes",
  failed: "Stopped with an error",
  working: "An agent is working on these now",
  waiting: "Paused on a wait, a queue or another machine",
  done: "Reported complete or ready to archive",
};

const collapsedSchema = z.array(z.string());

function useCollapsedGroups() {
  const pluginId = experimental_usePluginId();
  const key = `omnyo:${pluginId}:page-collapsed`;

  const [collapsed, setCollapsed] = useListPreference<string[]>(
    experimental_useViewStateSlot<string[]>(
      "overview-collapsed",
      (value): value is string[] => collapsedSchema.safeParse(value).success,
    ),
    () => {
      try {
        const parsed = collapsedSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? "[]"));

        return parsed.success ? parsed.data : [];
      } catch {
        return [];
      }
    },
  );

  const toggle = (status: string, open: boolean) => {
    const next = new Set(collapsed);

    if (open) next.delete(status);
    else next.add(status);
    setCollapsed([...next]);
    localStorage.setItem(key, JSON.stringify([...next]));
  };

  return { collapsed, toggle };
}

function relativeTime(timestamp: number) {
  const minutes = Math.floor(Math.max(0, Date.now() - timestamp) / 60000);

  if (minutes === 0) return "Just now";

  if (minutes < 60) return `${minutes}m ago`;

  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;

  return `${Math.floor(minutes / 1440)}d ago`;
}

export function GlancePage() {
  const { cards, error, refresh } = useIndex();
  const sidebar = experimental_useSidebarThreads();
  const serverViews = useInboxStates();
  const navigate = experimental_useAppNavigate();

  const position = experimental_useViewStateSlot<ReadingPosition>(
    "overview-position",
    isReadingPosition,
  );

  const [zoom, setZoom] = useListPreference<"lines" | "cards">(
    experimental_useViewStateSlot<"lines" | "cards">(
      "overview-zoom",
      (value): value is "lines" | "cards" => value === "lines" || value === "cards",
    ),
    "lines",
  );

  const { collapsed, toggle } = useCollapsedGroups();
  const threads = new Map<string, PluginSidebarThread>();

  for (const thread of sidebar.threads) {
    if (!thread.isArchived && !thread.isHidden) threads.set(thread.id, thread);
  }

  const activeCards = cards?.filter((card) => threads.has(card.threadId)) ?? [];

  const hasCard = new Set(activeCards.map((card) => card.threadId));
  const readinessOf = useReadinessMap(threads);

  const withoutCard = Array.from(threads.keys()).filter(
    (threadId) => !hasCard.has(threadId),
  ).length;

  return (
    <ReadingList
      name="glance"
      position={position}
      pending={cards === null || sidebar.status === "loading"}
      className="h-full min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto max-w-4xl space-y-5 px-4 py-5">
        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-lead font-semibold">Glance</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Where every open chat stands, grouped by what it needs.
            </p>
          </div>
          <div
            role="group"
            aria-label="Zoom"
            className="flex shrink-0 gap-0.5 rounded-lg bg-surface-recessed p-0.5"
          >
            {(["lines", "cards"] as const).map((level) => (
              <button
                key={level}
                type="button"
                aria-pressed={zoom === level}
                onClick={() => setZoom(level)}
                className={cn(
                  "h-7 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors duration-(--motion-duration-fast)",
                  FOCUS_RING_CLASS,
                  zoom === level
                    ? "bg-surface-raised-solid text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {level === "lines" ? "Lines" : "Cards"}
              </button>
            ))}
          </div>
        </div>
        {error !== null || sidebar.status === "error" ? (
          <Notice
            tone="error"
            role="alert"
            actions={
              error === null ? null : (
                <Button variant="soft" size="xs" onClick={refresh}>
                  Retry
                </Button>
              )
            }
          >
            {error ?? "Chat details are unavailable. Reload the page to retry."}
          </Notice>
        ) : cards === null || sidebar.status === "loading" ? (
          <p className="text-sm text-muted-foreground" role="status">
            Loading chat cards…
          </p>
        ) : (
          <>
            {activeCards.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-10 text-center">
                <Icon name="Target" className="size-5 text-subtle-foreground" aria-hidden="true" />
                <p className="text-sm font-medium">No chat cards yet</p>
                <p className="max-w-sm text-sm text-muted-foreground">
                  A card appears here once an agent reports where its chat stands.
                </p>
              </div>
            ) : null}
            {groups.map((status) => {
              const entries = activeCards
                .filter(
                  (card) =>
                    cardPresentation(
                      card,
                      threads.get(card.threadId),
                      undefined,
                      serverViews.get(card.threadId) ?? null,
                    ).status === status,
                )
                .toSorted((a, b) => b.updatedAt - a.updatedAt);

              if (entries.length === 0) return null;

              return (
                <CollapsibleSection
                  key={status}
                  title={statusLabels[status]}
                  count={entries.length}
                  countLabel={`${entries.length} ${entries.length === 1 ? "chat" : "chats"}`}
                  description={groupDescriptions[status]}
                  leading={<StatusDot tone={statusTones[status]} />}
                  open={!collapsed.includes(status)}
                  onOpenChange={(open) => toggle(status, open)}
                >
                  <ul data-reading-group={status} className="space-y-2 pt-1.5 pb-0.5">
                    {entries.map((card) => {
                      const thread = threads.get(card.threadId);

                      if (thread === undefined) return null;

                      const view = serverViews.get(card.threadId) ?? null;
                      const presentation = cardPresentation(card, thread, undefined, view);

                      const readiness = archiveReadiness(
                        readinessOf(card.threadId),
                        thread.experimental_work,
                        view,
                      );

                      const ready = readiness === "ready";

                      return (
                        <li key={card.threadId} data-reading-row={card.threadId}>
                          <ThreadActionsContextMenu
                            thread={{
                              ...thread,
                              shelvedAt: thread.experimental_shelvedAt,
                              environment: thread.environment?.id
                                ? { id: thread.environment.id, path: thread.environment.path }
                                : null,
                            }}
                          >
                            <a
                              href={thread.href}
                              data-glance-thread={card.threadId}
                              className={cn(
                                "block min-w-0 rounded-lg border border-border bg-card px-3 py-2.5 transition-colors duration-(--motion-duration-fast) hover:border-input hover:bg-state-hover",
                                FOCUS_RING_CLASS,
                              )}
                              onClick={(event) => {
                                if (
                                  event.button !== 0 ||
                                  event.metaKey ||
                                  event.ctrlKey ||
                                  event.shiftKey ||
                                  event.altKey
                                )
                                  return;
                                event.preventDefault();
                                navigate.toThread(card.threadId);
                              }}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                                  {presentation.status === "done" && card.sidebarSummary !== null
                                    ? card.sidebarSummary
                                    : presentation.headline}
                                </span>
                                {ready ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                                    <Icon name="Archive" className="size-3" aria-hidden="true" />
                                    {readyLabel}
                                  </span>
                                ) : presentation.status === "working" &&
                                  card.status === "working" &&
                                  !card.stale &&
                                  card.phase !== "done" ? (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {phaseLabels[card.phase]}
                                  </span>
                                ) : null}
                                {card.unseen ? (
                                  <span
                                    role="img"
                                    className="size-2 shrink-0 rounded-full bg-timeline-accent"
                                    aria-label="Changed since you last looked"
                                    title="Changed since you last looked"
                                  />
                                ) : null}
                              </div>
                              <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                                <span className="min-w-0 flex-1 truncate">
                                  {thread.displayTitle}
                                </span>
                                {card.stale ? (
                                  <span className="text-warning-text">Chat moved on</span>
                                ) : null}
                                <time dateTime={new Date(card.updatedAt).toISOString()}>
                                  {relativeTime(card.updatedAt)}
                                </time>
                              </div>
                              {zoom === "lines" ? null : (
                                <div className="mt-2.5 border-t border-border pt-2.5">
                                  <SummaryRows
                                    goal={card.goal}
                                    goalThreadId={null}
                                    headline={presentation.headline}
                                    next={nextLines(presentation, readiness)}
                                  />
                                  {presentation.lastReported === null ? null : (
                                    <section
                                      aria-label="Last reported"
                                      className="mt-2 text-xs text-muted-foreground"
                                    >
                                      <h3>Last reported</h3>
                                      <p>{presentation.lastReported.headline}</p>
                                      {presentation.lastReported.next === null ? null : (
                                        <p>{presentation.lastReported.next}</p>
                                      )}
                                    </section>
                                  )}
                                </div>
                              )}
                            </a>
                          </ThreadActionsContextMenu>
                          {zoom === "cards" && card.visuals.length > 0 ? (
                            <div
                              className="grid gap-3 border-x border-b border-border px-3 py-2 sm:grid-cols-2"
                              aria-label="Visual deliverables"
                            >
                              {card.visuals.map((visual) => (
                                <ProjectImagePreview
                                  key={`${visual.preview.projectId}:${visual.preview.path}`}
                                  image={visual.preview}
                                  title={visual.title}
                                />
                              ))}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </CollapsibleSection>
              );
            })}
            <p className="text-center text-xs text-muted-foreground">
              {withoutCard} active {withoutCard === 1 ? "chat" : "chats"} without a card
            </p>
          </>
        )}
      </div>
    </ReadingList>
  );
}

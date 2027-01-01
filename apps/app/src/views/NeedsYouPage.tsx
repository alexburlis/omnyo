import { useMinimalist } from "@/lib/interface-detail";
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import { ReadingList, useListPreference } from "@omnyo/shared-ui/resource-list";
import { useViewStateSlot } from "@/lib/view-state/use-view-state-slot";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { formatErrorWithCode } from "@omnyo/domain";
import { formatErrorForDisplay } from "@/lib/http-error";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { AppPageHeader } from "@/components/layout/AppPageHeader";
import { useNeedsYou } from "@/components/notifications/NeedsYouHost";
import { NotificationHistory } from "@/components/notifications/NotificationCenter";
import { usePaneContentSplitDrag } from "@/components/sidebar/usePaneContentSplitDrag";
import { appToast } from "@/components/ui/app-toast";
import { formatRelativeTime } from "@/lib/relative-time";
import { useContinueAllThreads } from "@/hooks/queries/thread-continuation-queries";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import {
  NEEDS_YOU_SECTIONS,
  NEEDS_YOU_SPACE_FILTERS,
  type NeedsYouRow,
  type NeedsYouSpaceFilter,
} from "@/lib/needs-you-model";

function notificationFocus(state: unknown): string | null {
  if (
    typeof state !== "object" ||
    state === null ||
    !("notificationId" in state)
  )
    return null;

  return typeof state.notificationId === "string" ? state.notificationId : null;
}

function NeedsYouItemRow({
  row,
  expanded,
  toggle,
}: {
  row: NeedsYouRow;
  expanded: boolean;
  toggle: () => void;
}) {
  const minimalist = useMinimalist();
  const { archive, pending } = useNeedsYou();
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const rowBusy = pending.has(row.key) || runningAction !== null;

  const runRowAction = (label: string, run: () => unknown) => {
    if (runningAction !== null) return;
    setRunningAction(label);
    void Promise.resolve()
      .then(run)
      .catch((error: unknown) => {
        appToast.error("Could not complete the action", {
          description: formatErrorForDisplay(error),
        });
      })
      .finally(() => {
        setRunningAction((current) => (current === label ? null : current));
      });
  };

  const threadProjectId = row.space === "agents" ? row.projectId : null;

  const split = usePaneContentSplitDrag({
    content: {
      kind: "thread",
      projectId: threadProjectId ?? "",
      threadId: row.id,
    },
    enabled: threadProjectId !== null && threadProjectId !== undefined,
    label: row.title,
    fromContent: true,
  });

  const handleRowPointerDown = (event: PointerEvent<HTMLLIElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("button, a, input, summary")
    ) {
      return;
    }

    split.onPointerDown?.(event);
  };

  const handleRowKey = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.key === "Enter" && event.target === event.currentTarget) {
      event.preventDefault();
      row.open();
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
      >
        <li
          tabIndex={0}
          data-needs-you-item={row.id}
          data-reading-row={row.key}
          className="flex min-w-0 flex-wrap items-start gap-2 px-3 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          onKeyDown={handleRowKey}
          onPointerDown={handleRowPointerDown}
        >
          <Icon
            name={row.kind === "failed" ? "CircleAlert" : "Circle"}
            className={
              row.kind === "failed"
                ? "mt-0.5 size-4 shrink-0 text-destructive-text"
                : "mt-1 size-2 shrink-0 fill-warning stroke-none"
            }
            aria-hidden="true"
          />
          <div className="min-w-0 flex-[1_1_12rem]">
            <h3 className="text-sm font-medium break-words">{row.title}</h3>
            {row.description || (row.code && (!minimalist || expanded)) ? (
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                {row.description ? (
                  <p className="text-xs break-words text-muted-foreground">
                    {row.description}
                  </p>
                ) : null}
                {row.code && (!minimalist || expanded) ? (
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-tight text-subtle-foreground">
                    {row.code}
                  </code>
                ) : null}
              </div>
            ) : null}
            {(!minimalist || expanded) &&
            row.details &&
            row.details.length > 0 ? (
              <ul className="mt-1 space-y-0.5 text-xs text-subtle-foreground">
                {row.details.map((detail, index) => (
                  <li
                    className="whitespace-pre-wrap wrap-anywhere"
                    key={`${index}/${detail}`}
                  >
                    {detail}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="ms-auto flex flex-wrap justify-end gap-1">
            {row.actions
              ?.slice(0, minimalist ? (expanded ? row.actions.length : 1) : 2)
              .map((action) => (
                <Button
                  key={action.label}
                  variant="ghost"
                  size="sm"
                  type="button"
                  disabled={rowBusy}
                  aria-busy={runningAction === action.label}
                  onClick={() => runRowAction(action.label, action.run)}
                >
                  {runningAction === action.label ? (
                    <Icon
                      name="Spinner"
                      aria-hidden
                      className="size-3.5 animate-spin"
                    />
                  ) : action.label === "Retry" ? (
                    <Icon name="RotateCcw" aria-hidden className="size-3.5" />
                  ) : null}
                  {action.label}
                </Button>
              ))}
            {!minimalist || expanded || !row.actions?.length ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={row.open}
              >
                Open
              </Button>
            ) : null}
            {!minimalist || expanded ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={rowBusy}
                onClick={() => archive(row)}
              >
                Archive
              </Button>
            ) : null}
            {minimalist ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={expanded}
                onClick={toggle}
              >
                Details{" "}
                <Icon
                  name={expanded ? "ChevronUp" : "ChevronDown"}
                  aria-hidden
                  className="size-3"
                />
              </Button>
            ) : null}
          </div>
        </li>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={truncateMenuLabel(row.title)}>
        <ContextMenuItem onSelect={row.open}>
          <Icon name="ArrowUpRight" aria-hidden />
          Open
        </ContextMenuItem>
        {row.actions?.map((action) => (
          <ContextMenuItem
            key={action.label}
            disabled={rowBusy}
            onSelect={() => runRowAction(action.label, action.run)}
          >
            <Icon name="Play" aria-hidden />
            {action.label}
          </ContextMenuItem>
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => {
            const detailLine = row.description
              ? formatErrorWithCode(row.description, row.code)
              : row.code
                ? `[${row.code}]`
                : null;

            void copyToClipboardWithToast(
              detailLine ? `${row.title}\n${detailLine}` : row.title,
              { successMessage: "Copied item" },
            );
          }}
        >
          <Icon name="Copy" aria-hidden />
          Copy details
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={rowBusy} onSelect={() => archive(row)}>
          <Icon name="Archive" aria-hidden />
          Archive
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export default function NeedsYouPage() {
  const {
    rows,
    counts,
    enabled,
    loading,
    unavailable,
    refresh,
    generatedAt,
    startTriage,
    triageCount,
  } = useNeedsYou();

  usePageBackgroundRefresh("needs-you", loading);

  const continueAll = useContinueAllThreads();

  const [filter, setFilter] = useListPreference<NeedsYouSpaceFilter>(
    useViewStateSlot(
      "needs-you-filter",
      (value): value is NeedsYouSpaceFilter =>
        NEEDS_YOU_SPACE_FILTERS.some((option) => option.id === value),
    ),
    "all",
  );

  const [expanded, setExpanded] = useListPreference<string[]>(
    useViewStateSlot(
      "needs-you-expanded",
      (value): value is string[] =>
        Array.isArray(value) && value.every((key) => typeof key === "string"),
    ),
    [],
  );

  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const minimalist = useMinimalist();
  const recent = params.get("tab") === "recent";

  if (!enabled) return <Navigate to="/" replace />;

  const visible =
    filter === "all" ? rows : rows.filter((row) => row.space === filter);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-needs-you-page=""
      data-testid="needs-you-page"
    >
      <AppPageHeader
        center={<h1 className="truncate text-sm font-semibold">Needs you</h1>}
        actions={
          <div
            className="flex shrink-0 items-center gap-1"
            aria-label="Needs you views"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={!recent}
              onClick={() => setParams({})}
            >
              Items
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={recent}
              onClick={() => setParams({ tab: "recent" })}
            >
              Recent
            </Button>
          </div>
        }
      />
      <ReadingList
        name={recent ? "recent" : "needs-you"}
        pending={loading}
        position={notificationFocus(location.state) ? null : undefined}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-[836px] space-y-4 px-4 py-3 max-md:px-3">
          {recent ? (
            <NotificationHistory
              focusedId={notificationFocus(location.state)}
            />
          ) : (
            <>
              {!minimalist || rows.length > 0 || filter !== "all" ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label="Filter by space"
                    className="flex flex-wrap gap-1"
                  >
                    {NEEDS_YOU_SPACE_FILTERS.map(({ id, label }) => (
                      <Button
                        key={id}
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-pressed={filter === id}
                        aria-label={`${label}, ${id === "all" ? counts.total : counts.bySpace[id]}`}
                        onClick={() => setFilter(id)}
                      >
                        {label}
                        <span className="text-xs tabular-nums text-subtle-foreground">
                          {id === "all" ? counts.total : counts.bySpace[id]}
                        </span>
                      </Button>
                    ))}
                  </div>
                  {minimalist || generatedAt === null ? null : (
                    <span className="text-xs text-subtle-foreground">
                      Updated{" "}
                      {formatRelativeTime({
                        timestamp: generatedAt,
                        now: Date.now(),
                      })}
                    </span>
                  )}
                </div>
              ) : null}
              {unavailable ? (
                <Notice
                  tone="warning"
                  role="status"
                  heading="Inbox unavailable"
                  actions={
                    <Button
                      type="button"
                      variant="soft"
                      size="xs"
                      onClick={refresh}
                    >
                      Retry
                    </Button>
                  }
                />
              ) : null}
              {visible.length === 0 && !unavailable ? (
                loading ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    Loading inbox…
                  </p>
                ) : filter !== "all" && rows.length > 0 ? (
                  <EmptyStateBlock
                    icon="Bell"
                    title={`No ${NEEDS_YOU_SPACE_FILTERS.find((entry) => entry.id === filter)?.label ?? filter} items need you`}
                    actions={
                      <Button
                        type="button"
                        variant="soft"
                        size="sm"
                        onClick={() => setFilter("all")}
                      >
                        Show all
                      </Button>
                    }
                  />
                ) : (
                  <EmptyStateBlock icon="Bell" title="You’re caught up" />
                )
              ) : null}
              {NEEDS_YOU_SECTIONS.map(({ id, label }) => {
                const items = visible
                  .filter((row) => row.kind === id)
                  .sort(
                    (a, b) =>
                      (b.since ?? 0) - (a.since ?? 0) ||
                      a.key.localeCompare(b.key),
                  );

                if (items.length === 0) return null;

                return (
                  <section key={id} data-reading-group={id} aria-label={label}>
                    <div className="flex items-center justify-between gap-2 pb-1">
                      <h2 className="text-xs font-medium text-subtle-foreground">
                        {label}
                      </h2>
                      {id === "waiting" && startTriage !== null ? (
                        <Button
                          type="button"
                          variant="soft"
                          size="xs"
                          onClick={startTriage}
                        >
                          Start triage
                          {triageCount > 1 ? ` (${triageCount})` : ""}
                        </Button>
                      ) : id === "failed" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={continueAll.isPending}
                          aria-busy={continueAll.isPending}
                          onClick={() =>
                            continueAll.mutate(undefined, {
                              onSuccess: () => {
                                appToast.success("Retried failed chats");
                              },
                              onError: (error: unknown) => {
                                appToast.error(
                                  "Could not retry all failed chats",
                                  {
                                    description: formatErrorForDisplay(error),
                                  },
                                );
                              },
                            })
                          }
                        >
                          {continueAll.isPending ? "Retrying…" : "Retry all"}
                        </Button>
                      ) : null}
                    </div>
                    <ul className="divide-y divide-border-hairline overflow-hidden rounded-2xl border border-border-hairline">
                      {items.map((row) => (
                        <NeedsYouItemRow
                          key={row.key}
                          row={row}
                          expanded={expanded.includes(row.key)}
                          toggle={() =>
                            setExpanded((keys) =>
                              keys.includes(row.key)
                                ? keys.filter((key) => key !== row.key)
                                : [...keys, row.key],
                            )
                          }
                        />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </>
          )}
        </div>
      </ReadingList>
    </div>
  );
}

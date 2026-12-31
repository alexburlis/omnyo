import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import { Button } from "@omnyo/shared-ui/button";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import {
  experimental_Icon as Icon,
  type ExperimentalThreadCompanionProps,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import {
  ArchiveButton,
  CardAlert,
  CloseCardButton,
  GlanceCard,
  GlanceView,
  LastLoaded,
  NotReadyButton,
} from "./card";
import { useChatCard, useMarkSeen, type ChatCard } from "./chat-card";
import { describeStatus, resolveGlanceDisplay } from "./glance-model";
import { LoopBadge, LoopSection, useChatLoop, type LoopSource } from "./loop";
import { repeatsOverview, type ArchiveOverview } from "./overview";
import type { PresentationStatus } from "./presentation";
import { readyLabel, StaleStatus, statusLabels, statusTones } from "./shared";

export const companionIcon = "glance/card";

export function CompanionIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="6.5" cy="7.5" r="2.5" />
      <circle cx="6.5" cy="16.5" r="2.5" />
      <path d="M12 7.5h8.5M12 16.5h8.5" />
    </svg>
  );
}

type VisibleCard = Exclude<ChatCard, { kind: "hidden" }>;

export function ArchiveRow({
  thread,
  overview: { summary, reason },
}: {
  thread: PluginSidebarThread;
  overview: ArchiveOverview;
}) {
  return (
    <div
      role="group"
      aria-label={readyLabel}
      data-glance-archive-row=""
      className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5 leading-snug [overflow-wrap:anywhere]">
        <p data-glance-archive-label="" className="font-medium">
          {readyLabel}
        </p>
        {summary ? (
          <p className="line-clamp-2 font-medium" title={summary}>
            {summary}
          </p>
        ) : null}
        {reason ? (
          <p className="line-clamp-2 text-muted-foreground" title={reason}>
            {reason}
          </p>
        ) : null}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
        <NotReadyButton thread={thread} quiet />
        <ArchiveButton thread={thread} quiet />
      </div>
    </div>
  );
}

interface CompanionSurfaceProps {
  threadId: string;
  variant: "aside" | "popover";
  onClose?: () => void;
  card: VisibleCard;
  seenError: boolean;
  loop: LoopSource;
  current: boolean;
  loading: boolean;
  error: string | null;
  diff: ReturnType<typeof useChatCard>["source"]["diff"];
  refresh: () => void;
}

function CompanionSurface({
  threadId,
  variant,
  onClose,
  card,
  seenError,
  loop,
  current,
  loading,
  error,
  diff,
  refresh,
}: CompanionSurfaceProps) {
  if (card.kind === "failed") {
    return (
      <div className="p-3.5">
        {onClose && <CloseCardButton onClose={onClose} />}
        <CardAlert error={card.error} seenError={false} refresh={refresh} className="" />
        <LoopSection source={loop} />
      </div>
    );
  }

  const view = card.kind === "card" ? card.view : null;
  const presentation = card.presentation;
  const work = card.work;
  const readiness = card.kind === "card" ? card.readiness : card.ready ? "ready" : "absent";

  const display = resolveGlanceDisplay(card);

  return (
    <>
      <LastLoaded current={current} loading={loading} />
      <GlanceView
        threadId={threadId}
        variant={variant}
        onCollapse={onClose}
        display={display}
        overview={card.overview}
        presentation={presentation}
        goal={view?.card.goal ?? (display.headline ? card.thread?.displayTitle : null) ?? null}
        work={work}
        readiness={readiness}
        archive={null}
        showArchiveAction={false}
        card={view?.card ?? null}
        proofs={view?.proofs ?? []}
        diff={diff}
        stale={card.stale}
        error={error}
        seenError={seenError}
        refresh={refresh}
        loopIterations={loop.loop?.iterations ?? null}
        extraFooter={loop.loop ? <LoopSection source={loop} /> : null}
      />
    </>
  );
}

interface PlacementProps {
  threadId: string;
}

function AsideCard({
  threadId,
  collapsed,
  onToggle,
}: PlacementProps & { collapsed: boolean; onToggle: () => void }) {
  const { source, card } = useChatCard(threadId);
  const loop = useChatLoop(threadId);
  const seenError = useMarkSeen(threadId, source, !collapsed && card.kind === "card");

  if (card.kind === "hidden") return null;

  if (collapsed)
    return (
      <Button
        className="ml-auto flex"
        size="sm"
        variant="soft"
        aria-expanded={false}
        onClick={onToggle}
      >
        <Icon name="ChevronDown" className="size-3.5" aria-hidden />
        Chat card
      </Button>
    );

  return (
    <section
      aria-label="Chat card"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onToggle();
      }}
      data-glance-companion="aside"
      className="omnyo-glass-panel flex max-h-[calc(min(100dvh,100cqh)-9rem)] min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-border-hairline bg-(--material-raised) text-sm shadow-(--material-shadow-raised)"
    >
      <CompanionSurface
        threadId={threadId}
        variant="aside"
        onClose={onToggle}
        card={card}
        seenError={seenError}
        loop={loop}
        current={source.current}
        loading={source.loading}
        error={source.error}
        diff={source.diff}
        refresh={source.refresh}
      />
    </section>
  );
}

interface PillSummary {
  status: PresentationStatus;
  line: string;
  updating: boolean;
  stale: boolean;
}

function pillSummary(card: VisibleCard): PillSummary {
  if (card.kind === "failed") {
    return {
      status: "failed",
      line: "Glance card unavailable",
      updating: false,
      stale: false,
    };
  }

  return {
    status: card.presentation.status,
    line: resolveGlanceDisplay(card).line,
    updating: card.updating,
    stale: card.stale,
  };
}

function ToolbarCard({ threadId }: PlacementProps) {
  const { source, card } = useChatCard(threadId);
  const loop = useChatLoop(threadId);
  const [open, setOpen] = useState(false);
  const seenError = useMarkSeen(threadId, source, open && card.kind === "card");

  return (
    <ToolbarCardView
      threadId={threadId}
      source={source}
      card={card}
      loop={loop}
      open={open}
      setOpen={setOpen}
      seenError={seenError}
    />
  );
}

export function ToolbarCardView({
  threadId,
  source,
  card,
  loop,
  open,
  setOpen,
  seenError,
}: PlacementProps &
  ReturnType<typeof useChatCard> & {
    loop: LoopSource;
    open: boolean;
    setOpen: (open: boolean) => void;
    seenError: boolean;
  }) {
  const visible = card.kind !== "hidden";
  const pillRef = useRef<HTMLButtonElement>(null);
  const statusId = useId();

  useEffect(() => {
    if (!open) return;
    const pill = pillRef.current;

    if (!visible || !pill) {
      setOpen(false);

      return;
    }

    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry && entry.intersectionRatio === 0) setOpen(false);
    });

    observer.observe(pill);

    return () => observer.disconnect();
  }, [open, setOpen, visible]);

  if (card.kind === "hidden") return null;

  const { status, line, updating, stale } = pillSummary(card);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) void loop.refresh();
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={pillRef}
          type="button"
          aria-label="Chat card"
          aria-describedby={statusId}
          title={line}
          data-glance-companion="toolbar"
          className={`inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
            status === "needs-you"
              ? "bg-status-needs-you/16 text-foreground hover:bg-status-needs-you/24"
              : "text-muted-foreground hover:bg-state-hover aria-expanded:bg-state-active"
          }`}
        >
          {updating ? (
            <span
              aria-hidden="true"
              data-glance-update-progress=""
              className="h-0.75 w-11 shrink-0 overflow-hidden rounded-full bg-surface-recessed"
            >
              <span className="block h-full w-1/3 animate-indeterminate-progress rounded-full bg-timeline-accent" />
            </span>
          ) : statusTones[status] === "active" ? (
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              <StatusDot tone="active" spin />
            </span>
          ) : (
            <StatusDot tone={statusTones[status]} />
          )}
          {status === "idle" ? null : (
            <span aria-hidden="true" className="min-w-0 truncate">
              {statusLabels[status]}
            </span>
          )}
          <StaleStatus stale={stale} />
          {loop.loop === null ? null : <LoopBadge loop={loop.loop} now={loop.now} />}
          <span id={statusId} className="sr-only">
            {describeStatus(
              statusLabels[status],
              line,
              loop.loop === null ? undefined : "Loop running.",
            )}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Chat card"
        data-glance-companion="popover"
        sideOffset={FLOATING_PLACEMENT.gap.detached}
        collisionPadding={FLOATING_PLACEMENT.edge.inset}
        hideWhenDetached
        updatePositionStrategy="always"
        mobileTitle="Chat card"
        className="flex max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) flex-col overflow-y-auto p-0 text-sm text-foreground"
      >
        <CompanionSurface
          threadId={threadId}
          variant="popover"
          onClose={() => {
            setOpen(false);
            pillRef.current?.focus({ preventScroll: true });
          }}
          card={card}
          seenError={seenError}
          loop={loop}
          current={source.current}
          loading={source.loading}
          error={source.error}
          diff={source.diff}
          refresh={source.refresh}
        />
      </PopoverContent>
    </Popover>
  );
}

function InlineCard({
  threadId,
  Panel,
}: {
  threadId: string;
  Panel: NonNullable<ExperimentalThreadCompanionProps["experimental_panel"]>;
}) {
  const { card, source } = useChatCard(threadId);
  const loop = useChatLoop(threadId);

  if (card.kind === "hidden") return null;

  let panelStatus: ReactNode = null;
  let panelSummary: ReactNode = null;

  if (card.kind === "failed") {
    panelStatus = <StatusDot tone="error" />;
    panelSummary = <span className="text-destructive-text">Card unavailable</span>;
  } else {
    const readyToArchive = card.kind === "card" ? card.archive !== null : card.ready;
    const display = resolveGlanceDisplay(card, readyToArchive);
    const presentationStatus = card.presentation.status;
    const changed = card.kind === "card" && card.changed;

    const dotTone = card.updating ? "active" : statusTones[presentationStatus];
    const showStatusDot = presentationStatus !== "working";

    panelStatus = (
      <>
        {showStatusDot ? (
          dotTone === "active" ? (
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              <StatusDot tone="active" spin />
            </span>
          ) : (
            <StatusDot tone={dotTone} />
          )
        ) : null}
        {changed ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-timeline-accent" />
        ) : null}
        {loop.loop !== null ? <LoopBadge loop={loop.loop} now={loop.now} /> : null}
      </>
    );

    const detail =
      display.line && display.line !== display.statusWord && display.line !== display.heading
        ? display.line
        : null;

    panelSummary = (
      <span
        data-glance-open-preview={presentationStatus === "open" ? "" : undefined}
        className="flex min-w-0 items-center gap-1.5"
      >
        <span
          data-glance-ready={display.kind === "ready-to-archive" ? "" : undefined}
          className="shrink-0 font-medium text-foreground"
        >
          {display.statusWord}
        </span>
        {detail ? (
          <span
            data-glance-archive-shared={repeatsOverview(card.overview, detail) ? "" : undefined}
            data-glance-archive-preview={
              display.kind === "ready-to-archive" && detail === display.headline ? "" : undefined
            }
            className="min-w-0 truncate text-muted-foreground"
          >
            · {detail}
          </span>
        ) : null}
        <StaleStatus stale={card.stale} />
      </span>
    );
  }

  return (
    <Panel
      title="Glance"
      icon={<CompanionIcon className="size-3.5 shrink-0" />}
      status={panelStatus}
      summary={panelSummary}
    >
      <OpenCard threadId={threadId} card={card} source={source} loop={loop} />
    </Panel>
  );
}

function OpenCard({
  threadId,
  card,
  source,
  loop,
}: {
  threadId: string;
  card: VisibleCard;
  source: ReturnType<typeof useChatCard>["source"];
  loop: LoopSource;
}) {
  const seenError = useMarkSeen(threadId, source, card.kind === "card");

  return (
    <CompanionSurface
      variant="aside"
      threadId={threadId}
      card={card}
      loop={loop}
      seenError={seenError}
      current={source.current}
      loading={source.loading}
      error={source.error}
      diff={source.diff}
      refresh={source.refresh}
    />
  );
}

export function GlanceCompanion({
  threadId,
  placement,
  experimental_panel: Panel,
}: ExperimentalThreadCompanionProps) {
  const [collapsedThread, setCollapsedThread] = useState<string | null>(null);

  if (Panel) return <InlineCard key={threadId} threadId={threadId} Panel={Panel} />;

  if (placement === "inline") return <GlanceCard key={threadId} threadId={threadId} />;

  if (placement === "toolbar") return <ToolbarCard key={threadId} threadId={threadId} />;

  return (
    <AsideCard
      key={threadId}
      threadId={threadId}
      collapsed={collapsedThread === threadId}
      onToggle={() => setCollapsedThread(collapsedThread === threadId ? null : threadId)}
    />
  );
}

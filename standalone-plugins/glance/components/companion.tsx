import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "@omnyo/shared-ui/button";
import {
  experimental_usePluginId,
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
import { resolveGlanceDisplay } from "./glance-model";
import { LoopBadge, LoopSection, useChatLoop, type LoopSource } from "./loop";
import { archiveOverview } from "./overview";
import type { PresentationStatus } from "./presentation";
import { readyLabel, StaleStatus, statusDots, statusLabels } from "./shared";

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
  className = "mt-3",
  summary,
  reason,
}: {
  thread: PluginSidebarThread;
  className?: string;
  summary?: string;
  reason?: string;
}) {
  const overview = archiveOverview({ summary, reason });
  const hasOverview = Boolean(overview.summary || overview.reason);

  return (
    <div
      role="group"
      aria-label={readyLabel}
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-surface-recessed px-2 py-1 text-xs ${className}`}
    >
      {hasOverview ? (
        <span
          className="line-clamp-2 min-w-0 flex-[1_1_10rem] leading-snug"
          title={[overview.summary, overview.reason].filter(Boolean).join(" · ")}
        >
          {overview.summary}
          {overview.summary && overview.reason ? (
            <span className="text-muted-foreground" aria-hidden="true">
              {" · "}
            </span>
          ) : null}
          {overview.reason ? (
            <span className="text-muted-foreground">{overview.reason}</span>
          ) : null}
        </span>
      ) : (
        <span className="font-medium">{readyLabel}</span>
      )}
      <div className="ml-auto flex items-center gap-1">
        <NotReadyButton thread={thread} quiet />
        <ArchiveButton thread={thread} quiet />
      </div>
    </div>
  );
}

interface CompanionSurfaceProps {
  threadId: string;
  variant: "aside" | "popover";
  onClose: () => void;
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
        <CloseCardButton onClose={onClose} />
        <CardAlert error={card.error} seenError={false} refresh={refresh} className="" />
        <LoopSection source={loop} />
      </div>
    );
  }

  const view = card.kind === "card" ? card.view : null;
  const presentation = card.presentation;
  const work = card.work;
  const thread = card.thread;
  const readiness = card.kind === "card" ? card.readiness : card.ready ? "ready" : "absent";

  const display = resolveGlanceDisplay({
    status: presentation.status,
    phase: view?.card.phase ?? null,
    headline: presentation.headline,
    sidebarSummary: view?.card.sidebarSummary ?? null,
    goal: view?.card.goal ?? null,
    blocker: presentation.blocker,
    next: presentation.next,
    workReason: work?.primary.reason.text ?? null,
    threadTitle: thread?.displayTitle ?? null,
    readyToArchive: false,
  });

  return (
    <>
      <LastLoaded current={current} loading={loading} />
      <GlanceView
        threadId={threadId}
        variant={variant}
        onCollapse={onClose}
        display={display}
        presentation={presentation}
        goal={view?.card.goal ?? thread?.displayTitle ?? null}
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
        extraFooter={<LoopSection source={loop} />}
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
      <Button size="sm" variant="soft" aria-expanded={false} onClick={onToggle}>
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
      className="flex max-h-[calc(100dvh-9rem)] min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-border-hairline bg-(--material-raised) text-sm shadow-(--material-shadow-raised) backdrop-blur-xl"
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

interface PanelPosition {
  left: number;
  top: number;
  maxHeight: number;
}

const panelWidth = 384;

function panelPosition(pill: DOMRect): PanelPosition {
  const width = Math.min(panelWidth, window.innerWidth - 24);
  const top = pill.bottom + 8;

  return {
    left: Math.max(
      12,
      Math.min(pill.left + pill.width / 2 - width / 2, window.innerWidth - width - 12),
    ),
    top,
    maxHeight: Math.max(120, window.innerHeight - top - 12),
  };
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
    line: card.line,
    updating: card.updating,
    stale: card.stale,
  };
}

function ToolbarCard({ threadId }: PlacementProps) {
  const pluginId = experimental_usePluginId();
  const { source, card } = useChatCard(threadId);
  const loop = useChatLoop(threadId);
  const [panel, setPanel] = useState<PanelPosition | null>(null);
  const open = panel !== null;
  const seenError = useMarkSeen(threadId, source, open && card.kind === "card");
  const pillRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const statusId = useId();

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (
        target instanceof Node &&
        !pillRef.current?.contains(target) &&
        !panelRef.current?.contains(target) &&
        !(target instanceof Element && target.closest("[data-omnyo-portaled-overlay]") !== null)
      )
        setPanel(null);
    };

    const onResize = () => {
      const pill = pillRef.current?.getBoundingClientRect();
      setPanel(pill === undefined ? null : panelPosition(pill));
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);

    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  if (card.kind === "hidden") return null;

  const { status, line, updating, stale } = pillSummary(card);

  const toggle = () => {
    const pill = pillRef.current?.getBoundingClientRect();

    if (!open) void loop.refresh();
    setPanel(open || pill === undefined ? null : panelPosition(pill));
  };

  const close = () => {
    setPanel(null);
    pillRef.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open || event.defaultPrevented) return;
    event.stopPropagation();
    close();
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;

    if (
      next instanceof Node &&
      !panelRef.current?.contains(next) &&
      !pillRef.current?.contains(next) &&
      !(next instanceof Element && next.closest("[data-omnyo-portaled-overlay]"))
    )
      setPanel(null);
  };

  return (
    <>
      <button
        ref={pillRef}
        type="button"
        aria-label="Chat card"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-describedby={statusId}
        title={line}
        data-glance-companion="toolbar"
        className={`inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
          status === "needs-you"
            ? "bg-warning/10 text-foreground hover:bg-warning/15"
            : "text-muted-foreground hover:bg-state-hover aria-expanded:bg-state-active"
        }`}
        onClick={toggle}
        onKeyDown={onKeyDown}
      >
        {updating ? (
          <span
            aria-hidden="true"
            data-glance-update-progress=""
            className="h-0.75 w-11 shrink-0 overflow-hidden rounded-full bg-surface-recessed"
          >
            <span className="block h-full w-1/3 animate-indeterminate-progress rounded-full bg-timeline-accent" />
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${statusDots[status]}`}
          />
        )}
        {status === "idle" ? null : (
          <span aria-hidden="true" className="min-w-0 truncate">
            {statusLabels[status]}
          </span>
        )}
        <StaleStatus stale={stale} />
        {loop.loop === null ? null : <LoopBadge loop={loop.loop} now={loop.now} />}
        <span id={statusId} className="sr-only">
          {`${statusLabels[status]}. ${line}.${loop.loop === null ? "" : " Loop running."}`}
        </span>
      </button>
      {panel === null
        ? null
        : createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-label="Chat card"
              tabIndex={-1}
              data-omnyo-portaled-overlay=""
              data-omnyo-plugin-root=""
              data-omnyo-plugin={pluginId}
              data-glance-companion="popover"
              style={{ left: panel.left, top: panel.top, maxHeight: panel.maxHeight }}
              className="fixed z-50 flex w-96 max-w-[calc(100vw-24px)] origin-top-right flex-col overflow-hidden rounded-xl border border-border-hairline bg-(--material-raised) p-0 backdrop-blur-xl text-sm text-foreground shadow-(--material-shadow-float) outline-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95"
              onKeyDown={onKeyDown}
              onBlur={onBlur}
            >
              <CompanionSurface
                threadId={threadId}
                variant="popover"
                onClose={close}
                card={card}
                seenError={seenError}
                loop={loop}
                current={source.current}
                loading={source.loading}
                error={source.error}
                diff={source.diff}
                refresh={source.refresh}
              />
            </div>,
            document.body,
          )}
    </>
  );
}

export function GlanceCompanion({ threadId, placement }: ExperimentalThreadCompanionProps) {
  const [collapsedThread, setCollapsedThread] = useState<string | null>(null);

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

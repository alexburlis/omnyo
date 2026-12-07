import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_ProjectIcon as ProjectIcon,
  experimental_useSidebarThreads,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type {
  ExperimentalSidebarFooterCardProps,
  PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { CARD_LABEL, PHASE_LABEL, age, cardPhase, cardStateOf } from "../lib/feed.ts";
import { revealRunningSection, useInboxMounted } from "../lib/feed-store.ts";
import { useGlanceCards } from "../lib/glance.ts";
import { useInboxSections } from "../lib/inbox-order.ts";
import {
  buildTree,
  groupThreadOf,
  inboxRoots,
  rootAttention,
  threadActivityAt,
  type ChatNode,
} from "../lib/grouping.ts";
import { DOT_OF_STATE, StateDot } from "./state-dot.tsx";
import { openFromClick } from "./feed.tsx";
import { chatTapOptions } from "../lib/chat-tap.ts";
import {
  transitionCapsuleAlert,
  transitionCapsulePanel,
  type CapsuleAlertData as Alert,
  type PanelPosition,
} from "../lib/ui-machines.ts";

const ALERT_TIME = 4500;

const NEED_ALERT_TIME = 15_000;

const PANEL_GAP = 8;

function inputKeys(node: ChatNode): string[] {
  const work = node.thread.work;

  return [...(work?.requiredInput ?? []), ...(work?.optionalInput ?? [])].map(
    (input) => `${node.thread.id}:${input.id}`,
  );
}

function Fold({ children }: { children: ReactNode }) {
  return (
    <span className="ctl-fold">
      <span className="flex relative items-center gap-2 w-max h-[22px]">{children}</span>
    </span>
  );
}

export function LiveCapsule({
  experimental_placement: placement = "rail",
}: ExperimentalSidebarFooterCardProps) {
  const full = placement === "footer";
  const { status, threads, projects } = experimental_useSidebarThreads();
  const glance = useGlanceCards();
  const navigate = experimental_useAppNavigate();
  const inboxMounted = useInboxMounted();
  const inboxShowsRunning = !useInboxSections().hidden.has("run");
  const pillRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const previous = useRef<ReadonlySet<string> | null>(null);
  const previousNeed = useRef<ReadonlySet<string> | null>(null);
  const previousInputs = useRef<ReadonlySet<string> | null>(null);
  const [panel, dispatchPanel] = useReducer(transitionCapsulePanel, { kind: "closed" });
  const [capsuleAlert, dispatchAlert] = useReducer(transitionCapsuleAlert, { kind: "none" });
  const [now, setNow] = useState(() => Date.now());

  const alert = capsuleAlert.kind === "none" ? null : capsuleAlert.alert;
  const alertPaused = capsuleAlert.kind === "paused";

  const visible = useMemo(
    () => threads.filter((thread) => !thread.isHidden && !thread.isArchived),
    [threads],
  );

  const byId = useMemo(() => new Map(visible.map((thread) => [thread.id, thread])), [visible]);

  const tree = useMemo(() => buildTree(visible.map(groupThreadOf)), [visible]);

  const needing = useMemo(
    () => (full ? inboxRoots(tree).filter((node) => rootAttention(node).state === "need") : []),
    [tree, full],
  );

  const running = useMemo(
    () =>
      tree.roots.filter((node) => {
        const attention = rootAttention(node);

        return attention.running && !(full && attention.state === "need");
      }),
    [tree, full],
  );

  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  useEffect(() => {
    const ids = new Set(running.map((node) => node.thread.id));

    const needIds = new Set(
      inboxRoots(tree)
        .filter((node) => rootAttention(node).state === "need")
        .map((node) => node.thread.id),
    );

    const inputIds = new Set(inboxRoots(tree).flatMap(inputKeys));
    const before = previous.current;
    const needBefore = previousNeed.current;
    const inputsBefore = previousInputs.current;

    previous.current = ids;
    previousNeed.current = needIds;
    previousInputs.current = inputIds;

    if (before === null || needBefore === null || inputsBefore === null) return;

    const alertOf = (node: ChatNode): Alert => {
      const { state, reason } = rootAttention(node);

      return {
        id: node.thread.id,
        projectId: node.thread.projectId,
        title: node.thread.displayTitle,
        line: reason,
        label: CARD_LABEL[cardStateOf(state)],
        state,
        duration: state === "need" ? NEED_ALERT_TIME : ALERT_TIME,
        raisedAt: Date.now(),
      };
    };

    let next: Alert | null = null;

    for (const id of before) {
      if (ids.has(id)) continue;
      const node = tree.nodes.get(id);

      if (node === undefined || !rootAttention(node).unread) continue;

      next = alertOf(node);
    }

    for (const id of needIds) {
      if (needBefore.has(id)) continue;
      const node = tree.nodes.get(id);

      if (node === undefined) continue;

      if (rootAttention(node).asking && inputKeys(node).every((key) => inputsBefore.has(key)))
        continue;

      next = alertOf(node);
    }

    if (next !== null) dispatchAlert({ type: "RAISE", alert: next, now: Date.now() });
  }, [running, tree, glance.cards]);

  useEffect(() => {
    if (capsuleAlert.kind !== "running") return;
    const timer = setTimeout(() => dispatchAlert({ type: "CLEAR" }), capsuleAlert.remainingMs);

    return () => clearTimeout(timer);
  }, [capsuleAlert]);

  useEffect(() => {
    if (panel.kind === "closed") return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);

    return () => clearInterval(timer);
  }, [panel.kind]);

  useEffect(() => {
    if (panel.kind !== "open") return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dispatchPanel({ type: "DISMISS" });
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (
        target instanceof Node &&
        !pillRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      )
        dispatchPanel({ type: "DISMISS" });
    };

    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);

    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [panel.kind]);

  useLayoutEffect(() => {
    if (panel.kind !== "closing") return;
    const exits = panelRef.current?.getAnimations() ?? [];
    let current = true;

    void Promise.allSettled(exits.map((animation) => animation.finished)).then(() => {
      if (current) dispatchPanel({ type: "EXIT_DONE" });
    });

    return () => {
      current = false;
    };
  }, [panel.kind]);

  const measurePosition = useCallback((): PanelPosition | null => {
    const rect = pillRef.current?.getBoundingClientRect();

    if (rect === undefined) return null;
    const width = Math.min(420, window.innerWidth - 24);
    const center = rect.left + rect.width / 2;
    const left = Math.max(12, Math.min(center - width / 2, window.innerWidth - width - 12));

    return {
      left,
      bottom: window.innerHeight - rect.top + PANEL_GAP,
      originX: center - left,
    };
  }, []);

  const openThread = useCallback(
    (node: ChatNode, split: boolean) => {
      dispatchPanel({ type: "DISMISS" });
      navigate.toThread(node.thread.id, chatTapOptions(split));
    },
    [navigate],
  );

  const empty = running.length === 0 && needing.length === 0 && alert === null;
  const live = status === "ready" && !empty;

  useEffect(() => {
    if (!live) dispatchPanel({ type: "FORCE_CLOSE" });
  }, [live]);

  if (!live) return null;

  const counts = [
    ...(running.length > 0
      ? [`${running.length} chat${running.length === 1 ? "" : "s"} running.`]
      : []),
    ...(needing.length > 0
      ? [`${needing.length} need${needing.length === 1 ? "s" : ""} you.`]
      : []),
  ].join(" ");

  const label =
    alert !== null ? `${alert.label}: ${alert.title}. Open it.` : `${counts} Click to list them.`;

  const onPillClick = () => {
    if (alert !== null) {
      const node = tree.nodes.get(alert.id);
      dispatchAlert({ type: "CLEAR" });

      if (node !== undefined) openThread(node, false);

      return;
    }

    if (!full && inboxMounted && inboxShowsRunning) {
      revealRunningSection();
      dispatchPanel({ type: "DISMISS" });

      return;
    }

    if (panel.kind === "open") {
      dispatchPanel({ type: "DISMISS" });

      return;
    }

    dispatchPanel({ type: "OPEN", position: measurePosition() });
  };

  const groups = new Map<string, ChatNode[]>();

  for (const node of running) {
    const list = groups.get(node.thread.projectId) ?? [];
    list.push(node);
    groups.set(node.thread.projectId, list);
  }

  const listed = running.length + needing.length;

  const projectCount = new Set([...needing, ...running].map((node) => node.thread.projectId)).size;

  return (
    <div
      className="ctl"
      data-live-capsule=""
      data-placement={placement}
      data-alert={alert !== null}
      onPointerEnter={
        alert === null ? undefined : () => dispatchAlert({ type: "PAUSE", now: Date.now() })
      }
      onPointerLeave={
        alert === null ? undefined : () => dispatchAlert({ type: "RESUME", now: Date.now() })
      }
    >
      <button
        ref={pillRef}
        type="button"
        className="ctl-pill"
        aria-label={label}
        aria-expanded={full ? panel.kind === "open" : undefined}
        onClick={onPillClick}
      >
        {alert === null ? null : (
          <Fold>
            <span className="ctl-alert-face">
              <span className="inline-flex text-success-foreground" aria-hidden>
                <StateDot kind={DOT_OF_STATE[alert.state]} label={null} />
              </span>
              <ProjectIcon projectId={alert.projectId} className="ctl-face" />
              <span className="ctl-alert">
                <b>{alert.title}</b>
                {!full || alert.line === null ? null : <span>{alert.line}</span>}
              </span>
            </span>
          </Fold>
        )}
        {alert !== null || running.length === 0 ? null : (
          <Fold>
            <span className="ctl-running">
              {full ? (
                <span className="ctl-run-dot" aria-hidden />
              ) : (
                <span className="ctl-run" aria-hidden>
                  <Icon name="Spinner" className="size-3" />
                </span>
              )}
              <span className="font-semibold">{running.length}</span>
              {full ? <span className="ctl-label">running</span> : null}
            </span>
          </Fold>
        )}
        {alert !== null || needing.length === 0 ? null : (
          <Fold>
            <span className="ctl-need" data-island-need="" data-separated={running.length > 0}>
              <span className="ctl-need-dot" aria-hidden />
              <span className="font-semibold">{needing.length}</span>
              <span className="ctl-label">{needing.length === 1 ? "needs you" : "need you"}</span>
            </span>
          </Fold>
        )}
        {alert === null ? null : (
          <span
            key={`${alert.id}:${alert.raisedAt}`}
            className="ctl-alert-time"
            aria-hidden
            data-paused={alertPaused}
            data-state={alert.state}
            style={{ animationDuration: `${alert.duration}ms` }}
          />
        )}
      </button>
      {panel.kind !== "closed"
        ? createPortal(
            <div
              ref={panelRef}
              className="ctl-panel"
              role="dialog"
              aria-label="Live chats"
              data-state={panel.kind}
              inert={panel.kind === "closing"}
              style={{
                left: panel.position.left,
                bottom: panel.position.bottom,
                transformOrigin: `${panel.position.originX}px calc(100% + ${PANEL_GAP}px)`,
              }}
            >
              <div className="ctl-panel-head">
                <b>Live</b>
                <span>
                  {listed} agent{listed === 1 ? "" : "s"} · {projectCount} project
                  {projectCount === 1 ? "" : "s"}
                </span>
              </div>
              <div className="flex flex-col gap-2 overflow-auto [scrollbar-width:none]">
                {needing.length === 0 ? null : (
                  <div className="ctl-group" data-need-group="">
                    <div className="flex items-center gap-1.5 mt-0.5 mx-1 mb-[3px] text-[11px] font-bold text-[color-mix(in_oklab,white_66%,transparent)]">
                      <StateDot kind="need" label={null} />
                      Needs you · {needing.length}
                    </div>
                    {needing.map((node) => (
                      <LiveRow
                        key={node.thread.id}
                        node={node}
                        thread={byId.get(node.thread.id)}
                        phaseCard={null}
                        now={now}
                        need
                        onOpen={openThread}
                      />
                    ))}
                  </div>
                )}
                {[...groups]
                  .sort(
                    (a, b) =>
                      threadActivityAt(b[1][0].thread) - threadActivityAt(a[1][0].thread) ||
                      a[0].localeCompare(b[0]),
                  )
                  .map(([projectId, list]) => (
                    <div key={projectId} className="ctl-group">
                      <div className="flex items-center gap-1.5 mt-0.5 mx-1 mb-[3px] text-[11px] font-bold text-[color-mix(in_oklab,white_66%,transparent)]">
                        <ProjectIcon projectId={projectId} className="ctl-face" />
                        {projectNames.get(projectId) ?? "Project"} · {list.length}
                      </div>
                      {list.map((node) => (
                        <LiveRow
                          key={node.thread.id}
                          node={node}
                          thread={byId.get(node.thread.id)}
                          phaseCard={glance.cards.get(node.thread.id) ?? null}
                          now={now}
                          need={false}
                          onOpen={openThread}
                        />
                      ))}
                    </div>
                  ))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

interface LiveRowProps {
  node: ChatNode;
  thread: PluginSidebarThread | undefined;
  phaseCard: Parameters<typeof cardPhase>[0];
  now: number;
  need: boolean;
  onOpen: (node: ChatNode, split: boolean) => void;
}

function LiveRow({ node, thread, phaseCard, now, need, onOpen }: LiveRowProps) {
  if (thread === undefined) return null;
  const phase = phaseCard !== null && phaseCard.status === "working" ? cardPhase(phaseCard) : null;
  const reason = need ? rootAttention(node).reason : null;

  return (
    <ResourceContextMenu
      label={thread.displayTitle}
      items={[
        {
          label: "Open",
          icon: "ArrowUpRight",
          onSelect: () => onOpen(node, false),
        },
        {
          label: "Open in split",
          icon: "Columns2",
          onSelect: () => onOpen(node, true),
        },
        { kind: "separator" },
        {
          label: "Copy title",
          icon: "Copy",
          onSelect: () => void experimental_copyToClipboard({ text: thread.displayTitle }),
        },
        {
          label: "Copy link",
          icon: "Copy",
          onSelect: () => {
            const url =
              typeof window !== "undefined"
                ? new URL(thread.href, window.location.origin).href
                : thread.href;

            void experimental_copyToClipboard({ text: url });
          },
        },
      ]}
    >
      <a
        href={thread.href}
        className="ctl-row"
        data-live-row={need ? undefined : ""}
        data-need-row={need ? "" : undefined}
        onClick={(event) => openFromClick(event, (split) => onOpen(node, split))}
      >
        <span className="inline-flex text-[var(--pr-merged,var(--muted-foreground))]" aria-hidden>
          {need ? (
            <StateDot kind="need" label={null} />
          ) : (
            <Icon name="Spinner" className="size-3.5" />
          )}
        </span>
        {reason === null ? (
          <span className="ctl-row-title">{thread.displayTitle}</span>
        ) : (
          <span className="flex flex-1 flex-col gap-px min-w-0">
            <span className="ctl-row-title">{thread.displayTitle}</span>
            <span className="ctl-row-reason">{reason}</span>
          </span>
        )}
        {phase === null ? null : (
          <span className="px-1.5 py-0.5 rounded-md text-[11px] bg-[color-mix(in_oklab,white_8%,transparent)] text-[color-mix(in_oklab,white_70%,transparent)]">
            {PHASE_LABEL[phase]}
          </span>
        )}
        <span className="text-[11px] tabular-nums text-[color-mix(in_oklab,white_55%,transparent)]">
          {age(now, threadActivityAt(node.thread))}
        </span>
      </a>
    </ResourceContextMenu>
  );
}

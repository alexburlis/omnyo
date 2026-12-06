import {
  experimental_Icon as Icon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { type ReactNode, useId, useState } from "react";

import { AttentionCard } from "../attention/AttentionCard.js";
import type { InstanceSummary, InstanceView, MachineSummary } from "../data/contract.js";
import { useAttention, useInstance, useInstances } from "../data/hooks.js";
import { lifecyclePresentation, phaseText } from "../data/projection.js";
import { InstanceLog } from "../log/InstanceLog.js";
import {
  Button,
  ErrorAlert,
  formatAbsolute,
  formatRelative,
  Skeleton,
  StatusDot,
  useNow,
} from "../primitives.js";
import { runTone, shortId, useGo } from "../shell.js";
import { GetStarted, MachineHub } from "./MachineHub.js";

const ENDED_CAP = 5;

const CHAT_CAP = 6;

const LATEST_EVENTS = 6;

function isActive(item: InstanceSummary): boolean {
  return (
    item.lifecycle === "running" || item.lifecycle === "paused" || item.lifecycle === "stopping"
  );
}

/**
 * A machine's Activity tab, and where its sidebar row lands: what the machine
 * has been doing, as runs with their latest events and chats. The graph is one
 * tab away.
 */
export function MachinePage({ machineId }: { machineId: string }) {
  return (
    <MachineHub machineId={machineId} tab="activity">
      {(machine) => <MachineActivity machine={machine} />}
    </MachineHub>
  );
}

function MachineActivity({ machine }: { machine: MachineSummary }) {
  const { machineId } = machine;
  const instances = useInstances(machineId);
  const attention = useAttention(machineId, null);
  const now = useNow(true, 30_000);
  const [showAllEnded, setShowAllEnded] = useState(false);

  const { threads } = experimental_useSidebarThreads({
    experimental_lifecycles: ["active", "shelved"],
  });

  const published = machine.latestVersionId !== null;
  const all = [...(instances.data ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
  const active = all.filter(isActive);
  const ended = all.filter((item) => !isActive(item));
  const shownEnded = showAllEnded ? ended : ended.slice(0, ENDED_CAP);
  const hiddenEnded = ended.length - shownEnded.length;
  const needsYou = attention.data ?? [];
  const loading = instances.data === undefined && instances.error === null;

  return (
    <>
      {machine.description.length > 0 ? (
        <p className="stm-page-lede">{machine.description}</p>
      ) : null}
      {needsYou.length > 0 ? (
        <section className="stm-page-section" aria-labelledby="stm-activity-needs-you">
          <h2 id="stm-activity-needs-you" className="stm-section-title">
            Needs you
          </h2>
          {needsYou.map((item) => (
            <AttentionCard key={item.attentionId} item={item} />
          ))}
        </section>
      ) : null}
      {instances.error === null ? null : (
        <ErrorAlert error={instances.error} onRetry={instances.refetch} />
      )}
      {loading ? <Skeleton rows={3} height={52} /> : null}
      {!published ? <GetStarted /> : null}
      {published && instances.data !== undefined && all.length === 0 ? (
        <p className="stm-runs-empty">
          No runs yet. Start an instance to run v{machine.latestVersionNumber ?? ""}.
        </p>
      ) : null}
      {active.length > 0 ? (
        <RunSection
          title="Running now"
          machineId={machineId}
          items={active}
          latest={machine.latestVersionNumber}
          now={now}
          threads={threads}
          openFirst
          openAll
        />
      ) : null}
      {ended.length > 0 ? (
        <RunSection
          title="Earlier runs"
          machineId={machineId}
          items={shownEnded}
          latest={machine.latestVersionNumber}
          now={now}
          threads={threads}
          openFirst={active.length === 0}
        >
          {hiddenEnded > 0 || (showAllEnded && ended.length > ENDED_CAP) ? (
            <button
              type="button"
              className="stm-meta-link stm-runs-more"
              aria-expanded={showAllEnded}
              onClick={() => setShowAllEnded((value) => !value)}
            >
              {showAllEnded ? "Show fewer" : `Show ${hiddenEnded} more`}
            </button>
          ) : null}
        </RunSection>
      ) : null}
    </>
  );
}

function RunSection({
  title,
  machineId,
  items,
  latest,
  now,
  threads,
  openFirst,
  openAll = false,
  children,
}: {
  title: string;
  machineId: string;
  items: readonly InstanceSummary[];
  latest: number | null;
  now: number;
  threads: readonly PluginSidebarThread[];
  openFirst: boolean;
  openAll?: boolean;
  children?: ReactNode;
}) {
  const headingId = useId();

  return (
    <section className="stm-page-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="stm-section-title">
        {title} <span className="stm-runs-count">{items.length}</span>
      </h2>
      <ul className="stm-runs">
        {items.map((item, index) => (
          <RunCard
            key={item.instanceId}
            machineId={machineId}
            item={item}
            latest={latest}
            now={now}
            threads={threads}
            defaultOpen={openAll || (openFirst && index === 0)}
          />
        ))}
      </ul>
      {children}
    </section>
  );
}

function RunCard({
  machineId,
  item,
  latest,
  now,
  threads,
  defaultOpen,
}: {
  machineId: string;
  item: InstanceSummary;
  latest: number | null;
  now: number;
  threads: readonly PluginSidebarThread[];
  defaultOpen: boolean;
}) {
  const go = useGo();
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const live = isActive(item);
  const presentation = lifecyclePresentation(item.lifecycle, false);
  const tone = runTone(item.lifecycle, item.phase);
  const needsPerson = item.phase === "needs-person" || item.phase === "uncertain";
  const phaseLabel = item.phase === null ? "" : phaseText(item.phase);

  // A running run says what it is doing; every other run says how it stands.
  const statusWord =
    needsPerson || (item.lifecycle === "running" && phaseLabel.length > 0)
      ? phaseLabel
      : presentation.label;

  const older = latest !== null && item.versionNumber < latest;
  const at = live ? item.startedAt : item.updatedAt;
  const id = shortId(item.instanceId);

  const openRun = () =>
    go({
      screen: "instance",
      machineId,
      instanceId: item.instanceId,
      view: "graph",
      selection: null,
    });

  return (
    <li className={`stm-run stm-run--${tone}`}>
      <div className="stm-run-head">
        <button
          type="button"
          className="stm-run-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={`Run ${id}, ${statusWord}, ${item.stateTitle}`}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            fallback="ChevronRight"
            aria-hidden
            className="stm-run-chevron"
          />
          <StatusDot tone={tone} />
          <span className="stm-run-title">{item.stateTitle}</span>
          <span className={`stm-run-status stm-run-status--${tone}`}>{statusWord}</span>
        </button>
        <span className="stm-run-meta">
          <span className={older ? "stm-run-version--older" : undefined}>
            v{item.versionNumber}
            {older ? " (older)" : ""}
          </span>
          <span aria-hidden="true">·</span>
          <time dateTime={formatAbsolute(at)} title={formatAbsolute(at)}>
            {live ? "started" : "ended"} {formatRelative(at, now)}
          </time>
          <span aria-hidden="true" className="stm-hide-compact">
            ·
          </span>
          <span className="font-mono stm-hide-compact" title={item.instanceId}>
            {id}
          </span>
        </span>
        <Button variant="ghost" icon="Workflow" ariaLabel={`Open run ${id}`} onClick={openRun}>
          Open run
        </Button>
      </div>
      {open ? (
        <div id={bodyId} className="stm-run-body">
          <RunDetail machineId={machineId} instanceId={item.instanceId} threads={threads} />
        </div>
      ) : null}
    </li>
  );
}

interface RunChat {
  threadId: string;
  title: string;
  home: boolean;
  thread: PluginSidebarThread | null;
}

/** A run's chats: its run chat first, then step chats, newest first. */
function runChats(instance: InstanceView, threads: readonly PluginSidebarThread[]): RunChat[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const seen = new Set<string>();
  const chats: RunChat[] = [];

  const add = (threadId: string, fallback: string, home: boolean) => {
    if (seen.has(threadId)) return;

    seen.add(threadId);

    const thread = byId.get(threadId) ?? null;

    chats.push({ threadId, title: thread?.displayTitle ?? fallback, home, thread });
  };

  const stateTitle = (stateId: string) =>
    instance.definition.states.find((state) => state.id === stateId)?.title ?? stateId;

  if (instance.homeThreadId !== null) add(instance.homeThreadId, instance.machineName, true);

  for (const step of instance.steps) {
    if (step.threadId !== null)
      add(step.threadId, `${stateTitle(step.stateId)} · try ${step.attempt}`, false);
  }

  for (const thread of threads) {
    if (
      instance.homeThreadId !== null &&
      thread.parentThreadId === instance.homeThreadId &&
      !thread.isArchived &&
      !thread.isHidden
    )
      add(thread.id, thread.displayTitle, false);
  }

  return chats.sort(
    (left, right) =>
      Number(right.home) - Number(left.home) ||
      (right.thread?.updatedAt ?? 0) - (left.thread?.updatedAt ?? 0),
  );
}

function RunDetail({
  machineId,
  instanceId,
  threads,
}: {
  machineId: string;
  instanceId: string;
  threads: readonly PluginSidebarThread[];
}) {
  const go = useGo();
  const navigate = experimental_useAppNavigate();
  const instance = useInstance(instanceId);
  const [showAllChats, setShowAllChats] = useState(false);
  const chatsId = useId();
  const logId = useId();
  const chats = instance.data === undefined ? [] : runChats(instance.data, threads);
  const shownChats = showAllChats ? chats : chats.slice(0, CHAT_CAP);
  const hiddenChats = chats.length - shownChats.length;

  return (
    <>
      <section className="stm-run-part" aria-labelledby={chatsId}>
        <h3 id={chatsId} className="stm-micro-label">
          Chats
        </h3>
        {instance.data === undefined ? (
          instance.error === null ? (
            <Skeleton rows={1} height={26} />
          ) : (
            <ErrorAlert error={instance.error} onRetry={instance.refetch} subject="instance" />
          )
        ) : chats.length === 0 ? (
          <p className="stm-empty-text">No chats. This run has not started an agent step.</p>
        ) : (
          <ul className="stm-run-chats">
            {shownChats.map((chat) => (
              <li key={chat.threadId}>
                <button
                  type="button"
                  className="stm-run-chat"
                  title={chat.title}
                  onClick={() => navigate.toThread(chat.threadId, { split: true })}
                >
                  {chat.thread === null || chat.thread.indicator === "open" ? (
                    <Icon name="MessageCircle" fallback="MessageSquare" aria-hidden />
                  ) : (
                    <ThreadStatusGlyph indicator={chat.thread.indicator} size="compact" />
                  )}
                  <span className="stm-run-chat-title">{chat.title}</span>
                  {chat.home ? <span className="stm-run-chat-tag">run chat</span> : null}
                </button>
              </li>
            ))}
            {hiddenChats > 0 || (showAllChats && chats.length > CHAT_CAP) ? (
              <li>
                <button
                  type="button"
                  className="stm-meta-link"
                  aria-expanded={showAllChats}
                  onClick={() => setShowAllChats((value) => !value)}
                >
                  {showAllChats ? "Show fewer" : `+${hiddenChats} more`}
                </button>
              </li>
            ) : null}
          </ul>
        )}
      </section>
      <section className="stm-run-part" aria-labelledby={logId}>
        <div className="stm-run-part-head">
          <h3 id={logId} className="stm-micro-label">
            Latest activity
          </h3>
          <button
            type="button"
            className="stm-meta-link"
            onClick={() =>
              go({
                screen: "instance",
                machineId,
                instanceId,
                view: "log",
                selection: null,
              })
            }
          >
            Full activity log
          </button>
        </div>
        <InstanceLog compact summary instanceId={instanceId} limit={LATEST_EVENTS} />
      </section>
    </>
  );
}

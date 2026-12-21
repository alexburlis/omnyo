import {
  experimental_Icon as Icon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { type ReactNode, useId, useMemo, useState } from "react";

import {
  explainFailureText,
  summarizeAgentModels,
  summarizeConfigValues,
} from "../attention/plain-copy.js";
import { TriageDeck } from "../attention/TriageDeck.js";
import type {
  InstanceSummary,
  InstanceView,
  MachineSummary,
  SidebarCycle,
} from "../data/contract.js";
import { useDraft, useInstance, useInstances, useSidebarMachines } from "../data/hooks.js";
import { lifecyclePresentation, phaseText } from "../data/projection.js";
import { StartInstanceDialog } from "../instance/StartInstanceDialog.js";
import { UpgradeInstanceDialog } from "../instance/UpgradeInstanceDialog.js";
import { InstanceLog } from "../log/InstanceLog.js";
import {
  Alert,
  Button,
  Chip,
  ErrorAlert,
  formatAbsolute,
  formatRelative,
  Pill,
  Skeleton,
  StatusDot,
  useNow,
} from "../primitives.js";
import { ControlError, RunControls } from "../run/RunControls.js";
import { useControl } from "../run/useControl.js";
import { runTone, shortId, useGo } from "../shell.js";
import { GetStarted, MachineHub } from "./MachineHub.js";

const ENDED_CAP = 5;

const CHAT_CAP = 6;

const LATEST_EVENTS = 6;

const RECENT_ISSUES_CAP = 8;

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
  const sidebarQuery = useSidebarMachines(machine.projectId);
  const draftQuery = useDraft(machineId);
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
  const loading = instances.data === undefined && instances.error === null;

  const primaryActive = active[0] ?? null;

  const sidebarMachine = useMemo(
    () => (sidebarQuery.data ?? []).find((candidate) => candidate.machineId === machineId) ?? null,
    [machineId, sidebarQuery.data],
  );

  const recentCycles = useMemo(() => {
    if (sidebarMachine === null) return [];

    return sidebarMachine.instances
      .flatMap((instance) =>
        instance.cycles.map((cycle) => ({ instanceId: instance.instanceId, cycle })),
      )
      .sort((left, right) => right.cycle.updatedAt - left.cycle.updatedAt)
      .slice(0, RECENT_ISSUES_CAP);
  }, [sidebarMachine]);

  const modelSummary = useMemo(() => {
    const models = summarizeAgentModels(draftQuery.data?.document.states ?? []);
    const first = models[0];

    if (!first) return null;

    const uniform = models.every(
      (item) =>
        item.providerId === first.providerId &&
        item.model === first.model &&
        item.reasoningLevel === first.reasoningLevel,
    );

    return uniform
      ? `${first.providerId} · ${first.model} (${first.reasoningLevel})`
      : `${models.length} agent steps`;
  }, [draftQuery.data?.document.states]);

  const configSummary = useMemo(() => {
    const doc = draftQuery.data?.document;

    if (!doc) return null;

    const rows = summarizeConfigValues(doc);
    const delivery = rows.find((row) => row.key === "deliveryMode")?.valueText;
    const branch = rows.find((row) => row.key === "targetBranch")?.valueText;

    if (!delivery) return null;

    return branch && branch !== "Default" ? `${delivery} → ${branch}` : delivery;
  }, [draftQuery.data?.document]);

  return (
    <>
      {machine.description.length > 0 ? (
        <p className="stm-page-lede">{machine.description}</p>
      ) : null}
      {published ? (
        <ActivityHero
          machine={machine}
          primaryActive={primaryActive}
          modelSummary={modelSummary}
          configSummary={configSummary}
        />
      ) : null}
      {published || machine.openAttentionCount > 0 ? <TriageDeck machineId={machineId} /> : null}
      {recentCycles.length > 0 ? (
        <RecentIssuesSection machineId={machineId} cycles={recentCycles} now={now} />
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

function ActivityHero({
  machine,
  primaryActive,
  modelSummary,
  configSummary,
}: {
  machine: MachineSummary;
  primaryActive: InstanceSummary | null;
  modelSummary: string | null;
  configSummary: string | null;
}) {
  const go = useGo();
  const activeQuery = useInstance(primaryActive?.instanceId ?? null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [startOpen, setStartOpen] = useState(false);

  const summaryParts = [
    primaryActive !== null
      ? `v${primaryActive.versionNumber}`
      : machine.latestVersionNumber !== null
        ? `v${machine.latestVersionNumber}`
        : null,
    modelSummary,
    configSummary,
  ].filter((part): part is string => part !== null && part.length > 0);

  if (primaryActive === null) {
    return (
      <section className="stm-hero" aria-label="Status summary">
        <div className="stm-hero-main">
          <div className="stm-hero-title-row">
            <Pill tone="muted">Not running</Pill>
            <span className="stm-hero-headline">
              No active run right now. Start one to watch for new events.
            </span>
          </div>
          {summaryParts.length > 0 ? (
            <p className="stm-hero-meta">{summaryParts.join(" · ")}</p>
          ) : null}
        </div>
        <div className="stm-hero-actions">
          <Button variant="primary" icon="Play" onClick={() => setStartOpen(true)}>
            Start v{machine.latestVersionNumber ?? 1}
          </Button>
          <Button
            variant="ghost"
            onClick={() => go({ screen: "settings", machineId: machine.machineId })}
          >
            Settings
          </Button>
        </div>
        {startOpen ? (
          <StartInstanceDialog
            machineId={machine.machineId}
            projectId={machine.projectId}
            initialVersionId={machine.latestVersionId}
            onClose={() => setStartOpen(false)}
          />
        ) : null}
      </section>
    );
  }

  const presentation = lifecyclePresentation(
    primaryActive.lifecycle,
    primaryActive.phase === "uncertain",
    primaryActive.phase,
  );

  const shortIssue = activeQuery.data?.context.find((entry) => entry.path === "shortId");
  const rawShortId = shortIssue?.display.replace(/^"|"$/g, "") ?? "";

  const headline =
    primaryActive.phase === "uncertain"
      ? `Blocked · ${primaryActive.stateTitle}${rawShortId ? ` (${rawShortId})` : ""}`
      : primaryActive.phase === "needs-person"
        ? `Needs your input · ${primaryActive.stateTitle}`
        : primaryActive.phase === "waiting"
          ? `Watching · ${primaryActive.stateTitle}`
          : primaryActive.lifecycle === "paused"
            ? `Paused · ${primaryActive.stateTitle}`
            : `Working · ${primaryActive.stateTitle}${rawShortId ? ` (${rawShortId})` : ""}`;

  const older =
    machine.latestVersionNumber !== null &&
    primaryActive.versionNumber < machine.latestVersionNumber;

  return (
    <section className="stm-hero" aria-label="Status summary">
      <div className="stm-hero-main">
        <div className="stm-hero-title-row">
          <Pill tone={presentation.tone}>{presentation.label}</Pill>
          <span className="stm-hero-headline">{headline}</span>
        </div>
        {summaryParts.length > 0 ? (
          <p className="stm-hero-meta">{summaryParts.join(" · ")}</p>
        ) : null}
        {older && machine.latestVersionNumber !== null ? (
          <Alert
            tone="info"
            actions={
              activeQuery.data !== undefined && machine.latestVersionId !== null ? (
                <Button variant="primary" size="xs" onClick={() => setUpgradeOpen(true)}>
                  Switch to v{machine.latestVersionNumber}…
                </Button>
              ) : undefined
            }
          >
            Running v{primaryActive.versionNumber} — v{machine.latestVersionNumber} is published.
          </Alert>
        ) : null}
      </div>
      <div className="stm-hero-actions">
        {activeQuery.data !== undefined ? (
          <HeroRunControls instance={activeQuery.data} onStartNew={() => setStartOpen(true)} />
        ) : null}
        <Button
          variant="ghost"
          icon="Workflow"
          onClick={() =>
            go({
              screen: "instance",
              machineId: machine.machineId,
              instanceId: primaryActive.instanceId,
              view: "graph",
              selection: null,
            })
          }
        >
          Open graph
        </Button>
      </div>
      {upgradeOpen &&
      activeQuery.data !== undefined &&
      machine.latestVersionId !== null &&
      machine.latestVersionNumber !== null ? (
        <UpgradeInstanceDialog
          instance={activeQuery.data}
          latestVersionId={machine.latestVersionId}
          latestVersionNumber={machine.latestVersionNumber}
          onClose={() => setUpgradeOpen(false)}
        />
      ) : null}
      {startOpen ? (
        <StartInstanceDialog
          machineId={machine.machineId}
          projectId={machine.projectId}
          initialVersionId={machine.latestVersionId}
          onClose={() => setStartOpen(false)}
        />
      ) : null}
    </section>
  );
}

function HeroRunControls({ instance, onStartNew }: { instance: InstanceView; onStartNew(): void }) {
  const control = useControl(instance);

  return (
    <>
      <RunControls instance={instance} control={control} onStartNew={onStartNew} />
      <ControlError control={control} />
    </>
  );
}

function RecentIssuesSection({
  machineId,
  cycles,
  now,
}: {
  machineId: string;
  cycles: readonly { instanceId: string; cycle: SidebarCycle }[];
  now: number;
}) {
  const go = useGo();
  const navigate = experimental_useAppNavigate();
  const headingId = useId();

  return (
    <section className="stm-page-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="stm-section-title">
        Recent issues <span className="stm-runs-count">{cycles.length}</span>
      </h2>
      <ul className="stm-issue-list">
        {cycles.map(({ instanceId, cycle }) => {
          const latestStep = cycle.steps.at(-1);

          const hasUnresolvedProblem = cycle.steps.some(
            (step) =>
              step.dismissedAt === null &&
              (step.skipped ||
                step.status === "failed" ||
                step.status === "timed-out" ||
                step.status === "uncertain"),
          );

          const badgeTone =
            cycle.attentionKind === "checkoff"
              ? "success"
              : cycle.attentionKind === "needs-input" || hasUnresolvedProblem
                ? "warning"
                : cycle.completedAt !== null
                  ? "muted"
                  : "info";

          const badgeText =
            cycle.attentionKind === "checkoff"
              ? "Ready to check off"
              : cycle.attentionKind === "needs-input" || hasUnresolvedProblem
                ? "Needs attention"
                : cycle.completedAt !== null
                  ? "Done"
                  : "Running";

          const problemStep = cycle.steps.findLast(
            (step) =>
              step.dismissedAt === null &&
              (step.skipped ||
                step.status === "failed" ||
                step.status === "timed-out" ||
                step.status === "uncertain"),
          );

          const reasonLine = problemStep
            ? explainFailureText(problemStep.failureReason, {
                outcome: problemStep.status,
                stateTitle: problemStep.stateTitle,
              }).headline
            : (latestStep?.stateTitle ?? null);

          return (
            <li key={`${instanceId}:${cycle.key}`} className="stm-issue-row">
              <div className="stm-issue-row-main">
                <div className="stm-issue-row-head">
                  <Chip tone="muted">{cycle.label}</Chip>
                  <Pill tone={badgeTone}>{badgeText}</Pill>
                  <time
                    className="stm-triage-age"
                    dateTime={formatAbsolute(cycle.updatedAt)}
                    title={formatAbsolute(cycle.updatedAt)}
                  >
                    {formatRelative(cycle.updatedAt, now)}
                  </time>
                </div>
                {cycle.title ? <p className="stm-issue-row-title">{cycle.title}</p> : null}
                {reasonLine ? <p className="stm-issue-row-meta">{reasonLine}</p> : null}
              </div>
              <div className="stm-issue-row-actions">
                <Button
                  variant="ghost"
                  icon="ArrowUpRight"
                  onClick={() =>
                    go({
                      screen: "run",
                      machineId,
                      instanceId,
                      cycleKey: cycle.key,
                    })
                  }
                >
                  Overview
                </Button>
                {latestStep?.threadId ? (
                  <Button
                    variant="ghost"
                    icon="MessageSquare"
                    onClick={() =>
                      navigate.toThread(latestStep.threadId, {
                        split: true,
                        experimental_userInitiated: true,
                      })
                    }
                  >
                    Chat
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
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

  const presentation = lifecyclePresentation(
    item.lifecycle,
    item.phase === "uncertain",
    item.phase,
  );

  const tone = runTone(item.lifecycle, item.phase);
  const needsPerson = item.phase === "needs-person" || item.phase === "uncertain";
  const phaseLabel = item.phase === null ? "" : phaseText(item.phase);

  const statusWord = needsPerson
    ? presentation.label
    : item.lifecycle === "running" && phaseLabel.length > 0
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

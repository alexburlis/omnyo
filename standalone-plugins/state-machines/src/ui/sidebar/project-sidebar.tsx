import {
  experimental_useAppNavigate,
  experimental_usePluginId,
  experimental_useSidebarThreads,
  type ExperimentalProjectSidebarGroup,
  type ExperimentalProjectSidebarItem,
  type ExperimentalProjectSidebarItemsRegistration,
  type ExperimentalProjectSidebarMenuItem,
  type PluginSidebarProject,
  type PluginSidebarThread,
  type PluginSidebarThreadIndicator,
} from "@omnyo/plugin-sdk/app";
import { useMemo } from "react";

import { useSmClient } from "../data/client.js";
import type { SidebarInstance, SidebarMachine } from "../data/contract.js";
import { QueryStore, useLiveRefresh, useStoreQuery } from "../data/query.js";
import { formatRoute, PANEL_PATH } from "../routes.js";

const sidebarStore = new QueryStore();

const SIDEBAR_MACHINES_KEY = "sidebar:machines";

const ACTIVE_LIFECYCLES = new Set<SidebarInstance["lifecycle"]>(["running", "paused", "stopping"]);

const MAX_DISPLAYED_CYCLES = 15;

const NO_THREADS: ReadonlySet<string> = new Set();

type SidebarCycle = SidebarInstance["cycles"][number];

type SidebarStep = SidebarCycle["steps"][number];

interface CycleEntry {
  instanceId: string;
  cycle: SidebarCycle;
  runningStep: SidebarStep | null;
  children: ExperimentalProjectSidebarItem[];
  hasAttention: boolean;
  hasBlockingFailure: boolean;
  hasRunning: boolean;
  hasSkippedWarning: boolean;
  hasUnread: boolean;
  sortOrder: number;
}

function lifecycleRank(lifecycle: SidebarInstance["lifecycle"]): number {
  switch (lifecycle) {
    case "running":
      return 0;
    case "paused":
      return 1;
    case "stopping":
      return 2;
    default:
      return 3;
  }
}

function selectPrimaryInstance(instances: readonly SidebarInstance[]): SidebarInstance | null {
  if (instances.length === 0) return null;

  return [...instances].sort((left, right) => {
    const rankDiff = lifecycleRank(left.lifecycle) - lifecycleRank(right.lifecycle);

    if (rankDiff !== 0) return rankDiff;

    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;

    return left.instanceId.localeCompare(right.instanceId);
  })[0]!;
}

function isThreadRunning(
  thread: PluginSidebarThread,
  activeStepThreadIds: ReadonlySet<string>,
): boolean {
  return (
    thread.status === "starting" ||
    thread.status === "active" ||
    thread.status === "stopping" ||
    activeStepThreadIds.has(thread.id)
  );
}

function isBlockingAttention(
  thread: PluginSidebarThread,
  attentionHomeThreadIds: ReadonlySet<string>,
  skippedThreadIds: ReadonlySet<string>,
): boolean {
  if (
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input" ||
    thread.indicator === "input-welcome" ||
    attentionHomeThreadIds.has(thread.id)
  ) {
    return true;
  }

  if (skippedThreadIds.has(thread.id)) return false;

  return thread.indicator === "unread-error" || thread.indicator === "dependency-failed";
}

function isBlockingFailure(
  thread: PluginSidebarThread,
  skippedThreadIds: ReadonlySet<string>,
): boolean {
  if (skippedThreadIds.has(thread.id)) return false;

  return thread.indicator === "unread-error" || thread.indicator === "dependency-failed";
}

interface CoworkerPresentation {
  presence: NonNullable<ExperimentalProjectSidebarItem["experimental_presence"]>;
  subtitle: string;
  indicator: PluginSidebarThreadIndicator | undefined;
  badge: ExperimentalProjectSidebarItem["experimental_badge"] | undefined;
  status: ExperimentalProjectSidebarItem["status"];
}

function resolveCoworkerPresentation(args: {
  machine: SidebarMachine;
  primaryInstance: SidebarInstance | null;
  activeInstances: readonly SidebarInstance[];
  visibleThreads: readonly PluginSidebarThread[];
  activeStepThreadIds: ReadonlySet<string>;
  skippedThreadIds: ReadonlySet<string>;
  undismissedSkippedCount: number;
  runningStepLabel: string | null;
}): CoworkerPresentation {
  const {
    machine,
    primaryInstance,
    activeInstances,
    visibleThreads,
    activeStepThreadIds,
    skippedThreadIds,
    undismissedSkippedCount,
    runningStepLabel,
  } = args;

  const hasNeedsYou =
    machine.openAttentionCount > 0 ||
    activeInstances.some((inst) => inst.phase === "needs-person") ||
    visibleThreads.some(
      (thread) =>
        thread.hasPendingInteraction ||
        thread.indicator === "waiting-for-input" ||
        thread.indicator === "input-welcome",
    );

  if (hasNeedsYou) {
    const count = machine.openAttentionCount;

    const badgeLabel = count > 0 ? `${count} needs you` : "Needs you";

    const subtitle = primaryInstance?.stateTitle
      ? `${badgeLabel} · ${primaryInstance.stateTitle}`
      : badgeLabel;

    return {
      presence: "attention",
      subtitle,
      indicator: "waiting-for-input",
      badge: { label: badgeLabel, tone: "error" },
      status: { icon: "AlertCircle", label: subtitle },
    };
  }

  const hasBlockingError =
    activeInstances.some((inst) => inst.phase === "uncertain") ||
    visibleThreads.some((thread) => isBlockingFailure(thread, skippedThreadIds));

  if (hasBlockingError) {
    const subtitle = "Failed · Needs recovery";

    return {
      presence: "error",
      subtitle,
      indicator: "unread-error",
      badge: { label: "Failed", tone: "error" },
      status: { icon: "AlertCircle", label: subtitle },
    };
  }

  const activeThread = visibleThreads.find(
    (thread) =>
      isThreadRunning(thread, activeStepThreadIds) ||
      thread.indicator === "runtime" ||
      thread.indicator === "working-draft",
  );

  if (runningStepLabel !== null || activeThread !== undefined) {
    const stepText =
      runningStepLabel ?? activeThread?.displayTitle ?? primaryInstance?.stateTitle ?? "Working";

    const subtitle = `Running · ${stepText}`;

    return {
      presence: "running",
      subtitle,
      indicator: "runtime",
      badge:
        undismissedSkippedCount > 0
          ? { label: `${undismissedSkippedCount} skipped`, tone: "warning" }
          : undefined,
      status: { icon: "Play", label: subtitle },
    };
  }

  if (undismissedSkippedCount > 0) {
    const isPaused = activeInstances.some((inst) => inst.lifecycle === "paused");
    const isWatching = activeInstances.some((inst) => inst.lifecycle === "running");
    const lead = isPaused ? "Paused" : isWatching ? "Watching" : "Active";
    const subtitle = primaryInstance?.stateTitle ? `${lead} · ${primaryInstance.stateTitle}` : lead;

    return {
      presence: "warning",
      subtitle,
      indicator: "dependency-failed",
      badge: { label: `${undismissedSkippedCount} skipped`, tone: "warning" },
      status: { icon: "AlertTriangle", label: subtitle },
    };
  }

  if (activeInstances.some((inst) => inst.lifecycle === "running")) {
    const subtitle = primaryInstance?.stateTitle
      ? `Watching · ${primaryInstance.stateTitle}`
      : "Watching";

    return {
      presence: "watching",
      subtitle,
      indicator: "callback-waiting",
      badge: undefined,
      status: { icon: "Play", label: subtitle },
    };
  }

  if (activeInstances.some((inst) => inst.lifecycle === "paused")) {
    const subtitle = primaryInstance?.stateTitle
      ? `Paused · ${primaryInstance.stateTitle}`
      : "Paused";

    return {
      presence: "paused",
      subtitle,
      indicator: undefined,
      badge: undefined,
      status: { icon: "Pause", label: subtitle },
    };
  }

  if (activeInstances.some((inst) => inst.lifecycle === "stopping")) {
    const subtitle = "Stopping";

    return {
      presence: "paused",
      subtitle,
      indicator: undefined,
      badge: undefined,
      status: { icon: "Square", label: subtitle },
    };
  }

  return {
    presence: "idle",
    subtitle: "Idle",
    indicator: undefined,
    badge: undefined,
    status: undefined,
  };
}

function buildStepSidebarItem(args: {
  machineItemId: string;
  instanceId: string;
  step: SidebarStep;
  thread: PluginSidebarThread;
  activeStepThreadIds: ReadonlySet<string>;
  dismissSkippedException?: (input: { instanceId: string; invocationId: string }) => Promise<void>;
}) {
  const { machineItemId, instanceId, step, thread, activeStepThreadIds, dismissSkippedException } =
    args;

  const isRunning = activeStepThreadIds.has(step.threadId) || thread.status === "active";
  const isUndismissedSkip = step.skipped && step.dismissedAt === null;

  const isAttention =
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input" ||
    thread.indicator === "input-welcome";

  const isBlockingError =
    !step.skipped &&
    (thread.indicator === "unread-error" || thread.indicator === "dependency-failed");

  const indicator: PluginSidebarThreadIndicator | undefined = isUndismissedSkip
    ? "dependency-failed"
    : thread.indicator;

  const label = step.attempt > 1 ? `${step.stateTitle} · try ${step.attempt}` : step.stateTitle;

  const item: ExperimentalProjectSidebarItem = {
    id: `${machineItemId}:t:${step.threadId}`,
    label,
    icon: "MessageCircle",
    href: thread.href,
    threadId: step.threadId,
    ...(indicator !== undefined && { indicator }),
    ...(thread.isUnread && { unread: true }),
  };

  if (isUndismissedSkip) {
    item.experimental_badge = { label: "Skipped", tone: "warning" };

    if (step.failureReason) item.experimental_subtitle = step.failureReason;

    if (dismissSkippedException) {
      item.menuItems = [
        {
          id: "dismiss-skipped",
          label: "Dismiss skipped error",
          icon: "Check",
          run: () => dismissSkippedException({ instanceId, invocationId: step.invocationId }),
        },
      ];
    }
  } else if (step.status === "succeeded") {
    item.experimental_subtitle = "Succeeded";
  }

  return { item, isAttention, isBlockingError, isRunning, isUndismissedSkip };
}

function buildMachineCycles(args: {
  machineItemId: string;
  machineHref: string;
  machine: SidebarMachine;
  threadById: ReadonlyMap<string, PluginSidebarThread>;
  activeStepThreadIds: ReadonlySet<string>;
  dismissSkippedException?: (input: { instanceId: string; invocationId: string }) => Promise<void>;
}) {
  const {
    machineItemId,
    machineHref,
    machine,
    threadById,
    activeStepThreadIds,
    dismissSkippedException,
  } = args;

  const entries: CycleEntry[] = [];
  const seenStepThreads = new Set<string>();
  const cycleThreadIds = new Set<string>();
  let runningStepLabel: string | null = null;

  for (const instance of machine.instances) {
    for (const cycle of instance.cycles ?? []) {
      const stepItems: ExperimentalProjectSidebarItem[] = [];
      let hasAttention = false;
      let hasBlockingFailure = false;
      let hasRunning = false;
      let hasSkippedWarning = false;
      let hasUnread = false;
      let runningStep: SidebarStep | null = null;

      for (const step of cycle.steps) {
        const thread = threadById.get(step.threadId);

        if (thread === undefined || seenStepThreads.has(step.threadId)) continue;
        seenStepThreads.add(step.threadId);
        cycleThreadIds.add(step.threadId);

        const built = buildStepSidebarItem({
          machineItemId,
          instanceId: instance.instanceId,
          step,
          thread,
          activeStepThreadIds,
          dismissSkippedException,
        });

        stepItems.push(built.item);
        hasAttention ||= built.isAttention;
        hasBlockingFailure ||= built.isBlockingError;
        hasRunning ||= built.isRunning;
        hasSkippedWarning ||= built.isUndismissedSkip;
        hasUnread ||= thread.isUnread;

        if (built.isRunning && runningStep === null) {
          runningStep = step;
          runningStepLabel ??= `${cycle.label} · ${step.stateTitle}`;
        }
      }

      if (stepItems.length === 0) continue;

      entries.push({
        instanceId: instance.instanceId,
        cycle,
        runningStep,
        children: stepItems,
        hasAttention,
        hasBlockingFailure,
        hasRunning,
        hasSkippedWarning,
        hasUnread,
        sortOrder: cycle.updatedAt,
      });
    }
  }

  entries.sort((left, right) => {
    const leftPriority =
      left.hasAttention || left.hasBlockingFailure
        ? 0
        : left.hasRunning
          ? 1
          : left.hasSkippedWarning
            ? 2
            : 3;

    const rightPriority =
      right.hasAttention || right.hasBlockingFailure
        ? 0
        : right.hasRunning
          ? 1
          : right.hasSkippedWarning
            ? 2
            : 3;

    if (leftPriority !== rightPriority) return leftPriority - rightPriority;

    if (right.sortOrder !== left.sortOrder) return right.sortOrder - left.sortOrder;

    return left.cycle.key.localeCompare(right.cycle.key);
  });

  const shown = entries.slice(0, MAX_DISPLAYED_CYCLES);

  const hasActiveOrIssueCycle = shown.some(
    (entry) =>
      entry.hasAttention || entry.hasBlockingFailure || entry.hasRunning || entry.hasSkippedWarning,
  );

  const seenCycleIds = new Set<string>();

  const cycleItems: ExperimentalProjectSidebarItem[] = shown.map((entry) => {
    const baseCycleId = `${machineItemId}:i:${entry.instanceId}:c:${entry.cycle.key}`;
    let cycleId = baseCycleId;
    let suffix = 2;

    while (seenCycleIds.has(cycleId)) {
      cycleId = `${baseCycleId}:${suffix++}`;
    }

    seenCycleIds.add(cycleId);

    const cycleIndicator: PluginSidebarThreadIndicator | undefined = entry.hasAttention
      ? "waiting-for-input"
      : entry.hasBlockingFailure
        ? "unread-error"
        : entry.hasRunning
          ? "runtime"
          : entry.hasSkippedWarning
            ? "dependency-failed"
            : undefined;

    const cycleBadge: ExperimentalProjectSidebarItem["experimental_badge"] | undefined =
      entry.hasAttention || entry.hasBlockingFailure
        ? { label: "Attention", tone: "error" }
        : entry.hasRunning
          ? { label: "Running", tone: "info" }
          : entry.hasSkippedWarning
            ? { label: "Skipped", tone: "warning" }
            : undefined;

    const expandByDefault =
      entry.hasAttention || entry.hasBlockingFailure || entry.hasRunning || entry.hasSkippedWarning;

    const item: ExperimentalProjectSidebarItem = {
      id: cycleId,
      label: entry.cycle.label,
      icon: "GitBranch",
      href: machineHref,
      experimental_clickToToggle: true,
      experimental_defaultCollapsed: !expandByDefault,
      count: entry.children.length,
      children: entry.children,
      ...(entry.cycle.title && { experimental_subtitle: entry.cycle.title }),
      ...(cycleIndicator !== undefined && { indicator: cycleIndicator }),
      ...(cycleBadge !== undefined && { experimental_badge: cycleBadge }),
      ...(entry.hasUnread && { unread: true }),
    };

    return item;
  });

  return { cycleItems, cycleThreadIds, runningStepLabel, hasActiveOrIssueCycle };
}

export interface BuildStateMachineSidebarGroupsInput {
  projects: readonly PluginSidebarProject[];
  machines: readonly SidebarMachine[];
  threads: readonly PluginSidebarThread[];
  pluginId: string;
  openMachine: (subPath: string) => void;
  openThread: (threadId: string) => void;
  dismissSkippedException?: (input: { instanceId: string; invocationId: string }) => Promise<void>;
}

export function buildStateMachineSidebarGroups({
  projects,
  machines,
  threads,
  pluginId,
  openMachine,
  openThread,
  dismissSkippedException,
}: BuildStateMachineSidebarGroupsInput): ExperimentalProjectSidebarGroup[] {
  const groups: ExperimentalProjectSidebarGroup[] = [];

  for (const project of projects) {
    const projectThreads = threads.filter(
      (thread) => thread.projectId === project.id && !thread.isArchived && !thread.isHidden,
    );

    const threadById = new Map(projectThreads.map((thread) => [thread.id, thread]));

    const ranked: {
      item: ExperimentalProjectSidebarItem;
      hasAttention: boolean;
      hasActive: boolean;
      updatedAt: number;
      name: string;
    }[] = [];

    for (const machine of machines) {
      if (machine.projectId !== project.id) continue;

      const homeThreadIds = new Set<string>();
      const directStepThreadIds = new Set<string>();
      const activeStepThreadIds = new Set<string>();
      const attentionHomeThreadIds = new Set<string>();
      const skippedThreadIds = new Set<string>();
      let undismissedSkippedCount = 0;

      for (const instance of machine.instances) {
        undismissedSkippedCount += instance.skippedExceptionCount ?? 0;

        for (const stepThreadId of instance.stepThreadIds) directStepThreadIds.add(stepThreadId);

        for (const activeThreadId of instance.activeStepThreadIds)
          activeStepThreadIds.add(activeThreadId);

        for (const cycle of instance.cycles ?? []) {
          for (const step of cycle.steps) {
            directStepThreadIds.add(step.threadId);

            if (step.skipped) skippedThreadIds.add(step.threadId);
          }
        }

        if (instance.homeThreadId !== null) {
          homeThreadIds.add(instance.homeThreadId);

          const stepAttentionCount = instance.stepThreadIds.filter((stepId) => {
            const stepThread = threadById.get(stepId);

            return (
              stepThread !== undefined &&
              isBlockingAttention(stepThread, NO_THREADS, skippedThreadIds)
            );
          }).length;

          if (instance.openAttentionCount > stepAttentionCount)
            attentionHomeThreadIds.add(instance.homeThreadId);
        }
      }

      const visibleThreads = projectThreads.filter(
        (thread) =>
          homeThreadIds.has(thread.id) ||
          directStepThreadIds.has(thread.id) ||
          (thread.parentThreadId !== null && homeThreadIds.has(thread.parentThreadId)),
      );

      const activeInstances = machine.instances.filter((instance) =>
        ACTIVE_LIFECYCLES.has(instance.lifecycle),
      );

      if (
        activeInstances.length === 0 &&
        machine.openAttentionCount === 0 &&
        visibleThreads.length === 0
      ) {
        continue;
      }

      const primaryInstance = selectPrimaryInstance(machine.instances);

      const machineSubPath = formatRoute({ screen: "machine", machineId: machine.machineId });

      const graphSubPath = primaryInstance
        ? formatRoute({
            screen: "instance",
            machineId: machine.machineId,
            instanceId: primaryInstance.instanceId,
            view: "graph",
            selection: null,
          })
        : formatRoute({ screen: "graph", machineId: machine.machineId });

      const machineHref = `/plugins/${encodeURIComponent(pluginId)}/${PANEL_PATH}/${machineSubPath}`;
      const itemId = `sm:${machine.machineId}`;

      const { cycleItems, cycleThreadIds, runningStepLabel, hasActiveOrIssueCycle } =
        buildMachineCycles({
          machineItemId: itemId,
          machineHref,
          machine,
          threadById,
          activeStepThreadIds,
          dismissSkippedException,
        });

      // Fallback list for non-home step threads that belong to an older fixture or manual subchat without cycles.
      const uncycledChildren: ExperimentalProjectSidebarItem[] = visibleThreads
        .filter((thread) => !homeThreadIds.has(thread.id) && !cycleThreadIds.has(thread.id))
        .sort((left, right) => {
          const leftAtt = isBlockingAttention(left, attentionHomeThreadIds, skippedThreadIds)
            ? 0
            : 1;

          const rightAtt = isBlockingAttention(right, attentionHomeThreadIds, skippedThreadIds)
            ? 0
            : 1;

          if (leftAtt !== rightAtt) return leftAtt - rightAtt;

          const leftRun = isThreadRunning(left, activeStepThreadIds) ? 0 : 1;
          const rightRun = isThreadRunning(right, activeStepThreadIds) ? 0 : 1;

          if (leftRun !== rightRun) return leftRun - rightRun;

          if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;

          return left.id.localeCompare(right.id);
        })
        .map((thread) => ({
          id: `${itemId}:t:${thread.id}`,
          label: thread.displayTitle,
          icon: "MessageCircle",
          href: thread.href,
          threadId: thread.id,
          indicator: thread.indicator,
          ...(thread.isUnread && { unread: true }),
        }));

      const children = [...cycleItems, ...uncycledChildren];

      const presentation = resolveCoworkerPresentation({
        machine,
        primaryInstance,
        activeInstances,
        visibleThreads,
        activeStepThreadIds,
        skippedThreadIds,
        undismissedSkippedCount,
        runningStepLabel,
      });

      const homeCandidates = [...homeThreadIds];

      if (primaryInstance?.homeThreadId) homeCandidates.unshift(primaryInstance.homeThreadId);

      const primaryHomeId = homeCandidates.find((threadId) => threadById.has(threadId));

      const menuItems: ExperimentalProjectSidebarMenuItem[] = [
        {
          id: "open-graph",
          label: "Open graph",
          icon: "Workflow",
          run: () => openMachine(graphSubPath),
        },
      ];

      if (primaryHomeId) {
        menuItems.push({
          id: "open-home-chat",
          label: "Open home chat",
          icon: "MessageCircle",
          run: () => openThread(primaryHomeId),
        });
      }

      const hasBlockingWork =
        machine.openAttentionCount > 0 ||
        visibleThreads.some((thread) =>
          isBlockingAttention(thread, attentionHomeThreadIds, skippedThreadIds),
        );

      const hasActiveWork =
        activeInstances.some((inst) => inst.lifecycle === "running") ||
        visibleThreads.some((thread) => isThreadRunning(thread, activeStepThreadIds));

      const item: ExperimentalProjectSidebarItem = {
        id: itemId,
        label: machine.name,
        icon: "Workflow",
        href: machineHref,
        experimental_presentation: "coworker",
        experimental_inboxScope: "group",
        experimental_presence: presentation.presence,
        experimental_subtitle: presentation.subtitle,
        menuItems,
        ...(primaryHomeId && { threadId: primaryHomeId }),
        ...(presentation.status !== undefined && { status: presentation.status }),
        ...(presentation.indicator !== undefined && { indicator: presentation.indicator }),
        ...(presentation.badge !== undefined && { experimental_badge: presentation.badge }),
        ...(visibleThreads.length > 0 && {
          experimental_claimedThreadIds: visibleThreads.map((thread) => thread.id),
        }),
        ...(children.length > 0 && {
          experimental_defaultCollapsed: !(
            hasActiveOrIssueCycle ||
            hasBlockingWork ||
            undismissedSkippedCount > 0
          ),
          count: children.length,
          children,
        }),
        ...(visibleThreads.some((thread) => thread.isUnread) && { unread: true }),
      };

      const updatedAt = Math.max(
        machine.updatedAt,
        ...machine.instances.map((instance) => instance.updatedAt),
        ...visibleThreads.map((thread) => thread.updatedAt),
      );

      ranked.push({
        item,
        hasAttention: hasBlockingWork || undismissedSkippedCount > 0,
        hasActive: hasActiveWork,
        updatedAt,
        name: machine.name,
      });
    }

    if (ranked.length === 0) continue;

    ranked.sort((left, right) => {
      if (left.hasAttention !== right.hasAttention) return left.hasAttention ? -1 : 1;

      if (left.hasActive !== right.hasActive) return left.hasActive ? -1 : 1;

      if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;

      return left.name.localeCompare(right.name);
    });

    groups.push({
      projectId: project.id,
      items: ranked.map((entry) => entry.item),
    });
  }

  return groups;
}

export const stateMachinesSidebarItems: ExperimentalProjectSidebarItemsRegistration = {
  id: "state-machines",
  useItems({ projects }) {
    const client = useSmClient();
    useLiveRefresh(sidebarStore);

    const machinesQuery = useStoreQuery<readonly SidebarMachine[]>(
      sidebarStore,
      SIDEBAR_MACHINES_KEY,
      () => client.call("sm_sidebar_list", { projectId: null, limit: 200 }),
    );

    const { threads } = experimental_useSidebarThreads({
      experimental_lifecycles: ["active", "shelved"],
    });

    const pluginId = experimental_usePluginId();
    const navigate = experimental_useAppNavigate();
    const machines = machinesQuery.data;

    return useMemo(() => {
      if (machines === undefined || machines.length === 0) return [];

      return buildStateMachineSidebarGroups({
        projects,
        machines,
        threads,
        pluginId,
        openMachine: (subPath) => {
          navigate.toPluginPanel(PANEL_PATH, { subPath });
        },
        openThread: (threadId) => {
          navigate.toThread(threadId, { experimental_userInitiated: true });
        },
        dismissSkippedException: async (input) => {
          await client.call("sm_exception_dismiss", input);
          await sidebarStore.fetch(SIDEBAR_MACHINES_KEY);
        },
      });
    }, [client, machines, navigate, pluginId, projects, threads]);
  },
};

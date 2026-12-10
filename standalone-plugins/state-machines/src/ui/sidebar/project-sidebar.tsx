import {
  experimental_useAppNavigate,
  type ExperimentalProjectSidebarItem,
  type ExperimentalProjectSidebarSummaryBadge,
  type PluginSidebarProject,
  type PluginSidebarThread,
  type PluginSidebarThreadIndicator,
  experimental_usePluginId,
  experimental_useSidebarThreads,
  type ExperimentalProjectSidebarGroup,
  type ExperimentalProjectSidebarItemsRegistration,
  type ExperimentalProjectSidebarMenuItem,
} from "@omnyo/plugin-sdk/app";
import { useMemo } from "react";

import { cleanSubjectTitle } from "../../subject.js";
import { useSmClient } from "../data/client.js";
import type { SidebarCycle, SidebarInstance, SidebarMachine } from "../data/contract.js";
import { QueryStore, useLiveRefresh, useStoreQuery } from "../data/query.js";
import { formatRoute, PANEL_PATH } from "../routes.js";

const sidebarStore = new QueryStore();

export function refreshSidebarStore(): void {
  sidebarStore.refetchAll();
}

const SIDEBAR_MACHINES_KEY = "sidebar:machines";

const ACTIVE_LIFECYCLES = new Set<SidebarInstance["lifecycle"]>(["running", "paused", "stopping"]);

const ACTIVE_STEP_STATUSES = new Set<string>([
  "pending",
  "dispatching",
  "running",
  "result-ready",
  "cancel-requested",
  "uncertain",
]);

const MAX_DISPLAYED_CYCLES = 15;

const NO_THREADS: ReadonlySet<string> = new Set();

type SidebarStep = SidebarCycle["steps"][number];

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
    thread.indicator === "runtime" ||
    thread.indicator === "working-draft" ||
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

function resolvePresence(args: {
  checkoffCount: number;
  blockedCount: number;
  hasRunning: boolean;
  activeInstances: readonly SidebarInstance[];
}): NonNullable<ExperimentalProjectSidebarItem["experimental_presence"]> {
  if (args.blockedCount > 0) return "attention";

  if (args.checkoffCount > 0) return "watching";

  if (args.hasRunning) return "running";

  if (args.activeInstances.some((inst) => inst.lifecycle === "running")) return "watching";

  if (
    args.activeInstances.some(
      (inst) => inst.lifecycle === "paused" || inst.lifecycle === "stopping",
    )
  ) {
    return "paused";
  }

  return "idle";
}

function stepStopReason(step: SidebarStep): string {
  const prefix = step.stateId === "reproduce" ? "Replication" : "Step";
  const reason = step.failureReason?.replace(/\s+/g, " ").trim() ?? "";

  if (step.status === "timed-out" || /^timed out[.!]?$/i.test(reason)) {
    return `${prefix} timed out`;
  }

  if (/not authenticated with .*hardware keys?/i.test(reason)) {
    return "Hardware key required";
  }

  if (/flagged for possible cybersecurity risk/i.test(reason)) {
    return "Provider cybersecurity block";
  }

  const usageLimitAt = /hit your usage limit.*try again at\s+([^.]+)/i.exec(reason);

  if (usageLimitAt) {
    const when = (usageLimitAt[1] ?? "")
      .replace(/,\s*\d{4}\b/, "")
      .replace(/\s+/g, " ")
      .trim();

    return when ? `Usage limit until ${when}` : "Usage limit reached";
  }

  if (/hit your usage limit|usage limit reached/i.test(reason)) {
    return "Usage limit reached";
  }

  if (reason) return reason;

  return step.status === "uncertain" ? `${prefix} outcome unknown` : `${prefix} failed`;
}

function formatCycleLabel(cycle: SidebarCycle): string {
  const label = cycle.label.trim();
  const title = cleanSubjectTitle(cycle.title) ?? "";

  if (!title || title === label) return label;

  if (label.startsWith("ent_") || label.startsWith("run_")) return title;

  return `${label} · ${title}`;
}

interface CycleEntry {
  label: string;
  stopReason: string | null;
  instanceId: string;
  cycle: SidebarCycle;
  rowState: "checkoff" | "needs-input" | "running" | "done";
  completedAt: number | null;
  sortOrder: number;
  hasUnread: boolean;
  latestThreadId: string | null;
  undismissedSkippedStep: SidebarStep | null;
}

interface CycleClassification {
  label: string;
  stopReason: string | null;
  rowState: "checkoff" | "needs-input" | "running" | "done";
  completedAt: number | null;
  sortOrder: number;
  hasUnread: boolean;
  latestThreadId: string | null;
  undismissedSkippedStep: SidebarStep | null;
  threadIds: string[];
}

function classifyCycle(args: {
  instance: SidebarInstance;
  cycle: SidebarCycle;
  threadById: ReadonlyMap<string, PluginSidebarThread>;
  activeStepThreadIds: ReadonlySet<string>;
}): CycleClassification {
  const { instance, cycle, threadById, activeStepThreadIds } = args;
  let hasThreadAttention = false;
  let hasThreadFailure = false;
  let hasThreadRunning = false;
  let hasUnread = false;
  let latestThreadUpdatedAt = 0;
  let latestThreadId: string | null = null;
  let undismissedSkippedStep: SidebarStep | null = null;
  const threadIds: string[] = [];

  for (const step of cycle.steps) {
    threadIds.push(step.threadId);
    latestThreadId = step.threadId;

    if (step.skipped && step.dismissedAt === null) undismissedSkippedStep = step;

    const thread = threadById.get(step.threadId);

    if (thread === undefined) continue;

    hasUnread ||= thread.isUnread;
    latestThreadUpdatedAt = Math.max(latestThreadUpdatedAt, thread.updatedAt);

    if (
      thread.hasPendingInteraction ||
      thread.indicator === "waiting-for-input" ||
      thread.indicator === "input-welcome"
    ) {
      hasThreadAttention = true;
    }

    if (
      !step.skipped &&
      (thread.indicator === "unread-error" || thread.indicator === "dependency-failed")
    ) {
      hasThreadFailure = true;
    }

    if (isThreadRunning(thread, activeStepThreadIds)) {
      hasThreadRunning = true;
    }
  }

  const hasActiveStep = cycle.steps.some((step) => ACTIVE_STEP_STATUSES.has(step.status));

  const problemStep = cycle.steps.findLast(
    (step) =>
      step.dismissedAt === null &&
      (step.skipped ||
        ((step.status === "failed" || step.status === "timed-out" || step.status === "uncertain") &&
          !cycle.steps.some(
            (later) =>
              later.stateId === step.stateId &&
              later.attempt > step.attempt &&
              (later.status === "succeeded" || ACTIVE_STEP_STATUSES.has(later.status)),
          ))),
  );

  const attentionKind = cycle.attentionKind ?? null;

  const isNeedsInput =
    attentionKind === "needs-input" ||
    hasThreadAttention ||
    hasThreadFailure ||
    problemStep !== undefined ||
    undismissedSkippedStep !== null;

  const isCheckoff = !isNeedsInput && attentionKind === "checkoff";

  const isRunning =
    !isNeedsInput &&
    !isCheckoff &&
    (hasActiveStep ||
      hasThreadRunning ||
      (cycle.completedAt === null &&
        instance.lifecycle === "running" &&
        instance.phase !== "waiting"));

  const rowState: CycleEntry["rowState"] = isNeedsInput
    ? "needs-input"
    : isCheckoff
      ? "checkoff"
      : isRunning
        ? "running"
        : "done";

  const completedAt =
    rowState === "done"
      ? (cycle.completedAt ?? (latestThreadUpdatedAt > 0 ? latestThreadUpdatedAt : cycle.updatedAt))
      : null;

  const result = {
    label: formatCycleLabel(cycle),
    stopReason: problemStep ? stepStopReason(problemStep) : null,
    rowState,
    completedAt,
    sortOrder: Math.max(cycle.updatedAt, latestThreadUpdatedAt),
    hasUnread,
    latestThreadId,
    undismissedSkippedStep,
    threadIds,
  };

  return result;
}

function rowIcon(rowState: CycleEntry["rowState"]): string {
  switch (rowState) {
    case "checkoff":
      return "CircleCheck";
    case "needs-input":
      return "AlertTriangle";
    case "running":
      return "Loading";
    case "done":
      return "Check";
  }
}

function rowIndicator(rowState: CycleEntry["rowState"]): PluginSidebarThreadIndicator | undefined {
  switch (rowState) {
    case "needs-input":
      return "waiting-for-input";
    case "running":
      return "runtime";
    default:
      return undefined;
  }
}

function buildCycleSidebarItem(args: {
  itemId: string;
  pluginId: string;
  machineId: string;
  entry: CycleEntry;
  openThread: (threadId: string) => void;
  dismissSkippedException?: (input: { instanceId: string; invocationId: string }) => Promise<void>;
}): ExperimentalProjectSidebarItem {
  const { itemId, pluginId, machineId, entry, openThread, dismissSkippedException } = args;

  const subPath = formatRoute({
    screen: "run",
    machineId,
    instanceId: entry.instanceId,
    cycleKey: entry.cycle.key,
  });

  const href = `/plugins/${encodeURIComponent(pluginId)}/${PANEL_PATH}/${subPath}`;
  const menuItems: ExperimentalProjectSidebarMenuItem[] = [];

  if (entry.latestThreadId !== null) {
    const latestThreadId = entry.latestThreadId;
    menuItems.push({
      id: "open-latest-chat",
      label: "Open step chat",
      icon: "MessageCircle",
      run: () => openThread(latestThreadId),
    });
  }

  if (entry.undismissedSkippedStep !== null && dismissSkippedException !== undefined) {
    const skippedInvocationId = entry.undismissedSkippedStep.invocationId;
    menuItems.push({
      id: "dismiss-skipped",
      label: "Dismiss skipped warning",
      icon: "Check",
      run: () =>
        dismissSkippedException({
          instanceId: entry.instanceId,
          invocationId: skippedInvocationId,
        }),
    });
  }

  const indicator = rowIndicator(entry.rowState);

  return {
    id: itemId,
    label: entry.label,
    ...(entry.stopReason !== null && { experimental_subtitle: entry.stopReason }),
    icon: rowIcon(entry.rowState),
    href,
    experimental_rowState: entry.rowState,
    ...(entry.rowState === "done" &&
      entry.completedAt !== null && {
        experimental_completedAt: entry.completedAt,
        status: { icon: "Check", label: String(entry.completedAt) },
      }),
    ...(entry.completedAt !== null &&
      entry.rowState !== "done" && { experimental_completedAt: entry.completedAt }),
    ...(indicator !== undefined && { indicator }),
    ...(entry.hasUnread && entry.rowState !== "done" && { unread: true }),
    ...(menuItems.length > 0 && { menuItems }),
  };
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

            if (step.skipped && step.dismissedAt === null) skippedThreadIds.add(step.threadId);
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

      const hasThreadWork = visibleThreads.some(
        (thread) =>
          isBlockingAttention(thread, attentionHomeThreadIds, skippedThreadIds) ||
          isThreadRunning(thread, activeStepThreadIds),
      );

      if (
        activeInstances.length === 0 &&
        machine.openAttentionCount === 0 &&
        undismissedSkippedCount === 0 &&
        !hasThreadWork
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

      const activeEntries: CycleEntry[] = [];
      const finishedEntries: CycleEntry[] = [];
      const cycleThreadIds = new Set<string>();

      for (const instance of machine.instances) {
        for (const cycle of instance.cycles ?? []) {
          const classified = classifyCycle({
            instance,
            cycle,
            threadById,
            activeStepThreadIds,
          });

          if (cycle.steps.length === 0 && classified.threadIds.length === 0) continue;

          for (const id of classified.threadIds) cycleThreadIds.add(id);

          const entry: CycleEntry = {
            instanceId: instance.instanceId,
            cycle,
            label: classified.label,
            stopReason: classified.stopReason,
            rowState: classified.rowState,
            completedAt: classified.completedAt,
            sortOrder: classified.sortOrder,
            hasUnread: classified.hasUnread,
            latestThreadId: classified.latestThreadId,
            undismissedSkippedStep: classified.undismissedSkippedStep,
          };

          if (entry.rowState === "done") finishedEntries.push(entry);
          else activeEntries.push(entry);
        }
      }

      activeEntries.sort((left, right) => {
        const rank = (state: CycleEntry["rowState"]) =>
          state === "checkoff" ? 0 : state === "needs-input" ? 1 : 2;

        const diff = rank(left.rowState) - rank(right.rowState);

        if (diff !== 0) return diff;

        if (right.sortOrder !== left.sortOrder) return right.sortOrder - left.sortOrder;

        return left.cycle.key.localeCompare(right.cycle.key);
      });

      finishedEntries.sort(
        (left, right) =>
          (right.completedAt ?? right.sortOrder) - (left.completedAt ?? left.sortOrder) ||
          left.cycle.key.localeCompare(right.cycle.key),
      );

      const seenCycleIds = new Set<string>();

      const uniqueCycleId = (instanceId: string, key: string) => {
        const base = `${itemId}:i:${instanceId}:c:${key}`;
        let candidate = base;
        let suffix = 2;

        while (seenCycleIds.has(candidate)) {
          candidate = `${base}:${suffix++}`;
        }

        seenCycleIds.add(candidate);

        return candidate;
      };

      const activeCycleItems = activeEntries.slice(0, MAX_DISPLAYED_CYCLES).map((entry) =>
        buildCycleSidebarItem({
          itemId: uniqueCycleId(entry.instanceId, entry.cycle.key),
          pluginId,
          machineId: machine.machineId,
          entry,
          openThread,
          dismissSkippedException,
        }),
      );

      const finishedCycleItems = finishedEntries.slice(0, MAX_DISPLAYED_CYCLES).map((entry) =>
        buildCycleSidebarItem({
          itemId: uniqueCycleId(entry.instanceId, entry.cycle.key),
          pluginId,
          machineId: machine.machineId,
          entry,
          openThread,
          dismissSkippedException,
        }),
      );

      const uncycledActive: ExperimentalProjectSidebarItem[] = [];
      const uncycledFinished: ExperimentalProjectSidebarItem[] = [];

      for (const thread of visibleThreads) {
        if (homeThreadIds.has(thread.id) || cycleThreadIds.has(thread.id)) continue;

        const isAtt = isBlockingAttention(thread, attentionHomeThreadIds, skippedThreadIds);
        const isRun = isThreadRunning(thread, activeStepThreadIds);

        if (isAtt || isRun) {
          const rowState = isAtt ? "needs-input" : "running";
          uncycledActive.push({
            id: `${itemId}:t:${thread.id}`,
            label: thread.displayTitle,
            icon: rowIcon(rowState),
            href: thread.href,
            experimental_rowState: rowState,
            ...(rowIndicator(rowState) !== undefined && { indicator: rowIndicator(rowState) }),
            ...(thread.isUnread && { unread: true }),
          });
        } else {
          uncycledFinished.push({
            id: `${itemId}:t:${thread.id}`,
            label: thread.displayTitle,
            icon: rowIcon("done"),
            href: thread.href,
            experimental_rowState: "done",
            experimental_completedAt: thread.updatedAt,
            status: { icon: "Check", label: String(thread.updatedAt) },
          });
        }
      }

      const activeChildren = [...activeCycleItems, ...uncycledActive];

      const finishedChildren = [...finishedCycleItems, ...uncycledFinished].slice(
        0,
        MAX_DISPLAYED_CYCLES,
      );

      const cycleCheckoffs = activeEntries.filter((entry) => entry.rowState === "checkoff").length;
      const cycleBlocked = activeEntries.filter((entry) => entry.rowState === "needs-input").length;
      const checkoffCount = Math.max(machine.openCheckoffCount ?? 0, cycleCheckoffs);

      const blockedCount = Math.max(
        machine.openBlockedCount ?? 0,
        cycleBlocked +
          uncycledActive.filter((item) => item.experimental_rowState === "needs-input").length,
      );

      if (activeChildren.length === 0 && (checkoffCount > 0 || blockedCount > 0)) {
        const syntheticState: "checkoff" | "needs-input" =
          checkoffCount > 0 ? "checkoff" : "needs-input";

        activeChildren.push({
          id: `${itemId}:gate`,
          label:
            primaryInstance?.stateTitle ??
            (checkoffCount > 0 ? "Ready to check off" : "Needs input"),
          icon: rowIcon(syntheticState),
          href: machineHref,
          experimental_rowState: syntheticState,
          ...(rowIndicator(syntheticState) !== undefined && {
            indicator: rowIndicator(syntheticState),
          }),
        });
      }

      const summaryBadges: ExperimentalProjectSidebarSummaryBadge[] = [];

      if (checkoffCount > 0) {
        summaryBadges.push({
          count: checkoffCount,
          tone: "success",
          label: `${checkoffCount} ready to check off`,
        });
      }

      if (blockedCount > 0) {
        summaryBadges.push({
          count: blockedCount,
          tone: "warning",
          label: `${blockedCount} needs input or skipped`,
        });
      }

      const hasRunningWork =
        activeChildren.some((item) => item.experimental_rowState === "running") ||
        visibleThreads.some((thread) => isThreadRunning(thread, activeStepThreadIds));

      const presence = resolvePresence({
        checkoffCount,
        blockedCount,
        hasRunning: hasRunningWork,
        activeInstances,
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

      const claimedIds = visibleThreads.map((thread) => thread.id);

      const combinedChildren = [...activeChildren, ...finishedChildren];

      const item: ExperimentalProjectSidebarItem = {
        id: itemId,
        label: machine.name,
        icon: "Workflow",
        href: machineHref,
        experimental_presentation: "coworker",
        experimental_inboxScope: "group",
        experimental_presence: presence,
        menuItems,
        ...(primaryHomeId && { threadId: primaryHomeId }),
        ...(summaryBadges.length > 0 && { experimental_summaryBadges: summaryBadges }),
        ...(claimedIds.length > 0 && { experimental_claimedThreadIds: claimedIds }),
        ...(combinedChildren.length > 0 && { children: combinedChildren }),
        ...(activeChildren.some((child) => child.unread === true) && { unread: true }),
      };

      const updatedAt = Math.max(
        machine.updatedAt,
        ...machine.instances.map((instance) => instance.updatedAt),
        ...visibleThreads.map((thread) => thread.updatedAt),
      );

      ranked.push({
        item,
        hasAttention: checkoffCount > 0 || blockedCount > 0,
        hasActive: hasRunningWork || activeInstances.some((inst) => inst.lifecycle === "running"),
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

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

const NO_ATTENTION_THREADS: ReadonlySet<string> = new Set();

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

function isThreadAttention(
  thread: PluginSidebarThread,
  attentionHomeThreadIds: ReadonlySet<string>,
): boolean {
  return (
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input" ||
    thread.indicator === "input-welcome" ||
    thread.indicator === "unread-error" ||
    thread.indicator === "dependency-failed" ||
    attentionHomeThreadIds.has(thread.id)
  );
}

function resolveMachineIndicator(
  machine: SidebarMachine,
  activeInstances: readonly SidebarInstance[],
  visibleThreads: readonly PluginSidebarThread[],
  activeStepThreadIds: ReadonlySet<string>,
): PluginSidebarThreadIndicator | undefined {
  if (
    machine.openAttentionCount > 0 ||
    activeInstances.some((inst) => inst.phase === "needs-person") ||
    visibleThreads.some(
      (thread) => thread.hasPendingInteraction || thread.indicator === "waiting-for-input",
    )
  ) {
    return "waiting-for-input";
  }

  if (visibleThreads.some((thread) => thread.indicator === "unread-error")) {
    return "unread-error";
  }

  if (
    activeInstances.some((inst) => inst.phase === "uncertain") ||
    visibleThreads.some((thread) => thread.indicator === "dependency-failed")
  ) {
    return "dependency-failed";
  }

  if (visibleThreads.some((thread) => thread.indicator === "input-welcome")) {
    return "input-welcome";
  }

  if (
    visibleThreads.some(
      (thread) =>
        isThreadRunning(thread, activeStepThreadIds) ||
        thread.indicator === "runtime" ||
        thread.indicator === "working-draft",
    )
  ) {
    return "runtime";
  }

  if (visibleThreads.some((thread) => thread.indicator === "callback-waiting")) {
    return "callback-waiting";
  }

  return undefined;
}

function resolveMachineStatus(
  activeInstances: readonly SidebarInstance[],
): ExperimentalProjectSidebarItem["status"] {
  if (activeInstances.some((inst) => inst.lifecycle === "running")) {
    return { icon: "Play", label: "Running" };
  }

  if (activeInstances.some((inst) => inst.lifecycle === "paused")) {
    return { icon: "Pause", label: "Paused" };
  }

  if (activeInstances.some((inst) => inst.lifecycle === "stopping")) {
    return { icon: "Square", label: "Stopping" };
  }

  return undefined;
}

export interface BuildStateMachineSidebarGroupsInput {
  projects: readonly PluginSidebarProject[];
  machines: readonly SidebarMachine[];
  threads: readonly PluginSidebarThread[];
  pluginId: string;
  openMachine: (subPath: string) => void;
  openThread: (threadId: string) => void;
}

export function buildStateMachineSidebarGroups({
  projects,
  machines,
  threads,
  pluginId,
  openMachine,
  openThread,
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

      for (const instance of machine.instances) {
        for (const stepThreadId of instance.stepThreadIds) {
          directStepThreadIds.add(stepThreadId);
        }

        for (const activeThreadId of instance.activeStepThreadIds) {
          activeStepThreadIds.add(activeThreadId);
        }

        if (instance.homeThreadId !== null) {
          homeThreadIds.add(instance.homeThreadId);

          const stepAttentionCount = instance.stepThreadIds.filter((stepId) => {
            const stepThread = threadById.get(stepId);

            return stepThread !== undefined && isThreadAttention(stepThread, NO_ATTENTION_THREADS);
          }).length;

          if (instance.openAttentionCount > stepAttentionCount) {
            attentionHomeThreadIds.add(instance.homeThreadId);
          }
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

      const machineSubPath = primaryInstance
        ? formatRoute({
            screen: "instance",
            machineId: machine.machineId,
            instanceId: primaryInstance.instanceId,
            view: "graph",
            selection: null,
          })
        : formatRoute({ screen: "machine", machineId: machine.machineId });

      const machineHref = `/plugins/${encodeURIComponent(pluginId)}/${PANEL_PATH}/${machineSubPath}`;

      const parentIndicator = resolveMachineIndicator(
        machine,
        activeInstances,
        visibleThreads,
        activeStepThreadIds,
      );

      const machineStatus = resolveMachineStatus(activeInstances);

      const openMachineMenuItem: ExperimentalProjectSidebarMenuItem = {
        id: "open-machine",
        label: "Open state machine",
        icon: "Workflow",
        run: () => openMachine(machineSubPath),
      };

      const itemId = `sm:${machine.machineId}`;

      const item: ExperimentalProjectSidebarItem = {
        id: itemId,
        label: machine.name,
        icon: "Workflow",
        href: machineHref,
        menuItems: [openMachineMenuItem],
      };

      if (machineStatus !== undefined) item.status = machineStatus;

      if (visibleThreads.length === 0) {
        if (parentIndicator !== undefined) item.indicator = parentIndicator;
      } else if (visibleThreads.length === 1) {
        const only = visibleThreads[0]!;

        const singleIndicator =
          parentIndicator ?? (only.indicator !== "open" ? only.indicator : undefined);

        item.href = only.href;
        item.threadId = only.id;

        if (singleIndicator !== undefined) item.indicator = singleIndicator;

        if (only.isUnread) item.unread = true;
      } else {
        const sortThreads = (left: PluginSidebarThread, right: PluginSidebarThread) => {
          const leftAttention = isThreadAttention(left, attentionHomeThreadIds) ? 0 : 1;
          const rightAttention = isThreadAttention(right, attentionHomeThreadIds) ? 0 : 1;

          if (leftAttention !== rightAttention) return leftAttention - rightAttention;

          const leftRunning = isThreadRunning(left, activeStepThreadIds) ? 0 : 1;
          const rightRunning = isThreadRunning(right, activeStepThreadIds) ? 0 : 1;

          if (leftRunning !== rightRunning) return leftRunning - rightRunning;

          if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;

          return left.id.localeCompare(right.id);
        };

        const focused = visibleThreads
          .filter(
            (thread) =>
              isThreadAttention(thread, attentionHomeThreadIds) ||
              isThreadRunning(thread, activeStepThreadIds),
          )
          .sort(sortThreads);

        const listed = focused.length > 0 ? focused : [...visibleThreads].sort(sortThreads);
        const listedIds = new Set(listed.map((thread) => thread.id));
        const homeCandidates = [...homeThreadIds];

        if (primaryInstance?.homeThreadId) {
          homeCandidates.unshift(primaryInstance.homeThreadId);
        }

        const unlistedHomeId = homeCandidates.find(
          (threadId) => !listedIds.has(threadId) && threadById.has(threadId),
        );

        const unlistedHome = unlistedHomeId ? threadById.get(unlistedHomeId) : undefined;

        const children: ExperimentalProjectSidebarItem[] = listed.map((thread) => {
          const child: ExperimentalProjectSidebarItem = {
            id: `${itemId}:t:${thread.id}`,
            label: thread.displayTitle,
            icon: "MessageCircle",
            href: thread.href,
            threadId: thread.id,
            indicator: thread.indicator,
          };

          if (thread.isUnread) child.unread = true;

          return child;
        });

        const menuItems: ExperimentalProjectSidebarMenuItem[] = [openMachineMenuItem];

        if (unlistedHome) {
          menuItems.push({
            id: "open-home-chat",
            label: "Open home chat",
            icon: "MessageCircle",
            run: () => openThread(unlistedHome.id),
          });
          item.threadId = unlistedHome.id;
        }

        item.experimental_claimedThreadIds = visibleThreads.map((thread) => thread.id);
        item.experimental_clickToToggle = true;
        item.experimental_defaultCollapsed = true;
        item.count = children.length;
        item.children = children;
        item.menuItems = menuItems;

        if (parentIndicator !== undefined) item.indicator = parentIndicator;

        if (visibleThreads.some((thread) => thread.isUnread)) item.unread = true;
      }

      const updatedAt = Math.max(
        machine.updatedAt,
        ...machine.instances.map((instance) => instance.updatedAt),
        ...visibleThreads.map((thread) => thread.updatedAt),
      );

      ranked.push({
        item,
        hasAttention:
          machine.openAttentionCount > 0 ||
          visibleThreads.some((thread) => isThreadAttention(thread, attentionHomeThreadIds)),
        hasActive: activeInstances.length > 0,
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
      });
    }, [machines, navigate, pluginId, projects, threads]);
  },
};

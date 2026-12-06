import type { PluginSidebarProject, PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { describe, expect, test, vi } from "vitest";

import type { SidebarMachine } from "../../src/ui/data/contract.js";
import { buildStateMachineSidebarGroups } from "../../src/ui/sidebar/project-sidebar.js";

function makeProject(id = "proj_1", name = "Omnyo"): PluginSidebarProject {
  return {
    id,
    name,
    isPersonal: false,
    href: `/projects/${id}`,
    settingsHref: `/projects/${id}/settings`,
  };
}

function makeThread(overrides: Partial<PluginSidebarThread> & { id: string }): PluginSidebarThread {
  const { id, ...rest } = overrides;
  const projectId = rest.projectId ?? "proj_1";

  return {
    id,
    projectId,
    title: `Thread ${id}`,
    titleFallback: null,
    displayTitle: rest.title ?? `Thread ${id}`,
    experimental_subtitle: null,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator: "open",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    experimental_shelvedAt: null,
    experimental_shelfSortKey: null,
    href: `/projects/${projectId}/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: 1,
    latestAttentionAt: 1,
    lastMessageAt: null,
    ...rest,
  };
}

function makeMachine(overrides: Partial<SidebarMachine> & { machineId: string }): SidebarMachine {
  return {
    projectId: "proj_1",
    name: overrides.machineId,
    openAttentionCount: 0,
    instances: [],
    updatedAt: 10,
    ...overrides,
  };
}

describe("state machine sidebar groups", () => {
  test("hides inactive machines with no unarchived visible chats and keeps running headless leaves", () => {
    const openMachine = vi.fn();
    const openThread = vi.fn();

    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine,
      openThread,
      threads: [],
      machines: [
        makeMachine({
          machineId: "mch_dead",
          name: "Legacy Draft",
          instances: [
            {
              instanceId: "ins_stopped",
              lifecycle: "stopped",
              phase: null,
              stateId: "wait",
              stateTitle: "Wait",
              homeThreadId: null,
              openAttentionCount: 0,
              activeStepThreadIds: [],
              stepThreadIds: [],
              updatedAt: 5,
            },
          ],
        }),
        makeMachine({
          machineId: "mch_headless",
          name: "Headless Watcher",
          instances: [
            {
              instanceId: "ins_run",
              lifecycle: "running",
              phase: "waiting",
              stateId: "watch",
              stateTitle: "Watch",
              homeThreadId: null,
              openAttentionCount: 0,
              activeStepThreadIds: [],
              stepThreadIds: [],
              updatedAt: 20,
            },
          ],
        }),
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]?.items).toEqual([
      expect.objectContaining({
        id: "sm:mch_headless",
        label: "Headless Watcher",
        icon: "Workflow",
        href: "/plugins/state-machines/machines/m/mch_headless",
        status: { icon: "Play", label: "Running" },
      }),
    ]);
    expect(groups[0]?.items[0]?.menuItems?.map((entry) => entry.label)).toEqual(["Open graph"]);

    groups[0]?.items[0]?.menuItems?.[0]?.run();
    expect(openMachine).toHaveBeenCalledWith("m/mch_headless/i/ins_run");
  });

  test("opens a single-chat machine's activity and lists its chat beneath the row", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [
        makeThread({
          id: "thr_home",
          title: "Omnyo Sentry Auto-Solve",
          isUnread: true,
        }),
      ],
      machines: [
        makeMachine({
          machineId: "mch_sentry",
          name: "Omnyo Sentry Auto-Solve",
          instances: [
            {
              instanceId: "ins_sentry",
              lifecycle: "running",
              phase: "waiting",
              stateId: "watch",
              stateTitle: "Watch Sentry",
              homeThreadId: "thr_home",
              openAttentionCount: 0,
              activeStepThreadIds: [],
              stepThreadIds: [],
              updatedAt: 100,
            },
          ],
        }),
      ],
    });

    expect(groups[0]?.items).toHaveLength(1);
    const item = groups[0]!.items[0]!;
    expect(item).toMatchObject({
      id: "sm:mch_sentry",
      label: "Omnyo Sentry Auto-Solve",
      icon: "Workflow",
      href: "/plugins/state-machines/machines/m/mch_sentry",
      status: { icon: "Play", label: "Running" },
      unread: true,
      count: 1,
      experimental_defaultCollapsed: true,
      experimental_claimedThreadIds: ["thr_home"],
    });
    expect(item.threadId).toBeUndefined();
    expect(item.experimental_clickToToggle).toBeUndefined();
    expect(item.children).toEqual([
      expect.objectContaining({
        id: "sm:mch_sentry:t:thr_home",
        href: "/projects/proj_1/threads/thr_home",
        threadId: "thr_home",
        unread: true,
      }),
    ]);
    expect(item.indicator).toBeUndefined();
    expect(item.menuItems?.map((entry) => entry.label)).toEqual(["Open graph"]);
  });

  test("groups multi-chat machines collapsed, filters to focused chats, and claims all machine threads", () => {
    const openThread = vi.fn();

    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread,
      threads: [
        makeThread({ id: "thr_home", title: "Watcher Home", updatedAt: 10 }),
        makeThread({
          id: "thr_step_active",
          parentThreadId: "thr_home",
          title: "Fixing CI flake",
          status: "active",
          indicator: "runtime",
          updatedAt: 20,
        }),
        makeThread({
          id: "thr_step_attention",
          title: "Approve migration",
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          updatedAt: 15,
        }),
        makeThread({
          id: "thr_step_idle",
          parentThreadId: "thr_home",
          title: "Old finished step",
          status: "idle",
          indicator: "open",
          updatedAt: 5,
        }),
        makeThread({
          id: "thr_archived",
          parentThreadId: "thr_home",
          title: "Archived child",
          isArchived: true,
          archivedAt: 50,
        }),
        makeThread({
          id: "thr_hidden",
          parentThreadId: "thr_home",
          title: "Hidden helper",
          isHidden: true,
        }),
      ],
      machines: [
        makeMachine({
          machineId: "mch_gh",
          name: "GitHub Events Watcher",
          openAttentionCount: 1,
          instances: [
            {
              instanceId: "ins_gh",
              lifecycle: "running",
              phase: "executing",
              stateId: "solve",
              stateTitle: "Solve",
              homeThreadId: "thr_home",
              openAttentionCount: 1,
              activeStepThreadIds: ["thr_step_active"],
              stepThreadIds: ["thr_step_active", "thr_step_attention", "thr_step_idle"],
              updatedAt: 200,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder).toMatchObject({
      id: "sm:mch_gh",
      label: "GitHub Events Watcher",
      icon: "Workflow",
      href: "/plugins/state-machines/machines/m/mch_gh",
      threadId: "thr_home",
      experimental_defaultCollapsed: true,
      indicator: "waiting-for-input",
      count: 2,
    });
    expect([...(holder.experimental_claimedThreadIds ?? [])].sort()).toEqual([
      "thr_home",
      "thr_step_active",
      "thr_step_attention",
      "thr_step_idle",
    ]);
    expect(holder.experimental_clickToToggle).toBeUndefined();
    expect(holder.children?.map((child) => child.id)).toEqual([
      "sm:mch_gh:t:thr_step_attention",
      "sm:mch_gh:t:thr_step_active",
    ]);

    holder.menuItems?.find((entry) => entry.id === "open-home-chat")?.run();
    expect(openThread).toHaveBeenCalledWith("thr_home");
  });

  test("falls back to listing all visible threads when multi-chat machine has none active or needing attention", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [
        makeThread({ id: "thr_home", title: "Home", updatedAt: 30 }),
        makeThread({
          id: "thr_child",
          parentThreadId: "thr_home",
          title: "Recent child",
          updatedAt: 40,
        }),
      ],
      machines: [
        makeMachine({
          machineId: "mch_quiet",
          name: "Quiet Multi",
          instances: [
            {
              instanceId: "ins_q",
              lifecycle: "running",
              phase: "waiting",
              stateId: "wait",
              stateTitle: "Wait",
              homeThreadId: "thr_home",
              openAttentionCount: 0,
              activeStepThreadIds: [],
              stepThreadIds: ["thr_child"],
              updatedAt: 50,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder.children?.map((child) => child.threadId)).toEqual(["thr_child", "thr_home"]);
    expect(holder.threadId).toBeUndefined();
    expect([...(holder.experimental_claimedThreadIds ?? [])].sort()).toEqual([
      "thr_child",
      "thr_home",
    ]);
  });
});

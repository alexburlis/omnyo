import type { PluginSidebarProject, PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { describe, expect, test, vi } from "vitest";

import type { SidebarInstance, SidebarMachine } from "../../src/ui/data/contract.js";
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

type InstanceInput = Omit<Partial<SidebarInstance>, "cycles" | "skippedExceptionCount"> & {
  instanceId: string;
  cycles?: SidebarInstance["cycles"];
  skippedExceptionCount?: number;
};

function makeInstance(overrides: InstanceInput): SidebarInstance {
  return {
    lifecycle: "running",
    phase: "waiting",
    stateId: "watch",
    stateTitle: "Watch",
    homeThreadId: null,
    openAttentionCount: 0,
    skippedExceptionCount: 0,
    activeStepThreadIds: [],
    stepThreadIds: [],
    cycles: [],
    updatedAt: 10,
    ...overrides,
  };
}

function makeMachine(
  overrides: Omit<Partial<SidebarMachine>, "instances"> & {
    machineId: string;
    instances?: InstanceInput[];
  },
): SidebarMachine {
  const { instances = [], ...rest } = overrides;

  return {
    projectId: "proj_1",
    name: overrides.machineId,
    openAttentionCount: 0,
    instances: instances.map(makeInstance),
    updatedAt: 10,
    ...rest,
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
        experimental_presentation: "coworker",
        experimental_inboxScope: "group",
        experimental_presence: "watching",
        experimental_subtitle: "Watching · Watch",
        status: { icon: "Play", label: "Watching · Watch" },
      }),
    ]);
    expect(groups[0]?.items[0]?.menuItems?.map((entry) => entry.label)).toEqual(["Open graph"]);

    groups[0]?.items[0]?.menuItems?.[0]?.run();
    expect(openMachine).toHaveBeenCalledWith("m/mch_headless/i/ins_run");
  });

  test("renders a single-chat coworker without duplicating its home thread as a child row", () => {
    const openThread = vi.fn();

    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread,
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
      threadId: "thr_home",
      experimental_presentation: "coworker",
      experimental_inboxScope: "group",
      experimental_presence: "watching",
      experimental_subtitle: "Watching · Watch Sentry",
      indicator: "callback-waiting",
      unread: true,
      experimental_claimedThreadIds: ["thr_home"],
    });
    expect(item.children).toBeUndefined();
    expect(item.menuItems?.map((entry) => entry.label)).toEqual(["Open graph", "Open home chat"]);
    item.menuItems?.[1]?.run();
    expect(openThread).toHaveBeenCalledWith("thr_home");
  });

  test("groups step threads into cycles, surfaces amber skipped-warning badges instead of red blocking errors, and supports dismiss", async () => {
    const openThread = vi.fn();
    const dismissSkippedException = vi.fn().mockResolvedValue(undefined);

    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread,
      dismissSkippedException,
      threads: [
        makeThread({ id: "thr_home", title: "Omnyo Sentry Auto-Solve", updatedAt: 10 }),
        makeThread({
          id: "thr_skipped",
          parentThreadId: "thr_home",
          title: "OMNYO-N · Replicate bug",
          status: "error",
          indicator: "unread-error",
          updatedAt: 50,
        }),
        makeThread({
          id: "thr_ok_1",
          parentThreadId: "thr_home",
          title: "OMNYO-11 · Replicate bug",
          status: "idle",
          indicator: "open",
          updatedAt: 30,
        }),
        makeThread({
          id: "thr_ok_2",
          parentThreadId: "thr_home",
          title: "OMNYO-11 · Solve issue",
          status: "idle",
          indicator: "open",
          updatedAt: 40,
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
          machineId: "mch_sentry",
          name: "Omnyo Sentry Auto-Solve",
          openAttentionCount: 0,
          instances: [
            {
              instanceId: "ins_sentry",
              lifecycle: "running",
              phase: "waiting",
              stateId: "watch",
              stateTitle: "Watch Sentry",
              homeThreadId: "thr_home",
              openAttentionCount: 0,
              skippedExceptionCount: 1,
              activeStepThreadIds: [],
              stepThreadIds: ["thr_skipped", "thr_ok_1", "thr_ok_2"],
              cycles: [
                {
                  key: "asrun_omnyo_n",
                  label: "OMNYO-N",
                  title: "TypeError in startup-shell-plugins",
                  updatedAt: 50,
                  steps: [
                    {
                      invocationId: "inv_skip",
                      threadId: "thr_skipped",
                      stateId: "reproduce",
                      stateTitle: "Replicate bug",
                      status: "failed",
                      attempt: 1,
                      dispatchedAt: 50,
                      failureReason: "Hardware key required for Daybreak Blue.",
                      dismissedAt: null,
                      skipped: true,
                    },
                  ],
                },
                {
                  key: "asrun_omnyo_11",
                  label: "OMNYO-11",
                  title: "Fix preview route",
                  updatedAt: 40,
                  steps: [
                    {
                      invocationId: "inv_11_1",
                      threadId: "thr_ok_1",
                      stateId: "reproduce",
                      stateTitle: "Replicate bug",
                      status: "succeeded",
                      attempt: 1,
                      dispatchedAt: 30,
                      failureReason: null,
                      dismissedAt: null,
                      skipped: false,
                    },
                    {
                      invocationId: "inv_11_2",
                      threadId: "thr_ok_2",
                      stateId: "solve",
                      stateTitle: "Solve issue",
                      status: "succeeded",
                      attempt: 1,
                      dispatchedAt: 40,
                      failureReason: null,
                      dismissedAt: null,
                      skipped: false,
                    },
                  ],
                },
              ],
              updatedAt: 200,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder).toMatchObject({
      id: "sm:mch_sentry",
      label: "Omnyo Sentry Auto-Solve",
      threadId: "thr_home",
      experimental_presentation: "coworker",
      experimental_inboxScope: "group",
      experimental_presence: "warning",
      experimental_subtitle: "Watching · Watch Sentry",
      experimental_badge: { label: "1 skipped", tone: "warning" },
      experimental_defaultCollapsed: false,
      indicator: "dependency-failed",
      count: 2,
    });
    expect([...(holder.experimental_claimedThreadIds ?? [])].sort()).toEqual([
      "thr_home",
      "thr_ok_1",
      "thr_ok_2",
      "thr_skipped",
    ]);

    const [cycleN, cycle11] = holder.children!;
    expect(cycleN).toMatchObject({
      id: "sm:mch_sentry:i:ins_sentry:c:asrun_omnyo_n",
      label: "OMNYO-N",
      icon: "GitBranch",
      experimental_subtitle: "TypeError in startup-shell-plugins",
      experimental_clickToToggle: true,
      experimental_defaultCollapsed: false,
      experimental_badge: { label: "Skipped", tone: "warning" },
      indicator: "dependency-failed",
      count: 1,
    });
    expect(cycle11).toMatchObject({
      id: "sm:mch_sentry:i:ins_sentry:c:asrun_omnyo_11",
      label: "OMNYO-11",
      icon: "GitBranch",
      experimental_clickToToggle: true,
      experimental_defaultCollapsed: true,
      count: 2,
    });

    const skippedStep = cycleN!.children![0]!;
    expect(skippedStep).toMatchObject({
      id: "sm:mch_sentry:t:thr_skipped",
      label: "Replicate bug",
      threadId: "thr_skipped",
      indicator: "dependency-failed",
      experimental_badge: { label: "Skipped", tone: "warning" },
      experimental_subtitle: "Hardware key required for Daybreak Blue.",
    });

    await skippedStep.menuItems?.find((entry) => entry.id === "dismiss-skipped")?.run();
    expect(dismissSkippedException).toHaveBeenCalledWith({
      instanceId: "ins_sentry",
      invocationId: "inv_skip",
    });
  });

  test("escalates blocking openAttentionCount with red attention presence", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [
        makeThread({ id: "thr_home", title: "Watcher Home", updatedAt: 10 }),
        makeThread({
          id: "thr_step_attention",
          parentThreadId: "thr_home",
          title: "Approve migration",
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          updatedAt: 15,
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
              activeStepThreadIds: ["thr_step_attention"],
              stepThreadIds: ["thr_step_attention"],
              updatedAt: 200,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder).toMatchObject({
      id: "sm:mch_gh",
      experimental_presence: "attention",
      experimental_badge: { label: "1 needs you", tone: "error" },
      indicator: "waiting-for-input",
      experimental_defaultCollapsed: false,
    });
    expect(holder.children?.map((child) => child.id)).toEqual(["sm:mch_gh:t:thr_step_attention"]);
  });

  test("keeps uncycled visible step threads under coworker without duplicating home chat", () => {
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
              stepThreadIds: ["thr_child"],
              updatedAt: 50,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder.children?.map((child) => child.threadId)).toEqual(["thr_child"]);
    expect(holder.threadId).toBe("thr_home");
    expect([...(holder.experimental_claimedThreadIds ?? [])].sort()).toEqual([
      "thr_child",
      "thr_home",
    ]);
  });

  test("keeps item IDs unique when multiple instances share the same cycle key or step thread", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [
        makeThread({ id: "thr_home_1", title: "Root 1", updatedAt: 10 }),
        makeThread({ id: "thr_step_1", title: "Step A", updatedAt: 20 }),
        makeThread({ id: "thr_step_2", title: "Step B", updatedAt: 30 }),
      ],
      machines: [
        makeMachine({
          machineId: "mch_rc",
          name: "Omnyo Sentry root-cause maintenance",
          instances: [
            {
              instanceId: "ins_old",
              lifecycle: "stopped",
              phase: null,
              stateId: "investigate",
              stateTitle: "Investigate",
              homeThreadId: null,
              stepThreadIds: ["thr_step_1"],
              cycles: [
                {
                  key: "run_8806627f",
                  label: "Cycle shared",
                  title: "Old run",
                  updatedAt: 20,
                  steps: [
                    {
                      invocationId: "inv_1",
                      threadId: "thr_step_1",
                      stateId: "investigate",
                      stateTitle: "Investigate",
                      status: "cancelled",
                      attempt: 1,
                      dispatchedAt: 20,
                      failureReason: null,
                      dismissedAt: null,
                      skipped: false,
                    },
                  ],
                },
              ],
              updatedAt: 20,
            },
            {
              instanceId: "ins_new",
              lifecycle: "completed",
              phase: null,
              stateId: "done",
              stateTitle: "Done",
              homeThreadId: "thr_home_1",
              stepThreadIds: ["thr_step_1", "thr_step_2"],
              cycles: [
                {
                  key: "run_8806627f",
                  label: "Cycle shared",
                  title: "New run",
                  updatedAt: 30,
                  steps: [
                    {
                      invocationId: "inv_2a",
                      threadId: "thr_step_1",
                      stateId: "investigate",
                      stateTitle: "Investigate",
                      status: "succeeded",
                      attempt: 1,
                      dispatchedAt: 25,
                      failureReason: null,
                      dismissedAt: null,
                      skipped: false,
                    },
                    {
                      invocationId: "inv_2b",
                      threadId: "thr_step_2",
                      stateId: "fix",
                      stateTitle: "Fix",
                      status: "succeeded",
                      attempt: 1,
                      dispatchedAt: 30,
                      failureReason: null,
                      dismissedAt: null,
                      skipped: false,
                    },
                  ],
                },
              ],
              updatedAt: 30,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder.children?.map((child) => child.id)).toEqual([
      "sm:mch_rc:i:ins_new:c:run_8806627f",
      "sm:mch_rc:i:ins_old:c:run_8806627f",
    ]);

    const seenIds = new Set<string>();

    const visit = (items: typeof holder.children) => {
      for (const item of items ?? []) {
        expect(seenIds.has(item.id)).toBe(false);
        seenIds.add(item.id);
        visit(item.children);
      }
    };

    visit([holder]);
  });
});
